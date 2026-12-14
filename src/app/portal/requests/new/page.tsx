import Link from 'next/link';
import { db } from '@/lib/db';
import { requireClient } from '@/lib/console/auth';
import { RaiseRequestForm } from '../RequestForms';
import styles from '../../Portal.module.css';
import forms from '@/styles/forms.module.css';

export const metadata = { title: 'New request' };

/**
 * Asking us for something. Other pages send people here with the kind, the
 * subject and the project or service already chosen; each is checked against
 * the client's own when the request is sent, never trusted from the address.
 */
export default async function NewRequest({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; subject?: string; project?: string; service?: string }>;
}) {
  const actor = await requireClient();
  const asked = await searchParams;

  const [projects, services] = await Promise.all([
    db.project.findMany({
      where: { clientId: actor.clientId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true },
    }),
    db.managedService.findMany({
      where: { clientId: actor.clientId, isActive: true },
      orderBy: [{ kind: 'asc' }, { label: 'asc' }],
      select: { id: true, kind: true, label: true, identifier: true, hostingAccount: { select: { domain: true } } },
    }),
  ]);

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <Link href="/requests" className={styles.backLink}>
          ← Requests
        </Link>
        <h1 className={styles.heading}>New request</h1>
        <p className={styles.lead}>We read these every working day and reply on the request.</p>
      </div>

      <section className={forms.card}>
        <RaiseRequestForm
          projects={projects}
          services={services.map((service) => ({
            id: service.id,
            name: serviceName(service),
          }))}
          defaults={{
            kind: asked.kind,
            subject: asked.subject?.slice(0, 160),
            projectId: asked.project,
            serviceId: asked.service,
          }}
        />
      </section>
    </main>
  );
}

const KIND_WORD: Record<string, string> = {
  hosting: 'Hosting and email',
  email: 'Business email',
  domain: 'Domain name',
};

function serviceName(service: {
  kind: string;
  label: string;
  identifier: string | null;
  hostingAccount: { domain: string } | null;
}): string {
  const what = service.hostingAccount?.domain ?? service.identifier;
  const word = KIND_WORD[service.kind] ?? service.label;
  return what && what !== word ? `${word}, ${what}` : word;
}
