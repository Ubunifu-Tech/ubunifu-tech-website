import { daysBetween, formatShortDate, isPastDay } from './money';

/**
 * The rules for the services we record for clients, as plain functions with
 * no database and no network, so the pages, the services and the check
 * script all read the same answer: what a domain name may be, which domains
 * are ours and out of reach, which state a service is in, what a storefront
 * address may be, and what is taken out of anything logged.
 *
 * Nothing here imports Node's own modules, so a client component may use it.
 */

// ── Domains ─────────────────────────────────────────────────────────────────

/** A domain name as typed: lower case, no scheme, no path, no trailing dot. */
export function normaliseDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/\.$/, '');
}

const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Why a domain cannot be used, or null when it can. Expects normaliseDomain's output. */
export function domainProblem(domain: string): string | null {
  if (!domain) return 'Enter the domain, such as example.co.tz.';
  if (!DOMAIN.test(domain)) return 'That is not a domain name. Write it like example.co.tz, with no www or https.';
  return null;
}

/**
 * Our own domains, from PROTECTED_DOMAINS: no client's service is ever
 * recorded on one, and its DNS records are never changed from here. Staff
 * sign in to the console with a link sent to their mailbox there, so whoever
 * can move that domain's mail can become that member of staff. Empty means
 * our own domain.
 */
export function readProtectedDomains(value: string | undefined): string[] {
  const listed = (value ?? '')
    .split(',')
    .map(normaliseDomain)
    .filter(Boolean);
  return listed.length > 0 ? [...new Set(listed)] : ['ubunifutech.com'];
}

/** Whether a domain is protected: one of the list, or a name under one. */
export function isProtectedDomain(domain: string, protectedDomains: readonly string[]): boolean {
  const name = normaliseDomain(domain);
  return protectedDomains.some((guarded) => name === guarded || name.endsWith(`.${guarded}`));
}

export const PROTECTED_DOMAIN =
  'That domain is ours. Staff sign in with a link sent to their mailbox there, so nothing on it is ever managed from here.';

// ── States ──────────────────────────────────────────────────────────────────

export type ServiceTone = 'live' | 'good' | 'warn' | 'bad' | 'neutral';

export type ServiceStateKey =
  | 'provisioning'
  | 'active'
  | 'renewing_soon'
  | 'past_renewal'
  | 'stopped'
  | 'failed'
  | 'removed';

export type ServiceState = { key: ServiceStateKey; word: string; tone: ServiceTone };

/** Within this many days of its renewal date, a service says so. */
export const RENEWING_SOON_DAYS = 30;

/**
 * The one state a service shows, from the fixed list on both sides. The most
 * urgent wins: something that could not be set up, then being set up, then
 * stopped, then a renewal that has passed, then a renewal coming up.
 */
export function serviceState(input: {
  /** For a website or app, its parts' status together (websiteStatus); null for anything else. */
  status: 'provisioning' | 'active' | 'stopped' | 'failed' | 'removed' | null;
  renewsAt: Date | null;
  now: Date;
}): ServiceState {
  const { status, renewsAt, now } = input;
  if (status === 'removed') return { key: 'removed', word: 'Removed', tone: 'neutral' };
  if (status === 'failed') return { key: 'failed', word: 'Could not be set up', tone: 'bad' };
  if (status === 'provisioning') return { key: 'provisioning', word: 'Being set up', tone: 'live' };
  if (status === 'stopped') return { key: 'stopped', word: 'Stopped', tone: 'bad' };
  if (renewsAt && isPastDay(renewsAt, now)) return { key: 'past_renewal', word: 'Renewal overdue', tone: 'bad' };
  if (renewsAt) {
    const days = daysBetween(now, renewsAt);
    if (days <= RENEWING_SOON_DAYS) {
      return {
        key: 'renewing_soon',
        word: days === 0 ? 'Renews today' : `Renews in ${days} ${days === 1 ? 'day' : 'days'}`,
        tone: 'warn',
      };
    }
  }
  return { key: 'active', word: 'Active', tone: 'good' };
}

// ── Redaction ───────────────────────────────────────────────────────────────

const REDACTED = '[redacted]';

/**
 * Takes out of any text that might be logged: the given secrets wherever they
 * appear, an Authorization header's value, and any password, token or
 * session parameter. Whatever an outside system sent back goes through this
 * before a log line is written.
 */
export function redact(text: string, secrets: readonly (string | null | undefined)[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join(REDACTED);
  }
  return out
    .replace(/(authorization["']?\s*[:=]\s*["']?)(?:bearer|basic)\s+[^\s"',}]+/gi, `$1${REDACTED}`)
    .replace(
      /\b(password|passwd|pass|new_password|api_token|token|session|cp_security_token)(["']?\s*[:=]\s*["']?)[^&\s"',}]*/gi,
      `$1$2${REDACTED}`,
    );
}

// ── Services ────────────────────────────────────────────────────────────────

/** What each kind of service is called on screen. */
export const SERVICE_KIND_LABEL: Record<string, string> = {
  hosting: 'Hosting and email',
  email: 'Email only',
  domain: 'Domain name',
  ssl: 'Certificate',
  maintenance: 'Maintenance',
  other: 'Other',
  website: 'Website',
  app: 'App',
};

/**
 * A website or app's one status, from its parts: the most urgent wins. A
 * part that is removed no longer counts; with none left, it is removed.
 */
export function websiteStatus(
  parts: readonly { status: 'provisioning' | 'active' | 'stopped' | 'failed' | 'removed' }[],
): 'provisioning' | 'active' | 'stopped' | 'failed' | 'removed' {
  const live = parts.filter((part) => part.status !== 'removed');
  if (live.length === 0) return 'removed';
  for (const status of ['failed', 'provisioning', 'stopped'] as const) {
    if (live.some((part) => part.status === status)) return status;
  }
  return 'active';
}

/**
 * What the portal says about a stopped website or app: when, why, that
 * nothing is deleted, and what brings it back.
 */
export function stoppedSentence(stoppedAt: Date | null, invoiceNumber: string | null): string {
  const when = stoppedAt ? `Stopped on ${formatShortDate(stoppedAt)}` : 'Stopped';
  return `${when}${invoiceNumber ? ` because invoice ${invoiceNumber} is unpaid` : ' for an unpaid invoice'}. Nothing has been deleted. It comes back once the payment is recorded.`;
}

/** The kinds New service makes. Hosting and email-only are what a client bought in the storefront. */
export const CREATABLE_KINDS = ['hosting', 'email', 'domain'] as const;
export type CreatableKind = (typeof CREATABLE_KINDS)[number];

// ── The storefront ──────────────────────────────────────────────────────────

/**
 * What `provider` holds on a hosting or email service the client bought in
 * the storefront: the shop under our name, run by a reseller programme, where
 * clients sign in, pay and manage what they bought. Nothing of it is reached
 * from here. The console keeps the record, the renewal date and the fee.
 */
export const STOREFRONT = 'storefront';

/** The kinds that can be recorded as bought in the storefront. */
export const STOREFRONT_KINDS = ['hosting', 'email'] as const;
export type StorefrontKind = (typeof STOREFRONT_KINDS)[number];

/** Whether a service was bought in the storefront, and so has nothing of ours behind it. */
export function isStorefront(row: { provider: string | null }): boolean {
  return row.provider === STOREFRONT;
}

/** What the portal calls the storefront. Never the company behind it. */
export const STOREFRONT_CLIENT_NAME = 'the hosting shop';

/** What a client is told about a service they manage in the storefront. */
export const STOREFRONT_CLIENT =
  'You manage this in our hosting shop: your mailboxes, the control panel and renewals. It opens in a new tab and has its own sign-in, separate from this portal.';

/**
 * The storefront's address as an owner typed it: https, a real host, no
 * sign-in details in it, and kept whole, since a reseller's shop is often
 * told apart by what follows the "?". Empty clears it.
 */
export function readStorefrontUrl(input: string): { ok: true; url: string | null } | { ok: false; message: string } {
  const typed = input.trim();
  if (!typed) return { ok: true, url: null };
  const refused = { ok: false as const, message: 'Enter the shop’s address in full, starting with https://.' };
  if (typed.length > 300 || /\s/.test(typed)) return refused;
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return refused;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return refused;
  if (domainProblem(url.hostname.toLowerCase().replace(/\.$/, '')) !== null) return refused;
  return { ok: true, url: url.href };
}

/** The states that put a service under Needs attention, and in the sidebar's count. */
export const NEEDS_ATTENTION: readonly ServiceStateKey[] = ['failed', 'stopped', 'past_renewal'];

/**
 * Whether what was typed to confirm a removal is the thing being removed.
 * Case and spaces round it are forgiven; the point is that someone read it.
 */
export function typedMatches(typed: string, expected: string): boolean {
  const plain = (value: string) => value.trim().toLowerCase();
  return plain(typed) !== '' && plain(typed) === plain(expected);
}

/** A short note typed for our own record: one line, at most 80 characters, nothing that looks like markup. */
export function cleanNote(text: string): string {
  return text.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

// ── The portal ──────────────────────────────────────────────────────────────

/** The states that put a service in front of the client: theirs to act on or ask about. */
export const NEEDS_CLIENT: readonly ServiceStateKey[] = ['stopped', 'past_renewal'];
