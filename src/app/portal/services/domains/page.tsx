import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireClient } from '@/lib/console/auth';
import { DEFAULT_YEARS, ORDER_STATUS, readYears, yearsWords } from '@/lib/console/domain-order-rules';
import { formatMoney, formatShortDate } from '@/lib/console/money';
import { clientFind, clientOrders, clientShop } from '@/lib/console/services/client-domain-orders';
import { ServiceStatus } from '@/components/services/ServiceStatus';
import { FindForm, OpenAccount, QuoteButton } from './DomainForms';
import styles from '../../Portal.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';

export const metadata = { title: 'Find a domain' };

/**
 * A client looking for a domain of their own: whether a name is free and
 * roughly what it costs. Nothing on this page buys anything. "Get a price"
 * holds a price and opens the order, where the purchase is agreed to and
 * paid with the card on their own account.
 */
export default async function PortalFindDomain({ searchParams }: { searchParams: Promise<{ q?: string; years?: string }> }) {
  const contact = await requireClient();
  const shop = await clientShop(contact);
  if (!shop.on) notFound();
  const { q, years: typedYears } = await searchParams;
  const years = readYears(typedYears) ?? DEFAULT_YEARS;
  const query = (q ?? '').trim().slice(0, 100);
  const [found, orders] = await Promise.all([query ? clientFind(contact, query) : null, clientOrders(contact)]);
  const mayAsk = shop.maySpend && shop.hasAccount;

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <Link href="/services" className={styles.backLink}>
          ← Services
        </Link>
        <h1 className={styles.heading}>Find a domain</h1>
      </div>

      <div className={styles.stack}>
        {!shop.hasAccount && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>Your account</h2>
              <span className={forms.cardMeta}>{shop.maySpend ? `${contact.name} · ${contact.email}` : 'Not set up'}</span>
            </div>
            {shop.maySpend ? <OpenAccount /> : <p className={styles.note}>Your main contact sets this up.</p>}
          </section>
        )}

        <section className={forms.card}>
          <FindForm query={query} years={years} />
        </section>

        {found && !found.ok && (
          <section className={forms.card}>
            <p className={forms.error} role="status">
              {found.message}
            </p>
          </section>
        )}

        {found?.ok && (
          <div className={table.frame}>
            <div className={table.toolbar}>
              <div className={table.toolbarText}>
                <h2 className={table.title}>Names</h2>
                <span className={table.count}>{yearsWords(years)}</span>
              </div>
            </div>
            {found.offers.length === 0 ? (
              <div className={styles.frameBody}>
                <p className={table.emptyTitle}>Nothing free like that.</p>
              </div>
            ) : (
              <div className={table.scroll}>
                <table className={`${table.table} ${table.compact}`}>
                  <thead>
                    <tr>
                      <th className={table.th} scope="col">Domain</th>
                      <th className={`${table.th} ${table.numericHead}`} scope="col">First year</th>
                      <th className={`${table.th} ${table.numericHead}`} scope="col">Then each year</th>
                      <th className={`${table.th} ${table.actionsHead}`} scope="col">
                        <span className="srOnly">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {found.offers.map((offer) => (
                      <tr key={offer.domain} className={table.tr}>
                        <td className={`${table.td} ${table.primary}`}>{offer.domain}</td>
                        <td className={`${table.td} ${table.numeric}`}>
                          {offer.priceMinor !== null && offer.currency ? formatMoney(offer.priceMinor, offer.currency) : <span className={table.muted}>—</span>}
                        </td>
                        <td className={`${table.td} ${table.numeric}`}>
                          {offer.renewalMinor !== null && offer.currency ? formatMoney(offer.renewalMinor, offer.currency) : <span className={table.muted}>—</span>}
                        </td>
                        <td className={`${table.td} ${table.actions}`}>{mayAsk && <QuoteButton domain={offer.domain} years={years} shop={shop.shopUrl} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className={table.footer}>
              {found.taken && found.exact ? `${found.exact} is taken · ` : ''}Before tax and fees
            </div>
          </div>
        )}

        {orders.length > 0 && (
          <div className={table.frame}>
            <div className={table.toolbar}>
              <div className={table.toolbarText}>
                <h2 className={table.title}>Purchases</h2>
              </div>
            </div>
            <div className={table.scroll}>
              <table className={`${table.table} ${table.compact}`}>
                <thead>
                  <tr>
                    <th className={table.th} scope="col">Domain</th>
                    <th className={table.th} scope="col">Status</th>
                    <th className={table.th} scope="col">Agreed</th>
                    <th className={`${table.th} ${table.numericHead}`} scope="col">Price</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((order) => (
                    <tr key={order.id} className={table.tr}>
                      <td className={`${table.td} ${table.primary}`}>
                        <Link href={`/services/domains/orders/${order.id}`} className={table.link}>
                          {order.domain}
                        </Link>
                        <span className={table.sub}>{order.kind === 'register' ? 'Registration' : 'Renewal'}</span>
                      </td>
                      <td className={table.td}>
                        <ServiceStatus state={ORDER_STATUS[order.status]} />
                      </td>
                      <td className={`${table.td} ${table.nowrap}`}>{order.agreedAt ? formatShortDate(order.agreedAt) : <span className={table.muted}>—</span>}</td>
                      <td className={`${table.td} ${table.numeric}`}>{order.price}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
