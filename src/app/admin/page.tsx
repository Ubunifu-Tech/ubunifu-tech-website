import Link from 'next/link';
import { db } from '@/lib/db';
import { can, requireStaff } from '@/lib/console/auth';
import { daysFromToday, formatMoney, formatRelative, formatShortDate, isPastDay, numbers, toDateInputValue } from '@/lib/console/money';
import { liveDocument, liveEnquiry, liveInvoice, liveTicket, renewingLine, signingRanOut } from '@/lib/console/live';
import { periodLabel, INVOICE_AHEAD_DAYS } from '@/lib/console/renewals';
import { Callout } from '@/components/console/Callout';
import { Figures, type Figure } from '@/components/console/Figures';
import { addTo } from '@/lib/console/finance';
import { statusesIn } from '@/lib/console/stages';
import { kindLabel, servicesNeedingSomeone } from '@/lib/console/services/managed-services';
import { unresolvedEmailFailures } from '@/lib/console/email-failures';
import { greeting } from '@/lib/console/greeting';
import { InvoiceIt, StartWork, TaskDone } from './HomeActions';
import styles from './Admin.module.css';
import table from '@/styles/table.module.css';
import serviceStyles from '@/styles/services.module.css';

// Absolute: a layout template does not apply to its own sibling page, so a
// plain string here would inherit the marketing site's title template.
export const metadata = { title: { absolute: 'Home · Ubunifu Console' } };

/** How many of each kind are listed; the lead line counts all of them. */
const EACH = 10;

type Row = {
  key: string;
  type: string;
  what: string;
  href: string;
  client: string | null;
  since: Date;
  amount: string | null;
  action: React.ReactNode;
};

/** Each currency on its own: there is no exchange rate to add them with. */
function amounts(byCurrency: Map<string, number>): string {
  const parts = [...byCurrency].filter(([, amount]) => amount !== 0);
  return parts.length === 0
    ? formatMoney(0, 'USD')
    : parts.map(([currency, amount]) => formatMoney(amount, currency)).join(' + ');
}

/**
 * Home: how things stand in four figures, then one list of what needs this
 * person, oldest first, each row with the press that finishes it where one
 * can. A row leaves the list once it is done.
 */
export default async function Home() {
  const staff = await requireStaff();
  const now = new Date();
  const soon = new Date(now);
  soon.setDate(soon.getDate() + INVOICE_AHEAD_DAYS);
  const weekOut = daysFromToday(7);

  const seesEnquiries = can(staff, 'enquiries');
  const seesRequests = can(staff, 'requests');
  const seesDocuments = can(staff, 'documents');
  const runsProjects = can(staff, 'projects');
  const seesMoney = can(staff, 'invoices');

  const enquiriesWhere = { ...liveEnquiry, status: 'new' as const };
  const requestsWhere = { ...liveTicket, status: { in: ['open' as const, 'triaged' as const, 'in_progress' as const] } };
  const documentsWhere = { ...liveDocument, OR: [{ status: 'changes_requested' as const }, signingRanOut(now)] };
  const renewalsWhere = { status: 'pending' as const, dueAt: { lte: soon }, lineItem: renewingLine };
  const draftsWhere = { ...liveInvoice, status: 'draft' as const };
  const tasksWhere = {
    assigneeId: staff.id,
    isComplete: false,
    dueAt: { lte: weekOut },
    phase: { project: { deletedAt: null, status: { notIn: ['closed' as const, 'cancelled' as const] } } },
  };

  const openProjectsWhere = {
    deletedAt: null,
    status: { notIn: [...statusesIn('delivered'), 'closed' as const, 'cancelled' as const] },
  };

  const [failedEmails, enquiries, requests, documents, projects, owing, renewals, drafts, tasks, counts, services, standing] =
    await Promise.all([
      unresolvedEmailFailures(staff).then((rows) => rows.length),
      seesEnquiries
        ? db.enquiry.findMany({
            where: enquiriesWhere,
            orderBy: { createdAt: 'asc' },
            take: EACH,
            select: { id: true, name: true, subject: true, createdAt: true },
          })
        : [],
      seesRequests
        ? db.ticket.findMany({
            where: requestsWhere,
            orderBy: { createdAt: 'asc' },
            take: EACH,
            select: { reference: true, subject: true, createdAt: true, client: { select: { name: true } } },
          })
        : [],
      seesDocuments
        ? db.document.findMany({
            where: documentsWhere,
            orderBy: { updatedAt: 'asc' },
            take: EACH,
            select: {
              reference: true,
              title: true,
              status: true,
              updatedAt: true,
              project: { select: { client: { select: { name: true } } } },
            },
          })
        : [],
      // Deals waiting on our decision, signed deals not started, and reviews
      // the client has answered. A deal with a document out is waiting on
      // them, and one sent back with changes is listed under its document.
      runsProjects
        ? db.project
            .findMany({
              where: {
                deletedAt: null,
                status: { in: ['lead', 'proposal_draft', 'proposal_accepted', 'contract_signed', 'client_review'] },
              },
              orderBy: { updatedAt: 'asc' },
              take: 40,
              select: {
                id: true,
                name: true,
                slug: true,
                status: true,
                updatedAt: true,
                client: { select: { name: true } },
                reviews: {
                  where: { status: { not: 'withdrawn' } },
                  orderBy: { round: 'desc' },
                  take: 1,
                  select: { status: true, answeredAt: true },
                },
              },
            })
            .then(numbers)
        : [],
      seesMoney
        ? db.invoice
            .findMany({
              where: { ...liveInvoice, status: { in: ['sent', 'part_paid', 'overdue'] } },
              orderBy: { dueAt: 'asc' },
              select: {
                number: true,
                currency: true,
                totalMinor: true,
                paidMinor: true,
                dueAt: true,
                client: { select: { name: true } },
              },
            })
            .then(numbers)
        : [],
      seesMoney
        ? db.renewalEvent
            .findMany({
              where: renewalsWhere,
              orderBy: { dueAt: 'asc' },
              take: EACH,
              select: {
                id: true,
                dueAt: true,
                periodStart: true,
                periodEnd: true,
                lineItem: {
                  select: {
                    label: true,
                    amountMinor: true,
                    quantity: true,
                    currency: true,
                    project: { select: { id: true, client: { select: { name: true } } } },
                  },
                },
              },
            })
            .then(numbers)
        : [],
      seesMoney
        ? db.invoice
            .findMany({
              where: draftsWhere,
              orderBy: { createdAt: 'asc' },
              take: EACH,
              select: { number: true, createdAt: true, totalMinor: true, currency: true, client: { select: { name: true } } },
            })
            .then(numbers)
        : [],
      db.deliverable
        .findMany({
          where: tasksWhere,
          orderBy: { dueAt: 'asc' },
          take: EACH,
          select: {
            id: true,
            title: true,
            dueAt: true,
            phase: { select: { project: { select: { slug: true, name: true, client: { select: { name: true } } } } } },
          },
        })
        .then(numbers),
      Promise.all([
        seesEnquiries ? db.enquiry.count({ where: enquiriesWhere }) : 0,
        seesRequests ? db.ticket.count({ where: requestsWhere }) : 0,
        seesDocuments ? db.document.count({ where: documentsWhere }) : 0,
        seesMoney ? db.renewalEvent.count({ where: renewalsWhere }) : 0,
        seesMoney ? db.invoice.count({ where: draftsWhere }) : 0,
        db.deliverable.count({ where: tasksWhere }),
      ]),
      servicesNeedingSomeone(staff, now),
      Promise.all([
        db.project.count({ where: openProjectsWhere }),
        db.project.count({ where: { deletedAt: null, status: { in: statusesIn('in_progress') } } }),
        // Past their date as Renewals counts it: more than half a day gone.
        seesMoney
          ? db.renewalEvent.count({ where: { ...renewalsWhere, dueAt: { lt: new Date(now.getTime() - 43_200_000) } } })
          : 0,
        seesMoney
          ? db.renewalEvent.findFirst({ where: renewalsWhere, orderBy: { dueAt: 'asc' }, select: { dueAt: true } })
          : null,
      ]),
    ]);

  const deals = projects.filter((project) => {
    if (project.status !== 'client_review') return true;
    const review = project.reviews[0];
    return review !== undefined && review.status !== 'open' && review.answeredAt !== null;
  });
  const overdue = owing.filter((invoice) => invoice.totalMinor > invoice.paidMinor && isPastDay(invoice.dueAt, now));

  const rows: Row[] = [
    ...enquiries.map((enquiry) => ({
      key: `e-${enquiry.id}`,
      type: 'New enquiry',
      what: enquiry.subject,
      href: `/enquiries/${enquiry.id}`,
      client: enquiry.name,
      since: enquiry.createdAt,
      amount: null,
      action: null,
    })),
    ...requests.map((request) => ({
      key: `t-${request.reference}`,
      type: 'Request',
      what: request.subject,
      href: `/requests/${request.reference}`,
      client: request.client.name,
      since: request.createdAt,
      amount: null,
      action: null,
    })),
    ...documents.map((document) => ({
      key: `d-${document.reference}`,
      type: document.status === 'changes_requested' ? 'Changes asked for' : 'Signing time ran out',
      what: document.title,
      href: `/documents/${document.reference}`,
      client: document.project.client.name,
      since: document.updatedAt,
      amount: null,
      action: null,
    })),
    ...deals.slice(0, EACH).map((project) => {
      const review = project.status === 'client_review' ? project.reviews[0] : undefined;
      return {
        key: `p-${project.id}`,
        type: review
          ? review.status === 'approved'
            ? 'Client approved'
            : 'Changes asked for'
          : project.status === 'contract_signed'
            ? 'Agreement signed'
            : 'Deal',
        what: project.name,
        href: `/projects/${project.slug}${review ? '#review' : ''}`,
        client: project.client.name,
        since: review?.answeredAt ?? project.updatedAt,
        amount: null,
        action: project.status === 'contract_signed' ? <StartWork projectId={project.id} from={project.status} /> : null,
      };
    }),
    ...overdue.slice(0, EACH).map((invoice) => ({
      key: `i-${invoice.number}`,
      type: 'Overdue',
      what: invoice.number,
      href: `/invoices/${invoice.number}`,
      client: invoice.client.name,
      since: invoice.dueAt!,
      amount: formatMoney(invoice.totalMinor - invoice.paidMinor, invoice.currency),
      action: (
        <Link href={`/payments/new?invoice=${invoice.number}`} className={table.action}>
          Record a payment
        </Link>
      ),
    })),
    ...renewals.map((renewal) => ({
      key: `r-${renewal.id}`,
      type: 'Renewal due',
      what: `${renewal.lineItem.label}, ${periodLabel(renewal.periodStart, renewal.periodEnd)}`,
      href: '/renewals',
      client: renewal.lineItem.project.client.name,
      since: renewal.dueAt,
      amount: formatMoney(renewal.lineItem.amountMinor * renewal.lineItem.quantity, renewal.lineItem.currency),
      action: (
        <InvoiceIt
          projectId={renewal.lineItem.project.id}
          billable={`renewal:${renewal.id}`}
          dueAt={toDateInputValue(renewal.dueAt)}
        />
      ),
    })),
    ...drafts.map((invoice) => ({
      key: `x-${invoice.number}`,
      type: 'Draft, not sent',
      what: invoice.number,
      href: `/invoices/${invoice.number}`,
      client: invoice.client.name,
      since: invoice.createdAt,
      amount: formatMoney(invoice.totalMinor, invoice.currency),
      action: null,
    })),
    ...(services ?? []).map((service) => {
      const account = service.hostingAccount;
      return {
        key: `s-${service.id}`,
        type: service.state.word,
        // The kind too: a client can have a domain and an account of one name.
        what: `${kindLabel(service.kind)}, ${service.identifier ?? account?.domain ?? service.label}`,
        href: `/services/${service.id}`,
        client: service.client.name,
        since:
          service.state.key === 'suspended'
            ? (account?.suspendedAt ?? account?.updatedAt ?? service.createdAt)
            : service.state.key === 'stopped'
              ? (service.hostedApps.find((part) => part.stoppedAt)?.stoppedAt ?? service.createdAt)
              : service.state.key === 'past_renewal'
              ? (service.renews ?? service.createdAt)
              : service.state.key === 'over_storage'
                ? (account?.syncedAt ?? account?.updatedAt ?? service.createdAt)
                : (account?.updatedAt ?? service.createdAt),
        amount: null,
        action: null,
      };
    }),
    ...tasks.map((task) => ({
      key: `k-${task.id}`,
      type: isPastDay(task.dueAt, now) ? 'Your task, late' : 'Your task',
      what: task.title,
      href: `/projects/${task.phase.project.slug}?tab=plan`,
      client: task.phase.project.client.name,
      since: task.dueAt!,
      amount: null,
      action: <TaskDone deliverableId={task.id} title={task.title} />,
    })),
  ].sort((a, b) => a.since.getTime() - b.since.getTime());

  const [enquiryCount, requestCount, documentCount, renewalCount, draftCount, taskCount] = counts;
  const serviceCount = services?.length ?? 0;
  const total =
    enquiryCount +
    requestCount +
    documentCount +
    deals.length +
    overdue.length +
    renewalCount +
    draftCount +
    taskCount +
    serviceCount;

  // How things stand, whatever needs the person today. Each figure opens the
  // list behind it, and only figures this person may open are shown.
  const [openProjects, inProgress, renewalsLate, nextRenewal] = standing;
  const owed = new Map<string, number>();
  const overdueOwed = new Map<string, number>();
  for (const invoice of owing) addTo(owed, invoice.currency, Math.max(0, invoice.totalMinor - invoice.paidMinor));
  for (const invoice of overdue) addTo(overdueOwed, invoice.currency, invoice.totalMinor - invoice.paidMinor);
  const figures: Figure[] = [
    {
      label: 'Open projects',
      value: openProjects,
      note: openProjects === 0 ? 'None running' : `${inProgress} in progress`,
      href: '/projects',
    },
  ];
  if (seesMoney) {
    figures.push(
      {
        label: 'Owed to us',
        value: amounts(owed),
        note:
          overdue.length === 0
            ? owing.length === 0
              ? 'No invoice open'
              : 'Nothing overdue'
            : `${amounts(overdueOwed)} overdue`,
        tone: overdue.length > 0 ? 'bad' : undefined,
        href: '/invoices',
      },
      {
        label: `Renewals in ${INVOICE_AHEAD_DAYS} days`,
        value: renewalCount,
        note:
          renewalsLate > 0
            ? `${renewalsLate} past ${renewalsLate === 1 ? 'its' : 'their'} date`
            : nextRenewal
              ? `Next on ${formatShortDate(nextRenewal.dueAt)}`
              : 'Nothing to invoice',
        tone: renewalsLate > 0 ? 'warn' : undefined,
        href: '/renewals',
      },
    );
  }
  if (services) {
    figures.push({
      label: 'Services needing attention',
      value: serviceCount,
      note: serviceCount === 0 ? 'All running' : serviceSummary(services.map((service) => service.state.word)),
      tone: serviceCount > 0 ? 'bad' : undefined,
      href: serviceCount > 0 ? '/services?show=attention' : '/services',
    });
  }

  const shortcuts = [
    can(staff, 'clients') && { href: '/clients/new', label: 'Add a client' },
    runsProjects && { href: '/projects/new', label: 'Start a project' },
    seesMoney && { href: '/invoices/new', label: 'Raise an invoice' },
    can(staff, 'services') && { href: '/services/new', label: 'Add a service' },
  ].filter((shortcut): shortcut is { href: string; label: string } => Boolean(shortcut));

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <h1 className={styles.heading}>
            {greeting(now)}, {staff.name.split(' ')[0]}
          </h1>
          <p className={styles.lead}>
            {total === 0 ? 'Nothing needs you.' : `${total} ${total === 1 ? 'thing needs' : 'things need'} you.`}
          </p>
        </div>
      </div>

      <Figures items={figures} label="How things stand" />

      {failedEmails > 0 && (
        <Callout kind="bad">
          {failedEmails} {failedEmails === 1 ? 'email' : 'emails'} did not send.{' '}
          <Link href="/activity?show=failures" className={styles.inlineLink}>
            See which ones
          </Link>
        </Callout>
      )}

      <div className={table.frame}>
        <div className={table.scroll}>
          <table className={`${table.table} ${serviceStyles.fits}`}>
            <thead>
              <tr>
                <th className={`${table.th} ${table.deskOnly}`} scope="col">
                  Type
                </th>
                <th className={table.th} scope="col">
                  What
                </th>
                <th className={`${table.th} ${table.deskOnly}`} scope="col">
                  Client
                </th>
                <th className={`${table.th} ${table.deskOnly}`} scope="col">
                  When
                </th>
                <th className={`${table.th} ${table.numericHead} ${table.deskOnly}`} scope="col">
                  Amount
                </th>
                <th className={`${table.th} ${table.actionsHead}`} scope="col">
                  <span className={table.muted}>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td className={table.emptyCell} colSpan={6}>
                    <p className={table.emptyTitle}>Nothing needs you right now.</p>
                    <p className={table.emptyHint}>
                      {shortcuts.length > 0 ? (
                        <>
                          {shortcuts.map((shortcut, index) => (
                            <span key={shortcut.href}>
                              {index > 0 ? ', ' : ''}
                              <Link href={shortcut.href} className={styles.inlineLink}>
                                {index === 0 ? shortcut.label : shortcut.label.toLowerCase()}
                              </Link>
                            </span>
                          ))}
                          , or open Copilot and say what you want set up.
                        </>
                      ) : (
                        'Open Copilot and say what you want set up.'
                      )}
                    </p>
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr key={row.key} className={table.tr}>
                    <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>{row.type}</td>
                    <td className={`${table.td} ${table.name}`}>
                      <Link href={row.href} className={table.link}>
                        {row.what}
                      </Link>
                      {/* On a phone the type, when, the amount and the client go under it. */}
                      <span className={`${table.sub} ${table.phoneOnly}`}>
                        {row.type}, {formatRelative(row.since, now)}
                        {row.amount ? `, ${row.amount}` : ''}
                      </span>
                      {row.client && <span className={`${table.sub} ${table.phoneOnly}`}>{row.client}</span>}
                    </td>
                    <td className={`${table.td} ${table.name} ${table.deskOnly}`}>
                      {row.client ?? <span className={table.muted}>None</span>}
                    </td>
                    <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`} title={formatShortDate(row.since)}>
                      {formatRelative(row.since, now)}
                    </td>
                    <td className={`${table.td} ${table.numeric} ${table.deskOnly}`}>{row.amount}</td>
                    <td className={`${table.td} ${table.actions}`}>{row.action}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {total > rows.length && (
          <div className={table.footer}>
            Showing {rows.length} of {total}, oldest first.
          </div>
        )}
      </div>
    </main>
  );
}

/** "1 suspended, 2 storage full": the states, counted, in the words the rows use. */
function serviceSummary(words: string[]): string {
  const counted = new Map<string, number>();
  for (const word of words) counted.set(word, (counted.get(word) ?? 0) + 1);
  return [...counted].map(([word, count]) => `${count} ${word.toLowerCase()}`).join(', ');
}
