import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can, requireStaff } from '@/lib/console/auth';
import { BILLING } from '@/lib/console/fee-labels';
import { formatMoney, formatShortDate } from '@/lib/console/money';
import { SERVICE_KIND_LABEL } from '@/lib/console/service-rules';
import {
  capacityLine,
  listServices,
  runsOn,
  SERVICE_VIEWS,
  type ServiceRow,
  type ServiceView,
} from '@/lib/console/services/managed-services';
import { ListFooter, ListToolbar, searchText } from '@/components/console/ListToolbar';
import { ServiceStatus } from '@/components/services/ServiceStatus';
import styles from '../Admin.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';
import services from '@/styles/services.module.css';

export const metadata = { title: 'Services' };

/**
 * Every client's hosting, email and domains on one page. What it shows is
 * what was stored when each was last read: this page never asks the hosting
 * server, so it opens at once and costs the server nothing.
 */
export default async function ServicesPage({
  searchParams,
}: {
  searchParams: Promise<{ show?: string; q?: string }>;
}) {
  const staff = await requireStaff();
  // Not "no access": someone without the permission is told nothing is here.
  if (!can(staff, 'services')) notFound();
  const { show, q } = await searchParams;
  const view = (SERVICE_VIEWS.some((candidate) => candidate.key === show) ? show : 'all') as ServiceView;
  const query = searchText(q);
  const seesFees = can(staff, 'fees') || can(staff, 'invoices');

  const [listed, capacity] = await Promise.all([listServices(staff, { view, query }), capacityLine(staff)]);
  if (!listed) notFound();
  const { rows, counts } = listed;

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <h1 className={styles.heading}>Services</h1>
          {capacity && <p className={styles.lead}>{capacity}</p>}
        </div>
        <div className={styles.headActions}>
          <Link href="/services/new" className={forms.button}>
            Add a service
          </Link>
        </div>
      </div>

      <div className={table.frame}>
        <ListToolbar
          path="/services"
          views={SERVICE_VIEWS.map((candidate) => ({ ...candidate, count: counts[candidate.key] }))}
          current={view}
          defaultView="all"
          query={query}
          searchLabel="Search by domain, client or project"
        />
        {rows.length === 0 ? (
          <div className={styles.frameForm}>
            <p className={table.emptyTitle}>
              {query
                ? `No service matches “${query}” here.`
                : view === 'attention'
                  ? 'Nothing needs attention.'
                  : view === 'domains'
                    ? 'No domains are tracked yet.'
                    : view === 'hosting'
                      ? 'No hosting or email accounts yet.'
                      : view === 'websites'
                        ? 'No websites or apps yet.'
                        : 'No services yet.'}
            </p>
            <p className={table.emptyHint}>
              {query
                ? 'Try another view, or search for something else.'
                : view === 'attention'
                  ? 'Accounts that could not be set up, are suspended, are out of storage or past their renewal, and websites that are stopped, show here.'
                  : view === 'websites'
                    ? 'A website we run on Vercel is added by linking its project, with Add a service.'
                    : 'Hosting, email, websites and domains we look after for clients are listed here. Add one with Add a service.'}
            </p>
          </div>
        ) : (
          <div className={table.scroll}>
            <table className={`${table.table} ${services.fits}`}>
              <thead>
                <tr>
                  <th className={table.th} scope="col">Service</th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">Client</th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">Runs on</th>
                  <th className={table.th} scope="col">Status</th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">Renews</th>
                  {seesFees && (
                    <th className={`${table.th} ${table.numericHead} ${table.deskOnly}`} scope="col">Fee</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <Row key={row.id} row={row} seesFees={seesFees} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ListFooter shown={rows.length} total={rows.length} noun={['service', 'services']} query={query} />
      </div>
    </main>
  );
}

function Row({ row, seesFees }: { row: ServiceRow; seesFees: boolean }) {
  const account = row.hostingAccount;
  const fee = row.lineItem;
  return (
    <tr className={table.tr}>
      <td className={`${table.td} ${table.primary}`}>
        <Link href={`/services/${row.id}`} className={table.link}>
          {row.label}
        </Link>
        {(() => {
          const parts = [
            SERVICE_KIND_LABEL[row.kind] ?? row.kind,
            row.identifier && row.identifier !== row.label ? row.identifier : null,
            account && account.mailboxCount !== null
              ? `${account.mailboxCount} ${account.mailboxCount === 1 ? 'mailbox' : 'mailboxes'}`
              : null,
          ].filter(Boolean);
          return parts.length > 0 ? <span className={table.sub}>{parts.join(', ')}</span> : null;
        })()}
        {/* On a phone the client's column is put away, and its name goes here. */}
        <span className={`${table.sub} ${table.phoneOnly}`}>{row.client.name}</span>
      </td>
      <td className={`${table.td} ${table.name} ${table.deskOnly}`}>
        <Link href={`/clients/${row.client.slug}`} className={table.link}>
          {row.client.name}
        </Link>
      </td>
      <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
        {runsOn(row) ?? <span className={table.muted}>Nothing of ours</span>}
        {account && (
          <span className={table.sub}>
            {account.plan ?? 'Plan not known'}, {row.usage ?? 'storage not read yet'}
          </span>
        )}
      </td>
      <td className={table.td}>
        <ServiceStatus state={row.state} />
      </td>
      <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
        {row.renews ? formatShortDate(row.renews) : <span className={table.muted}>Not set</span>}
      </td>
      {seesFees && (
        <td className={`${table.td} ${table.numeric} ${table.deskOnly}`}>
          {row.isBilled && fee ? (
            `${formatMoney(fee.amountMinor * fee.quantity, fee.currency)}${BILLING[fee.billingKind].per}`
          ) : (
            <span className={services.warnText}>Not billed</span>
          )}
        </td>
      )}
    </tr>
  );
}
