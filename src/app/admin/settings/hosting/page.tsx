import { Suspense } from 'react';
import { requireStaffRole } from '@/lib/console/auth';
import { Callout } from '@/components/console/Callout';
import { hostingConnection, mailNames, protectedDomains, type HostingConnection } from '@/lib/console/integrations';
import { hostingLimits, remindersOn, serverPlans, suspensionNotice } from '@/lib/console/services/hosting-server';
import { SUSPEND_BOUNDS, suspendNoticeWords } from '@/lib/console/hosting-rules';
import { formatMegabytes, NEEDED_PRIVILEGES } from '@/lib/console/service-rules';
import { ownVercelProjectId, vercelConnection } from '@/lib/console/integrations/vercel';
import { godaddyConnection, REGISTRAR_STATUS_LABEL } from '@/lib/console/integrations/godaddy';
import { registrarAccount } from '@/lib/console/services/registrar';
import { formatShortDate } from '@/lib/console/money';
import Link from 'next/link';
import { SettingsTabs } from '../SettingsTabs';
import { storefrontUrl } from '@/lib/console/services/storefront';
import { ConnectionPanel, LimitsForm, NoticeForm, StorefrontForm } from './HostingForms';
import styles from '../../Admin.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';
import hosting from './Hosting.module.css';

export const metadata = { title: 'Hosting settings' };

const FAULT_WORDS: Record<string, string> = {
  unreachable: 'not answering',
  refused: 'turning the token away',
  slow: 'answering slowly',
  no_sessions: 'refusing to open cPanel',
};

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The few facts about the connection, and whether Test connection can be pressed. */
function describe(connection: HostingConnection) {
  const notSet = (variable: string) => `Not set (${variable})`;
  switch (connection.kind) {
    case 'none':
      return {
        state: 'Not set up',
        unavailable: 'Set the server’s details first.',
        facts: [
          { label: 'Server', value: notSet('WHM_HOST') },
          { label: 'WHM user', value: notSet('WHM_USERNAME') },
          { label: 'API token', value: notSet('WHM_API_TOKEN') },
        ],
      };
    case 'incomplete':
      return {
        state: 'Not set up',
        unavailable: 'Finish the server’s details first.',
        facts: [{ label: 'Server', value: connection.host ?? notSet('WHM_HOST') }],
      };
    case 'fake_refused':
      return { state: 'Refused', unavailable: 'The stand-in is never used in production.', facts: [] };
    case 'fake':
      return {
        state: 'Stand-in',
        unavailable: null,
        facts: [
          { label: 'Server', value: 'The stand-in, on this computer' },
          { label: 'Kept in', value: connection.stateFile },
          {
            label: 'Told to fail',
            value: connection.faults.length
              ? capitalise(connection.faults.map((fault) => FAULT_WORDS[fault]).join(', '))
              : 'No (FAKE_WHM_FAULT is empty)',
          },
        ],
      };
    case 'whm':
      return {
        state: 'Set',
        unavailable: null,
        facts: [
          { label: 'Server', value: `${connection.host}, port ${connection.port}` },
          { label: 'WHM user', value: connection.username },
          { label: 'API token', value: 'Set. It is never shown here.' },
        ],
      };
  }
}

/**
 * Settings, Hosting: where clients' hosting and email come from. First the
 * storefront they buy and manage them in, by its address. Then a hosting
 * server of our own, if there is one: whether the connection is set (never
 * the token), what the token may do, the plans on the server, what our own
 * plan with the host allows, and the names clients are given for their
 * mail. With no server, all of that is switched off and one line says so.
 * Below, whether Vercel is connected, for the websites we run there.
 * Owners only.
 */
export default async function HostingSettingsPage() {
  const staff = await requireStaffRole('owner');
  const connection = hostingConnection();
  const { state, unavailable, facts } = describe(connection);
  const usable = connection.kind === 'whm' || connection.kind === 'fake';
  // No server at all: its screens are switched off, here and on Add a service.
  const server = connection.kind !== 'none';
  const [limits, notice, reminders, shop] = await Promise.all([hostingLimits(), suspensionNotice(), remindersOn(), storefrontUrl()]);
  const mail = mailNames();
  const guarded = protectedDomains();
  const vercel = vercelConnection();
  const ownProject = ownVercelProjectId();
  const vercelState =
    vercel.kind === 'none'
      ? 'Not connected. Websites can be linked by their project id, and are checked once it is.'
      : vercel.kind === 'fake_refused'
        ? 'Refused: the stand-in is never used in production.'
        : vercel.kind === 'fake'
          ? `The stand-in, on this computer${vercel.faults.length ? `, told to fail (${vercel.faults.join(', ')})` : ''}`
          : 'Connected. The token is never shown here.';

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <div className={styles.headText}>
          <h1 className={styles.heading}>Settings</h1>
          <p className={styles.lead}>Where clients&rsquo; hosting and email come from, and what the console may do there.</p>
        </div>
      </div>

      <SettingsTabs current="hosting" staff={staff} />

      <div className={styles.stack}>
        <section className={forms.card}>
          <div className={forms.cardHeader}>
            <h2 className={forms.cardTitle}>The storefront</h2>
          </div>
          <div className={styles.hosting}>
            <p className={styles.note}>
              The shop under our name where clients buy hosting and email, pay, and manage what they bought with a
              sign-in of their own. The portal sends them there in a new tab, and a service bought there is recorded
              with Add a service. Nothing in the console reaches it.
            </p>
            <StorefrontForm url={shop ?? ''} />
          </div>
        </section>

        {!server && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>A hosting server of our own</h2>
            </div>
            <p className={styles.note}>
              Switched off: there is none. Hosting and email are sold through the storefront, so Add a service offers
              no cPanel account and nothing asks a server anything. To use one later, make an API token in WHM
              (Development, Manage API Tokens), set WHM_HOST, WHM_USERNAME and WHM_API_TOKEN in Vercel for Production
              and redeploy. Its settings then appear here.
            </p>
          </section>
        )}
        {connection.kind === 'incomplete' && (
          <Callout kind="warn" title="The server’s details are not all there." items={connection.problems} />
        )}
        {connection.kind === 'fake_refused' && (
          <Callout kind="bad" title="WHM_HOST is set to the stand-in, which is never used in production.">
            Set WHM_HOST to the real server&rsquo;s name, or leave it empty.
          </Callout>
        )}
        {connection.kind === 'fake' && (
          <Callout kind="info" title="This is the stand-in server.">
            WHM_HOST is &ldquo;fake&rdquo;, so nothing here reaches a real server. Its accounts and mailboxes are kept
            in a file on this computer; delete the file to start again.
          </Callout>
        )}

        {server && <ConnectionPanel state={state} facts={facts} unavailable={unavailable} privileges={NEEDED_PRIVILEGES} />}

        {usable && (
          <Suspense fallback={<PlansFrame message="Reading the plans from the server…" />}>
            <Plans />
          </Suspense>
        )}

        {server && (
        <section className={forms.card}>
          <div className={forms.cardHeader}>
            <h2 className={forms.cardTitle}>What our plan with the host allows</h2>
          </div>
          <div className={styles.hosting}>
            <p className={styles.note}>
              The server does not tell a reseller its own limits, so they are written here. The capacity line on Test
              connection is measured against them.
            </p>
            <LimitsForm
              accounts={limits.accountLimit === null ? '' : String(limits.accountLimit)}
              diskGb={limits.diskLimitMb === null ? '' : String(Math.round((limits.diskLimitMb / 1024) * 10) / 10)}
            />
          </div>
        </section>
        )}

        <section className={forms.card}>
          <div className={forms.cardHeader}>
            <h2 className={forms.cardTitle}>{server ? 'Before suspending for an unpaid invoice' : 'Before stopping a website for an unpaid invoice'}</h2>
          </div>
          <div className={styles.hosting}>
            <p className={styles.note}>
              An owner can {server ? 'suspend a client’s account, or stop their website on Vercel' : 'stop a client’s website on Vercel'}, {suspendNoticeWords(notice)},
              while the invoice for it is still overdue.
            </p>
            <NoticeForm days={notice.days} notices={notice.notices} reminders={reminders} bounds={SUSPEND_BOUNDS} />
          </div>
        </section>

        {server && (
        <div className={table.frame}>
          <div className={table.toolbar}>
            <div className={table.toolbarText}>
              <h2 className={table.title}>What clients are told</h2>
            </div>
          </div>
          <div className={table.scroll}>
            <table className={`${table.table} ${table.compact} ${hosting.fits}`}>
              <thead>
                <tr>
                  <th className={table.th} scope="col">For</th>
                  <th className={table.th} scope="col">They are given</th>
                  <th className={`${table.th} ${table.deskOnly}`} scope="col">Set by</th>
                </tr>
              </thead>
              <tbody>
                <tr className={table.tr}>
                  <td className={`${table.td} ${table.primary}`}>Mail server, incoming and outgoing</td>
                  <td className={table.td}>
                    {mail.mailHost ?? 'What the server reports for each mailbox: usually mail.example.co.tz for a client at example.co.tz'}
                  </td>
                  <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>{mail.mailHost ? 'MAIL_HOST' : 'MAIL_HOST, empty'}</td>
                </tr>
                <tr className={table.tr}>
                  <td className={`${table.td} ${table.primary}`}>Webmail</td>
                  <td className={table.td}>{mail.webmailUrl ?? 'Nothing until the server is connected'}</td>
                  <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                    {process.env.WEBMAIL_URL?.trim() ? 'WEBMAIL_URL' : 'WEBMAIL_URL, empty'}
                  </td>
                </tr>
                <tr className={table.tr}>
                  <td className={`${table.td} ${table.primary}`}>Domains no account or mailbox is made on</td>
                  <td className={table.td}>
                    {guarded.join(', ')}
                    <span className={table.sub}>Staff sign in with a link sent there, so these stay out of reach.</span>
                  </td>
                  <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                    {process.env.WHM_PROTECTED_DOMAINS?.trim() ? 'WHM_PROTECTED_DOMAINS' : 'WHM_PROTECTED_DOMAINS, empty'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
        )}
        <Suspense fallback={<RegistrarFrame message="Asking the registrar…" />}>
          <Registrar />
        </Suspense>

        <div className={table.frame}>
          <div className={table.toolbar}>
            <div className={table.toolbarText}>
              <h2 className={table.title}>Vercel, for websites</h2>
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
                  <td className={`${table.td} ${table.primary}`}>Never linked or stopped</td>
                  <td className={table.td}>
                    {ownProject ?? 'Not known here'}
                    <span className={table.sub}>The project this console runs on. Vercel sets it on every deployment.</span>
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

const REGISTRAR_FAULT_WORDS: Record<string, string> = {
  unreachable: 'not answering',
  refused: 'turning the token away',
  no_scope: 'refusing every change',
  busy: 'saying it is too busy',
  slow: 'answering slowly',
};

function RegistrarFrame({ state, count, message, children }: { state?: string; count?: string; message?: string; children?: React.ReactNode }) {
  return (
    <div className={table.frame}>
      <div className={table.toolbar}>
        <div className={table.toolbarText}>
          <h2 className={table.title}>The domain registrar</h2>
          {count && <span className={table.count}>{count}</span>}
        </div>
      </div>
      <div className={styles.frameForm}>
        {state && <p className={styles.note}>{state}</p>}
        {message && <p className={styles.note}>{message}</p>}
      </div>
      {children}
    </div>
  );
}

/**
 * Our account at the registrar, read as the page loads: every domain in it,
 * and the service that records each. Nothing is changed by looking.
 */
async function Registrar() {
  const staff = await requireStaffRole('owner');
  const connection = godaddyConnection();
  if (connection.kind === 'none') {
    return (
      <RegistrarFrame
        state="Not connected."
        message="To see clients’ domains and change their DNS records from the console, make a personal access token at developer.godaddy.com on the account that holds the domains, with the scopes domains.domain:read and domains.dns:update and no others, set it as GODADDY_ACCESS_TOKEN in Vercel for Production, and redeploy."
      />
    );
  }
  if (connection.kind === 'fake_refused') {
    return <RegistrarFrame state="Not connected." message="GODADDY_ACCESS_TOKEN is set to the stand-in, which is never used in production." />;
  }
  const state =
    connection.kind === 'fake'
      ? `Connected to the stand-in, not a real registrar${
          connection.faults.length > 0 ? `, which is ${connection.faults.map((fault) => REGISTRAR_FAULT_WORDS[fault]).join(' and ')}` : ''
        }.`
      : connection.test
        ? 'Connected to the registrar’s test environment, where nothing is real.'
        : 'Connected with GODADDY_ACCESS_TOKEN. The console reads domains and changes DNS records, and nothing else.';
  const account = await registrarAccount(staff);
  if (!account.ok) return <RegistrarFrame state={state} message={account.message} />;
  if (account.domains.length === 0) {
    return <RegistrarFrame state={state} message="The account holds no domains yet." />;
  }
  return (
    <RegistrarFrame state={state} count={`${account.domains.length} ${account.domains.length === 1 ? 'domain' : 'domains'}`}>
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
                    {REGISTRAR_STATUS_LABEL[domain.status] ?? domain.status}
                    {domain.autoRenew ? ', renews by itself' : ''}
                  </span>
                </td>
                <td className={`${table.td} ${table.deskOnly}`}>{REGISTRAR_STATUS_LABEL[domain.status] ?? domain.status}</td>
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

function PlansFrame({ count, message, children }: { count?: string; message?: string; children?: React.ReactNode }) {
  return (
    <div className={table.frame}>
      <div className={table.toolbar}>
        <div className={table.toolbarText}>
          <h2 className={table.title}>Plans on the server</h2>
          {count && <span className={table.count}>{count}</span>}
        </div>
      </div>
      {message ? (
        <div className={styles.frameForm}>
          <p className={styles.note}>{message}</p>
        </div>
      ) : (
        children
      )}
    </div>
  );
}

/** The plans an account can be put on, read from the server as the page loads. */
async function Plans() {
  const result = await serverPlans();
  if (!result.ok) return <PlansFrame message={result.message} />;
  if (result.plans.length === 0) {
    return <PlansFrame message="The server has no plans this token may create accounts on. Make them in WHM, Packages." />;
  }
  return (
    <PlansFrame count={`${result.plans.length} ${result.plans.length === 1 ? 'plan' : 'plans'}`}>
      <div className={table.scroll}>
        <table className={`${table.table} ${table.compact}`}>
          <thead>
            <tr>
              <th className={table.th} scope="col">Plan</th>
              <th className={`${table.th} ${table.numericHead}`} scope="col">Disk</th>
              <th className={`${table.th} ${table.numericHead}`} scope="col">Mailboxes</th>
              <th className={`${table.th} ${table.numericHead}`} scope="col">Largest mailbox</th>
              <th className={`${table.th} ${table.numericHead}`} scope="col">Traffic a month</th>
            </tr>
          </thead>
          <tbody>
            {result.plans.map((plan) => (
              <tr key={plan.name} className={table.tr}>
                <td className={`${table.td} ${table.primary}`}>{plan.name}</td>
                <td className={`${table.td} ${table.numeric}`}>{formatMegabytes(plan.diskMb)}</td>
                <td className={`${table.td} ${table.numeric}`}>{plan.mailboxLimit ?? 'Unlimited'}</td>
                <td className={`${table.td} ${table.numeric}`}>{formatMegabytes(plan.mailboxQuotaMb)}</td>
                <td className={`${table.td} ${table.numeric}`}>{formatMegabytes(plan.bandwidthMb)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </PlansFrame>
  );
}
