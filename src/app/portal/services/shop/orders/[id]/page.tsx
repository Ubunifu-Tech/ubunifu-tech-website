import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireClient } from '@/lib/console/auth';
import { formatShortDate, formatTime } from '@/lib/console/money';
import { shopStatus } from '@/lib/console/shop-rules';
import { clientShop, clientShopOrderView } from '@/lib/console/services/client-domain-orders';
import { Callout } from '@/components/console/Callout';
import { ServiceStatus } from '@/components/services/ServiceStatus';
import { AgreeAndPay, CheckShopOrder } from '../../ShopForms';
import styles from '../../../../Portal.module.css';
import forms from '@/styles/forms.module.css';
import services from '@/styles/services.module.css';

export const metadata = { title: 'Purchase' };

/**
 * One of the client's own purchases of an email plan, hosting or a
 * certificate. The main contact ticks the box and presses the button that
 * says what it costs, and the card on their own account is charged.
 */
export default async function PortalShopOrder({ params }: { params: Promise<{ id: string }> }) {
  const contact = await requireClient();
  const { id } = await params;
  const [order, shop] = await Promise.all([clientShopOrderView(contact, id), clientShop(contact)]);
  if (!order) notFound();

  const open = order.status === 'open';
  const facts: { label: string; value: React.ReactNode }[] = [];
  if (order.domain) facts.push({ label: 'For', value: order.domain });
  facts.push({ label: 'Price', value: `${order.price} before tax` });
  if (order.renewal) facts.push({ label: 'Then renews at', value: order.renewal });
  if (order.agreedAt) facts.push({ label: 'Agreed', value: `${formatShortDate(order.agreedAt)}, ${formatTime(order.agreedAt)}` });
  if (order.externalId) facts.push({ label: 'Order', value: order.externalId });

  return (
    <main className={`${styles.page} ${styles.medium}`}>
      <div className={styles.pageHead}>
        <Link href="/services/shop" className={styles.backLink}>
          ← Email and hosting
        </Link>
        <div className={styles.titleRow}>
          <h1 className={styles.heading}>{order.title}</h1>
          <div className={styles.headActions}>
            <ServiceStatus state={shopStatus(order.status)} />
          </div>
        </div>
      </div>

      <div className={styles.stack}>
        {order.status === 'submitted' && <Callout kind="info" title="Not finished yet" action={<CheckShopOrder orderId={order.id} />} />}
        {order.status === 'failed' && <Callout kind="bad" title={order.failure ?? 'It was not bought.'} />}

        <section className={forms.card}>
          <dl className={services.facts}>
            {facts.map((fact) => (
              <div key={fact.label} className={services.fact}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
        </section>

        {open && order.mayBuy && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>Confirm</h2>
            </div>
            <AgreeAndPay orderId={order.id} price={order.price} agreements={order.agreements} shop={shop.shopUrl} />
          </section>
        )}

        {open && !order.mayBuy && (
          <section className={forms.card}>
            <p className={styles.note}>Your main contact buys.</p>
          </section>
        )}

        {order.status === 'completed' && order.serviceId && (
          <section className={forms.card}>
            <Link href={`/services/${order.serviceId}`} className={`${forms.button} ${forms.quiet}`}>
              Open the service
            </Link>
          </section>
        )}
      </div>
    </main>
  );
}
