import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can, requireStaff } from '@/lib/console/auth';
import { ORDER_STATUS, yearsWords } from '@/lib/console/domain-order-rules';
import { formatShortDate, formatTime } from '@/lib/console/money';
import { orderView } from '@/lib/console/services/domain-orders';
import { Callout } from '@/components/console/Callout';
import { ServiceStatus } from '@/components/services/ServiceStatus';
import { AgreeAndBuy, CheckOrder } from '../../DomainForms';
import styles from '../../../../Admin.module.css';
import forms from '@/styles/forms.module.css';
import services from '@/styles/services.module.css';

export const metadata = { title: 'Domain purchase' };

/**
 * One purchase at the registrar, from the price it held to how it ended.
 * This is the only page where money is spent: an owner types the domain,
 * ticks the box and presses the button that says what it costs.
 */
export default async function DomainOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff();
  if (!can(staff, 'services')) notFound();
  const { id } = await params;
  const order = await orderView(staff, id, new Date());
  if (!order) notFound();

  const renewing = order.kind === 'renew';
  const back = renewing && order.serviceId ? `/services/${order.serviceId}` : `/services/domains?client=${order.client.slug}&q=${encodeURIComponent(order.domain)}`;
  const open = order.status === 'quoted';
  const facts: { label: string; value: React.ReactNode }[] = [
    {
      label: 'Client',
      value: (
        <Link href={`/clients/${order.client.slug}`} className={forms.link}>
          {order.client.name}
        </Link>
      ),
    },
    { label: 'Registrar account', value: order.account ?? 'Ours' },
    { label: renewing ? 'Renewal' : 'Registration', value: yearsWords(order.years) },
    { label: 'Price', value: `${order.price} before tax and fees` },
  ];
  if (order.renewal) facts.push({ label: 'Then each year', value: order.renewal });
  if (order.registrant) facts.push({ label: 'Registered to', value: order.registrant });
  if (order.expiresBefore) facts.push({ label: 'Expires now', value: formatShortDate(order.expiresBefore) });
  if (order.expiresAfter) facts.push({ label: renewing ? 'Expires after' : 'Expires', value: formatShortDate(order.expiresAfter) });
  if (open && order.usable) facts.push({ label: 'Price held until', value: formatTime(order.quoteExpiresAt) });
  if (order.agreedAt) {
    facts.push({ label: 'Agreed', value: `${formatShortDate(order.agreedAt)}, ${formatTime(order.agreedAt)}${order.agreedBy ? ` · ${order.agreedBy}` : ''}` });
  }

  return (
    <main className={`${styles.page} ${styles.medium}`}>
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <Link href={back} className={styles.backLink}>
            ← {renewing ? order.domain : 'Find a domain'}
          </Link>
          <h1 className={styles.heading}>{order.domain}</h1>
        </div>
        <div className={styles.headActions}>
          <ServiceStatus state={open && !order.usable ? { word: 'Price ran out', tone: 'neutral' } : ORDER_STATUS[order.status]} />
        </div>
      </div>

      <div className={styles.stack}>
        {order.status === 'submitted' && (
          <Callout kind="info" title="The registrar has not finished" action={<CheckOrder orderId={order.id} />} />
        )}
        {order.status === 'failed' && <Callout kind="bad" title={order.failure ?? 'The registrar refused it.'} />}

        <section className={forms.card}>
          <div className={forms.cardHeader}>
            <h2 className={forms.cardTitle}>{renewing ? 'Renewal' : 'Registration'}</h2>
          </div>
          <dl className={services.facts}>
            {facts.map((fact) => (
              <div key={fact.label} className={services.fact}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
        </section>

        {open && order.usable && order.mayBuy && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>Confirm</h2>
            </div>
            <AgreeAndBuy orderId={order.id} domain={order.domain} price={order.price} renewing={renewing} agreements={order.agreements} />
          </section>
        )}

        {open && order.usable && !order.mayBuy && (
          <section className={forms.card}>
            <p className={styles.note}>An owner buys.</p>
          </section>
        )}

        {open && !order.usable && (
          <section className={forms.card}>
            <Link href={back} className={`${forms.button} ${forms.quiet}`}>
              Get a new price
            </Link>
          </section>
        )}

        {order.status === 'completed' && order.serviceId && (
          <section className={forms.card}>
            <Link href={`/services/${order.serviceId}`} className={`${forms.button} ${forms.quiet}`}>
              Open the domain
            </Link>
          </section>
        )}
      </div>
    </main>
  );
}
