import Link from 'next/link';
import { db } from '@/lib/db';
import { requireClient } from '@/lib/console/auth';
import { liveTicket } from '@/lib/console/live';
import { CLIENT_TICKET_STATUS, TICKET_KIND_LABEL } from '@/lib/console/tickets';
import { formatShortDate } from '@/lib/console/money';
import { toPortal } from '@/lib/console/portal-go';
import { EmptyList } from '@/components/console/EmptyList';
import styles from '../Portal.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';

export const metadata = { title: 'Requests' };

// Amber only when the next move is the client's.
const STATUS_BADGE: Record<string, string> = {
  open: '',
  triaged: '',
  in_progress: forms.badgeLive,
  waiting_on_client: forms.badgeWarn,
  resolved: forms.badgeGood,
  closed: '',
};

export default async function PortalRequests({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; subject?: string; project?: string; service?: string }>;
}) {
  const actor = await requireClient();
  const asked = await searchParams;
  // The form used to sit on this page, and links into it may still be about.
  if (asked.kind || asked.subject || asked.project || asked.service) {
    const kept = new URLSearchParams();
    for (const [key, value] of Object.entries(asked)) if (typeof value === 'string' && value) kept.set(key, value);
    toPortal(`/portal/requests/new?${kept}`);
  }

  const tickets = await db.ticket.findMany({
    where: { clientId: actor.clientId, ...liveTicket },
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      reference: true,
      subject: true,
      kind: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      project: { select: { name: true } },
      managedService: { select: { label: true, identifier: true, hostingAccount: { select: { domain: true } } } },
    },
  });

  const openCount = tickets.filter(
    (ticket) => !['resolved', 'closed'].includes(ticket.status),
  ).length;

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <div className={styles.titleRow}>
          <h1 className={styles.heading}>Requests</h1>
          {tickets.length > 0 && (
            <div className={styles.headActions}>
              <Link href="/requests/new" className={forms.button}>
                New request
              </Link>
            </div>
          )}
        </div>
        <p className={styles.lead}>
          {openCount === 0
            ? 'Nothing is open. Ask for a change, a fix or anything else, and we reply here.'
            : `${openCount} ${openCount === 1 ? 'request is' : 'requests are'} open.`}
        </p>
      </div>

      {tickets.length === 0 ? (
        <EmptyList
          action={
            <Link href="/requests/new" className={forms.button}>
              New request
            </Link>
          }
        >
          Requests you send us appear here, with our replies.
        </EmptyList>
      ) : (
        <div className={table.frame}>
          <div className={table.toolbar}>
            <div className={table.toolbarText}>
              <h2 className={table.title}>All requests</h2>
              <span className={table.count}>{tickets.length}</span>
            </div>
          </div>
          <div className={table.scroll}>
            <table className={table.table}>
              <thead>
                <tr>
                  <th className={table.th} scope="col">Request</th>
                  <th className={table.th} scope="col">Number</th>
                  <th className={table.th} scope="col">Kind</th>
                  <th className={table.th} scope="col">About</th>
                  <th className={table.th} scope="col">Status</th>
                  <th className={table.th} scope="col">Last activity</th>
                  <th className={`${table.th} ${table.actionsHead}`} scope="col">
                    <span className={table.muted}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {tickets.map((ticket) => (
                    <tr key={ticket.id} className={table.tr}>
                      <td className={`${table.td} ${table.primary}`}>
                        <Link href={`/requests/${ticket.reference}`} className={table.link}>
                          {ticket.subject}
                        </Link>
                      </td>
                      <td className={`${table.td} ${table.nowrap}`}>{ticket.reference}</td>
                      <td className={`${table.td} ${table.nowrap}`}>
                        {TICKET_KIND_LABEL[ticket.kind]}
                      </td>
                      <td className={`${table.td} ${table.name}`}>
                        {[
                          ticket.project?.name,
                          ticket.managedService
                            ? (ticket.managedService.hostingAccount?.domain ??
                              ticket.managedService.identifier ??
                              ticket.managedService.label)
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || <span className={table.muted}>General</span>}
                      </td>
                      <td className={table.td}>
                        <span className={`${forms.badge} ${STATUS_BADGE[ticket.status]}`}>
                          {CLIENT_TICKET_STATUS[ticket.status]}
                        </span>
                      </td>
                      <td className={`${table.td} ${table.nowrap}`}>
                        {formatShortDate(ticket.updatedAt)}
                      </td>
                      <td className={`${table.td} ${table.actions}`}>
                        <span className={table.actionGroup}>
                          <Link
                            href={`/requests/${ticket.reference}`}
                            className={table.action}
                          >
                            Open
                          </Link>
                        </span>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </main>
  );
}
