import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireClient } from '@/lib/console/auth';
import { readSession } from '@/lib/console/session';
import { clientMailSettings } from '@/lib/console/services/client-mailboxes';
import { Callout } from '@/components/console/Callout';
import { CopyValue } from '@/components/services/MailboxControls';
import styles from '../../../Portal.module.css';
import table from '@/styles/table.module.css';
import services from '@/styles/services.module.css';

export const metadata = { title: 'Set up a phone or computer' };

/** "993, with SSL/TLS" — the port someone types, and how it is protected. */
function portWords(port: number | null, insecure: number | null): { port: string; security: string } | null {
  if (port) return { port: String(port), security: 'SSL/TLS' };
  if (insecure) return { port: String(insecure), security: 'STARTTLS' };
  return null;
}

/**
 * What a mail app asks for, read from the server, with Copy beside each value.
 * Anyone at the client may read it: it holds no password, and the username is
 * the person's own email address.
 */
export default async function SetUpMail({ params }: { params: Promise<{ id: string }> }) {
  const contact = await requireClient();
  const session = await readSession('portal');
  if (!session) notFound();
  const { id } = await params;
  const read = await clientMailSettings({ contact, sessionId: session.sessionId }, id);
  if (!read.ok && read.code === 'not_found') notFound();

  const name = read.name ?? 'Your email';
  const settings = read.ok ? read.settings : null;
  const incoming = settings ? portWords(settings.incoming.port, settings.incoming.insecurePort) : null;
  const outgoing = settings ? portWords(settings.outgoing.port, settings.outgoing.insecurePort) : null;

  const rows: { label: string; value: string | null }[] = settings
    ? [
        { label: 'Username', value: 'Your full email address' },
        { label: 'Password', value: 'The mailbox password' },
        { label: 'Incoming server', value: settings.incoming.host },
        { label: 'Incoming type', value: settings.incoming.protocol.toUpperCase() },
        { label: 'Incoming port', value: incoming?.port ?? null },
        { label: 'Incoming security', value: incoming?.security ?? null },
        { label: 'Outgoing server (SMTP)', value: settings.outgoing.host },
        { label: 'Outgoing port', value: outgoing?.port ?? null },
        { label: 'Outgoing security', value: outgoing?.security ?? null },
        { label: 'Outgoing sign-in', value: 'Yes, with the same username and password' },
      ]
    : [];
  const copyable = new Set(['Incoming server', 'Incoming port', 'Outgoing server (SMTP)', 'Outgoing port']);
  const webmail = read.ok ? read.webmailUrl : null;

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <Link href={`/services/${id}`} className={styles.backLink}>
          ← {name}
        </Link>
        <h1 className={styles.heading}>Set up a phone or computer</h1>
      </div>

      {!read.ok && (
        <Callout kind="warn" title="The settings could not be read just now.">
          {read.message} Try again in a few minutes.
        </Callout>
      )}

      <div className={styles.stack}>
        {read.ok && !settings && (
          <p className={styles.note}>
            The settings appear here once the account has a mailbox.
          </p>
        )}

        {settings && (
          <div className={table.frame}>
            <div className={table.toolbar}>
              <div className={table.toolbarText}>
                <h2 className={table.title}>Mail app settings</h2>
              </div>
            </div>
            <dl className={services.facts}>
              {rows
                .filter((row) => row.value)
                .map((row) => (
                  <div key={row.label} className={services.fact}>
                    <dt className={services.factLabel}>{row.label}</dt>
                    <dd className={services.factValue}>
                      {copyable.has(row.label) ? <CopyValue value={row.value as string} /> : row.value}
                    </dd>
                  </div>
                ))}
            </dl>
          </div>
        )}

        {webmail && (
          <div className={table.frame}>
            <div className={table.toolbar}>
              <div className={table.toolbarText}>
                <h2 className={table.title}>Webmail</h2>
              </div>
            </div>
            <dl className={services.facts}>
              <div className={services.fact}>
                <dt className={services.factLabel}>Address</dt>
                <dd className={services.factValue}>
                  <CopyValue value={webmail} />
                </dd>
              </div>
            </dl>
          </div>
        )}
      </div>
    </main>
  );
}
