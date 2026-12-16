import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/lib/db';
import { can, requireStaff } from '@/lib/console/auth';
import { BILLING } from '@/lib/console/fee-labels';
import { formatMoney, formatShortDate } from '@/lib/console/money';
import { feesToLink } from '@/lib/console/services/managed-services';
import { unlinkedProjects } from '@/lib/console/services/apps';
import { vercelConfigured } from '@/lib/console/integrations/vercel';
import { ClientPicker } from '@/components/console/ClientPicker';
import { NewServiceForm } from './NewServiceForm';
import styles from '../../Admin.module.css';
import forms from '@/styles/forms.module.css';

export const metadata = { title: 'Add a service' };

/**
 * Hosting, email, a website on Vercel or a domain for a client. Without
 * ?client= it asks who it is for; with it, it is the form. Hosting and email
 * are recorded as bought in the storefront. The Vercel projects no service
 * points at are read as the page opens.
 */
export default async function NewServicePage({ searchParams }: { searchParams: Promise<{ client?: string }> }) {
  const staff = await requireStaff();
  if (!can(staff, 'services')) notFound();
  const { client: slug } = await searchParams;
  if (!slug) return <ChooseClient />;

  const client = await db.client.findFirst({
    where: { slug, deletedAt: null },
    select: { id: true, name: true, slug: true },
  });
  if (!client) notFound();

  const [fees, sites, projects] = await Promise.all([
    feesToLink(client.id),
    vercelConfigured() ? unlinkedProjects(staff) : null,
    db.project.findMany({ where: { clientId: client.id, deletedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
  ]);

  return (
    <main className={`${styles.page} ${styles.medium}`}>
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <Link href={`/clients/${client.slug}`} className={styles.backLink}>
            ← {client.name}
          </Link>
          <h1 className={styles.heading}>Add a service</h1>
        </div>
      </div>
      <NewServiceForm
        clientId={client.id}
        clientName={client.name}
        fees={fees.map((fee) => ({
          id: fee.id,
          label: `${fee.label}, ${formatMoney(fee.amountMinor * fee.quantity, fee.currency)}${BILLING[fee.billingKind].per}`,
          detail: `${fee.project.name}${fee.nextDueAt ? `, next due ${formatShortDate(fee.nextDueAt)}` : ''}`,
        }))}
        projects={projects}
        sites={
          sites === null
            ? null
            : sites.ok
              ? { ok: true, projects: sites.projects.map((project) => ({ id: project.id, name: project.name, stopped: project.stopped })) }
              : { ok: false, message: sites.message }
        }
      />
    </main>
  );
}

/** Who the service is for, before the form. */
async function ChooseClient() {
  const clients = await db.client.findMany({
    where: { deletedAt: null },
    orderBy: { name: 'asc' },
    select: {
      name: true,
      slug: true,
      _count: { select: { managedServices: { where: { isActive: true } } } },
    },
  });
  return (
    <main className={`${styles.page} ${styles.medium}`}>
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <Link href="/services" className={styles.backLink}>
            ← Services
          </Link>
          <h1 className={styles.heading}>Add a service</h1>
          <p className={styles.lead}>Choose the client.</p>
        </div>
      </div>
      <section className={forms.card}>
        <ClientPicker
          clients={clients.map((client) => ({
            name: client.name,
            slug: client.slug,
            meta:
              client._count.managedServices === 0
                ? 'No services yet'
                : `${client._count.managedServices} ${client._count.managedServices === 1 ? 'service' : 'services'}`,
          }))}
          href="/services/new?client=:client"
          autoFocus
        />
      </section>
    </main>
  );
}
