import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireClient } from '@/lib/console/auth';
import { formatShortDate } from '@/lib/console/money';
import { SHOP_KIND_WORD, shopStatus } from '@/lib/console/shop-rules';
import { clientShop, clientShopOffers, clientShopOrders } from '@/lib/console/services/client-domain-orders';
import { ServiceStatus } from '@/components/services/ServiceStatus';
import { ChooseButton, DomainChoice } from './ShopForms';
import styles from '../../Portal.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';

export const metadata = { title: 'Email and hosting' };

const ORDER = ['email', 'hosting', 'ssl', 'other'];

/**
 * What a client can buy for one of their domains besides the domain
 * itself: email plans, hosting, certificates. Nothing on this page buys
 * anything. "Choose" holds a price and opens the order, where the purchase
 * is agreed to and paid with the card on their own account.
 */
export default async function PortalShop({ searchParams }: { searchParams: Promise<{ domain?: string }> }) {
  const contact = await requireClient();
  const shop = await clientShop(contact);
  if (!shop.on) notFound();
  const [found, orders, { domain: asked }] = await Promise.all([shop.hasAccount ? clientShopOffers(contact) : null, clientShopOrders(contact), searchParams]);
  const domains = found?.domains ?? [];
  const domain = domains.includes(asked ?? '') ? asked! : (domains[0] ?? '');
  const groups = ORDER.map((kind) => ({ kind, offers: (found?.offers ?? []).filter((offer) => offer.kind === kind) })).filter((group) => group.offers.length > 0);

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <Link href="/services" className={styles.backLink}>
          ← Services
        </Link>
        <div className={styles.titleRow}>
          <h1 className={styles.heading}>Email and hosting</h1>
          {domains.length > 1 && (
            <div className={styles.headActions}>
              <DomainChoice domains={domains} chosen={domain} />
            </div>
          )}
        </div>
        {domains.length === 1 && <p className={styles.metaLine}>For {domain}</p>}
      </div>

      <div className={styles.stack}>
        {domains.length === 0 && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>A domain comes first</h2>
            </div>
            <Link href="/services/domains" className={`${forms.button} ${forms.quiet}`}>
              Find a domain
            </Link>
          </section>
        )}

        {domains.length > 0 && !found && (
          <section className={forms.card}>
            <p className={forms.error} role="status">
              We could not load this just now.
            </p>
          </section>
        )}

        {domains.length > 0 &&
          groups.map((group) => (
            <div key={group.kind} className={table.frame}>
              <div className={table.toolbar}>
                <div className={table.toolbarText}>
                  <h2 className={table.title}>{SHOP_KIND_WORD[group.kind]}</h2>
                </div>
              </div>
              <div className={table.scroll}>
                <table className={`${table.table} ${table.compact}`}>
                  <thead>
                    <tr>
                      <th className={table.th} scope="col">Plan</th>
                      <th className={`${table.th} ${table.numericHead}`} scope="col">Price</th>
                      <th className={`${table.th} ${table.numericHead}`} scope="col">Then renews at</th>
                      <th className={`${table.th} ${table.actionsHead}`} scope="col">
                        <span className="srOnly">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.offers.map((offer) => (
                      <tr key={offer.variantId} className={table.tr}>
                        <td className={`${table.td} ${table.primary}`}>
                          {offer.product}
                          <span className={table.sub}>{offer.title}</span>
                        </td>
                        <td className={`${table.td} ${table.numeric}`}>{offer.price}</td>
                        <td className={`${table.td} ${table.numeric}`}>{offer.renewal ?? <span className={table.muted}>—</span>}</td>
                        <td className={`${table.td} ${table.actions}`}>{shop.maySpend && <ChooseButton variantId={offer.variantId} domain={domain} shop={shop.shopUrl} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}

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
                    <th className={table.th} scope="col">Plan</th>
                    <th className={table.th} scope="col">Status</th>
                    <th className={table.th} scope="col">Agreed</th>
                    <th className={`${table.th} ${table.numericHead}`} scope="col">Price</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((order) => (
                    <tr key={order.id} className={table.tr}>
                      <td className={`${table.td} ${table.primary}`}>
                        <Link href={`/services/shop/orders/${order.id}`} className={table.link}>
                          {order.title}
                        </Link>
                        {order.domain && <span className={table.sub}>{order.domain}</span>}
                      </td>
                      <td className={table.td}>
                        <ServiceStatus state={shopStatus(order.status)} />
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
