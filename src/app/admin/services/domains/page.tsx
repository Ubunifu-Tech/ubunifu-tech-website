import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/lib/db';
import { can, requireStaff } from '@/lib/console/auth';
import { DEFAULT_YEARS, ORDER_STATUS, readYears, yearsWords } from '@/lib/console/domain-order-rules';
import { formatMoney, formatShortDate } from '@/lib/console/money';
import { findDomains, ordersAgreed, registrarOn } from '@/lib/console/services/domain-orders';
import { clientAccount } from '@/lib/console/services/registrar-accounts';
import { ClientPicker } from '@/components/console/ClientPicker';
import { ServiceStatus } from '@/components/services/ServiceStatus';
import { AccountForms, FindForm, QuoteButton } from './DomainForms';
import styles from '../../Admin.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';

export const metadata = { title: 'Find a domain' };

/**
 * Looking for a new domain for a client: whether a name is free and roughly
 * what it costs, read from the registrar. Nothing on this page buys
 * anything: an owner's "Get a price" holds a price and opens the order,
 * where the purchase is agreed to.
 */
export default async function FindDomainPage({ searchParams }: { searchParams: Promise<{ client?: string; q?: string; years?: string }> }) {
  const staff = await requireStaff();
  if (!can(staff, 'services')) notFound();
  if (!registrarOn()) notFound();
  const { client: slug, q, years: typedYears } = await searchParams;
  const client = slug ? await db.client.findFirst({ where: { slug, deletedAt: null }, select: { id: true, name: true, slug: true } }) : null;
  if (!client) return <ChooseClient />;

  const years = readYears(typedYears) ?? DEFAULT_YEARS;
  const query = (q ?? '').trim().slice(0, 100);
  const [found, orders, held] = await Promise.all([query ? findDomains(staff, query) : null, ordersAgreed(staff), clientAccount(staff, client.id)]);
  const account = held?.account ?? null;
  const owner = staff.role === 'owner';

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <Link href={`/clients/${client.slug}`} className={styles.backLink}>
            ← {client.name}
          </Link>
          <h1 className={styles.heading}>Find a domain</h1>
          {account && (
            <p className={styles.projectMeta}>
              <span>Registrar account {account.shopperId}</span>
              {account.email && <span>{account.email}</span>}
            </p>
          )}
        </div>
      </div>

      <div className={styles.stack}>
        {held && !account && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>Registrar account</h2>
              <span className={forms.cardMeta}>None yet</span>
            </div>
            {owner ? <AccountForms clientId={client.id} suggested={held.suggested} /> : <p className={styles.note}>An owner sets it up.</p>}
          </section>
        )}

        <section className={forms.card}>
          <FindForm client={client.slug} query={query} years={years} />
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
              <div className={styles.frameForm}>
                <p className={table.emptyTitle}>Nothing free like that.</p>
              </div>
            ) : (
              <div className={table.scroll}>
                <table className={`${table.table} ${table.compact}`}>
                  <thead>
                    <tr>
                      <th className={table.th} scope="col">Domain</th>
                      <th className={table.th} scope="col">Status</th>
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
                        <td className={table.td}>
                          <ServiceStatus
                            state={
                              offer.blocked
                                ? { word: offer.blocked, tone: 'neutral' }
                                : offer.available
                                  ? { word: 'Available', tone: 'good' }
                                  : { word: 'Taken', tone: 'neutral' }
                            }
                          />
                        </td>
                        <td className={`${table.td} ${table.numeric}`}>
                          {offer.available && offer.price ? formatMoney(offer.price.minor, offer.price.currency) : <span className={table.muted}>—</span>}
                        </td>
                        <td className={`${table.td} ${table.numeric}`}>
                          {offer.available && offer.renewal ? formatMoney(offer.renewal.minor, offer.renewal.currency) : <span className={table.muted}>—</span>}
                        </td>
                        <td className={`${table.td} ${table.actions}`}>
                          {owner && account && offer.available && !offer.blocked && <QuoteButton clientId={client.id} domain={offer.domain} years={years} />}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className={table.footer}>Before tax and fees{owner ? '' : ' · An owner buys'}</div>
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
                    <th className={table.th} scope="col">Client</th>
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
                      <td className={table.td}>{order.client}</td>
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

/** Who the domain is for, before the search. */
async function ChooseClient() {
  const clients = await db.client.findMany({ where: { deletedAt: null }, orderBy: { name: 'asc' }, select: { name: true, slug: true } });
  return (
    <main className={`${styles.page} ${styles.medium}`}>
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <Link href="/services" className={styles.backLink}>
            ← Services
          </Link>
          <h1 className={styles.heading}>Find a domain</h1>
        </div>
      </div>
      <section className={forms.card}>
        <ClientPicker clients={clients.map((client) => ({ name: client.name, slug: client.slug, meta: '' }))} href="/services/domains?client=:client" autoFocus />
      </section>
    </main>
  );
}
