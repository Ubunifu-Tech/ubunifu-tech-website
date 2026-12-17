import Link from 'next/link';
import { db } from '@/lib/db';
import type { Prisma } from '@/generated/prisma/client';
import { requirePermission } from '@/lib/console/auth';
import { INVOICE_STATUS_LABEL, invoiceStanding } from '@/lib/console/billing-labels';
import { formatMoney, formatShortDate, isPastDay, numbers, todayInput } from '@/lib/console/money';
import { countedPayment, liveInvoice } from '@/lib/console/live';
import { Figures } from '@/components/console/Figures';
import { ListFooter, ListToolbar, searchText } from '@/components/console/ListToolbar';
import styles from '../Admin.module.css';
import { MoneyTabs } from '../MoneyTabs';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';
import { addTo, monthOpens, shiftMonth } from '@/lib/console/finance';
import { pageNumber, pageWindow } from '@/lib/console/paging';

export const metadata = { title: 'Invoices' };

const STATUS_BADGE: Record<string, string> = {
  draft: '',
  sent: forms.badgeLive,
  part_paid: forms.badgeWarn,
  paid: forms.badgeGood,
  overdue: forms.badgeBad,
  void: '',
};

const FILTERS = [
  // First, and where the list opens: every invoice still to be dealt with. A
  // new invoice is a draft, so a list that opened on what is owed hid it.
  { key: 'open', label: 'Open' },
  { key: 'owing', label: 'Owed to us' },
  { key: 'draft', label: 'Drafts' },
  { key: 'paid', label: 'Settled' },
  { key: 'all', label: 'Everything' },
] as const;

function filterToWhere(key: string): Prisma.InvoiceWhereInput {
  switch (key) {
    case 'draft':
      return { status: 'draft' };
    case 'paid':
      return { status: 'paid' };
    case 'all':
      return {};
    case 'owing':
      return { status: { in: ['sent', 'part_paid', 'overdue'] } };
    default:
      return { status: { in: ['draft', 'sent', 'part_paid', 'overdue'] } };
  }
}

/**
 * Amounts in several currencies, side by side. Never added together. A net
 * negative stays, so a month that refunded more than it took reads below zero.
 */
function amounts(byCurrency: Map<string, number>): string {
  const parts = [...byCurrency].filter(([, amount]) => amount !== 0);
  return parts.length === 0
    ? formatMoney(0, 'USD')
    : parts.map(([currency, amount]) => formatMoney(amount, currency)).join(' + ');
}

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ show?: string; q?: string; page?: string }>;
}) {
  const staff = await requirePermission('invoices');
  const { show, q, page } = await searchParams;
  const active = FILTERS.some((f) => f.key === show) ? show! : 'open';
  const query = searchText(q);
  const today = new Date();
  // Months begin at 00:00 in Tanzania, not on the server's clock.
  const thisMonthKey = todayInput().slice(0, 7);
  const monthStart = monthOpens(thisMonthKey);
  const lastMonthStart = monthOpens(shiftMonth(thisMonthKey, -1));

  const matching: Prisma.InvoiceWhereInput = query
    ? {
        OR: [
          { number: { contains: query, mode: 'insensitive' } },
          { client: { name: { contains: query, mode: 'insensitive' } } },
          { client: { legalName: { contains: query, mode: 'insensitive' } } },
          { project: { name: { contains: query, mode: 'insensitive' } } },
        ],
      }
    : {};

  const [viewCounts, open, drafts, payments, refunds] = await Promise.all([
    Promise.all(
      FILTERS.map((filter) =>
        db.invoice.count({ where: { AND: [liveInvoice, filterToWhere(filter.key), matching] } }),
      ),
    ),
    // The figures describe the whole ledger, whichever view is open below.
    db.invoice.findMany({
      where: { AND: [liveInvoice, filterToWhere('owing')] },
      select: { currency: true, totalMinor: true, paidMinor: true, dueAt: true },
    }).then(numbers),
    db.invoice.count({ where: { ...liveInvoice, status: 'draft' } }),
    db.payment.findMany({
      where: { ...countedPayment, receivedAt: { gte: lastMonthStart } },
      select: { amountMinor: true, currency: true, receivedAt: true },
    }).then(numbers),
    db.refund.findMany({
      where: { refundedAt: { gte: lastMonthStart }, cancelledAt: null, payment: countedPayment },
      select: { amountMinor: true, currency: true, refundedAt: true },
    }).then(numbers),
  ]);

  /**
   * Totalled per currency, never summed across them. There is no exchange rate
   * anywhere in this system, so one combined figure would be a number that does
   * not mean anything.
   */
  const owed = new Map<string, number>();
  const overdue = new Map<string, number>();
  let overdueCount = 0;
  for (const invoice of open) {
    const left = Math.max(0, invoice.totalMinor - invoice.paidMinor);
    addTo(owed, invoice.currency, left);
    if (left > 0 && isPastDay(invoice.dueAt, today)) {
      addTo(overdue, invoice.currency, left);
      overdueCount += 1;
    }
  }
  const thisMonth = new Map<string, number>();
  const lastMonth = new Map<string, number>();
  for (const payment of payments) {
    addTo(
      payment.receivedAt >= monthStart ? thisMonth : lastMonth,
      payment.currency,
      payment.amountMinor,
    );
  }
  // Received means kept: money sent back comes off the month it went back in,
  // so the figure matches what is in the bank.
  const refundedThisMonth = new Map<string, number>();
  for (const refund of refunds) {
    const current = refund.refundedAt >= monthStart;
    addTo(current ? thisMonth : lastMonth, refund.currency, -refund.amountMinor);
    if (current) addTo(refundedThisMonth, refund.currency, refund.amountMinor);
  }

  const total = viewCounts[FILTERS.findIndex((f) => f.key === active)] ?? 0;
  const shown = pageWindow(pageNumber(page), total);
  const invoices = numbers(await db.invoice.findMany({
    where: { AND: [liveInvoice, filterToWhere(active), matching] },
    orderBy: [{ dueAt: 'asc' }, { createdAt: 'desc' }, { id: 'asc' }],
    skip: shown.skip,
    take: shown.take,
    select: {
      id: true,
      number: true,
      status: true,
      currency: true,
      totalMinor: true,
      paidMinor: true,
      refundedMinor: true,
      issuedAt: true,
      dueAt: true,
      client: { select: { name: true, slug: true } },
      project: { select: { name: true, slug: true } },
    },
  }));

  return (
    <main className={styles.page}>
      <MoneyTabs staff={staff} current="invoices" />
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <h1 className={styles.heading}>Invoices</h1>
        </div>
        <div className={styles.headActions}>
          <Link href="/invoices/new" className={forms.button}>
            Raise an invoice
          </Link>
        </div>
      </div>

      <Figures
        items={[
          {
            label: 'Owed to us',
            value: amounts(owed),
            note: `${open.length} ${open.length === 1 ? 'invoice' : 'invoices'} open`,
            href: '/invoices',
          },
          {
            label: 'Overdue',
            value: overdueCount,
            note: overdueCount === 0 ? 'Nothing past its due date' : `${amounts(overdue)} past due`,
            tone: overdueCount > 0 ? 'bad' : undefined,
          },
          {
            label: 'Received this month',
            value: amounts(thisMonth),
            note: `${
              refundedThisMonth.size > 0 ? `After ${amounts(refundedThisMonth)} refunded. ` : ''
            }Last month ${amounts(lastMonth)}`,
          },
          {
            label: 'Drafts',
            value: drafts,
            note: drafts === 0 ? 'Nothing waiting to go out' : 'Not sent yet',
            href: '/invoices?show=draft',
          },
        ]}
      />

      <div className={table.frame}>
        <ListToolbar
          path="/invoices"
          views={FILTERS.map((filter, index) => ({ ...filter, count: viewCounts[index] ?? 0 }))}
          current={active}
          defaultView="open"
          query={query}
          searchLabel="Search invoices"
        />

        <div className={table.scroll}>
          <table className={table.table}>
            <thead>
              <tr>
                <th className={table.th} scope="col">
                  Number
                </th>
                <th className={`${table.th} ${table.deskOnly}`} scope="col">
                  Issued
                </th>
                <th className={table.th} scope="col">
                  Client
                </th>
                <th className={`${table.th} ${table.deskOnly}`} scope="col">
                  Project
                </th>
                <th className={table.th} scope="col">
                  State
                </th>
                <th className={table.th} scope="col">
                  Due
                </th>
                <th className={`${table.th} ${table.numericHead}`} scope="col">
                  Total
                </th>
                <th className={`${table.th} ${table.numericHead}`} scope="col">
                  Outstanding
                </th>
                <th className={`${table.th} ${table.actionsHead}`} scope="col">
                  <span className={table.muted}>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {invoices.length === 0 ? (
                <tr>
                  <td className={table.emptyCell} colSpan={9}>
                    <p className={table.emptyTitle}>
                      {query
                        ? `No invoices match “${query}” here.`
                        : active === 'open' || active === 'owing'
                          ? 'Nothing outstanding.'
                          : 'No invoices here.'}
                    </p>
                    <p className={table.emptyHint}>
                      {query
                        ? 'Try another view, or search for something else.'
                        : 'Raise one with Raise an invoice, above.'}
                    </p>
                  </td>
                </tr>
              ) : (
                invoices.map((invoice) => {
                  const owed = Math.max(0, invoice.totalMinor - invoice.paidMinor);
                  const late =
                    owed > 0 && invoice.status !== 'draft' && isPastDay(invoice.dueAt, today);

                  return (
                    <tr key={invoice.id} className={table.tr}>
                      <td className={`${table.td} ${table.primary} ${table.nowrap}`}>
                        <Link href={`/invoices/${invoice.number}`} className={table.link}>
                          {invoice.number}
                        </Link>
                      </td>
                      <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                        {invoice.issuedAt ? (
                          formatShortDate(invoice.issuedAt)
                        ) : (
                          <span className={table.muted}>Not sent</span>
                        )}
                      </td>
                      <td className={`${table.td} ${table.name}`}>
                        <Link href={`/clients/${invoice.client.slug}`} className={table.link}>
                          {invoice.client.name}
                        </Link>
                      </td>
                      <td className={`${table.td} ${table.name} ${table.deskOnly}`}>
                        {invoice.project ? (
                          <Link href={`/projects/${invoice.project.slug}`} className={table.link}>
                            {invoice.project.name}
                          </Link>
                        ) : (
                          <span className={table.muted}>No project</span>
                        )}
                      </td>
                      <td className={table.td}>
                        <span
                          className={`${forms.badge} ${STATUS_BADGE[invoiceStanding(invoice, today)]}`}
                        >
                          {invoice.status === 'paid' &&
                          invoice.paidMinor > 0 &&
                          invoice.refundedMinor >= invoice.paidMinor
                            ? 'Refunded'
                            : INVOICE_STATUS_LABEL[invoiceStanding(invoice, today)]}
                        </span>
                      </td>
                      <td
                        className={`${table.td} ${table.nowrap} ${late ? table.late : ''}`}
                        title={late ? 'Past due' : undefined}
                      >
                        {formatShortDate(invoice.dueAt)}
                      </td>
                      <td className={`${table.td} ${table.numeric}`}>
                        {formatMoney(invoice.totalMinor, invoice.currency)}
                      </td>
                      <td className={`${table.td} ${table.numeric}`}>
                        {owed === 0 ? (
                          <span className={table.muted}>Paid</span>
                        ) : (
                          formatMoney(owed, invoice.currency)
                        )}
                      </td>
                      <td className={`${table.td} ${table.actions}`}>
                        {owed > 0 && invoice.status !== 'void' && (
                          <Link href={`/payments/new?invoice=${invoice.number}`} className={table.action}>
                            Record a payment
                          </Link>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <ListFooter
          shown={invoices.length}
          total={total}
          noun={['invoice', 'invoices']}
          query={query}
          paging={{ page: shown.page, path: '/invoices', params: { show, q: query } }}
        />
      </div>
    </main>
  );
}
