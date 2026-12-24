import { Suspense } from 'react';
import { requireStaffRole } from '@/lib/console/auth';
import { remindersOn, suspensionNotice } from '@/lib/console/services/hosting-server';
import { SUSPEND_BOUNDS } from '@/lib/console/hosting-rules';
import { ownVercelProjectId, vercelConnection } from '@/lib/console/integrations/vercel';
import { godaddyConnection } from '@/lib/console/integrations/godaddy';
import { resellercotzConnection } from '@/lib/console/integrations/resellercotz';
import { registrarStatusLabel, type RegistrarId } from '@/lib/console/integrations/registrars';
import { registrarAccount } from '@/lib/console/services/registrar';
import { formatShortDate } from '@/lib/console/money';
import Link from 'next/link';
import { SettingsTabs } from '../SettingsTabs';
import { storefrontUrl } from '@/lib/console/services/storefront';
import { NoticeForm, StorefrontForm } from './HostingForms';
import styles from '../../Admin.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';
import hosting from './Hosting.module.css';

export const metadata = { title: 'Hosting settings' };

/**
 * Settings, Hosting: where clients' hosting and email come from, and what
 * the console is connected to. First the storefront they buy and manage
 * them in, by its address. Then the notice a client is given before a
 * website is stopped for an unpaid invoice, our accounts at the two domain
 * registrars (GoDaddy, and the one for .tz names), and whether Vercel is
 * connected, for the websites we run there. There is no hosting server of our own. Owners only.
 */
export default async function HostingSettingsPage() {
  const staff = await requireStaffRole('owner');
  const [notice, reminders, shop] = await Promise.all([suspensionNotice(), remindersOn(), storefrontUrl()]);
  const vercel = vercelConnection();
  const ownProject = ownVercelProjectId();
  const vercelState =
    vercel.kind === 'none'
      ? 'Not connected'
      : vercel.kind === 'fake_refused'
        ? 'Stand-in, refused in production'
        : vercel.kind === 'fake'
          ? `Stand-in${vercel.faults.length ? `, told to fail (${vercel.faults.join(', ')})` : ''}`
          : 'Connected';

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <h1 className={styles.heading}>Settings</h1>
        </div>
      </div>

      <SettingsTabs current="hosting" staff={staff} />

      <div className={styles.stack}>
        <section className={forms.card}>
          <div className={forms.cardHeader}>
            <h2 className={forms.cardTitle}>Storefront</h2>
          </div>
          <div className={styles.hosting}>
            <StorefrontForm url={shop ?? ''} />
          </div>
        </section>

        <section className={forms.card}>
          <div className={forms.cardHeader}>
            <h2 className={forms.cardTitle}>Unpaid invoices</h2>
          </div>
          <div className={styles.hosting}>
            <NoticeForm days={notice.days} notices={notice.notices} reminders={reminders} bounds={SUSPEND_BOUNDS} />
          </div>
        </section>

        <Suspense fallback={<RegistrarFrame title={REGISTRAR_TITLE.godaddy} message="Asking the registrar…" />}>
          <Registrar which="godaddy" />
        </Suspense>

        <Suspense fallback={<RegistrarFrame title={REGISTRAR_TITLE.tz} message="Asking the registrar…" />}>
          <Registrar which="tz" />
        </Suspense>

        <div className={table.frame}>
          <div className={table.toolbar}>
            <div className={table.toolbarText}>
              <h2 className={table.title}>Vercel</h2>
            </div>
          </div>
          <div className={table.scroll}>
            <table className={`${table.table} ${table.compact} ${hosting.fits}`}>
              <thead>
                <tr>
                  <th className={table.th} scope="col">For</th>
                  <th className={table.th} scope="col">Now</th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">Set by</th>
                </tr>
              </thead>
              <tbody>
                <tr className={table.tr}>
                  <td className={`${table.td} ${table.primary}`}>Connection</td>
                  <td className={table.td}>{vercelState}</td>
                  <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>VERCEL_ACCESS_TOKEN</td>
                </tr>
                <tr className={table.tr}>
                  <td className={`${table.td} ${table.primary}`}>Team</td>
                  <td className={table.td}>{vercel.kind === 'vercel' && vercel.team ? vercel.team : 'The token’s own account'}</td>
                  <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                    {vercel.kind === 'vercel' && vercel.team ? 'VERCEL_TEAM_ID' : 'VERCEL_TEAM_ID, empty'}
                  </td>
                </tr>
                <tr className={table.tr}>
                  <td className={`${table.td} ${table.primary}`}>This console’s own project</td>
                  <td className={table.td}>
                    {ownProject ?? 'Not known here'}
                  </td>
                  <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>VERCEL_PROJECT_ID</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </main>
  );
}

const REGISTRAR_TITLE: Record<RegistrarId, string> = { godaddy: 'Domain registrar', tz: 'Domain registrar, .tz' };

const REGISTRAR_FAULT_WORDS: Record<string, string> = {
  unreachable: 'not answering',
  refused: 'turning the token away',
  no_scope: 'refusing every change',
  not_allowed: 'refusing this server’s address',
  busy: 'saying it is too busy',
  slow: 'answering slowly',
};

function RegistrarFrame({
  title,
  state,
  count,
  message,
  children,
}: {
  title: string;
  state?: string;
  count?: string;
  message?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={table.frame}>
      <div className={table.toolbar}>
        <div className={table.toolbarText}>
          <h2 className={table.title}>{title}</h2>
          {state && <span className={table.count}>{state}</span>}
          {count && <span className={table.count}>{count}</span>}
        </div>
      </div>
      {message && (
        <div className={styles.frameForm}>
          <p className={styles.note}>{message}</p>
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * Our account at one registrar, read as the page loads: every domain in it,
 * and the service that records each. Nothing is changed by looking.
 */
async function Registrar({ which }: { which: RegistrarId }) {
  const staff = await requireStaffRole('owner');
  const title = REGISTRAR_TITLE[which];
  const connection = which === 'godaddy' ? godaddyConnection() : resellercotzConnection();
  const setBy = which === 'godaddy' ? 'GODADDY_ACCESS_TOKEN' : 'RESELLERCOTZ_API_KEY';
  if (connection.kind === 'none') {
    return (
      <RegistrarFrame
        title={title}
        state="Not connected"
        message={
          which === 'godaddy'
            ? 'Set GODADDY_ACCESS_TOKEN in Vercel, with the scopes domains.domain:read and domains.dns:update.'
            : 'Set RESELLERCOTZ_API_KEY in Vercel.'
        }
      />
    );
  }
  if (connection.kind === 'fake_refused') {
    return <RegistrarFrame title={title} state="Not connected" message={`${setBy} is set to the stand-in, which is never used in production.`} />;
  }
  const state =
    connection.kind === 'fake'
      ? `Stand-in${
          connection.faults.length > 0 ? `, which is ${connection.faults.map((fault) => REGISTRAR_FAULT_WORDS[fault]).join(' and ')}` : ''
        }`
      : connection.kind === 'godaddy' && connection.test
        ? 'Test environment'
        : 'Connected';
  const account = await registrarAccount(staff, which);
  if (!account.ok) return <RegistrarFrame title={title} state={state} message={account.message} />;
  if (account.domains.length === 0) {
    return <RegistrarFrame title={title} state={state} message="The account holds no domains yet." />;
  }
  return (
    <RegistrarFrame title={title} state={state} count={`${account.domains.length} ${account.domains.length === 1 ? 'domain' : 'domains'}`}>
      <div className={table.scroll}>
        <table className={`${table.table} ${table.compact} ${hosting.fits}`}>
          <thead>
            <tr>
              <th className={table.th} scope="col">Domain</th>
              <th className={`${table.th} ${table.deskOnly}`} scope="col">Status</th>
              <th className={table.th} scope="col">Expires</th>
              <th className={`${table.th} ${table.deskOnly}`} scope="col">Renews by itself</th>
              <th className={table.th} scope="col">Service</th>
            </tr>
          </thead>
          <tbody>
            {account.domains.map((domain) => (
              <tr key={domain.domain} className={table.tr}>
                <td className={`${table.td} ${table.primary}`}>
                  {domain.domain}
                  <span className={`${table.sub} ${table.phoneOnly}`}>
                    {registrarStatusLabel(domain.status)}
                    {domain.autoRenew ? ', renews by itself' : ''}
                  </span>
                </td>
                <td className={`${table.td} ${table.deskOnly}`}>{registrarStatusLabel(domain.status)}</td>
                <td className={`${table.td} ${table.nowrap}`}>{domain.expiresAt ? formatShortDate(domain.expiresAt) : 'Not given'}</td>
                <td className={`${table.td} ${table.deskOnly}`}>{domain.autoRenew ? 'Yes' : 'No'}</td>
                <td className={table.td}>
                  {domain.serviceId ? (
                    <Link href={`/services/${domain.serviceId}`} className={styles.inlineLink}>
                      {domain.client}
                    </Link>
                  ) : (
                    <span className={table.muted}>None yet</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </RegistrarFrame>
  );
}
