import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { db } from '@/lib/db';
import { can, requireStaff } from '@/lib/console/auth';
import { activityForClient } from '@/lib/console/activity';
import { ENQUIRY_STATUS_LABEL } from '@/lib/console/enquiry-labels';
import { SERVICE_LABEL } from '@/lib/console/project-status';
import { formatMoney, formatRelative, formatShortDate, numbers } from '@/lib/console/money';
import { liveEnquiry } from '@/lib/console/live';
import { clientRemovalCounts, owingRefusal } from '@/lib/console/removal';
import { ActivityFeed } from '@/components/console/ActivityFeed';
import { AddPerson, PersonMenu } from '@/components/console/People';
import {
  addClientContact,
  inviteContact,
  removeClientContact,
  saveClientContact,
  setMainContact,
  setPortalAccess,
} from '../actions';
import { RestoreProject } from './RestoreProject';
import { ClientDetails } from './ClientDetails';
import { BringBack } from './BringBack';
import { Callout } from '@/components/console/Callout';
import { ForgetParams } from '@/components/console/ForgetParams';
import { Figures } from '@/components/console/Figures';
import { Tabs } from '@/components/console/Tabs';
import { SetupLink } from './SetupLink';
import { PaymentsTable } from '@/components/console/PaymentsTable';
import { InvoicesTable } from '@/components/console/InvoicesTable';
import { billableLines } from '@/lib/console/billing';
import { STAGE_LABEL, STAGE_OF } from '@/lib/console/stages';
import { BILLING } from '@/lib/console/fee-labels';
import { NEEDS_ATTENTION, SERVICE_KIND_LABEL } from '@/lib/console/service-rules';
import { clientServices } from '@/lib/console/services/managed-services';
import { ServiceStatus } from '@/components/services/ServiceStatus';
import services from '@/styles/services.module.css';
import styles from '../../Admin.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';

const TABS = ['overview', 'projects', 'money', 'services', 'people', 'activity'] as const;
type Tab = (typeof TABS)[number];

type ProjectRow = {
  id: string;
  name: string;
  slug: string;
  reference: string;
  status: keyof typeof STAGE_OF;
  serviceLine: string;
  currency: string;
  targetDate: Date | null;
  lineItems: { amountMinor: number; quantity: number }[];
};

/** The client's projects as a table: all of them on Projects, the open ones on Overview. */
function ProjectsTable({
  title,
  rows,
  count,
  seesValue,
  start,
  empty,
  more,
}: {
  title: string;
  rows: ProjectRow[];
  count: string | null;
  seesValue: boolean;
  start: string | null;
  empty: { title: string; hint: string };
  more?: { href: string; label: string };
}) {
  return (
    <div className={table.frame}>
      <div className={table.toolbar}>
        <div className={table.toolbarText}>
          <h2 className={table.title}>{title}</h2>
          {count && <span className={table.count}>{count}</span>}
        </div>
        {start && (
          <div className={table.toolbarActions}>
            <Link href={start} className={`${forms.button} ${forms.quiet}`}>
              Start a project
            </Link>
          </div>
        )}
      </div>
      <div className={table.scroll}>
        <table className={`${table.table} ${services.fits}`}>
          <thead>
            <tr>
              <th className={table.th} scope="col">
                Project
              </th>
              <th className={`${table.th} ${table.deskOnly}`} scope="col">
                Number
              </th>
              <th className={`${table.th} ${table.deskOnly}`} scope="col">
                Service
              </th>
              <th className={table.th} scope="col">
                Stage
              </th>
              <th className={`${table.th} ${table.deskOnly}`} scope="col">
                Target
              </th>
              {seesValue && (
                <th className={`${table.th} ${table.numericHead} ${table.deskOnly}`} scope="col">
                  Committed
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td className={table.emptyCell} colSpan={seesValue ? 6 : 5}>
                  <p className={table.emptyTitle}>{empty.title}</p>
                  <p className={table.emptyHint}>{empty.hint}</p>
                </td>
              </tr>
            ) : (
              rows.map((project) => (
                <tr key={project.id} className={table.tr}>
                  <td className={`${table.td} ${table.primary}`}>
                    <Link href={`/projects/${project.slug}`} className={table.link}>
                      {project.name}
                    </Link>
                    <span className={`${table.sub} ${table.phoneOnly}`}>
                      {project.reference}, {SERVICE_LABEL[project.serviceLine] ?? project.serviceLine}
                    </span>
                  </td>
                  <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>{project.reference}</td>
                  <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                    {SERVICE_LABEL[project.serviceLine] ?? project.serviceLine}
                  </td>
                  <td className={table.td}>
                    <span className={forms.badge}>{STAGE_LABEL[STAGE_OF[project.status]]}</span>
                  </td>
                  <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                    {formatShortDate(project.targetDate)}
                  </td>
                  {seesValue && (
                    <td className={`${table.td} ${table.numeric} ${table.deskOnly}`}>
                      {formatMoney(
                        project.lineItems.reduce((t, l) => t + l.amountMinor * l.quantity, 0),
                        project.currency,
                      )}
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {more && (
        <div className={table.footer}>
          <Link href={more.href} className={table.link}>
            {more.label}
          </Link>
        </div>
      )}
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const client = numbers(await db.client.findFirst({
    where: { slug, deletedAt: null },
    select: { name: true },
  }));
  return { title: client?.name ?? 'Client' };
}

/**
 * The client record as a hub.
 *
 * Everything about one organisation in one place: their people, their work,
 * what they owe, and the whole history of what has passed between us. This is
 * the screen someone opens when a client rings, so it answers the questions a
 * client asks on the phone rather than the ones a database would.
 */
export default async function ClientPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ restored?: string; kept?: string; main?: string; invite?: string; tab?: string }>;
}) {
  const { restored, kept, main, invite, tab: tabParam } = await searchParams;
  const leftOut = Number(kept) > 0 ? Number(kept) : 0;
  const staff = await requireStaff();
  const mayManage = can(staff, 'clients');
  const seesMoney = can(staff, 'invoices');
  const seesValue = seesMoney || can(staff, 'fees');
  const { slug } = await params;
  const now = new Date();

  const client = numbers(await db.client.findFirst({
    where: { slug, deletedAt: null },
    select: {
      id: true,
      name: true,
      slug: true,
      legalName: true,
      country: true,
      currency: true,
      website: true,
      notes: true,
      createdAt: true,
      contacts: {
        where: { deletedAt: null },
        orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }],
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          phone: true,
          isPrimary: true,
          canSignIn: true,
          activatedAt: true,
          lastSeenAt: true,
        },
      },
      projects: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          slug: true,
          reference: true,
          status: true,
          serviceLine: true,
          currency: true,
          targetDate: true,
          lineItems: {
            where: { status: { in: ['planned', 'active'] } },
            select: { amountMinor: true, quantity: true, currency: true },
          },
        },
      },
      invoices: {
        // Not those on a removed project: they are out of sight everywhere else.
        where: {
          status: { notIn: ['draft', 'void'] },
          OR: [{ projectId: null }, { project: { deletedAt: null } }],
        },
        select: { totalMinor: true, paidMinor: true, currency: true },
      },
      enquiries: {
        where: liveEnquiry,
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: { id: true, subject: true, createdAt: true, status: true },
      },
    },
  }));

  if (!client) {
    // A removed client's old address (a bookmark, an email, Back after
    // removing) goes to where it can be brought back, for those who can.
    const removed = mayManage
      ? numbers(await db.client.findFirst({
          where: { slug, deletedAt: { not: null } },
          select: { slug: true },
        }))
      : null;
    if (removed) redirect(`/removed/${removed.slug}`);
    notFound();
  }

  const mayRunProjects = can(staff, 'projects');
  const paymentsHere = {
    reversedAt: null,
    invoice: { clientId: client.id, OR: [{ projectId: null }, { project: { deletedAt: null } }] },
  };
  // Not those on a removed project: they are out of sight everywhere else.
  const invoicesHere = {
    clientId: client.id,
    OR: [{ projectId: null }, { project: { deletedAt: null } }],
  };
  const [activity, removal, removedProjects, removedPeople, payments, invoices, serviceRows] = await Promise.all([
    activityForClient(staff, client.id),
    mayManage
      ? clientRemovalCounts(client.id).then(({ owing, ...counts }) => ({
          counts,
          // Invoice numbers and amounts are named only to those who handle
          // invoices, and only inside this sentence.
          blocked: owingRefusal(owing, 'client', can(staff, 'invoices')),
        }))
      : null,
    mayRunProjects
      ? db.project.findMany({
          where: { clientId: client.id, deletedAt: { not: null } },
          orderBy: { deletedAt: 'desc' },
          select: { id: true, name: true, reference: true, deletedAt: true },
        })
      : [],
    mayManage
      ? db.clientContact.findMany({
          where: { clientId: client.id, deletedAt: { not: null } },
          orderBy: { deletedAt: 'desc' },
          select: { id: true, name: true, email: true, deletedAt: true },
        })
      : [],
    seesMoney
      ? Promise.all([
          db.payment
            .findMany({
              where: paymentsHere,
              orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }],
              take: 10,
              select: {
                id: true,
                receivedAt: true,
                amountMinor: true,
                currency: true,
                method: true,
                reference: true,
                receipt: { select: { number: true } },
                invoice: { select: { number: true, project: { select: { name: true, slug: true } } } },
              },
            })
            .then(numbers),
          db.payment.count({ where: paymentsHere }),
        ])
      : null,
    seesMoney
      ? Promise.all([
          db.invoice
            .findMany({
              where: invoicesHere,
              orderBy: { createdAt: 'desc' },
              take: 8,
              select: {
                id: true,
                number: true,
                status: true,
                issuedAt: true,
                dueAt: true,
                totalMinor: true,
                paidMinor: true,
                refundedMinor: true,
                currency: true,
                project: { select: { name: true, slug: true } },
              },
            })
            .then(numbers),
          db.invoice.count({ where: invoicesHere }),
          // What could go on an invoice today, across their open projects.
          Promise.all(
            client.projects
              .filter((project) => !['closed', 'cancelled'].includes(project.status))
              .map((project) => billableLines(project.id)),
          ),
        ])
      : null,
    // Null for a role without the services permission: the section is not drawn.
    clientServices(staff, client.id, now),
  ]);

  // Per currency and never added across them. A usage fee has no amount until
  // it is typed on the invoice, so it is not in this figure.
  const readyByCurrency = new Map<string, number>();
  for (const line of invoices?.[2].flat() ?? []) {
    if (line.usage || line.amountMinor <= 0) continue;
    readyByCurrency.set(line.currency, (readyByCurrency.get(line.currency) ?? 0) + line.amountMinor);
  }
  const ready = [...readyByCurrency]
    .map(([currency, amount]) => formatMoney(amount, currency))
    .join(' + ');

  // Removed people whose address now belongs to someone at another client
  // can only come back under a new one.
  const heldElsewhere = new Set(
    (removedPeople.length > 0
      ? numbers(await db.clientContact.findMany({
          where: {
            deletedAt: null,
            clientId: { not: client.id },
            email: {
              in: removedPeople.flatMap((person) => (person.email ? [person.email] : [])),
            },
          },
          select: { email: true },
        }))
      : []
    ).flatMap((contact) => (contact.email ? [contact.email] : [])),
  );

  /**
   * Summed only within the client's own currency. There is no FX rate anywhere
   * in this system, so adding a TZS line into a USD total would print a figure
   * that is not money. Anything outside it is named rather than folded in.
   */
  const ownCurrency = <T extends { currency: string }>(rows: T[]) =>
    rows.filter((row) => row.currency === client.currency);

  // A cancelled project's fees were never taken up, the same rule renewals
  // follow (live.ts renewingLine), so they are not money the client committed.
  const allLines = client.projects
    .filter((p) => p.status !== 'cancelled')
    .flatMap((p) => p.lineItems);
  const committed = ownCurrency(allLines).reduce(
    (total, line) => total + line.amountMinor * line.quantity,
    0,
  );
  const outstanding = ownCurrency(client.invoices).reduce(
    (total, invoice) => total + Math.max(0, invoice.totalMinor - invoice.paidMinor),
    0,
  );
  const received = ownCurrency(client.invoices).reduce(
    (total, invoice) => total + invoice.paidMinor,
    0,
  );
  const mixed = [
    ...new Set(
      [...allLines, ...client.invoices]
        .filter((row) => row.currency !== client.currency)
        .map((row) => row.currency),
    ),
  ];

  const openProjects = client.projects.filter((p) => !['closed', 'cancelled'].includes(p.status));
  const live = openProjects.length;

  // A tab this person cannot open falls back to the overview, rather than an
  // empty page under the tabs.
  const opens: Record<Tab, boolean> = {
    overview: true,
    projects: true,
    money: seesMoney,
    services: serviceRows !== null,
    people: true,
    activity: true,
  };
  const tab: Tab =
    (TABS as readonly string[]).includes(tabParam ?? '') && opens[tabParam as Tab] ? (tabParam as Tab) : 'overview';
  const href = (key: Tab) => (key === 'overview' ? `/clients/${client.slug}` : `/clients/${client.slug}?tab=${key}`);
  const owingInvoices = client.invoices.filter((invoice) => invoice.totalMinor > invoice.paidMinor).length;
  const needingSomeone = (serviceRows ?? []).filter((row) => NEEDS_ATTENTION.includes(row.state.key));

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <Link href="/clients" className={styles.backLink}>
            ← Clients
          </Link>
          <h1 className={styles.heading}>{client.name}</h1>
          <p className={styles.facts}>
            {client.legalName && (
              <span>
                <span className={styles.factLabel}>Registered as</span> {client.legalName}
              </span>
            )}
            <span>
              <span className={styles.factLabel}>Country</span> {client.country}
            </span>
            <span>
              <span className={styles.factLabel}>Billed in</span> {client.currency}
            </span>
            {client.website && (
              <a href={client.website} target="_blank" rel="noreferrer noopener">
                {client.website.replace(/^https?:\/\//, '')}
              </a>
            )}
            <span>
              <span className={styles.factLabel}>Client since</span>{' '}
              {formatShortDate(client.createdAt)}
            </span>
          </p>
        </div>
        {mayManage && (
          <div className={styles.headActions}>
            <ClientDetails client={client} removal={removal} />
          </div>
        )}
      </div>

      {restored && (
        <>
          <ForgetParams names={['restored', 'kept', 'main']} />
          <Callout kind="good">
            {client.name} is back. Portal access is off for each person until you turn it on from
            their menu.
            {leftOut > 0 &&
              ` ${leftOut === 1 ? 'One person was' : `${leftOut} people were`} not brought back, because their email now belongs to someone at another client. They are under Removed people.`}
            {leftOut > 0 &&
              main === '1' &&
              (leftOut === 1 ? ' They were the main contact.' : ' One of them was the main contact.')}
          </Callout>
        </>
      )}

      {invite === 'failed' && (
        <>
          <ForgetParams names={['invite']} />
          <Callout kind="bad">
            The portal invitation did not send. Send it again from their menu under People.
          </Callout>
        </>
      )}

      {/* Signing links, invoices and receipts go to the main contact, so
          having none is a problem to put right, not a passing notice. */}
      {!client.contacts.some((contact) => contact.isPrimary) && (
        <Callout kind="warn">
          {client.contacts.length === 0
            ? `Nobody at ${client.name} is on file yet. ${
                mayManage
                  ? 'Add the person who signs for them under People.'
                  : 'Someone who handles clients needs to add them.'
              }`
            : `Nobody is the main contact. ${
                mayManage
                  ? 'Choose one from their menu under People.'
                  : 'Someone who handles clients needs to choose one.'
              }`}
        </Callout>
      )}

      <Tabs
        current={tab}
        tabs={[
          { key: 'overview', label: 'Overview', href: href('overview') },
          { key: 'projects', label: 'Projects', href: href('projects'), count: live },
          ...(opens.money ? [{ key: 'money', label: 'Money', href: href('money'), count: owingInvoices }] : []),
          ...(opens.services
            ? [{ key: 'services', label: 'Services', href: href('services'), count: serviceRows?.length ?? 0 }]
            : []),
          { key: 'people', label: 'People', href: href('people'), count: client.contacts.length },
          { key: 'activity', label: 'Activity', href: href('activity') },
        ]}
      />

      {tab === 'overview' && (
        <>
          <Figures
            label="This client at a glance"
            items={[
              {
                label: 'Projects',
                value: client.projects.length,
                note: `${live} still open`,
              },
              ...(seesMoney
                ? [
                    {
                      label: 'Committed',
                      value: formatMoney(committed, client.currency),
                      note: 'Planned and active fees, cancelled projects left out',
                    },
                    {
                      label: 'Received',
                      value: formatMoney(received, client.currency),
                      note: 'Recorded against invoices',
                    },
                    {
                      label: 'Outstanding',
                      value: formatMoney(outstanding, client.currency),
                      note: outstanding > 0 ? 'Invoiced and not settled' : 'Nothing owed',
                    },
                  ]
                : []),
              {
                label: 'People',
                value: client.contacts.length,
                note: `${client.contacts.filter((c) => c.activatedAt).length} with a portal account`,
              },
            ]}
          />

          {mixed.length > 0 && (
            <p className={styles.note}>
              This client also has amounts in {mixed.join(', ')}, which are not in the totals above.
            </p>
          )}

          {needingSomeone.length > 0 && (
            <Callout kind="bad">
              {needingSomeone.length === 1
                ? `${needingSomeone[0].label}: ${needingSomeone[0].state.word.toLowerCase()}.`
                : `${needingSomeone.length} services need attention.`}{' '}
              <Link href={href('services')} className={styles.inlineLink}>
                See the services
              </Link>
            </Callout>
          )}

          <div className={styles.stack}>
            <ProjectsTable
              title="Open projects"
              rows={openProjects}
              count={null}
              seesValue={seesValue}
              start={mayRunProjects ? `/projects/new?client=${client.slug}` : null}
              empty={
                client.projects.length === 0
                  ? { title: 'No projects for this client yet.', hint: 'They are on the books, but nothing has been agreed.' }
                  : { title: 'Nothing open.', hint: 'Their earlier projects are under Projects.' }
              }
              more={
                client.projects.length > live
                  ? { href: href('projects'), label: `All ${client.projects.length} projects` }
                  : undefined
              }
            />

          <div className={styles.columns}>
            <section className={forms.card}>
              <div className={forms.cardHeader}>
                <h2 className={forms.cardTitle}>Lately</h2>
                <Link href={href('activity')} className={forms.cardMeta}>
                  Everything that has happened
                </Link>
              </div>
              <ActivityFeed items={activity} now={now} first={6} />
            </section>

            <section className={forms.card}>
              <div className={forms.cardHeader}>
                <h2 className={forms.cardTitle}>Notes</h2>
              </div>
              {client.notes ? (
                <p className={styles.quote}>{client.notes}</p>
              ) : (
                <p className={styles.note}>Nothing noted about this client.</p>
              )}

              {can(staff, 'enquiries') && client.enquiries.length > 0 && (
                <>
                  <div className={`${forms.cardHeader} ${styles.spaced}`}>
                    <h3 className={forms.cardTitle}>How they found us</h3>
                  </div>
                  <ul className={styles.timeline}>
                    {client.enquiries.map((enquiry) => (
                      <li key={enquiry.id} className={styles.event}>
                        <p className={styles.eventText}>
                          <Link href={`/enquiries/${enquiry.id}`} className={styles.inlineLink}>
                            {enquiry.subject}
                          </Link>
                        </p>
                        <p className={styles.eventMeta}>
                          {formatRelative(enquiry.createdAt, now)} ·{' '}
                          {ENQUIRY_STATUS_LABEL[enquiry.status]}
                        </p>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          </div>
          </div>
        </>
      )}

      {tab === 'projects' && (
        <div className={styles.stack}>
          <ProjectsTable
            title="Projects"
            rows={client.projects}
            count={`${client.projects.length} in total, ${live} open`}
            seesValue={seesValue}
            start={mayRunProjects ? `/projects/new?client=${client.slug}` : null}
            empty={{ title: 'No projects for this client yet.', hint: 'They are on the books, but nothing has been agreed.' }}
          />
        {removedProjects.length > 0 && (
          <div id="removed-projects" className={table.frame}>
            <div className={table.toolbar}>
              <div className={table.toolbarText}>
                <h2 className={table.title}>Removed projects</h2>
                <span className={table.count}>{removedProjects.length}</span>
              </div>
            </div>
            <div className={table.scroll}>
              <table className={table.table}>
                <thead>
                  <tr>
                    <th className={table.th} scope="col">
                      Project
                    </th>
                    <th className={table.th} scope="col">
                      Number
                    </th>
                    <th className={table.th} scope="col">
                      Removed
                    </th>
                    <th className={`${table.th} ${table.actionsHead}`} scope="col">
                      <span className={table.muted}>Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {removedProjects.map((project) => (
                    <tr key={project.id} className={table.tr}>
                      <td className={`${table.td} ${table.primary}`}>{project.name}</td>
                      <td className={`${table.td} ${table.nowrap}`}>{project.reference}</td>
                      <td className={`${table.td} ${table.nowrap}`}>
                        {formatShortDate(project.deletedAt)}
                      </td>
                      <td className={`${table.td} ${table.actions}`}>
                        <RestoreProject projectId={project.id} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        </div>
      )}

      {tab === 'money' && (
        <div className={styles.stack}>
        {invoices && (
          <InvoicesTable
            rows={invoices[0]}
            total={invoices[1]}
            allHref={`/invoices?show=all&q=${encodeURIComponent(client.name)}`}
            raiseHref={`/invoices/new?client=${client.slug}`}
            ready={ready}
            now={new Date()}
          />
        )}

        {payments && (
          <PaymentsTable
            rows={payments[0]}
            total={payments[1]}
            allHref={`/payments?client=${client.slug}`}
            recordHref={`/payments/new?client=${client.slug}`}
            showProject
            quiet
          />
        )}
        </div>
      )}

      {tab === 'services' && serviceRows && (
        <div id="services" className={table.frame}>
          <div className={table.toolbar}>
            <div className={table.toolbarText}>
              <h2 className={table.title}>Services</h2>
              {serviceRows.length > 0 && <span className={table.count}>{serviceRows.length}</span>}
            </div>
            <div className={table.toolbarActions}>
              <Link href={`/services/new?client=${client.slug}`} className={`${forms.button} ${forms.quiet}`}>
                Add a service
              </Link>
            </div>
          </div>
          {serviceRows.length === 0 ? (
            <div className={styles.frameForm}>
              <p className={styles.note}>No hosting, email, websites or domains for {client.name} yet.</p>
            </div>
          ) : (
            <div className={table.scroll}>
              <table className={`${table.table} ${services.fits}`}>
                <thead>
                  <tr>
                    <th className={table.th} scope="col">Service</th>
                    <th className={`${table.th} ${table.deskOnly}`} scope="col">Kind</th>
                    <th className={table.th} scope="col">Status</th>
                    <th className={`${table.th} ${table.deskOnly}`} scope="col">Renews</th>
                    {seesValue && (
                      <th className={`${table.th} ${table.numericHead} ${table.deskOnly}`} scope="col">Fee</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {serviceRows.map((service) => (
                    <tr key={service.id} className={table.tr}>
                      <td className={`${table.td} ${table.primary}`}>
                        <Link href={`/services/${service.id}`} className={table.link}>
                          {service.label}
                        </Link>
                        {service.hostingAccount?.mailboxCount != null && (
                          <span className={table.sub}>
                            {service.hostingAccount.mailboxCount}{' '}
                            {service.hostingAccount.mailboxCount === 1 ? 'mailbox' : 'mailboxes'}
                          </span>
                        )}
                      </td>
                      <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                        {SERVICE_KIND_LABEL[service.kind] ?? service.kind}
                      </td>
                      <td className={table.td}>
                        <ServiceStatus state={service.state} />
                      </td>
                      <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                        {service.renews ? formatShortDate(service.renews) : <span className={table.muted}>Not set</span>}
                      </td>
                      {seesValue && (
                        <td className={`${table.td} ${table.numeric} ${table.deskOnly}`}>
                          {service.isBilled && service.lineItem ? (
                            `${formatMoney(service.lineItem.amountMinor * service.lineItem.quantity, service.lineItem.currency)}${BILLING[service.lineItem.billingKind].per}`
                          ) : (
                            <span className={services.warnText}>Not billed</span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'people' && (
        <div className={styles.stack}>
        <div className={table.frame}>
          <div className={table.toolbar}>
            <div className={table.toolbarText}>
              <h2 className={table.title}>People</h2>
              <span className={table.count}>
                {client.contacts.length} {client.contacts.length === 1 ? 'person' : 'people'}
              </span>
            </div>
            {mayManage && (
              <AddPerson action={addClientContact} hidden={{ clientId: client.id }} canSkipInvite />
            )}
          </div>
          <div className={table.scroll}>
            <table className={`${table.table} ${services.fits}`}>
              <thead>
                <tr>
                  <th className={table.th} scope="col">
                    Name
                  </th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">
                    Job title
                  </th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">
                    Email
                  </th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">
                    Phone
                  </th>
                  <th className={table.th} scope="col">
                    Portal
                  </th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">
                    Last seen
                  </th>
                  <th className={`${table.th} ${table.actionsHead}`} scope="col">
                    <span className={table.muted}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {client.contacts.map((contact) => (
                  <tr key={contact.id} className={table.tr}>
                    <td className={`${table.td} ${table.primary}`}>
                      {contact.name}
                      {contact.isPrimary && (
                        <>
                          {' '}
                          <span className={forms.badge}>Main contact</span>
                        </>
                      )}
                      {/* On a phone the title, the email and the phone go under the name. */}
                      {(contact.role || contact.email || contact.phone) && (
                        <span className={`${table.sub} ${table.phoneOnly}`}>
                          {[contact.role, contact.email, contact.phone].filter(Boolean).join(', ')}
                        </span>
                      )}
                    </td>
                    <td className={`${table.td} ${table.deskOnly}`}>
                      {contact.role ?? <span className={table.muted}>None</span>}
                    </td>
                    <td className={`${table.td} ${table.deskOnly}`}>
                      {contact.email ? (
                        <a href={`mailto:${contact.email}`} className={table.link}>
                          {contact.email}
                        </a>
                      ) : (
                        <span className={table.muted}>None yet</span>
                      )}
                    </td>
                    <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                      {contact.phone ?? <span className={table.muted}>Not given</span>}
                    </td>
                    <td className={table.td}>
                      {!contact.canSignIn ? (
                        <span className={`${forms.badge} ${forms.badgeBad}`}>Off</span>
                      ) : contact.activatedAt ? (
                        <span className={`${forms.badge} ${forms.badgeGood}`}>Active</span>
                      ) : (
                        <span className={`${forms.badge} ${forms.badgeWarn}`}>Not set up</span>
                      )}
                    </td>
                    <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                      {contact.lastSeenAt ? (
                        formatShortDate(contact.lastSeenAt)
                      ) : (
                        <span className={table.muted}>Never</span>
                      )}
                    </td>
                    <td className={`${table.td} ${table.actions}`}>
                      {mayManage && (
                        <PersonMenu
                          contact={{
                            id: contact.id,
                            name: contact.name,
                            email: contact.email,
                            role: contact.role,
                            phone: contact.phone,
                            isPrimary: contact.isPrimary,
                            activated: contact.activatedAt !== null,
                            canSignIn: contact.canSignIn,
                          }}
                          hidden={{ clientId: client.id }}
                          edit={saveClientContact}
                          invite={inviteContact}
                          makeMain={setMainContact}
                          remove={removeClientContact}
                          access={setPortalAccess}
                          setupLink={<SetupLink contactId={contact.id} name={contact.name} />}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {removedPeople.length > 0 && (
          <div className={table.frame}>
            <div className={table.toolbar}>
              <div className={table.toolbarText}>
                <h2 className={table.title}>Removed people</h2>
                <span className={table.count}>{removedPeople.length}</span>
              </div>
            </div>
            <div className={table.scroll}>
              <table className={table.table}>
                <thead>
                  <tr>
                    <th className={table.th} scope="col">
                      Name
                    </th>
                    <th className={table.th} scope="col">
                      Email
                    </th>
                    <th className={table.th} scope="col">
                      Removed
                    </th>
                    <th className={`${table.th} ${table.actionsHead}`} scope="col">
                      <span className={table.muted}>Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {removedPeople.map((person) => (
                    <tr key={person.id} className={table.tr}>
                      <td className={`${table.td} ${table.primary}`}>{person.name}</td>
                      <td className={table.td}>
                        {person.email ?? <span className={table.muted}>None</span>}
                      </td>
                      <td className={`${table.td} ${table.nowrap}`}>
                        {formatShortDate(person.deletedAt)}
                      </td>
                      <td className={`${table.td} ${table.actions}`}>
                        <BringBack
                          clientId={client.id}
                          contactId={person.id}
                          name={person.name}
                          needsNewEmail={Boolean(person.email && heldElsewhere.has(person.email))}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        </div>
      )}

      {tab === 'activity' && (
        <section className={forms.card}>
          <div className={forms.cardHeader}>
            <h2 className={forms.cardTitle}>Everything that has happened</h2>
            <span className={forms.cardMeta}>Actions and emails, newest first</span>
          </div>
          <ActivityFeed items={activity} now={now} first={25} />
        </section>
      )}
    </main>
  );
}
