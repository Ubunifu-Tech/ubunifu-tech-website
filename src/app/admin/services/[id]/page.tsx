import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can, requireStaff } from '@/lib/console/auth';
import { activityFor } from '@/lib/console/activity';
import { BILLING } from '@/lib/console/fee-labels';
import { controlPanelSignIn, mailNames, protectedDomains, PROVIDER_PROBLEM } from '@/lib/console/integrations';
import type { ProviderProblem } from '@/lib/console/integrations/types';
import type { ServiceState } from '@/lib/console/service-rules';
import { formatMoney, formatShortDate, formatTime, toDateInputValue } from '@/lib/console/money';
import { formatMegabytes, isProtectedDomain, isStorefront, NOT_ON_SERVER, PROTECTED_DOMAIN, SERVICE_KIND_LABEL, storageWords } from '@/lib/console/service-rules';
import { PLATFORM_LABEL, runsOn, serviceDetail } from '@/lib/console/services/managed-services';
import { CPANEL_INACTIVE, removalFacts } from '@/lib/console/services/accounts';
import { stopFacts } from '@/lib/console/services/service-stop';
import { storefrontUrl } from '@/lib/console/services/storefront';
import { registrarView } from '@/lib/console/services/registrar';
import { REGISTRAR_STATUS_LABEL } from '@/lib/console/integrations/godaddy';
import { dnsFullName, formatTtl, type EditableDnsType } from '@/lib/console/dns-rules';
import { ResumeServiceButton } from '@/components/services/ResumeServiceButton';
import { ActivityFeed } from '@/components/console/ActivityFeed';
import { Callout } from '@/components/console/Callout';
import { ForgetParams } from '@/components/console/ForgetParams';
import { MailboxTable } from '@/components/services/MailboxTable';
import { ServiceStatus } from '@/components/services/ServiceStatus';
import { AddMailbox, MailboxMenu, type MailboxActions } from '@/components/services/MailboxControls';
import {
  addMailboxAction,
  changeSizeAction,
  loadMailboxChoices,
  removeMailboxAction,
  resetPasswordAction,
  signInAction,
} from '../actions';
import { RetryButton, ServiceMenu, WhileSettingUp, type SuspendOffer } from './ServiceMenu';
import { StorefrontDetails } from './StorefrontDetails';
import { AddDnsRecord, DnsRecordMenu, CopyRegistrarFacts } from './DnsRecords';
import styles from '../../Admin.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';
import services from '@/styles/services.module.css';

// Not the service's name: the title is drawn even for someone the page then turns away.
export const metadata = { title: 'Service' };

/** When "as of" was: the time today, or the day and time before that. */
function asOf(at: Date | null): string {
  if (!at) return 'never';
  return at.toDateString() === new Date().toDateString() ? formatTime(at) : `${formatShortDate(at)}, ${formatTime(at)}`;
}

/** A part of a website, in the words its row in Parts uses. */
const PART_STATE: Record<string, Pick<ServiceState, 'word' | 'tone'>> = {
  provisioning: { word: 'Being set up', tone: 'live' },
  active: { word: 'Running', tone: 'good' },
  stopped: { word: 'Stopped', tone: 'bad' },
  failed: { word: 'Could not be set up', tone: 'bad' },
  removed: { word: 'Removed', tone: 'neutral' },
};
const PART_ROLE: Record<string, string> = { site: 'The site', server: 'Server', database: 'Database' };

/** Why Open cPanel came back here, said in a sentence. */
function cpanelProblem(code: string): string | null {
  if (code === 'protected') return PROTECTED_DOMAIN;
  if (code === 'inactive') return CPANEL_INACTIVE;
  return code in PROVIDER_PROBLEM ? PROVIDER_PROBLEM[code as ProviderProblem] : null;
}

/**
 * One service: what it is, who pays for it, how it stands on the server now,
 * its mailboxes, and everything done to it. An account in use is read from
 * the server as the page opens; when the server does not answer, the page
 * shows what was read last and the actions that need the server wait. One
 * bought in the storefront has nothing of ours behind it: the page keeps what
 * was bought and when it renews, and opens the storefront in a new tab.
 */
export default async function ServicePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cpanel?: string }>;
}) {
  const staff = await requireStaff();
  if (!can(staff, 'services')) notFound();
  const { id } = await params;
  const { cpanel } = await searchParams;
  const now = new Date();
  const detail = await serviceDetail(staff, id, now);
  if (!detail) notFound();
  const { row, live, state } = detail;
  const account = row.hostingAccount;
  const owner = staff.role === 'owner';
  const isApp = row.kind === 'website' || row.kind === 'app';
  const inShop = isStorefront(row);
  const [shop, registrar, activity, removal, suspension] = await Promise.all([
    inShop ? storefrontUrl() : null,
    registrarView(staff, row),
    activityFor(staff, [row.id], 60),
    owner && row.isActive ? removalFacts(staff, row.id) : null,
    (account && row.isActive && (account.status === 'active' || account.status === 'suspended')) || (isApp && row.isActive)
      ? stopFacts(row.id, now)
      : null,
  ]);
  const parts = row.hostedApps;
  const seesFees = can(staff, 'fees') || can(staff, 'invoices');
  const fee = row.lineItem;
  const name = account?.domain ?? row.identifier ?? row.label;
  const answered = live?.ok === true;
  const notOnServer =
    !!account && (account.status === 'active' || account.status === 'suspended') && !!account.lastError?.startsWith(NOT_ON_SERVER);
  const usable = account?.status === 'active' && answered;
  const waiting =
    account?.status === 'active' && live && !live.ok
      ? 'The hosting server is not answering the console just now, so this waits until it does.'
      : account?.status === 'suspended'
        ? 'The account is suspended.'
        : account && account.status !== 'active'
          ? 'The account is not active yet.'
          : null;
  const cpanelSaid = cpanel ? cpanelProblem(cpanel) : null;
  const signIn = controlPanelSignIn();
  const webmail = mailNames().webmailUrl;

  const facts: { label: string; value: React.ReactNode }[] = [
    {
      label: 'Client',
      value: (
        <Link href={`/clients/${row.client.slug}`} className={styles.inlineLink}>
          {row.client.name}
        </Link>
      ),
    },
    { label: 'Kind', value: SERVICE_KIND_LABEL[row.kind] ?? row.kind },
  ];
  if (isApp) {
    facts.push(
      {
        label: 'Project',
        value:
          row.project && !row.project.deletedAt ? (
            <Link href={`/projects/${row.project.slug}`} className={styles.inlineLink}>
              {row.project.name}
            </Link>
          ) : (
            'None'
          ),
      },
      { label: 'Runs on', value: runsOn(row) ?? 'Nothing linked' },
    );
  }
  if (account) {
    facts.push(
      { label: 'Domain', value: account.domain },
      { label: 'cPanel username', value: account.username },
      { label: 'Plan', value: account.plan ?? 'Not known' },
      {
        label: 'Storage',
        value: `${storageWords(account.diskUsedMb, account.diskLimitMb) ?? 'Not read yet'}${
          account.syncedAt ? `, as of ${asOf(account.syncedAt)}` : ''
        }`,
      },
    );
  } else if (inShop) {
    facts.push(
      { label: 'Domain', value: row.identifier ?? row.label },
      { label: 'Bought in', value: 'The storefront' },
      { label: 'Plan', value: row.notes ?? 'Not noted' },
      { label: 'Renews automatically', value: row.autoRenew ? 'Yes, at the storefront' : 'No' },
    );
  } else if (row.kind === 'domain') {
    facts.push(
      { label: 'Registrar', value: row.provider ?? 'Not noted' },
      { label: 'Registered to', value: row.registrant ?? 'Not noted' },
      { label: 'Expires', value: row.renewsAt ? formatShortDate(row.renewsAt) : 'Not noted' },
      { label: 'Renews automatically', value: row.autoRenew ? 'Yes, at the registrar' : 'No, we renew it' },
    );
  }
  facts.push({ label: 'Renews', value: row.renews ? formatShortDate(row.renews) : 'Not set' });
  if (seesFees) {
    facts.push({
      label: 'Fee',
      value:
        row.isBilled && fee ? (
          <>
            {`${formatMoney(fee.amountMinor * fee.quantity, fee.currency)}${BILLING[fee.billingKind].per}, `}
            <Link href={`/projects/${fee.project.slug}?tab=fees`} className={styles.inlineLink}>
              {fee.label}
            </Link>
          </>
        ) : (
          <span className={services.warnText}>Not billed</span>
        ),
    });
  }
  if (account) {
    facts.push({ label: 'Looked after by', value: row.selfService ? `${row.client.name} and Ubunifu` : 'Ubunifu' });
  } else if (inShop) {
    facts.push({ label: 'Looked after by', value: `${row.client.name}, in the storefront` });
  }

  const mailboxCount = answered ? live.mailboxes.length : (account?.mailboxCount ?? null);

  // Suspend, for an owner while the account is active: the rule's answer,
  // and, when it allows it, what suspending does in plain words.
  const standing = suspension?.standing;
  const suspend: SuspendOffer | null =
    owner && account?.status === 'active' && standing && !isProtectedDomain(account.domain, protectedDomains())
      ? live && !live.ok
        ? { allowed: false, why: waiting ?? 'The server did not answer.' }
        : standing.allowed
        ? {
            allowed: true,
            why: `${standing.invoice.number} has been overdue since ${formatShortDate(standing.invoice.dueAt)}, and the client was given notice on ${formatShortDate(standing.notice.givenAt)}.`,
            consequences: [
              `The website and ${
                mailboxCount === null ? 'every mailbox' : mailboxCount === 1 ? 'the 1 mailbox' : `all ${mailboxCount} mailboxes`
              } on ${account.domain} stop together. Nobody can read or send mail on it until it is resumed.`,
              'Nothing is deleted. Resume brings the site and every mailbox back as they were.',
              `The client’s main contact is emailed that it is suspended, with ${standing.invoice.number} to pay.`,
              'It is recorded in Activity under your name.',
            ],
          }
        : { allowed: false, why: standing.reason }
      : null;
  // Stop, for an owner while a website runs: the rule's answer, and what stopping does.
  const stopOffer: SuspendOffer | null =
    owner && isApp && row.isActive && suspension && !suspension.stopped && parts.length > 0
      ? suspension.standing.allowed
        ? {
            allowed: true,
            why: `${suspension.standing.invoice.number} has been overdue since ${formatShortDate(suspension.standing.invoice.dueAt)}, and the client was given notice on ${formatShortDate(suspension.standing.notice.givenAt)}.`,
            consequences: [
              `${row.label} stops on ${runsOn(row) ?? 'its platform'}: visitors see that it is unavailable until it is resumed.`,
              'Nothing is deleted. Resume brings it back as it was.',
              `The client’s main contact is emailed that it is stopped, with ${suspension.standing.invoice.number} to pay.`,
              'It is recorded in Activity under your name.',
            ],
          }
        : { allowed: false, why: suspension.standing.reason }
      : null;
  const websiteStopped = isApp && suspension?.stopped ? suspension : null;
  const limit = answered ? live.account.mailboxLimit : (account?.mailboxLimit ?? null);
  const counted =
    mailboxCount === null
      ? null
      : limit === null
        ? `${mailboxCount} ${mailboxCount === 1 ? 'mailbox' : 'mailboxes'}`
        : `${mailboxCount} of ${limit} mailboxes`;
  const full = limit !== null && mailboxCount !== null && mailboxCount >= limit;
  // The console's own actions; the portal gives the same controls its own.
  const mailboxActions: MailboxActions = {
    loadChoices: loadMailboxChoices,
    add: addMailboxAction,
    reset: resetPasswordAction,
    size: changeSizeAction,
    signIn: signInAction,
    remove: removeMailboxAction,
  };

  return (
    <main className={styles.page}>
      {account?.status === 'provisioning' && <WhileSettingUp />}
      <div className={styles.projectTop}>
        <Link href="/services" className={styles.backLink}>
          ← Services
        </Link>
        <div className={styles.projectTitleRow}>
          <div className={styles.headText}>
            <h1 className={styles.heading}>{row.label}</h1>
            <p className={styles.projectMeta}>
              <ServiceStatus state={state} />
              <Link href={`/clients/${row.client.slug}`} className={styles.inlineLink}>
                {row.client.name}
              </Link>
              <span>{SERVICE_KIND_LABEL[row.kind] ?? row.kind}</span>
              {account?.plan && <span>{account.plan}</span>}
            </p>
          </div>
          {row.isActive && (
            <div className={styles.headActions}>
              {inShop && shop && (
                <a href={shop} target="_blank" rel="noreferrer noopener" className={forms.button}>
                  Open the storefront
                </a>
              )}
              {account && (
                usable && live.sessions ? (
                  <form action={`/services/${row.id}/cpanel`} method="post" target="_blank">
                    <button type="submit" className={forms.button}>
                      Open cPanel
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className={forms.button}
                    disabled
                    title={
                      waiting ??
                      'The API token may not open cPanel sessions. An owner can see what it may do under Settings, Hosting.'
                    }
                  >
                    Open cPanel
                  </button>
                )
              )}
              <ServiceMenu
                serviceId={row.id}
                name={name}
                plan={account ? (account.plan ?? '') : null}
                canChangePlan={usable ? null : (waiting ?? 'The server did not answer.')}
                selfService={row.selfService}
                canSelfService={Boolean(account)}
                suspend={isApp ? stopOffer : suspend}
                stopWord={isApp ? 'Stop' : 'Suspend'}
                resumable={owner && Boolean(websiteStopped)}
                unlink={
                  isApp
                    ? {
                        platform: runsOn(row) ?? 'the platform',
                        blocked: websiteStopped
                          ? 'It is stopped. Resume it before unlinking it.'
                          : row.isBilled && fee
                            ? `${fee.label} still bills this service. Pause or cancel that fee on its project’s Fees tab first.`
                            : null,
                      }
                    : null
                }
                removal={
                  removal
                    ? {
                        blocked: removal.blocked,
                        consequences: account
                          ? [
                              `The account ${account.username} is removed from the server, with the website’s files and databases.`,
                              mailboxCount
                                ? `${mailboxCount} ${mailboxCount === 1 ? 'mailbox goes' : 'mailboxes go'} with it, and every message in them.`
                                : 'Any mailboxes on it go with it.',
                              'This cannot be undone. Its history stays on record here.',
                            ]
                          : inShop
                            ? [
                                `${name} is no longer recorded here. Nothing changes at the storefront: cancel it there too if it should end.`,
                                'Its history stays on record here.',
                              ]
                            : [`${name} is no longer tracked here. Nothing changes at the registrar.`, 'Its history stays on record here.'],
                      }
                    : null
                }
              />
            </div>
          )}
        </div>
      </div>

      {cpanelSaid && (
        <>
          <ForgetParams names={['cpanel']} />
          <Callout kind="bad" title="cPanel did not open.">
            {cpanelSaid}
            {signIn && account ? ` To sign in by hand, go to ${signIn} with the username ${account.username}.` : ''}
          </Callout>
        </>
      )}

      {!row.isActive && (
        <Callout kind="info" title={isApp ? 'This website was unlinked.' : 'This service was removed.'}>
          It is kept here for its history.
        </Callout>
      )}

      {websiteStopped && (
        <Callout
          kind="bad"
          title={websiteStopped.stoppedAt ? `Stopped since ${formatShortDate(websiteStopped.stoppedAt)}.` : 'Stopped.'}
          action={owner ? <ResumeServiceButton serviceId={row.id} label="Resume the website" /> : undefined}
        >
          {websiteStopped.stoppedReason ? `${websiteStopped.stoppedReason}. ` : ''}
          Visitors see that it is unavailable. Nothing is deleted.
          {websiteStopped.paidSince
            ? ` A payment on ${websiteStopped.paidSince.invoiceNumber} was recorded on ${formatShortDate(websiteStopped.paidSince.receivedAt)}, after it was stopped.`
            : ' No payment has been recorded since.'}
          {!owner && ' Only an owner can resume it.'}
        </Callout>
      )}

      {account?.status === 'provisioning' && (
        <Callout kind="info" title="Being set up.">
          The server is creating the account. This page changes to Active, or says what went wrong, when it answers.
          {account.updatedAt && now.getTime() - account.updatedAt.getTime() > 60_000 && account.lastError
            ? ` ${account.lastError}`
            : ''}
        </Callout>
      )}

      {/* Marked by the daily read. Nothing was changed because of it. */}
      {notOnServer && (
        <Callout kind="bad" title="Not on the hosting server.">
          {account.lastError} Nothing here was changed because of it. Check the account on the server: if it was
          moved or renamed, remove this service and link the account as it is now.
        </Callout>
      )}

      {account?.status === 'failed' && row.isActive && (
        <Callout kind="bad" title="Could not be set up." action={<RetryButton serviceId={row.id} />}>
          {account.lastError ?? 'The server did not create the account.'} Retry asks the server again.
        </Callout>
      )}

      {account?.status === 'suspended' && (
        <Callout
          kind="bad"
          title={account.suspendedAt ? `Suspended since ${formatShortDate(account.suspendedAt)}.` : 'Suspended.'}
          action={
            owner && row.isActive ? (
              <ResumeServiceButton
                serviceId={row.id}
                label="Resume the account"
                waiting={live && !live.ok ? 'The hosting server is not answering the console just now, so this waits until it does.' : null}
              />
            ) : undefined
          }
        >
          The website and its mail are stopped. Nothing on the account is deleted.
          {suspension?.paidSince
            ? ` A payment on ${suspension.paidSince.invoiceNumber} was recorded on ${formatShortDate(suspension.paidSince.receivedAt)}, after the suspension.`
            : suspension?.stoppedAt
              ? ' No payment has been recorded since.'
              : ''}
          {!owner && ' Only an owner can resume it.'}
        </Callout>
      )}

      {/* The mark above already says why a read finds nothing; this would say it twice. */}
      {live && !live.ok && !(notOnServer && live.problem === 'not_found') && (
        <Callout kind="warn" title={`Not checked since ${asOf(account?.syncedAt ?? null)}.`}>
          {live.message} What is shown here is what was read then.
        </Callout>
      )}

      <div className={styles.stack}>
        {isApp && (
          <div className={table.frame}>
            <div className={table.toolbar}>
              <div className={table.toolbarText}>
                <h2 className={table.title}>Parts</h2>
                <span className={table.count}>
                  {parts.length} {parts.length === 1 ? 'part' : 'parts'}
                </span>
              </div>
            </div>
            {parts.length === 0 ? (
              <div className={styles.frameForm}>
                <p className={styles.note}>Nothing on a platform is linked to it now.</p>
              </div>
            ) : (
              <div className={table.scroll}>
                <table className={table.table}>
                  <thead>
                    <tr>
                      <th className={table.th} scope="col">Part</th>
                      <th className={`${table.th} ${table.deskOnly}`} scope="col">Runs on</th>
                      <th className={table.th} scope="col">State</th>
                      <th className={`${table.th} ${table.deskOnly}`} scope="col">Address</th>
                      <th className={`${table.th} ${table.deskOnly}`} scope="col">Last update</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parts.map((part) => (
                      <tr key={part.id} className={table.tr}>
                        <td className={`${table.td} ${table.primary}`}>
                          {part.name}
                          <span className={table.sub}>
                            {PART_ROLE[part.role] ?? part.role}, {part.externalId}
                          </span>
                          <span className={`${table.sub} ${table.phoneOnly}`}>{PLATFORM_LABEL[part.platform] ?? part.platform}</span>
                        </td>
                        <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>{PLATFORM_LABEL[part.platform] ?? part.platform}</td>
                        <td className={table.td}>
                          <ServiceStatus state={PART_STATE[part.status] ?? { word: part.status, tone: 'neutral' }} />
                        </td>
                        <td className={`${table.td} ${table.deskOnly}`}>
                          {part.address ?? <span className={table.muted}>Not read yet</span>}
                        </td>
                        <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                          {part.lastDeployAt ? formatShortDate(part.lastDeployAt) : <span className={table.muted}>Not read yet</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        <div className={table.frame}>
          <div className={table.toolbar}>
            <div className={table.toolbarText}>
              <h2 className={table.title}>Details</h2>
            </div>
          </div>
          <dl className={services.facts}>
            {facts.map((fact) => (
              <div key={fact.label} className={services.fact}>
                <dt className={services.factLabel}>{fact.label}</dt>
                <dd className={services.factValue}>{fact.value}</dd>
              </div>
            ))}
          </dl>
          {inShop && (
            <div className={styles.frameForm}>
              <p className={styles.note}>
                {row.client.name} bought this in the storefront and manages it there, with a sign-in of their own:
                the control panel, the mailboxes and the renewal. Nothing here reaches it, so what is on this page is
                what we typed.
                {shop ? '' : ' The storefront’s address is not set yet. An owner enters it under Settings, Hosting.'}
              </p>
            </div>
          )}
          {account && (
            <div className={styles.frameForm}>
              <p className={styles.note}>
                This is a cPanel account on our hosting server: its mailboxes, and any PHP or WordPress site on it.
                Suspending it stops all of them. A site we run on Vercel is not part of it: it is a website service of
                its own, stopped from its own page.
              </p>
            </div>
          )}
        </div>

        {account && account.status !== 'removed' && (
          <div className={table.frame}>
            <div className={table.toolbar}>
              <div className={table.toolbarText}>
                <h2 className={table.title}>Mailboxes</h2>
                {counted && <span className={table.count}>{counted}</span>}
              </div>
              {row.isActive && (
                <div className={table.toolbarActions}>
                  {webmail && answered && (
                    <a href={webmail} target="_blank" rel="noreferrer noopener" className={`${forms.button} ${forms.quiet}`}>
                      Open webmail
                    </a>
                  )}
                  <AddMailbox
                    serviceId={row.id}
                    actions={mailboxActions}
                    disabled={
                      !usable
                        ? (waiting ?? 'The server did not answer.')
                        : full
                          ? `The plan allows ${limit} mailboxes. Change the plan to add another.`
                          : null
                    }
                  />
                </div>
              )}
            </div>
            {answered ? (
              live.mailboxes.length === 0 ? (
                <div className={styles.frameForm}>
                  <p className={table.emptyTitle}>No mailboxes yet.</p>
                  <p className={table.emptyHint}>Add the first with Add a mailbox. Its password is shown once, to you.</p>
                </div>
              ) : (
                <MailboxTable
                  mailboxes={live.mailboxes}
                  menuFor={
                    usable && row.isActive
                      ? (box) => (
                          <MailboxMenu
                            serviceId={row.id}
                            address={box.address}
                            signInStopped={box.signInStopped}
                            quotaMb={box.quotaBytes === null ? null : Math.round(box.quotaBytes / 1024 / 1024)}
                            actions={mailboxActions}
                          />
                        )
                      : undefined
                  }
                />
              )
            ) : (
              <div className={styles.frameForm}>
                <p className={styles.note}>
                  {account.status === 'provisioning'
                    ? 'Mailboxes can be added once the account is set up.'
                    : account.status === 'failed'
                      ? 'There are no mailboxes: the account was not created.'
                      : `The mailboxes could not be read just now.${
                          mailboxCount !== null ? ` When last read there ${mailboxCount === 1 ? 'was 1' : `were ${mailboxCount}`}.` : ''
                        }`}
                </p>
              </div>
            )}
            {answered && full && (
              <div className={styles.frameForm}>
                <p className={styles.note}>
                  The plan allows {limit} mailboxes, and all of them are used.
                  {live.account.diskLimitMb ? ` The account can hold ${formatMegabytes(live.account.diskLimitMb)} in all.` : ''}
                </p>
              </div>
            )}
          </div>
        )}

        {registrar.kind === 'protected' && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>At the registrar</h2>
            </div>
            <p className={styles.note}>This domain is ours. Its records are changed at the registrar itself, never from here.</p>
          </section>
        )}

        {registrar.kind === 'elsewhere' && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>At the registrar</h2>
            </div>
            <p className={styles.note}>
              {registrar.domain} is not in our account at the registrar, so its records cannot be seen or changed from here. It may be
              registered somewhere else, or in the client’s own account.
            </p>
          </section>
        )}

        {registrar.kind === 'problem' && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>At the registrar</h2>
            </div>
            <p className={forms.error} role="status">
              {registrar.message}
            </p>
          </section>
        )}

        {registrar.kind === 'held' && (
          <>
            <section className={forms.card}>
              <div className={forms.cardHeader}>
                <h2 className={forms.cardTitle}>At the registrar</h2>
                <span className={forms.cardMeta}>Read just now</span>
              </div>
              <dl className={services.facts}>
                <div className={services.fact}>
                  <dt>Status</dt>
                  <dd>{REGISTRAR_STATUS_LABEL[registrar.domain.status] ?? registrar.domain.status}</dd>
                </div>
                <div className={services.fact}>
                  <dt>Expires</dt>
                  <dd>{registrar.domain.expiresAt ? formatShortDate(registrar.domain.expiresAt) : 'Not given'}</dd>
                </div>
                <div className={services.fact}>
                  <dt>Renews by itself</dt>
                  <dd>{registrar.domain.autoRenew ? 'Yes, charged to our card there' : 'No'}</dd>
                </div>
                <div className={services.fact}>
                  <dt>Owner’s details hidden</dt>
                  <dd>{registrar.domain.privacy ? 'Yes' : 'No'}</dd>
                </div>
                <div className={services.fact}>
                  <dt>Name servers</dt>
                  <dd>{registrar.domain.nameServers.length > 0 ? registrar.domain.nameServers.join(', ') : 'None given'}</dd>
                </div>
              </dl>
              {(registrar.differs.expires || registrar.differs.autoRenew) && (
                <div className={forms.form}>
                  <p className={styles.note}>
                    Our own record of this service says something different
                    {registrar.differs.expires
                      ? `: it ${row.renewsAt ? `expires ${formatShortDate(row.renewsAt)}` : 'has no expiry date'}`
                      : ': whether it renews by itself'}
                    . Renewals reads our record.
                  </p>
                  <CopyRegistrarFacts serviceId={row.id} />
                </div>
              )}
            </section>

            <div className={table.frame}>
              <div className={table.toolbar}>
                <div className={table.toolbarText}>
                  <h2 className={table.title}>DNS records</h2>
                  {registrar.records && (
                    <span className={table.count}>
                      {registrar.records.length} {registrar.records.length === 1 ? 'record' : 'records'}
                    </span>
                  )}
                </div>
              </div>
              {!registrar.ownDns && (
                <div className={styles.frameForm}>
                  <p className={styles.note}>
                    This domain’s name servers are somewhere else, so the records below are not the ones in use. Change its records where
                    the name servers are.
                  </p>
                </div>
              )}
              {registrar.records === null ? (
                <div className={styles.frameForm}>
                  <p className={forms.error} role="status">
                    {registrar.recordsProblem}
                  </p>
                </div>
              ) : (
                <div className={table.scroll}>
                  <table className={`${table.table} ${table.compact} ${services.fits}`}>
                    <thead>
                      <tr>
                        <th className={table.th} scope="col">Name</th>
                        <th className={`${table.th} ${table.deskOnly}`} scope="col">Kind</th>
                        <th className={`${table.th} ${table.deskOnly}`} scope="col">Value</th>
                        <th className={`${table.th} ${table.deskOnly}`} scope="col">Remembered for</th>
                        <th className={`${table.th} ${table.actionsHead}`} scope="col">
                          <span className={table.muted}>Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {registrar.records.map((record, index) => {
                        const value = `${record.data}${record.type === 'MX' && record.priority !== null ? `, priority ${record.priority}` : ''}`;
                        return (
                          <tr key={record.id ?? `${record.type}-${record.name}-${index}`} className={table.tr}>
                            <td className={`${table.td} ${table.primary}`}>
                              {dnsFullName(record.name, registrar.domain.domain)}
                              <span className={`${table.sub} ${table.phoneOnly} ${services.breakAnywhere}`}>
                                {record.type}, {value}
                              </span>
                            </td>
                            <td className={`${table.td} ${table.deskOnly}`}>{record.type}</td>
                            <td className={`${table.td} ${table.deskOnly} ${services.breakAnywhere}`}>{value}</td>
                            <td className={`${table.td} ${table.deskOnly}`}>{record.ttl ? formatTtl(record.ttl) : ''}</td>
                            <td className={`${table.td} ${table.actions}`}>
                              {record.editable && record.id ? (
                                <DnsRecordMenu
                                  serviceId={row.id}
                                  zone={registrar.domain.domain}
                                  record={{
                                    id: record.id,
                                    name: record.name,
                                    type: record.type as EditableDnsType,
                                    data: record.data,
                                    ttl: record.ttl,
                                    priority: record.priority,
                                  }}
                                />
                              ) : (
                                <span className={table.muted}>At the registrar</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {registrar.records !== null && (
                <div className={styles.frameForm}>
                  <h3 className={forms.sectionTitle}>Add a record</h3>
                  <AddDnsRecord serviceId={row.id} zone={registrar.domain.domain} />
                </div>
              )}
            </div>
          </>
        )}

        {inShop && row.isActive && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>Kept by hand</h2>
            </div>
            <StorefrontDetails
              serviceId={row.id}
              product={row.notes ?? ''}
              renews={toDateInputValue(row.renewsAt)}
              autoRenew={row.autoRenew}
              feeSetsDate={row.isBilled}
            />
          </section>
        )}

        <section className={forms.card}>
          <div className={forms.cardHeader}>
            <h2 className={forms.cardTitle}>Activity</h2>
          </div>
          {activity.length === 0 ? (
            <p className={styles.note}>Nothing has been done to it yet.</p>
          ) : (
            <ActivityFeed items={activity} now={now} first={10} />
          )}
        </section>
      </div>
    </main>
  );
}
