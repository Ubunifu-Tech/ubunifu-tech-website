import Link from 'next/link';
import { db } from '@/lib/db';
import { can, requirePermission } from '@/lib/console/auth';
import {
  RENEWAL_STATUS_LABEL,
  ensureRenewalEvents,
  periodLabel,
} from '@/lib/console/renewals';
import { formatMoney, formatShortDate, numbers } from '@/lib/console/money';
import { ListToolbar } from '@/components/console/ListToolbar';
import styles from '../Admin.module.css';
import { MoneyTabs } from '../MoneyTabs';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';
import services from '@/styles/services.module.css';
import { renewingLine } from '@/lib/console/live';
import { RenewalActions } from './RenewalActions';
import { INVOICE_AHEAD_DAYS } from '@/lib/console/renewals';

export const metadata = { title: 'Renewals' };

const KIND_LABEL: Record<string, string> = {
  recurring_monthly: 'Monthly',
  recurring_annual: 'Annual',
};

const STATUS_BADGE: Record<string, string> = {
  pending: forms.badgeWarn,
  drafted: forms.badgeLive,
  invoiced: forms.badgeLive,
  paid: forms.badgeGood,
  skipped: '',
  cancelled: '',
};

const VIEWS = [
  { key: 'overdue', label: 'Past their date' },
  { key: 'soon', label: 'Due soon' },
  { key: 'later', label: 'Further out' },
  { key: 'handled', label: 'Invoiced' },
  { key: 'skipped', label: 'Skipped' },
] as const;
type View = (typeof VIEWS)[number]['key'];

/** What an empty view says, in one sentence. */
const EMPTY: Record<View, string> = {
  overdue: 'No renewal has passed its date without an invoice.',
  soon: `Nothing falls due in the next ${INVOICE_AHEAD_DAYS} days.`,
  later: 'Nothing renews further out.',
  handled: 'No period has been invoiced yet.',
  skipped: 'No period has been skipped.',
};

/**
 * Everything that renews, period by period, in one table.
 *
 * This is the screen that stops a domain expiring. It reads RenewalEvent — one
 * row per period — rather than the line's next date, so a client in year three
 * shows three rows with the first two settled, and billing one period does not
 * make the next invisible.
 *
 * The views are the old four sections: past their date, due soon, further
 * out and invoiced, with skipped when there are any. It opens on the first
 * that has rows, the way Projects and Invoices open on what is open. A
 * period whose fee bills a service names the service.
 *
 * Periods are materialised on load. There is no scheduler here, and a screen
 * nobody opens does not need rows waiting in a table.
 */
export default async function RenewalsPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const staff = await requirePermission('invoices');
  const { show } = await searchParams;
  const seesServices = can(staff, 'services');

  await ensureRenewalEvents();

  const now = new Date();

  const renewals = numbers(await db.renewalEvent.findMany({
    where: {
      status: { in: ['pending', 'drafted', 'invoiced', 'skipped'] },
      lineItem: renewingLine,
    },
    orderBy: { dueAt: 'asc' },
    take: 300,
    select: {
      id: true,
      periodStart: true,
      periodEnd: true,
      dueAt: true,
      status: true,
      invoice: { select: { number: true, status: true } },
      lineItem: {
        select: {
          label: true,
          amountMinor: true,
          quantity: true,
          currency: true,
          billingKind: true,
          managedService: { select: { id: true, label: true, identifier: true, kind: true, isActive: true } },
          project: {
            select: {
              name: true,
              slug: true,
              reference: true,
              client: { select: { name: true, slug: true } },
            },
          },
        },
      },
    },
  }));

  const days = (date: Date) => Math.round((date.getTime() - now.getTime()) / 86_400_000);

  // A billed period is stored as 'invoiced' however far its invoice has got,
  // so the state shown follows the invoice: an unsent draft is not yet asked
  // of the client, and a settled one is paid.
  const shown = (renewal: (typeof renewals)[number]) =>
    renewal.status === 'invoiced' && renewal.invoice?.status === 'draft'
      ? 'drafted'
      : renewal.status === 'invoiced' && renewal.invoice?.status === 'paid'
        ? 'paid'
        : renewal.status;

  const unbilled = renewals.filter((renewal) => renewal.status === 'pending');
  const groups: Record<View, typeof renewals> = {
    overdue: unbilled.filter((renewal) => days(renewal.dueAt) < 0),
    soon: unbilled.filter((renewal) => {
      const distance = days(renewal.dueAt);
      return distance >= 0 && distance <= INVOICE_AHEAD_DAYS;
    }),
    later: unbilled.filter((renewal) => days(renewal.dueAt) > INVOICE_AHEAD_DAYS),
    handled: renewals.filter((renewal) => renewal.status !== 'pending' && renewal.status !== 'skipped'),
    skipped: renewals.filter((renewal) => renewal.status === 'skipped'),
  };

  // Opens on the first view with something in it. Skipped is offered only
  // when there is something there, unless someone asked for it.
  const firstWithRows = VIEWS.find((candidate) => groups[candidate.key].length > 0)?.key ?? 'soon';
  const view: View = VIEWS.some((candidate) => candidate.key === show) ? (show as View) : firstWithRows;
  const views = VIEWS.filter((candidate) => candidate.key !== 'skipped' || groups.skipped.length > 0 || view === 'skipped');
  const rows = groups[view];

  /** What a set of renewals comes to, per currency, never added across them. */
  const toInvoice = (list: typeof renewals) => {
    const sums = new Map<string, number>();
    for (const row of list) {
      const { currency, amountMinor, quantity } = row.lineItem;
      sums.set(currency, (sums.get(currency) ?? 0) + amountMinor * quantity);
    }
    return [...sums].map(([currency, amount]) => formatMoney(amount, currency)).join(' + ');
  };
  const total = rows.length > 0 ? toInvoice(rows) : '';

  return (
    <main className={styles.page}>
      <MoneyTabs staff={staff} current="renewals" />
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <h1 className={styles.heading}>Renewals</h1>
          {groups.overdue.length > 0 ? (
            <p className={styles.lead}>
              {groups.overdue.length} {groups.overdue.length === 1 ? 'period has' : 'periods have'} passed their date with
              no invoice, {toInvoice(groups.overdue)} in all. Check each service is still live before invoicing it.
            </p>
          ) : groups.soon.length > 0 ? (
            <p className={styles.lead}>
              {toInvoice(groups.soon)} to invoice in the next {INVOICE_AHEAD_DAYS} days.
            </p>
          ) : groups.later.length > 0 ? (
            <p className={styles.lead}>
              Nothing to invoice in the next {INVOICE_AHEAD_DAYS} days. The next is due on{' '}
              {formatShortDate(groups.later[0].dueAt)}.
            </p>
          ) : null}
        </div>
      </div>

      <div className={table.frame}>
        <ListToolbar
          path="/renewals"
          views={views.map((candidate) => ({ key: candidate.key, label: candidate.label, count: groups[candidate.key].length }))}
          current={view}
          defaultView={firstWithRows}
        />
        {rows.length === 0 ? (
          <div className={styles.frameForm}>
            <p className={table.emptyTitle}>{renewals.length === 0 ? 'Nothing renews yet.' : EMPTY[view]}</p>
            {renewals.length === 0 && (
              <p className={table.emptyHint}>
                A fee that renews, added on a project’s Fees tab, puts each of its periods here.
              </p>
            )}
          </div>
        ) : (
          <div className={table.scroll}>
            <table className={`${table.table} ${services.fits}`}>
              <thead>
                <tr>
                  <th className={table.th} scope="col">Item</th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">Period</th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">Client</th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">Due</th>
                  <th className={`${table.th} ${table.numericHead}`} scope="col">Amount</th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">State</th>
                  <th className={`${table.th} ${table.actionsHead}`} scope="col">
                    <span className={table.muted}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((renewal) => {
                  const line = renewal.lineItem;
                  const service = line.managedService;
                  const distance = days(renewal.dueAt);
                  return (
                    <tr key={renewal.id} className={table.tr}>
                      <td className={`${table.td} ${table.primary}`}>
                        {line.label}
                        <span className={table.sub}>
                          {service ? (
                            <>
                              {seesServices && service.isActive ? (
                                <Link href={`/services/${service.id}`} className={table.link}>
                                  {service.identifier ?? service.label}
                                </Link>
                              ) : (
                                (service.identifier ?? service.label)
                              )}
                              {', '}
                            </>
                          ) : null}
                          {KIND_LABEL[line.billingKind] ?? line.billingKind}
                          {', '}
                          <Link href={`/projects/${line.project.slug}?tab=fees`} className={table.link}>
                            {line.project.reference}
                          </Link>
                        </span>
                        {/* On a phone the due date, the period and the client go under the item. */}
                        <span className={`${table.sub} ${table.phoneOnly}`}>
                          Due {formatShortDate(renewal.dueAt)}, for{' '}
                          {periodLabel(renewal.periodStart, renewal.periodEnd)}
                        </span>
                        <span className={`${table.sub} ${table.phoneOnly}`}>
                          {line.project.client.name}
                        </span>
                      </td>
                      <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                        {periodLabel(renewal.periodStart, renewal.periodEnd)}
                      </td>
                      <td className={`${table.td} ${table.name} ${table.deskOnly}`}>
                        <Link href={`/clients/${line.project.client.slug}`} className={table.link}>
                          {line.project.client.name}
                        </Link>
                      </td>
                      <td
                        className={`${table.td} ${table.nowrap} ${table.deskOnly}`}
                        title={
                          renewal.status === 'pending'
                            ? distance < 0
                              ? `${Math.abs(distance)} days ago`
                              : `In ${distance} days`
                            : undefined
                        }
                      >
                        {formatShortDate(renewal.dueAt)}
                      </td>
                      <td className={`${table.td} ${table.numeric}`}>
                        {line.amountMinor === 0 ? (
                          <span className={table.muted}>No price</span>
                        ) : (
                          formatMoney(line.amountMinor * line.quantity, line.currency)
                        )}
                      </td>
                      <td className={`${table.td} ${table.deskOnly}`}>
                        <span className={`${forms.badge} ${STATUS_BADGE[shown(renewal)]}`}>
                          {RENEWAL_STATUS_LABEL[shown(renewal)]}
                        </span>
                      </td>
                      <td className={`${table.td} ${table.actions}`}>
                        {renewal.invoice ? (
                          <span className={table.actionGroup}>
                            <Link href={`/invoices/${renewal.invoice.number}`} className={table.action}>
                              {renewal.invoice.number}
                            </Link>
                          </span>
                        ) : (
                          <RenewalActions
                            renewalId={renewal.id}
                            label={`${line.label}, ${periodLabel(renewal.periodStart, renewal.periodEnd)}`}
                            status={renewal.status}
                            invoiceHref={`/projects/${line.project.slug}?tab=fees`}
                            billable={days(renewal.dueAt) <= INVOICE_AHEAD_DAYS}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > 0 && (
          <div className={table.footer}>
            {rows.length} {rows.length === 1 ? 'period' : 'periods'}, {total}
          </div>
        )}
      </div>
    </main>
  );
}
