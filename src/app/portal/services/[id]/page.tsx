import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireClient } from '@/lib/console/auth';
import { controlPanelSignIn } from '@/lib/console/integrations';
import { formatDate, formatShortDate, formatTime } from '@/lib/console/money';
import { readSession } from '@/lib/console/session';
import { formatMegabytes, planWords, STOREFRONT_CLIENT, storageWords } from '@/lib/console/service-rules';
import { clientServiceDetail, NEEDS_PASSWORD } from '@/lib/console/services/client-services';
import { Callout } from '@/components/console/Callout';
import { ForgetParams } from '@/components/console/ForgetParams';
import { MailboxTable } from '@/components/services/MailboxTable';
import {
  AddMailbox,
  MailboxMenu,
  PasswordAgain,
  type MailboxActions,
} from '@/components/services/MailboxControls';
import { OpenControlPanel } from '@/components/services/OpenControlPanel';
import { ServiceStatus } from '@/components/services/ServiceStatus';
import {
  clientAddMailboxAction,
  clientAskToRemoveAction,
  clientChangeSizeAction,
  clientRemoveMailboxAction,
  clientResetPasswordAction,
  clientSignInAction,
  loadClientMailboxChoices,
} from '../actions';
import styles from '../../Portal.module.css';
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

/** Why Open the control panel came back here, in a sentence. */
const CPANEL_SAID: Record<string, string> = {
  needs_password: NEEDS_PASSWORD,
  wrong_password: 'That was not your portal password, so the control panel did not open.',
  limited: 'The control panel has been opened many times in the last hour. Try again later.',
  server: 'The server did not open the control panel just now.',
  inactive: 'The control panel opens once the account is active.',
  managed: 'Ubunifu looks after this account for you.',
  not_allowed: 'Your main contact can let you manage email here, on the Team page.',
  protected: 'This account is looked after by Ubunifu alone.',
};

/** A new request, with the service named in it. */
function requestHref(serviceId: string, kind: string, subject: string): string {
  return `/requests/new?${new URLSearchParams({ kind, service: serviceId, subject })}`;
}

/**
 * One of the client's services. A hosting or email account is read from the
 * server as the page opens; when it does not answer, what was read last is
 * shown with its time, and what needs the server waits. Whoever may manage it
 * gets each mailbox's menu, Add a mailbox and Open the control panel; anyone
 * else reads the same table and is offered a request. A website or app shows
 * its state, its address and when it was last updated, and never where it
 * runs. One bought in the hosting shop says it is managed there and opens
 * the shop in a new tab; nothing about it is read from anywhere.
 */
export default async function PortalService({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cpanel?: string; add?: string }>;
}) {
  const contact = await requireClient();
  const session = await readSession('portal');
  if (!session) notFound();
  const { id } = await params;
  const { cpanel, add } = await searchParams;
  const now = new Date();
  const detail = await clientServiceDetail({ contact, sessionId: session.sessionId }, id, now);
  if (!detail) notFound();

  const { row, account, live, state, manage } = detail;
  const answered = live?.ok === true;
  const may = manage.may;
  const usable = may && answered;
  const setupHref = `/services/${row.id}/setup`;
  const waiting = !answered && live ? 'The server is not answering just now.' : !may ? manage.why : null;
  const cpanelSaid = cpanel ? CPANEL_SAID[cpanel] : null;
  const signIn = controlPanelSignIn();

  const actions: MailboxActions = {
    loadChoices: loadClientMailboxChoices,
    add: clientAddMailboxAction,
    reset: clientResetPasswordAction,
    size: clientChangeSizeAction,
    signIn: clientSignInAction,
    remove: clientRemoveMailboxAction,
    askToRemove: clientAskToRemoveAction,
  };

  const mailboxCount = answered ? live.mailboxes.length : (account?.mailboxCount ?? null);
  const limit = answered ? live.mailboxLimit : (account?.mailboxLimit ?? null);
  const counted =
    mailboxCount === null
      ? null
      : limit === null
        ? `${mailboxCount} ${mailboxCount === 1 ? 'mailbox' : 'mailboxes'}`
        : `${mailboxCount} of ${limit} mailboxes`;
  const full = limit !== null && mailboxCount !== null && mailboxCount >= limit;
  const used = answered ? live.diskUsedMb : (account?.diskUsedMb ?? null);
  const allowed = answered ? live.diskLimitMb : (account?.diskLimitMb ?? null);
  const readAt = answered ? live.at : (account?.syncedAt ?? null);
  const plan = planWords(account?.plan ?? null);
  const website = detail.website;
  const shop = detail.shop;
  const askHref = requestHref(row.id, row.kind === 'domain' ? 'domain' : website ? 'hosting' : 'email', `About ${row.name}`);

  const facts: { label: string; value: React.ReactNode }[] = [];
  if (account) {
    facts.push(
      { label: 'Domain', value: account.domain },
      ...(plan ? [{ label: 'Plan', value: plan }] : []),
      {
        label: 'Storage',
        value: `${storageWords(used, allowed) ?? 'Not read yet'}${readAt ? `, as of ${asOf(readAt)}` : ''}`,
      },
      { label: 'Renews', value: row.renews ? formatDate(row.renews) : 'Not set' },
      { label: 'Looked after by', value: row.lookedAfter },
    );
  } else if (website) {
    facts.push(
      { label: 'What it is', value: row.kindWord },
      ...(website.address
        ? [
            {
              label: 'Address',
              value: (
                <a href={website.address} target="_blank" rel="noreferrer noopener" className={forms.link}>
                  {website.address.replace(/^https?:\/\//, '')}
                </a>
              ),
            },
          ]
        : []),
      ...(website.lastUpdated ? [{ label: 'Last updated', value: formatDate(website.lastUpdated) }] : []),
      { label: 'Renews', value: row.renews ? formatDate(row.renews) : 'Not set' },
      { label: 'Looked after by', value: 'Ubunifu' },
    );
  } else if (shop) {
    facts.push(
      { label: 'Domain', value: row.name },
      { label: 'What it is', value: row.kindWord },
      { label: 'Renews', value: row.renews ? formatDate(row.renews) : 'Not set' },
      { label: 'Looked after by', value: row.lookedAfter },
    );
  } else if (detail.domain) {
    facts.push(
      { label: 'Domain name', value: row.name },
      { label: 'Registered to', value: detail.domain.registrant ?? 'Not noted' },
      { label: 'Registrar', value: detail.domain.registrar ?? 'Not noted' },
      { label: 'Expires', value: detail.domain.expires ? formatDate(detail.domain.expires) : 'Not noted' },
      { label: 'Renews automatically', value: detail.domain.autoRenew ? 'Yes' : 'No' },
    );
  } else {
    facts.push(
      { label: 'What it is', value: row.kindWord },
      { label: 'Renews', value: row.renews ? formatDate(row.renews) : 'Not set' },
      { label: 'Looked after by', value: row.lookedAfter },
    );
  }

  return (
    <PasswordAgain fresh={detail.passwordFresh}>
      <main className={styles.page}>
        <div className={styles.pageHead}>
          <Link href="/services" className={styles.backLink}>
            ← Services
          </Link>
          <div className={styles.titleRow}>
            <div>
              <h1 className={styles.heading}>{row.name}</h1>
              <p className={styles.metaLine}>
                <ServiceStatus state={state} />
                <span>{row.kindWord}</span>
                {row.renews && (
                  <span>
                    {row.kind === 'domain' ? 'Expires' : 'Renews'} {formatShortDate(row.renews)}
                  </span>
                )}
              </p>
            </div>
            {shop?.url && (
              <div className={styles.headActions}>
                <a href={shop.url} target="_blank" rel="noreferrer noopener" className={forms.button}>
                  Open the hosting shop
                </a>
              </div>
            )}
            {account && (
              <div className={styles.headActions}>
                <Link href={setupHref} className={forms.link}>
                  Set up a phone or computer
                </Link>
                {detail.webmailUrl && (
                  <a href={detail.webmailUrl} target="_blank" rel="noreferrer noopener" className={`${forms.button} ${forms.quiet}`}>
                    Open webmail
                  </a>
                )}
                {may && (answered ? live.sessions : true) && (
                  <OpenControlPanel
                    action={`/services/${row.id}/cpanel`}
                    disabled={!answered ? 'The server is not answering just now.' : null}
                  />
                )}
              </div>
            )}
          </div>
        </div>

        {add && <ForgetParams names={['add']} />}
        {cpanelSaid && (
          <>
            <ForgetParams names={['cpanel']} />
            <Callout kind="bad" title="The control panel did not open.">
              {cpanelSaid}
              {cpanel === 'server' && signIn && detail.username
                ? ` To sign in by hand, go to ${signIn} with the username ${detail.username} and the control panel password we gave you.`
                : ''}
            </Callout>
          </>
        )}

        {shop && (
          <Callout kind="info" title="Managed in the hosting shop.">
            {STOREFRONT_CLIENT}
            {shop.url ? '' : ' Ask us for its address.'}
          </Callout>
        )}

        {account?.status === 'suspended' && (
          <Callout kind="bad" title="Suspended.">
            Mail and the website on {account.domain} are stopped. Nothing on the account is deleted, and it all
            comes back as it was once it is resumed.{' '}
            {detail.invoice ? (
              <>
                It is waiting on{' '}
                <Link href={`/invoices/${detail.invoice.number}`} className={forms.link}>
                  {detail.invoice.number}
                </Link>
                .
              </>
            ) : (
              <Link href={askHref} className={forms.link}>
                Ask us why
              </Link>
            )}
          </Callout>
        )}

        {website?.stopped && (
          <Callout kind="bad">
            {website.stopped}{' '}
            {detail.invoice ? (
              <Link href={`/invoices/${detail.invoice.number}`} className={forms.link}>
                See {detail.invoice.number}
              </Link>
            ) : (
              <Link href={askHref} className={forms.link}>
                Ask us why
              </Link>
            )}
          </Callout>
        )}

        {account?.status === 'provisioning' && (
          <Callout kind="info" title="Being set up.">
            We are creating the account now. Mailboxes can be added once it is ready, usually within a few minutes.
          </Callout>
        )}

        {account?.status === 'failed' && (
          <Callout kind="warn" title="Not set up yet.">
            The account could not be created on the first try. We have been told and are on it; there is nothing
            for you to do.
          </Callout>
        )}

        {live && !live.ok && (
          <Callout kind="warn" title={`Not checked since ${asOf(account?.syncedAt ?? null)}.`}>
            {live.message} What is shown here is what was read then.
          </Callout>
        )}

        <div className={styles.stack}>
          {account && (account.status === 'active' || account.status === 'suspended') && (
            <div className={table.frame}>
              <div className={table.toolbar}>
                <div className={table.toolbarText}>
                  <h2 className={table.title}>Mailboxes</h2>
                  {counted && <span className={table.count}>{counted}</span>}
                </div>
                {may ? (
                  <div className={table.toolbarActions}>
                    <AddMailbox
                      serviceId={row.id}
                      actions={actions}
                      setupHref={setupHref}
                      startOpen={add === '1'}
                      disabled={
                        !usable
                          ? (waiting ?? 'The server is not answering just now.')
                          : full
                            ? `Your plan allows ${limit} mailboxes, and all of them are used.`
                            : null
                      }
                    />
                  </div>
                ) : (
                  <div className={table.toolbarActions}>
                    <Link href={askHref} className={`${forms.button} ${forms.quiet}`}>
                      Ask for a change
                    </Link>
                  </div>
                )}
              </div>
              {!may && (
                <div className={styles.frameNote}>
                  <p>{manage.why}</p>
                </div>
              )}
              {answered ? (
                live.mailboxes.length === 0 ? (
                  <div className={styles.frameBody}>
                    <p className={styles.note}>
                      {may
                        ? 'No mailboxes yet. Add the first with Add a mailbox; its password is shown once, to you.'
                        : 'No mailboxes yet.'}
                    </p>
                  </div>
                ) : (
                  <MailboxTable
                    mailboxes={live.mailboxes}
                    menuFor={
                      usable
                        ? (box) => (
                            <MailboxMenu
                              serviceId={row.id}
                              address={box.address}
                              signInStopped={box.signInStopped}
                              quotaMb={box.quotaBytes === null ? null : Math.round(box.quotaBytes / 1024 / 1024)}
                              actions={actions}
                              setupHref={setupHref}
                            />
                          )
                        : undefined
                    }
                  />
                )
              ) : (
                <div className={styles.frameBody}>
                  <p className={styles.note}>
                    The mailboxes could not be read just now.
                    {mailboxCount !== null
                      ? ` When last read there ${mailboxCount === 1 ? 'was 1' : `were ${mailboxCount}`}.`
                      : ''}
                  </p>
                </div>
              )}
              {answered && full && may && (
                <div className={styles.frameBody}>
                  <p className={styles.note}>
                    Your plan allows {limit} mailboxes, and all of them are used.
                    {allowed ? ` The account holds ${formatMegabytes(allowed)} in all.` : ''} To add more,{' '}
                    <Link href={askHref} className={forms.link}>
                      ask us about a larger plan
                    </Link>
                    .
                  </p>
                </div>
              )}
            </div>
          )}

          <div className={table.frame}>
            <div className={table.toolbar}>
              <div className={table.toolbarText}>
                <h2 className={table.title}>Details</h2>
              </div>
              {(!account || may) && (
                <div className={table.toolbarActions}>
                  <Link href={askHref} className={`${forms.button} ${forms.quiet}`}>
                    Ask for a change
                  </Link>
                </div>
              )}
            </div>
            <dl className={services.facts}>
              {facts.map((fact) => (
                <div key={fact.label} className={services.fact}>
                  <dt className={services.factLabel}>{fact.label}</dt>
                  <dd className={services.factValue}>{fact.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </main>
    </PasswordAgain>
  );
}
