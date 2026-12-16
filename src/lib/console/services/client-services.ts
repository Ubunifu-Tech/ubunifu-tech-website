import 'server-only';
import { db } from '@/lib/db';
import { recordAudit, type ClientActor } from '@/lib/console/auth';
import { verifyPassword } from '@/lib/console/crypto';
import { hostingProvider, mailNames, protectedDomains } from '@/lib/console/integrations';
import type { HostingProvider, Mailbox } from '@/lib/console/integrations/types';
import { liveInvoice } from '@/lib/console/live';
import { formatShortDate, numbers } from '@/lib/console/money';
import { allowOrRefuse } from '@/lib/console/rate-limit';
import {
  clientProblemSentence,
  clientReadSentence,
  contactMayManage,
  isProtectedDomain,
  isStorefront,
  lookedAfterBy,
  NEEDS_CLIENT,
  PORTAL_LIMITS,
  recentlyConfirmed,
  SERVICE_KIND_LABEL,
  serviceState,
  stoppedSentence,
  type ServiceState,
} from '@/lib/console/service-rules';
import { storefrontUrl } from './storefront';
import { readAccountLive, renewsOn, ROW, storedState, type LiveRead } from './managed-services';

/**
 * A client's own hosting, email and domains, as the portal shows and changes
 * them. Kept apart from the console's functions, which are for staff; both
 * use the same pure rules (service-rules.ts), the same provider and the same
 * reading of the server.
 *
 * The rules, checked here on every call whatever the page showed:
 *
 * - A service is found by its id AND the signed-in contact's own client, in
 *   one query. Never by a cPanel username, a domain or an address from the
 *   request. Anything else is "not found", so a guessed id learns nothing.
 * - Changing anything needs the service's self-service on, the contact to be
 *   the main contact or to hold canManageServices (read fresh, not from the
 *   page), the account to be active, the domain not to be one of ours, and the
 *   session to be the contact's own live sign-in.
 * - Resetting a password, removing a mailbox and opening cPanel need the
 *   portal password given in the last 15 minutes (Session.reauthAt). The
 *   password may come with the request itself; it is checked with the same
 *   function sign-in and changing a password use.
 * - Changes are counted per contact by a limit that refuses when it cannot
 *   count: 20 an hour, 5 removals a day, 10 cPanel openings an hour.
 * - A client is told the server's own sentence only when it is about what
 *   they typed (invalid, conflict). Everything else is said in our words.
 *
 * A new password is made here, sent to the server in a POST body and handed
 * back once to the person who asked. It is not stored, logged, emailed or
 * written to Activity. A reset or a removal is emailed to the main contact.
 *
 * The mailbox calls are in client-mailboxes.ts, which uses forChange from
 * here, so every change passes the same checks.
 *
 * Neither assistant imports this; scripts/check-services.mts fails if one does.
 */

/** The person acting in the portal: who they are, and the session they act through. */
export type PortalActor = { contact: ClientActor; sessionId: string };

export type ClientRefusal =
  | 'not_found'
  | 'managed'
  | 'not_allowed'
  | 'inactive'
  | 'protected'
  | 'needs_password'
  | 'wrong_password'
  | 'limited'
  | 'invalid'
  | 'server';

export type ClientResult<Extra = object> =
  | ({ ok: true; message: string } & Extra)
  | { ok: false; message: string; code: ClientRefusal };

/** A password shown once: the address it opens, and the password. */
export type ShownOnce = { address: string; password: string };

export const CLIENT_NOT_FOUND = 'We could not find that service.';
const MANAGED = 'Ubunifu looks after this for you. Tell us what to change with a request and we will do it.';
const NOT_ALLOWED = 'Your main contact can let you manage email here, on the Team page. Until then, tell us what to change with a request.';
const SUSPENDED = 'The account is suspended, so nothing on it can be changed until it is resumed.';
const NOT_READY = 'This can be changed once the account is set up.';
const PROTECTED = 'This account is looked after by Ubunifu alone.';
export const NEEDS_PASSWORD = 'Enter your portal password to continue.';
const WRONG_PASSWORD = 'That is not your portal password. Try again.';
export const SIGNED_OUT = 'Your session has ended. Sign in again, then try once more.';

export const refuse = (code: ClientRefusal, message: string) => ({ ok: false as const, code, message });
const guarded = (domain: string) => isProtectedDomain(domain, protectedDomains());

// ── Who is asking ───────────────────────────────────────────────────────────

/**
 * The contact as they are now, never as the page saw them: whether they are
 * still on this client, and whether they may manage its services.
 */
export async function freshContact(contact: ClientActor) {
  return db.clientContact.findFirst({
    where: { id: contact.id, clientId: contact.clientId, deletedAt: null, canSignIn: true, client: { deletedAt: null } },
    select: { id: true, name: true, isPrimary: true, canManageServices: true, passwordHash: true },
  });
}

/** Whether this person may manage services at all: the main contact, or a colleague given the switch. Read fresh. */
export async function mayManageServices(contact: ClientActor): Promise<boolean> {
  const fresh = await freshContact(contact);
  return fresh ? contactMayManage(fresh) : false;
}

/** The session behind the request, if it is this contact's own live portal sign-in. */
export async function liveSession(actor: PortalActor, now: Date) {
  return db.session.findFirst({
    where: {
      id: actor.sessionId,
      actorType: 'client_contact',
      actorId: actor.contact.id,
      audience: 'portal',
      revokedAt: null,
      expiresAt: { gt: now },
    },
    select: { id: true, reauthAt: true },
  });
}

/** Whether this session gave its password in the last 15 minutes, for the page to know whether to ask. */
export async function passwordFresh(actor: PortalActor, now = new Date()): Promise<boolean> {
  const session = await liveSession(actor, now);
  return recentlyConfirmed(session?.reauthAt, now);
}

/**
 * Checks the portal password given again and, when it is right, marks this
 * session as having proved it now. Counted by a limit that refuses when it
 * cannot count; a wrong one is written to the contact's Activity, as a wrong
 * password on Change password is.
 */
export async function confirmPortalPassword(actor: PortalActor, password: string, now = new Date()): Promise<ClientResult> {
  const [contact, session] = await Promise.all([freshContact(actor.contact), liveSession(actor, now)]);
  if (!contact || !session) return refuse('not_found', SIGNED_OUT);
  const { bucket, ...limit } = PORTAL_LIMITS.password;
  if (!(await allowOrRefuse(bucket, contact.id, limit))) {
    return refuse('limited', 'Too many tries. Wait a few minutes and try again.');
  }
  if (!password || !contact.passwordHash || !(await verifyPassword(password, contact.passwordHash))) {
    await recordAudit({
      actorType: 'client_contact',
      actorId: contact.id,
      action: 'client.reauth_failed',
      entityType: 'ClientContact',
      entityId: contact.id,
    });
    return refuse('wrong_password', WRONG_PASSWORD);
  }
  await db.session.update({ where: { id: session.id }, data: { reauthAt: now } });
  return { ok: true, message: '' };
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** A service as a client is shown it in a list: nothing about the fee, the username or the server. */
export type ClientServiceRow = {
  id: string;
  kind: string;
  kindWord: string;
  name: string;
  /** "nifuate.co.tz, 8 mailboxes". */
  forWords: string;
  state: ServiceState;
  renews: Date | null;
  lookedAfter: string;
  selfService: boolean;
  hasAccount: boolean;
  /** Bought in the hosting shop, and managed there by the client. */
  inShop: boolean;
};

type StoredRow = Awaited<ReturnType<typeof storedRows>>[number];

/** This client's services in use, from what is stored. Never asks the server. */
async function storedRows(clientId: string) {
  return numbers(
    await db.managedService.findMany({
      where: { clientId, isActive: true, client: { deletedAt: null } },
      orderBy: [{ kind: 'asc' }, { label: 'asc' }],
      select: ROW,
    }),
  );
}

function toClientRow(row: StoredRow, now: Date): ClientServiceRow {
  const account = row.hostingAccount;
  const name = account?.domain ?? row.identifier ?? row.label;
  const count = account?.mailboxCount;
  const inShop = isStorefront(row);
  return {
    id: row.id,
    kind: row.kind,
    kindWord:
      account || inShop ? (row.kind === 'email' ? 'Business email' : 'Hosting and email') : (SERVICE_KIND_LABEL[row.kind] ?? row.kind),
    name,
    forWords: count === null || count === undefined ? name : `${name}, ${count} ${count === 1 ? 'mailbox' : 'mailboxes'}`,
    state: storedState(row, now),
    renews: renewsOn(row),
    lookedAfter: inShop ? 'You, in the hosting shop' : lookedAfterBy(row.selfService),
    selfService: row.selfService,
    hasAccount: Boolean(account),
    inShop,
  };
}

/** The Services list and Home's table: this client's services, from what is stored. */
export async function clientServiceList(contact: ClientActor, now = new Date()): Promise<ClientServiceRow[]> {
  const rows = await storedRows(contact.clientId);
  return rows.map((row) => toClientRow(row, now)).sort((a, b) => Number(!a.hasAccount) - Number(!b.hasAccount));
}

/** How many of this client's services need them, for the number beside Services. */
export function needingClient(rows: readonly ClientServiceRow[]): number {
  return rows.filter((row) => NEEDS_CLIENT.includes(row.state.key)).length;
}

/** A line for Home's Needs you: a service that needs the client to act. */
export type ServiceNeed = { key: string; href: string; title: string; detail: string; urgent: boolean };

/**
 * What the client's services need of them, from what is stored: a suspended
 * account with the invoice it waits on, storage that is full, a renewal that
 * has passed. Never asks the server, so Home stays quick when it is down.
 */
export async function clientServiceNeeds(contact: ClientActor, rows: readonly ClientServiceRow[]): Promise<ServiceNeed[]> {
  const needs: ServiceNeed[] = [];
  for (const row of rows) {
    const href = `/services/${row.id}`;
    if (row.state.key === 'suspended') {
      const billed = await db.managedService.findFirst({
        where: { id: row.id, clientId: contact.clientId },
        select: { lineItemId: true },
      });
      const invoice = await invoiceToPay(contact.clientId, billed?.lineItemId ?? null);
      needs.push({
        key: `service-${row.id}`,
        href: invoice ? `/invoices/${invoice.number}` : href,
        title: `${row.kindWord} for ${row.name} is suspended`,
        detail: invoice ? `Paying ${invoice.number} brings it back` : 'Mail and the website are stopped; nothing is deleted',
        urgent: true,
      });
    } else if (row.state.key === 'stopped') {
      const billed = await db.managedService.findFirst({
        where: { id: row.id, clientId: contact.clientId },
        select: { lineItemId: true, project: { select: { id: true, deletedAt: true } } },
      });
      const project = billed?.project && !billed.project.deletedAt ? billed.project.id : null;
      const invoice = await invoiceToPay(contact.clientId, billed?.lineItemId ?? null, project);
      needs.push({
        key: `service-${row.id}`,
        href: invoice ? `/invoices/${invoice.number}` : href,
        title: `${row.name} is stopped`,
        detail: invoice ? `Paying ${invoice.number} brings it back` : 'Nothing has been deleted',
        urgent: true,
      });
    } else if (row.state.key === 'over_storage') {
      needs.push({
        key: `service-${row.id}`,
        href,
        title: `Storage is full on ${row.name}`,
        detail: 'New mail may not arrive until some is deleted or the plan is larger',
        urgent: false,
      });
    } else if (row.state.key === 'past_renewal') {
      needs.push({
        key: `service-${row.id}`,
        href,
        title: row.kind === 'domain' ? `${row.name} is past its renewal date` : `${row.kindWord} for ${row.name} is past its renewal date`,
        detail: row.renews ? `It was due ${formatShortDate(row.renews)}` : 'Its renewal has passed',
        urgent: true,
      });
    }
  }
  return needs;
}

export type ClientServiceDetail = {
  row: ClientServiceRow;
  kind: string;
  /** For a domain: who it is registered to, where, and whether it renews by itself. */
  domain: { registrant: string | null; registrar: string | null; autoRenew: boolean; expires: Date | null } | null;
  account: {
    domain: string;
    plan: string | null;
    status: string;
    diskUsedMb: number | null;
    diskLimitMb: number | null;
    mailboxCount: number | null;
    mailboxLimit: number | null;
    syncedAt: Date | null;
  } | null;
  /** What the server said now; null when it was not asked (no account, not in use, ours). */
  live:
    | { ok: true; at: Date; mailboxes: Mailbox[]; sessions: boolean; mailboxLimit: number | null; diskUsedMb: number | null; diskLimitMb: number | null }
    | { ok: false; message: string }
    | null;
  state: ServiceState;
  /** Whether this person may change it, and when not, why, in a sentence. */
  manage: { may: true } | { may: false; code: ClientRefusal; why: string };
  /** Whether this session gave its password recently, so a dialog need not ask. */
  passwordFresh: boolean;
  /** The invoice to pay when the account is suspended, if one is unpaid. */
  invoice: { number: string } | null;
  /**
   * For a website or app: what the client may read of it. Never the
   * platform, its ids or an address on the platform's own domain.
   */
  website: { address: string | null; lastUpdated: Date | null; stopped: string | null } | null;
  /**
   * For one bought in the hosting shop: its address, null when none is set.
   * What they bought is theirs to read there; the console's note of it is not shown.
   */
  shop: { url: string | null } | null;
  /** The cPanel username, only for someone who may manage it, for signing in by hand. */
  username: string | null;
  webmailUrl: string | null;
};

/** Why this contact may or may not change this service now. */
export function manageAnswer(
  row: { selfService: boolean },
  account: { domain: string; status: string } | null,
  contact: { isPrimary: boolean; canManageServices: boolean },
): ClientServiceDetail['manage'] {
  if (!account) return { may: false, code: 'not_found', why: MANAGED };
  if (guarded(account.domain)) return { may: false, code: 'protected', why: PROTECTED };
  if (!row.selfService) return { may: false, code: 'managed', why: MANAGED };
  if (!contactMayManage(contact)) return { may: false, code: 'not_allowed', why: NOT_ALLOWED };
  if (account.status === 'suspended') return { may: false, code: 'inactive', why: SUSPENDED };
  if (account.status !== 'active') return { may: false, code: 'inactive', why: NOT_READY };
  return { may: true };
}

/**
 * One of this client's services, for its page: what is stored, and for an
 * account in use, what the server says now (three calls at most). Null when
 * it is not this client's, which the page shows as not found.
 */
export async function clientServiceDetail(actor: PortalActor, serviceId: string, now = new Date()): Promise<ClientServiceDetail | null> {
  const [contact, found] = await Promise.all([
    freshContact(actor.contact),
    db.managedService.findFirst({
      where: { id: serviceId, clientId: actor.contact.clientId, isActive: true, client: { deletedAt: null } },
      select: ROW,
    }),
  ]);
  if (!contact || !found) return null;
  let row = numbers(found);
  const account = row.hostingAccount;

  let live: ClientServiceDetail['live'] = null;
  let read: LiveRead | null = null;
  if (account && (account.status === 'active' || account.status === 'suspended') && !guarded(account.domain)) {
    const answer = await readAccountLive(account);
    read = answer.live;
    if (answer.cache) row = { ...row, hostingAccount: { ...account, ...answer.cache } };
    live = read.ok
      ? {
          ok: true,
          at: read.at,
          mailboxes: read.mailboxes,
          sessions: read.sessions,
          mailboxLimit: read.account.mailboxLimit,
          diskUsedMb: read.account.diskUsedMb,
          diskLimitMb: read.account.diskLimitMb,
        }
      : { ok: false, message: clientReadSentence(read.problem) };
  }
  const current = row.hostingAccount;
  const listed = toClientRow(row, now);
  const state =
    current && read
      ? serviceState({
          status: current.status,
          renewsAt: listed.renews,
          storage: read.ok
            ? [
                { usedMb: read.account.diskUsedMb, limitMb: read.account.diskLimitMb },
                ...read.mailboxes.map((box) => ({
                  usedMb: box.usedBytes === null ? null : box.usedBytes / 1024 / 1024,
                  limitMb: box.quotaBytes === null ? null : box.quotaBytes / 1024 / 1024,
                })),
              ]
            : [{ usedMb: current.diskUsedMb, limitMb: current.diskLimitMb }],
          unansweredSince: read.ok ? undefined : (current.syncedAt ?? null),
          now,
        })
      : listed.state;

  const manage = manageAnswer(row, current, contact);
  const isApp = row.kind === 'website' || row.kind === 'app';
  const [shopUrl, fresh, invoice] = await Promise.all([
    listed.inShop ? storefrontUrl() : null,
    passwordFresh(actor, now),
    current?.status === 'suspended'
      ? invoiceToPay(actor.contact.clientId, row.lineItem?.id ?? null)
      : isApp && state.key === 'stopped'
        ? invoiceToPay(actor.contact.clientId, row.lineItem?.id ?? null, row.project && !row.project.deletedAt ? row.project.id : null)
        : null,
  ]);
  const parts = row.hostedApps.filter((part) => part.role !== 'database');
  const stoppedAt = parts
    .filter((part) => part.status === 'stopped' && part.stoppedAt)
    .reduce<Date | null>((first, part) => (!first || part.stoppedAt! < first ? part.stoppedAt : first), null);
  const lastUpdated = parts.reduce<Date | null>((last, part) => (part.lastDeployAt && (!last || part.lastDeployAt > last) ? part.lastDeployAt : last), null);
  return {
    row: { ...listed, state },
    kind: row.kind,
    domain:
      row.kind === 'domain'
        ? { registrant: row.registrant, registrar: row.provider, autoRenew: row.autoRenew, expires: row.renewsAt }
        : null,
    account: current
      ? {
          domain: current.domain,
          plan: current.plan,
          status: current.status,
          diskUsedMb: current.diskUsedMb,
          diskLimitMb: current.diskLimitMb,
          mailboxCount: current.mailboxCount,
          mailboxLimit: current.mailboxLimit,
          syncedAt: current.syncedAt,
        }
      : null,
    live,
    state,
    manage,
    passwordFresh: fresh,
    invoice,
    website: isApp
      ? {
          address: clientAddress(parts.find((part) => part.role === 'site')?.address ?? null),
          lastUpdated,
          stopped: state.key === 'stopped' ? stoppedSentence(stoppedAt, invoice?.number ?? null) : null,
        }
      : null,
    shop: listed.inShop ? { url: shopUrl } : null,
    username: manage.may && current ? current.username : null,
    webmailUrl: current && !guarded(current.domain) ? mailNames().webmailUrl : null,
  };
}

/** An address the client may see: none on a platform's own domain, which would name it. */
function clientAddress(address: string | null): string | null {
  if (!address) return null;
  return /(\.|^)(vercel\.app|vercel\.com|railway\.app|up\.railway\.app)(\/|$)/i.test(address.replace(/^https?:\/\//, '')) ? null : address;
}

/**
 * The unpaid invoice a suspended or stopped service is waiting on: the oldest
 * that bills its own fee, or for a website any on its project, as the rule
 * for stopping reads it. Never another invoice of the client's: paying that
 * one would not be what brings this back. Null when none is unpaid, and the
 * page then says to ask us.
 */
async function invoiceToPay(clientId: string, lineItemId: string | null, projectId: string | null = null) {
  const either = [
    ...(lineItemId ? [{ lines: { some: { lineItemId } } }] : []),
    // A website or app counts any invoice on its project too (decision 5).
    ...(projectId ? [{ projectId }] : []),
  ];
  if (either.length === 0) return null;
  return db.invoice.findFirst({
    where: {
      clientId,
      ...liveInvoice,
      status: { in: ['sent', 'overdue', 'part_paid'] },
      OR: either,
    },
    orderBy: { dueAt: 'asc' },
    select: { number: true },
  });
}

// ── Changing ────────────────────────────────────────────────────────────────

export type Usable = {
  ok: true;
  serviceId: string;
  label: string;
  clientId: string;
  contactName: string;
  username: string;
  domain: string;
  provider: HostingProvider;
};

/**
 * Everything a change needs, checked in order, each refusal with its own
 * sentence: the service is this client's and has an account; the domain is
 * not ours; self-service is on; the contact may manage; the account is
 * active; the session is the contact's own; the password was given recently,
 * when the change needs it (given with the request, it is checked now); and
 * the limit for this kind of change has room.
 */
export async function forChange(
  actor: PortalActor,
  serviceId: string,
  need: { limit: keyof typeof PORTAL_LIMITS; password?: { given: string | null } },
  now = new Date(),
): Promise<Usable | Extract<ClientResult, { ok: false }>> {
  const [contact, row, session] = await Promise.all([
    freshContact(actor.contact),
    db.managedService.findFirst({
      where: { id: serviceId, clientId: actor.contact.clientId, isActive: true, client: { deletedAt: null } },
      select: {
        id: true,
        label: true,
        selfService: true,
        hostingAccount: { select: { clientId: true, server: true, username: true, domain: true, status: true } },
      },
    }),
    liveSession(actor, now),
  ]);
  if (!contact || !session) return refuse('not_found', SIGNED_OUT);
  if (!row) return refuse('not_found', CLIENT_NOT_FOUND);
  const account = row.hostingAccount;
  // A service with no account has nothing to change; it reads as not found.
  if (!account || account.clientId !== actor.contact.clientId) return refuse('not_found', CLIENT_NOT_FOUND);
  const manage = manageAnswer(row, account, contact);
  if (!manage.may) return refuse(manage.code, manage.why);

  if (need.password) {
    if (!recentlyConfirmed(session.reauthAt, now)) {
      if (!need.password.given) return refuse('needs_password', NEEDS_PASSWORD);
      const confirmed = await confirmPortalPassword(actor, need.password.given, now);
      if (!confirmed.ok) return confirmed;
    }
  }

  const { bucket, ...limit } = PORTAL_LIMITS[need.limit];
  if (!(await allowOrRefuse(bucket, contact.id, limit))) {
    return refuse(
      'limited',
      need.limit === 'removals'
        ? 'You have removed several mailboxes today. Try again tomorrow, or raise a request.'
        : need.limit === 'cpanel'
          ? 'The control panel has been opened many times in the last hour. Try again later.'
          : 'You have made a lot of changes in the last hour. Try again later, or raise a request.',
    );
  }
  return {
    ok: true,
    serviceId: row.id,
    label: row.label,
    clientId: account.clientId,
    contactName: contact.name,
    username: account.username,
    domain: account.domain,
    provider: hostingProvider(account.server),
  };
}

export async function audit(
  actor: PortalActor,
  serviceId: string,
  action: 'mailbox.created' | 'mailbox.password_reset' | 'mailbox.quota_changed' | 'mailbox.sign_in_changed' | 'mailbox.removed' | 'hosting_account.session_opened',
  summary: string,
) {
  await recordAudit({
    actorType: 'client_contact',
    actorId: actor.contact.id,
    action,
    entityType: 'ManagedService',
    entityId: serviceId,
    summary: `${summary}, from the portal`,
  });
}


/**
 * A one-time address that signs the person in to their cPanel. Needs the
 * portal password recently and counts toward ten an hour. Recorded under
 * their name; the address is handed straight back to be followed and is not
 * kept, logged or written down.
 */
export async function openClientControlPanel(input: {
  actor: PortalActor;
  serviceId: string;
  password: string | null;
}): Promise<{ ok: true; url: string } | Extract<ClientResult, { ok: false }>> {
  const account = await forChange(input.actor, input.serviceId, { limit: 'cpanel', password: { given: input.password } });
  if (!account.ok) return account;
  const opened = await account.provider.openControlPanel(account.username);
  if (!opened.ok) return refuse('server', clientProblemSentence(opened));
  await audit(input.actor, account.serviceId, 'hosting_account.session_opened', account.domain);
  return { ok: true, url: opened.value.url };
}

// ── The Team page ───────────────────────────────────────────────────────────

/**
 * The main contact giving a colleague the right to manage the client's
 * services, or taking it back. Only the main contact, only for someone else
 * on the same client; the main contact always may, so theirs is not a switch.
 */
export async function setColleagueServicesAccess(input: {
  actor: PortalActor;
  contactId: string;
  on: boolean;
}): Promise<ClientResult> {
  const me = await freshContact(input.actor.contact);
  if (!me) return refuse('not_found', SIGNED_OUT);
  if (!me.isPrimary) return refuse('not_allowed', 'Only your main contact can change who manages email.');
  const colleague = await db.clientContact.findFirst({
    where: { id: input.contactId, clientId: input.actor.contact.clientId, deletedAt: null },
    select: { id: true, name: true, isPrimary: true, canManageServices: true },
  });
  if (!colleague || colleague.id === me.id) return refuse('not_found', 'They are not on your account.');
  if (colleague.isPrimary) return refuse('invalid', 'The main contact can always manage email.');
  if (colleague.canManageServices === input.on) return { ok: true, message: 'Nothing changed.' };
  await db.clientContact.update({ where: { id: colleague.id }, data: { canManageServices: input.on } });
  await recordAudit({
    actorType: 'client_contact',
    actorId: me.id,
    action: 'contact.services_access_changed',
    entityType: 'ClientContact',
    entityId: colleague.id,
    summary: `${colleague.name}, ${input.on ? 'may now manage email and hosting' : 'may no longer manage email and hosting'}`,
  });
  return {
    ok: true,
    message: input.on ? `${colleague.name} can now manage your email.` : `${colleague.name} can no longer manage your email.`,
  };
}
