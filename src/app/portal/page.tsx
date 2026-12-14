import Link from 'next/link';
import { ArrowRight, Eye, FileSignature, MessageSquare, Receipt, Server, Upload } from 'lucide-react';
import { db } from '@/lib/db';
import { invoiceStanding } from '@/lib/console/billing-labels';
import { requireClient } from '@/lib/console/auth';
import { awaitingSignature, liveInvoice, liveTicket } from '@/lib/console/live';
import { formatDate, formatMoney, formatShortDate, numbers } from '@/lib/console/money';
import { portalProjects } from '@/lib/console/portal-projects';
import { clientServiceList, clientServiceNeeds, mayManageServices } from '@/lib/console/services/client-services';
import { Figures, type Figure } from '@/components/console/Figures';
import { ServicesTable } from '@/components/services/ServicesTable';
import { ProjectsTable } from './ProjectsTable';
import styles from './Portal.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';
import { greeting } from '@/lib/console/greeting';

/**
 * `absolute`, not a plain string. A layout's title template applies to route
 * segments BELOW it, not to its own sibling page, so without this the portal
 * home falls through to the marketing template.
 */
export const metadata = { title: { absolute: 'Home · Ubunifu portal' } };

type Need = {
  key: string;
  href: string;
  icon: typeof Upload;
  title: string;
  detail: string;
  urgent?: boolean;
};

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

/** "Two things need you." or "Nothing is waiting on you." */
function standing(count: number): string {
  if (count === 0) return 'Nothing is waiting on you.';
  const number = WORDS[count] ?? String(count);
  return `${number} ${count === 1 ? 'thing needs' : 'things need'} you.`;
}

/** Home's tables show this many rows, and link to the whole list past it. */
const FIRST = 5;

/**
 * Home: how things stand, and what to do next. It always says something: what
 * needs the client, or that nothing does, then the figures behind that, then
 * their projects and services.
 */
export default async function PortalHome() {
  const actor = await requireClient();
  const now = new Date();

  // Scoped to the signed-in contact's own client. Never by an id from the URL.
  const [projects, documents, invoices, tickets, openRequests, services] = await Promise.all([
    portalProjects(actor.clientId, now),
    db.document
      .findMany({
        where: { project: { clientId: actor.clientId, deletedAt: null }, ...awaitingSignature(now) },
        select: { reference: true, title: true },
      })
      .then(numbers),
    db.invoice
      .findMany({
        where: { clientId: actor.clientId, ...liveInvoice, status: { in: ['sent', 'overdue', 'part_paid'] } },
        orderBy: { dueAt: 'asc' },
        select: { number: true, totalMinor: true, paidMinor: true, currency: true, dueAt: true, status: true },
      })
      .then(numbers),
    db.ticket.findMany({
      where: { clientId: actor.clientId, ...liveTicket, status: 'waiting_on_client' },
      select: { reference: true, subject: true },
    }),
    db.ticket.count({
      where: { clientId: actor.clientId, ...liveTicket, status: { notIn: ['resolved', 'closed'] } },
    }),
    clientServiceList(actor, now),
  ]);
  const serviceNeeds = await clientServiceNeeds(actor, services);

  const needs: Need[] = [
    ...serviceNeeds.map((need) => ({ ...need, icon: Server })),
    ...invoices.map((invoice) => ({
      key: `invoice-${invoice.number}`,
      href: `/invoices/${invoice.number}`,
      icon: Receipt,
      title: `Pay ${invoice.number}`,
      detail: `${formatMoney(invoice.totalMinor - invoice.paidMinor, invoice.currency)}${
        invoice.dueAt ? `, due ${formatDate(invoice.dueAt)}` : ''
      }`,
      urgent: invoiceStanding(invoice, now) === 'overdue',
    })),
    ...projects.flatMap((project) =>
      project.review
        ? [
            {
              key: `review-${project.id}`,
              href: `/projects/${project.slug}#review`,
              icon: Eye,
              title: `Review round ${project.review.round} of ${project.name}`,
              detail: project.review.title,
            },
          ]
        : [],
    ),
    // Signing is the main contact's to do, so only they are asked to.
    ...(actor.isPrimary ? documents : []).map((document) => ({
      key: `document-${document.reference}`,
      href: `/documents/${document.reference}`,
      icon: FileSignature,
      title: `Read and sign ${document.title}`,
      detail: document.reference,
    })),
    ...projects
      .filter((project) => project.waiting > 0)
      .map((project) => ({
        key: `items-${project.id}`,
        href: `/projects/${project.slug}#needed`,
        icon: Upload,
        title: `Send ${project.waiting} ${project.waiting === 1 ? 'item' : 'items'} for ${project.name}`,
        detail: 'On the project page',
      })),
    ...tickets.map((ticket) => ({
      key: `ticket-${ticket.reference}`,
      href: `/requests/${ticket.reference}`,
      icon: MessageSquare,
      title: `Reply about ${ticket.subject}`,
      detail: ticket.reference,
    })),
  ];

  const inProgress = projects.filter((project) => !project.finished);
  const owed = new Map<string, number>();
  for (const invoice of invoices) {
    owed.set(invoice.currency, (owed.get(invoice.currency) ?? 0) + Math.max(0, invoice.totalMinor - invoice.paidMinor));
  }
  const overdue = invoices.filter((invoice) => invoiceStanding(invoice, now) === 'overdue').length;
  const nextRenewal = services
    .map((service) => service.renews)
    .filter((date): date is Date => date !== null && date >= now)
    .sort((a, b) => a.getTime() - b.getTime())[0];

  const figures: Figure[] = [
    {
      label: 'Projects in progress',
      value: inProgress.length,
      note: projects.length > inProgress.length ? `${projects.length - inProgress.length} finished` : undefined,
      href: '/projects',
    },
    ...(services.length > 0
      ? [
          {
            label: 'Services',
            value: services.length,
            note: nextRenewal ? `Next renewal ${formatShortDate(nextRenewal)}` : undefined,
            href: '/services',
          },
        ]
      : []),
    {
      label: 'Owed',
      value: owed.size === 0 ? 'Nothing' : [...owed].map(([currency, minor]) => formatMoney(minor, currency)).join(', '),
      note: overdue > 0 ? `${overdue} overdue` : invoices.length > 0 ? `${invoices.length} unpaid` : undefined,
      tone: overdue > 0 ? ('bad' as const) : undefined,
      href: '/invoices',
    },
    {
      label: 'Open requests',
      value: openRequests,
      note: tickets.length > 0 ? `${tickets.length} waiting on you` : undefined,
      tone: tickets.length > 0 ? ('warn' as const) : undefined,
      href: '/requests',
    },
  ];

  // Add a mailbox goes to the first account this person may add to.
  const mayManage = services.length > 0 && (await mayManageServices(actor));
  const addTo = mayManage
    ? services.find((service) => service.hasAccount && service.selfService && service.state.key !== 'suspended' && service.state.key !== 'removed')
    : undefined;
  const toPay = invoices[0];

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <h1 className={styles.heading}>
          {greeting(now)}, {actor.name.split(' ')[0]}
        </h1>
        <p className={styles.lead}>{standing(needs.length)}</p>
        <div className={styles.shortcuts}>
          <Link href="/requests/new" className={`${forms.button} ${forms.quiet}`}>
            New request
          </Link>
          {addTo && (
            <Link href={`/services/${addTo.id}?add=1`} className={`${forms.button} ${forms.quiet}`}>
              Add a mailbox
            </Link>
          )}
          {toPay && (
            <Link href={`/invoices/${toPay.number}`} className={`${forms.button} ${forms.quiet}`}>
              Pay {toPay.number}
            </Link>
          )}
        </div>
      </div>

      <div className={styles.stack}>
        {needs.length > 0 && (
          <section className={forms.card} aria-labelledby="needs-you">
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle} id="needs-you">
                Needs you
              </h2>
            </div>
            <ul className={styles.needsList}>
              {needs.map((need) => {
                const Icon = need.icon;
                return (
                  <li key={need.key}>
                    <Link href={need.href} className={styles.needLink}>
                      <span className={`${styles.needIcon} ${need.urgent ? styles.needUrgent : ''}`} aria-hidden="true">
                        <Icon size={17} strokeWidth={1.9} />
                      </span>
                      <span className={styles.needText}>
                        <span className={styles.needTitleText}>{need.title}</span>
                        <span className={styles.needDetail}>{need.detail}</span>
                      </span>
                      <ArrowRight size={16} strokeWidth={1.8} className={styles.needArrow} aria-hidden="true" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <Figures items={figures} label="How things stand" />

        {projects.length === 0 ? (
          <p className={styles.note}>Your first project appears here once it is set up.</p>
        ) : (
          <ProjectsTable
            rows={inProgress.length > 0 ? inProgress.slice(0, FIRST) : projects.slice(0, FIRST)}
            toolbar={
              <div className={table.toolbar}>
                <div className={table.toolbarText}>
                  <h2 className={table.title}>Projects</h2>
                </div>
                {projects.length > Math.min(FIRST, inProgress.length || FIRST) && (
                  <div className={table.toolbarActions}>
                    <Link href="/projects" className={forms.link}>
                      All projects
                    </Link>
                  </div>
                )}
              </div>
            }
          />
        )}

        {services.length > 0 && (
          <ServicesTable
            rows={services.slice(0, FIRST)}
            toolbar={
              <div className={table.toolbar}>
                <div className={table.toolbarText}>
                  <h2 className={table.title}>Services</h2>
                </div>
                {services.length > FIRST && (
                  <div className={table.toolbarActions}>
                    <Link href="/services" className={forms.link}>
                      All services
                    </Link>
                  </div>
                )}
              </div>
            }
          />
        )}
      </div>
    </main>
  );
}
