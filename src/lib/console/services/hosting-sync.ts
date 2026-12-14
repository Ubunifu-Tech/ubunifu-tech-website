import 'server-only';
import { db } from '@/lib/db';
import { hostingConnection, hostingProvider, problemSentence, protectedDomains } from '@/lib/console/integrations';
import type { Account } from '@/lib/console/integrations/types';
import { alertTeam } from '@/lib/console/alerts';
import { consoleEnv } from '@/lib/console/env';
import { hostingSyncAlertEmail, type SyncAlertSection } from '@/lib/emails';
import { formatMegabytes, isProtectedDomain, NEAR_STORAGE, NOT_ON_SERVER } from '@/lib/console/service-rules';
import { businessDay, formatShortDate, isPastDay, numbers } from '@/lib/console/money';
import { renewsOn } from './managed-services';

/**
 * Keeping what is stored true, once a day, for GET /api/cron/services.
 *
 * Reads every account on the hosting server in one call, then each linked
 * account's mailboxes while there is time, and writes what it read into the
 * figures the lists show. An account linked here that the server no longer
 * has is marked on its row (`lastError`), never deleted, and its status is
 * left as it was: what to do about it is a person's decision. Nothing on the
 * server is changed; only reads are made.
 *
 * Then it tells the team, in one email, what needs someone: storage at 85%
 * or more, a service renewing within 30 days or past its date, an account
 * on the server that no service here points at, and an account the server
 * no longer has. Each thing is told once, and again only if it is still
 * true 30 days later: what was told is recorded in Activity
 * (`service.team_alerted`, with the thing's key), and the next run reads it
 * back. The record is written before the email goes, under a lock, so two
 * runs at once tell the team once. If the email then fails, the record is
 * taken back, so Activity never says the team was told when it was not and
 * the next run tells them.
 *
 * Bounded: at most MAX_ACCOUNTS mailbox reads, FOUR at a time, and none
 * started once BUDGET_MS has gone; the accounts read longest ago go first,
 * so a run that stops early is picked up by the next. With no server
 * connected it does nothing and says so.
 *
 * The assistants cannot import this; a check fails if they try.
 */

/** How long the mailbox reads may take in all. The route allows 60 seconds. */
export const BUDGET_MS = 40_000;
/** The most accounts whose mailboxes are read in one run. */
export const MAX_ACCOUNTS = 200;
const AT_ONCE = 4;
/** A renewal this close, or past, is told about. */
export const RENEWAL_ALERT_DAYS = 30;
/** Something still true is told about again after this long, not before. */
export const ALERT_AGAIN_DAYS = 30;
export const ALERTED = 'service.team_alerted';

const DAY_MS = 86_400_000;

export type SyncReport = {
  /** Whether the server was read at all. */
  ran: boolean;
  /** A server is connected but its list of accounts could not be read. */
  failed: boolean;
  /** One sentence on what happened, for the cron's log and a person. */
  said: string;
  accounts: { linked: number; updated: number; mailboxesRead: number; notReached: number; notOnServer: number };
  unlinked: number;
  alerts: { told: number; heldBack: number; skipped: boolean; email: 'sent' | 'failed' | 'none' };
};

export type Alert = { key: string; section: keyof typeof SECTION_TITLES; text: string; url: string; entityType: string; entityId: string };

const SECTION_TITLES = {
  storage: 'Nearly out of storage',
  renewal: 'Renewing within 30 days',
  unlinked: 'On the server, with no service here',
  missing: 'No longer on the server',
  // From the overdue reminders (overdue-reminders.ts), in their own email.
  stoppable: 'Notice given, still unpaid: can be stopped now',
  unreminded: 'Overdue, with nobody to email',
} as const;

const empty = (said: string, failed = false): SyncReport => ({
  ran: false,
  failed,
  said,
  accounts: { linked: 0, updated: 0, mailboxesRead: 0, notReached: 0, notOnServer: 0 },
  unlinked: 0,
  alerts: { told: 0, heldBack: 0, skipped: false, email: 'none' },
});

/**
 * One run. `clientIds` narrows the accounts and services it reads and marks
 * to those clients; only the check passes it, so its run cannot touch the
 * rest of a database it shares. `tellTeam` is alertTeam unless a check
 * passes its own.
 */
export async function syncHostingServices(
  options: {
    now?: Date;
    budgetMs?: number;
    clientIds?: string[];
    tellTeam?: typeof alertTeam;
  } = {},
): Promise<SyncReport> {
  const now = options.now ?? new Date();
  const started = Date.now();
  const budgetMs = options.budgetMs ?? BUDGET_MS;
  const tellTeam = options.tellTeam ?? alertTeam;
  const scope = options.clientIds ? { clientId: { in: options.clientIds } } : {};

  const connection = hostingConnection();
  if (connection.kind === 'none') return empty('No hosting server is connected, so nothing was read and nothing was changed.');
  if (connection.kind === 'fake_refused') return empty('The stand-in server is refused here, so nothing was read and nothing was changed.');
  if (connection.kind === 'incomplete') return empty('The hosting server is only partly set up, so nothing was read and nothing was changed.');

  const provider = hostingProvider();
  const listed = await provider.listAccounts();
  if (!listed.ok) {
    // Without the list nothing can be said about what exists, so nothing is marked.
    // The shared sentence for "unreachable" speaks to someone who was changing something; this only reads.
    const why =
      listed.problem === 'unreachable'
        ? `The hosting server gave no usable answer.${listed.detail?.trim() ? ` ${listed.detail.trim()}` : ''}`
        : problemSentence(listed);
    return empty(`The list of accounts could not be read. ${why} Nothing was changed; the next run tries again.`, true);
  }
  const guarded = (domain: string) => isProtectedDomain(domain, protectedDomains());
  const onServer = new Map<string, Account>(listed.value.map((account) => [account.username.toLowerCase(), account]));

  // Every account linked here and in use, the ones read longest ago first.
  const linked = numbers(
    await db.hostingAccount.findMany({
      where: { server: 'primary', status: { in: ['active', 'suspended'] }, client: { deletedAt: null }, ...scope },
      orderBy: [{ syncedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      select: {
        id: true,
        username: true,
        domain: true,
        plan: true,
        lastError: true,
        diskUsedMb: true,
        diskLimitMb: true,
        managedServiceId: true,
        client: { select: { name: true } },
      },
    }),
  ).filter((account) => !guarded(account.domain));

  let updated = 0;
  let notOnServer = 0;
  const alerts: Alert[] = [];
  const serviceUrl = (id: string | null) => `${consoleEnv.adminOrigin}${id ? `/services/${id}` : '/services'}`;
  const present: typeof linked = [];

  for (const account of linked) {
    const there = onServer.get(account.username.toLowerCase());
    if (!there) {
      notOnServer += 1;
      // Marked, never deleted, and the status left alone.
      if (!account.lastError?.startsWith(NOT_ON_SERVER)) {
        await db.hostingAccount.update({
          where: { id: account.id },
          data: { lastError: `${NOT_ON_SERVER} Noticed on ${formatShortDate(now)}.` },
        });
      }
      alerts.push({
        key: `missing:${account.id}`,
        section: 'missing',
        text: `${account.domain} (${account.client.name}) is linked to account ${account.username}, which the server no longer has.`,
        url: serviceUrl(account.managedServiceId),
        entityType: 'ManagedService',
        entityId: account.managedServiceId ?? account.id,
      });
      continue;
    }
    present.push(account);
    const figures = {
      plan: there.plan ?? account.plan,
      diskUsedMb: there.diskUsedMb === null ? null : Math.round(there.diskUsedMb),
      diskLimitMb: there.diskLimitMb === null ? null : Math.round(there.diskLimitMb),
      mailboxLimit: there.mailboxLimit,
      syncedAt: now,
      // Found again: the mark goes. Any other message is not this run's to clear.
      ...(account.lastError?.startsWith(NOT_ON_SERVER) ? { lastError: null } : {}),
    };
    await db.hostingAccount.update({ where: { id: account.id }, data: figures });
    updated += 1;

    const share = figures.diskUsedMb !== null && figures.diskLimitMb ? figures.diskUsedMb / figures.diskLimitMb : null;
    if (share !== null && share >= NEAR_STORAGE) {
      alerts.push({
        key: `storage:${account.id}`,
        section: 'storage',
        text: `${account.domain} (${account.client.name}) has used ${Math.round(share * 100)}% of ${formatMegabytes(figures.diskLimitMb!)}.`,
        url: serviceUrl(account.managedServiceId),
        entityType: 'ManagedService',
        entityId: account.managedServiceId ?? account.id,
      });
    }
  }

  // The mailbox counts, one call each, while there is time.
  const toRead = present.slice(0, MAX_ACCOUNTS);
  let mailboxesRead = 0;
  let next = 0;
  const worker = async () => {
    while (next < toRead.length && Date.now() - started < budgetMs) {
      const account = toRead[next++]!;
      const boxes = await provider.listMailboxes(account.username);
      if (!boxes.ok) continue;
      await db.hostingAccount.update({ where: { id: account.id }, data: { mailboxCount: boxes.value.length } });
      mailboxesRead += 1;
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  const notReached = present.length - mailboxesRead;

  // Accounts the server has that nothing here points at. Not narrowed by
  // clientIds: an account with no row belongs to no client.
  const known = new Set(
    (await db.hostingAccount.findMany({ where: { server: 'primary' }, select: { username: true } })).map((row) =>
      row.username.toLowerCase(),
    ),
  );
  const unlinked = listed.value.filter((account) => !known.has(account.username.toLowerCase()) && !guarded(account.domain));
  for (const account of unlinked) {
    alerts.push({
      key: `unlinked:${account.username.toLowerCase()}`,
      section: 'unlinked',
      text: `${account.domain}, account ${account.username}. Link it to its client from Add a service, or remove it on the server.`,
      url: `${consoleEnv.adminOrigin}/services/new`,
      entityType: 'HostingServer',
      entityId: `primary:${account.username.toLowerCase()}`,
    });
  }

  // Services renewing within 30 days, or past their date, from what is stored.
  const horizon = new Date(now.getTime() + RENEWAL_ALERT_DAYS * DAY_MS);
  const services = numbers(
    await db.managedService.findMany({
      where: { isActive: true, client: { deletedAt: null }, ...scope },
      select: {
        id: true,
        label: true,
        identifier: true,
        renewsAt: true,
        client: { select: { name: true } },
        lineItem: { select: { status: true, nextDueAt: true } },
      },
    }),
  );
  for (const service of services) {
    const renews = renewsOn(service);
    if (!renews || renews > horizon) continue;
    const name = service.identifier ?? service.label;
    alerts.push({
      key: `renewal:${service.id}:${businessDay(renews)}`,
      section: 'renewal',
      text: isPastDay(renews, now)
        ? `${name} (${service.client.name}) was due to renew on ${formatShortDate(renews)}.`
        : `${name} (${service.client.name}) renews on ${formatShortDate(renews)}.`,
      url: serviceUrl(service.id),
      entityType: 'ManagedService',
      entityId: service.id,
    });
  }

  const told = await tellOnce(alerts, now, tellTeam);
  const parts = [
    `${updated} of ${linked.length} linked ${linked.length === 1 ? 'account' : 'accounts'} updated`,
    `${mailboxesRead} mailbox ${mailboxesRead === 1 ? 'count' : 'counts'} read`,
    notReached > 0 ? `${notReached} left for the next run` : null,
    notOnServer > 0 ? `${notOnServer} no longer on the server, marked` : null,
    `${unlinked.length} on the server with no service here`,
    told.skipped
      ? 'another run was telling the team, so this one did not'
      : told.email === 'failed'
        ? 'the email to the team did not send, so the next run tells them'
        : `${told.told} ${told.told === 1 ? 'thing' : 'things'} told to the team${told.heldBack ? `, ${told.heldBack} already told` : ''}`,
  ].filter(Boolean);
  return {
    ran: true,
    failed: false,
    said: `${parts.join('; ')}.`,
    accounts: { linked: linked.length, updated, mailboxesRead, notReached, notOnServer },
    unlinked: unlinked.length,
    alerts: told,
  };
}

/**
 * Tells the team what has not been told in the last ALERT_AGAIN_DAYS, in one
 * email. The record of what is told is written first, inside a transaction
 * that holds a lock, so a second run at the same moment finds the lock taken
 * and tells nothing, and a later run finds the record. An email that does not
 * send takes its record back with it.
 */
export async function tellOnce(
  alerts: Alert[],
  now: Date,
  tellTeam: typeof alertTeam,
  /** The overdue reminders' email says its own subject and words, and links to its own page. */
  about?: {
    subject: (count: number) => string;
    url: string;
    template: string;
    need: Parameters<typeof alertTeam>[0]['need'];
    words: { heading: string; lead: string; button: string };
  },
): Promise<SyncReport['alerts']> {
  if (alerts.length === 0) return { told: 0, heldBack: 0, skipped: false, email: 'none' };
  const since = new Date(now.getTime() - ALERT_AGAIN_DAYS * DAY_MS);

  const claimed = await db.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext('ubunifu:services-cron')) AS locked`;
    if (!lock?.locked) return null;
    const recent = await tx.auditEvent.findMany({
      where: { action: ALERTED, createdAt: { gte: since } },
      select: { metadata: true },
    });
    const already = new Set(recent.map((row) => (row.metadata as { key?: string } | null)?.key).filter(Boolean));
    const fresh = alerts.filter((alert) => !already.has(alert.key));
    const written =
      fresh.length === 0
        ? []
        : await tx.auditEvent.createManyAndReturn({
            select: { id: true },
            data: fresh.map((alert) => ({
              actorType: 'system' as const,
              action: ALERTED,
              entityType: alert.entityType,
              entityId: alert.entityId,
              summary: alert.text,
              metadata: { key: alert.key },
              createdAt: now,
            })),
          });
    return { fresh, heldBack: alerts.length - fresh.length, recordIds: written.map((row) => row.id) };
  });

  if (!claimed) return { told: 0, heldBack: 0, skipped: true, email: 'none' };
  if (claimed.fresh.length === 0) return { told: 0, heldBack: claimed.heldBack, skipped: false, email: 'none' };

  const sections: SyncAlertSection[] = (Object.keys(SECTION_TITLES) as (keyof typeof SECTION_TITLES)[])
    .map((section) => ({
      title: SECTION_TITLES[section],
      lines: claimed.fresh.filter((alert) => alert.section === section).map(({ text, url }) => ({ text, url })),
    }))
    .filter((section) => section.lines.length > 0);
  const count = claimed.fresh.length;
  const sent = await tellTeam({
    subject: about ? about.subject(count) : `Hosting: ${count} ${count === 1 ? 'thing needs' : 'things need'} looking at`,
    html: hostingSyncAlertEmail({
      sections,
      url: about?.url ?? `${consoleEnv.adminOrigin}/services?show=attention`,
      ...(about ? { words: about.words } : {}),
    }),
    template: about?.template ?? 'hosting_sync_alert',
    entityType: 'HostingServer',
    entityId: 'primary',
    need: about ? about.need : 'services',
  }).catch(() => ({ ok: false as const }));
  if (!sent.ok) {
    // Nobody was told. The mail log keeps the failure; the record goes, so the next run tells them.
    await db.auditEvent.deleteMany({ where: { id: { in: claimed.recordIds }, action: ALERTED } });
    return { told: 0, heldBack: claimed.heldBack, skipped: false, email: 'failed' };
  }
  return { told: count, heldBack: claimed.heldBack, skipped: false, email: 'sent' };
}
