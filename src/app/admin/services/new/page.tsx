import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/lib/db';
import { can, requireStaff } from '@/lib/console/auth';
import { BILLING } from '@/lib/console/fee-labels';
import { formatMoney, formatShortDate } from '@/lib/console/money';
import { formatMegabytes } from '@/lib/console/service-rules';
import { feesToLink } from '@/lib/console/services/managed-services';
import { plansOnServer, unlinkedAccounts, usernamesInUse } from '@/lib/console/services/accounts';
import { unlinkedProjects } from '@/lib/console/services/apps';
import { hostingConnection } from '@/lib/console/integrations';
import { vercelConfigured } from '@/lib/console/integrations/vercel';
import { ClientPicker } from '@/components/console/ClientPicker';
import { NewServiceForm } from './NewServiceForm';
import styles from '../../Admin.module.css';
import forms from '@/styles/forms.module.css';

export const metadata = { title: 'Add a service' };

/**
 * Hosting, email, a website on Vercel or a domain for a client. Without ?client= it asks who it is
 * for; with it, it is the form. Hosting and email are recorded as bought in
 * the storefront. With a hosting server connected they can be a cPanel
 * account on it instead, and then the plans and the accounts no service
 * points at are read as the page opens, beside the Vercel projects no
 * service points at.
 */
export default async function NewServicePage({ searchParams }: { searchParams: Promise<{ client?: string }> }) {
  const staff = await requireStaff();
  if (!can(staff, 'services')) notFound();
  const { client: slug } = await searchParams;
  if (!slug) return <ChooseClient />;

  const client = await db.client.findFirst({
    where: { slug, deletedAt: null },
    select: {
      id: true,
      name: true,
      slug: true,
      contacts: {
        where: { deletedAt: null, isPrimary: true, email: { not: null } },
        select: { email: true },
        take: 1,
      },
    },
  });
  if (!client) notFound();

  // No server, no questions for it: the cPanel choices are not offered at all.
  const server = hostingConnection().kind !== 'none';
  const noServer = { ok: false as const, message: '' };
  const [fees, plans, unlinked, taken, sites, projects] = await Promise.all([
    feesToLink(client.id),
    server ? plansOnServer(staff) : noServer,
    server ? unlinkedAccounts(staff) : noServer,
    server ? usernamesInUse() : [],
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
        server={server}
        clientId={client.id}
        clientName={client.name}
        contactEmail={client.contacts[0]?.email ?? ''}
        taken={taken}
        fees={fees.map((fee) => ({
          id: fee.id,
          label: `${fee.label}, ${formatMoney(fee.amountMinor * fee.quantity, fee.currency)}${BILLING[fee.billingKind].per}`,
          detail: `${fee.project.name}${fee.nextDueAt ? `, next due ${formatShortDate(fee.nextDueAt)}` : ''}`,
        }))}
        plans={
          plans.ok
            ? {
                ok: true,
                plans: plans.plans.map((plan) => ({
                  name: plan.name,
                  detail: `${formatMegabytes(plan.diskMb)}, ${
                    plan.mailboxLimit === null ? 'any number of mailboxes' : `${plan.mailboxLimit} mailboxes`
                  }`,
                })),
              }
            : { ok: false, message: plans.message }
        }
        projects={projects}
        sites={
          sites === null
            ? null
            : sites.ok
              ? { ok: true, projects: sites.projects.map((project) => ({ id: project.id, name: project.name, stopped: project.stopped })) }
              : { ok: false, message: sites.message }
        }
        unlinked={
          unlinked.ok
            ? {
                ok: true,
                accounts: unlinked.accounts.map((account) => ({
                  username: account.username,
                  domain: account.domain,
                  plan: account.plan,
                })),
              }
            : { ok: false, message: unlinked.message }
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
