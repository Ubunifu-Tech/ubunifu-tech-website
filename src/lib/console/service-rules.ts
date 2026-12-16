import { daysBetween, formatShortDate, isPastDay } from './money';

/**
 * The rules for hosting, email and domains, as plain functions with no
 * database and no network, so the pages, the services and the check script
 * all read the same answer: what a mailbox address may be, what a cPanel
 * username may be, how a password is made, how the server's numbers are read,
 * which state a service is in, and what is taken out of anything logged.
 *
 * Nothing here imports Node's crypto, so a client component may use the state
 * words. The password generator is given its random source instead, which is
 * always node:crypto's randomInt on the server.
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
 * The domains no account or mailbox may ever be made on, from
 * WHM_PROTECTED_DOMAINS. Staff sign in to the console with a link sent to
 * their mailbox, so whoever can reset a staff mailbox can become that member
 * of staff. Empty means our own domain.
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
  'That domain is ours. Staff sign in with a link sent to their mailbox there, so no account or mailbox on it is ever managed from here.';

// ── Mailbox addresses ───────────────────────────────────────────────────────

/** The part before the @, as the server accepts it, with one more letter of caution. */
export const MAILBOX_LOCAL = /^[a-z0-9][a-z0-9._-]{0,62}$/;

export type MailboxAddress = { ok: true; address: string; local: string; domain: string } | { ok: false; reason: string };

/**
 * Splits and checks a mailbox address before anything is sent to the server.
 * The domain must be one the server lists for that account, and not one of
 * ours; the part before the @ must match MAILBOX_LOCAL and must not be
 * "cpanel", which the server keeps for itself.
 */
export function parseMailboxAddress(
  input: string,
  accountDomains: readonly string[],
  protectedDomains: readonly string[],
): MailboxAddress {
  const typed = input.trim().toLowerCase();
  const at = typed.lastIndexOf('@');
  if (at <= 0 || at === typed.length - 1) {
    return { ok: false, reason: 'Write the whole address, such as info@example.co.tz.' };
  }
  const local = typed.slice(0, at);
  const domain = normaliseDomain(typed.slice(at + 1));
  if (isProtectedDomain(domain, protectedDomains)) return { ok: false, reason: PROTECTED_DOMAIN };
  if (!accountDomains.map(normaliseDomain).includes(domain)) {
    return { ok: false, reason: `${domain} is not one of this account's domains.` };
  }
  if (local === 'cpanel') return { ok: false, reason: 'cpanel is kept by the server for itself. Choose another name.' };
  if (!MAILBOX_LOCAL.test(local)) {
    return {
      ok: false,
      reason:
        'The name before the @ can have letters, numbers, dots, dashes and underscores, starts with a letter or number, and is at most 63 characters.',
    };
  }
  return { ok: true, address: `${local}@${domain}`, local, domain };
}

// ── cPanel usernames ────────────────────────────────────────────────────────

/**
 * Names the server keeps for itself or that would confuse a person reading
 * a list. Not the server's whole list: verify_new_username is the authority,
 * and is always asked before an account is created.
 */
const RESERVED_USERNAMES = new Set([
  'all', 'admin', 'administrator', 'cpanel', 'ftp', 'httpd', 'mail', 'mailman', 'mysql',
  'named', 'nobody', 'postgres', 'root', 'virtfs', 'whm', 'www',
]);

/**
 * Why a cPanel username cannot be used, or null when it can, from what the
 * documentation says: at most 16 characters, lower-case letters and digits,
 * not starting with a digit or "test". That its first eight characters are
 * unique on the server is checked against the names given, and by the server.
 */
export function usernameProblem(name: string, taken: readonly string[] = []): string | null {
  if (!name) return 'Choose a cPanel username.';
  if (name.length > 16) return 'A cPanel username is at most 16 characters.';
  if (!/^[a-z][a-z0-9]*$/.test(name)) {
    return 'A cPanel username has only lower-case letters and digits, and starts with a letter.';
  }
  if (name.startsWith('test')) return 'A cPanel username cannot start with "test".';
  if (RESERVED_USERNAMES.has(name)) return `${name} is kept by the server for itself. Choose another.`;
  const clash = taken.find((other) => other.slice(0, 8) === name.slice(0, 8));
  if (clash) {
    return `The first eight letters must differ from every other account on the server, and ${clash} already starts that way.`;
  }
  return null;
}

/**
 * A cPanel username suggested from a domain: the name before the first dot,
 * letters and digits only, cut to eight so that the first-eight rule is easy
 * to keep. When those eight are taken, the end gives way to a number.
 */
export function suggestUsername(domain: string, taken: readonly string[] = []): string {
  let base = normaliseDomain(domain).split('.')[0]!.replace(/[^a-z0-9]/g, '');
  if (!/^[a-z]/.test(base)) base = `c${base}`;
  if (base.startsWith('test')) base = `site${base.slice(4)}`;
  if (base.length < 2) base = `${base}site`;
  base = base.slice(0, 8);
  const free = (candidate: string) => usernameProblem(candidate, taken) === null;
  if (free(base)) return base;
  for (let n = 1; n < 100; n += 1) {
    const suffix = String(n);
    const candidate = `${base.slice(0, 8 - suffix.length)}${suffix}`;
    if (free(candidate)) return candidate;
  }
  return base;
}

// ── Passwords ───────────────────────────────────────────────────────────────

/** Letters and digits a person cannot misread: no 0, O, o, 1, l or I. */
export const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
export const PASSWORD_LENGTH = 20;

/**
 * A new mailbox or account password: twenty characters from
 * PASSWORD_ALPHABET, with at least one capital, one small letter and one
 * digit so that a server set to demand all three accepts it. That is about
 * 116 bits, more than any strength setting asks for.
 *
 * `randomInt` is node:crypto's randomInt, given in by the server code that
 * calls this. It is shown once to the person who asked and kept nowhere.
 */
export function generatePassword(randomInt: (max: number) => number): string {
  for (;;) {
    let password = '';
    for (let index = 0; index < PASSWORD_LENGTH; index += 1) {
      password += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
    }
    if (/[A-Z]/.test(password) && /[a-z]/.test(password) && /[0-9]/.test(password)) return password;
  }
}

// ── The server's numbers ────────────────────────────────────────────────────

/**
 * A size in megabytes from the way the server writes it: 14, "14", "14M",
 * "1.75", "1000M", "2G", "512K". Null for "unlimited", for nothing, and for
 * anything this cannot read, which the pages show as no figure rather than a
 * wrong one.
 */
export function parseMegabytes(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== 'string') return null;
  const match = /^\s*(\d+(?:\.\d+)?)\s*([kmgt]?)b?\s*$/i.exec(value);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const scale = unit === 'k' ? 1 / 1024 : unit === 'g' ? 1024 : unit === 't' ? 1024 * 1024 : 1;
  return amount * scale;
}

/** A whole count, such as a mailbox limit: null for "unlimited" or unreadable. */
export function parseCount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 ? value : null;
  if (typeof value !== 'string' || !/^\s*\d+\s*$/.test(value)) return null;
  return Number(value);
}

/** A limit where 0 means none, as the server writes mailbox quotas. */
export function parseLimit(value: unknown): number | null {
  const parsed = parseMegabytes(value);
  return parsed === 0 ? null : parsed;
}

/** Bytes, as a number or text. Null when unreadable. */
export function parseBytes(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\s*\d+(?:\.\d+)?\s*$/.test(value)) return Number(value);
  return null;
}

/** 1 or "1" is yes; everything else is no. */
export function serverFlag(value: unknown): boolean {
  return value === 1 || value === '1' || value === true;
}

/** "1.2 GB", "450 MB", "Unlimited", for a size in megabytes. */
export function formatMegabytes(mb: number | null): string {
  if (mb === null) return 'Unlimited';
  if (mb >= 1024) {
    const gb = mb / 1024;
    return `${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10} GB`;
  }
  return `${Math.round(mb)} MB`;
}

// ── States ──────────────────────────────────────────────────────────────────

export type ServiceTone = 'live' | 'good' | 'warn' | 'bad' | 'neutral';

export type ServiceStateKey =
  | 'provisioning'
  | 'active'
  | 'over_storage'
  | 'near_storage'
  | 'renewing_soon'
  | 'past_renewal'
  | 'suspended'
  | 'stopped'
  | 'failed'
  | 'unknown'
  | 'removed';

export type ServiceState = { key: ServiceStateKey; word: string; tone: ServiceTone };

/** At this share of a limit or more, storage is nearly full. */
export const NEAR_STORAGE = 0.85;

/**
 * The mark the daily read leaves on an account row whose account the server
 * no longer has (in `lastError`, with the day after it). The row is never
 * deleted and its status is left alone: what to do is a person's decision.
 */
export const NOT_ON_SERVER = 'The hosting server no longer has this account.';
/** Within this many days of its renewal date, a service says so. */
export const RENEWING_SOON_DAYS = 30;

/**
 * The one state a service shows, from the fixed list on both sides. The most
 * urgent wins: something that could not be set up, then being set up, then
 * suspended or stopped, then a renewal that has passed, then storage, then a renewal
 * coming up, then a server that did not answer. A removed account is not in
 * the list the screens are built from; it is said plainly for the record.
 */
export function serviceState(input: {
  /**
   * The HostingAccount's status; for a website or app, its parts' together
   * (websiteStatus); null for a service with nothing behind it (a domain).
   */
  status: 'provisioning' | 'active' | 'suspended' | 'stopped' | 'failed' | 'removed' | null;
  renewsAt: Date | null;
  /** Used and limit, in megabytes, for the account and each mailbox. Null limits mean none. */
  storage?: { usedMb: number | null; limitMb: number | null }[];
  /** When the server was last read, if it did not answer this time. */
  unansweredSince?: Date | null;
  now: Date;
}): ServiceState {
  const { status, renewsAt, now } = input;
  if (status === 'removed') return { key: 'removed', word: 'Removed', tone: 'neutral' };
  if (status === 'failed') return { key: 'failed', word: 'Could not be set up', tone: 'bad' };
  if (status === 'provisioning') return { key: 'provisioning', word: 'Being set up', tone: 'live' };
  if (status === 'suspended') return { key: 'suspended', word: 'Suspended', tone: 'bad' };
  // "Suspended" stays for an account; a website or app is stopped.
  if (status === 'stopped') return { key: 'stopped', word: 'Stopped', tone: 'bad' };
  if (renewsAt && isPastDay(renewsAt, now)) return { key: 'past_renewal', word: 'Renewal overdue', tone: 'bad' };

  const shares = (input.storage ?? [])
    .filter((row) => row.usedMb !== null && row.limitMb !== null && row.limitMb > 0)
    .map((row) => row.usedMb! / row.limitMb!);
  if (shares.some((share) => share >= 1)) return { key: 'over_storage', word: 'Storage full', tone: 'warn' };
  if (shares.some((share) => share >= NEAR_STORAGE)) return { key: 'near_storage', word: 'Nearly full', tone: 'warn' };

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
  if (input.unansweredSince !== undefined) {
    return {
      key: 'unknown',
      word: input.unansweredSince ? `Not checked since ${formatShortDate(input.unansweredSince)}` : 'Not checked yet',
      tone: 'neutral',
    };
  }
  return { key: 'active', word: 'Active', tone: 'good' };
}

// ── What the token may do ───────────────────────────────────────────────────

/**
 * The privileges the token needs, and no others, with what each one lets the
 * console do, in the words the settings page uses.
 */
export const NEEDED_PRIVILEGES = [
  { key: 'basic-whm-functions', does: 'Say what this token may do' },
  { key: 'list-accts', does: 'See the accounts on the server and their usage' },
  { key: 'acct-summary', does: 'Read one account’s details' },
  { key: 'list-pkgs', does: 'List the plans an account can be put on' },
  { key: 'create-acct', does: 'Create hosting accounts' },
  { key: 'suspend-acct', does: 'Suspend and resume accounts' },
  { key: 'upgrade-account', does: 'Move an account to another plan' },
  { key: 'kill-acct', does: 'Remove accounts' },
  { key: 'cpanel-api', does: 'Add, reset, resize and remove mailboxes' },
  { key: 'create-user-session', does: 'Open cPanel for staff and clients without a second sign-in' },
] as const;

/** Privileges that let a token do far more than the console needs. */
const TOO_BROAD: Record<string, string> = {
  all: 'every privilege the reseller has',
  passwd: 'changing an account’s password, which lets the holder sign in as that account',
  'manage-api-tokens': 'making new tokens, which lets the holder step outside these limits',
};

export type CapabilityReport = {
  /** The privilege keys the server says are granted. */
  granted: string[];
  /** Each privilege the console uses, and whether this token has it. */
  rows: { key: string; does: string; granted: boolean }[];
  /** One sentence saying how much of that is granted. */
  summary: string;
  can: string[];
  cannot: string[];
  /** Sentences about privileges the token should not have. */
  tooBroad: string[];
  /** Whether Open cPanel can be offered. */
  sessions: boolean;
  /** Whether mailboxes can be managed at all: cpanel-api with list-accts. */
  mailboxes: boolean;
};

/**
 * What a token may do, in words, from the privileges the server lists. "all"
 * grants everything and is reported as too broad. Mailbox calls need both
 * cpanel-api and list-accts, because the documentation names one and its
 * chart the other.
 */
export function describePrivileges(granted: readonly string[]): CapabilityReport {
  const has = (key: string) => granted.includes('all') || granted.includes(key);
  const can: string[] = [];
  const cannot: string[] = [];
  const rows = NEEDED_PRIVILEGES.map((privilege) => {
    const allowed = privilege.key === 'cpanel-api' ? has('cpanel-api') && has('list-accts') : has(privilege.key);
    (allowed ? can : cannot).push(privilege.does);
    return { key: privilege.key, does: privilege.does, granted: allowed };
  });
  const tooBroad = Object.entries(TOO_BROAD)
    .filter(([key]) => granted.includes(key))
    .map(([key, what]) => `It has ${key}: ${what}.`);
  const missing = rows.filter((row) => !row.granted).map((row) => row.key);
  const summary =
    missing.length === 0
      ? 'It can do everything the console uses.'
      : can.length === 0
        ? 'It can do nothing the console uses.'
        : `It can do ${can.length} of the ${rows.length} things the console uses. Without ${listWords(missing)}, ${
            missing.length === 1 ? 'that is' : 'those are'
          } left off the console’s screens.`;
  return {
    granted: [...granted],
    rows,
    summary,
    can,
    cannot,
    tooBroad,
    sessions: has('create-user-session'),
    mailboxes: has('cpanel-api') && has('list-accts'),
  };
}

/** "a", "a and b", "a, b and c". */
function listWords(words: readonly string[]): string {
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

// ── Redaction ───────────────────────────────────────────────────────────────

const REDACTED = '[redacted]';

/**
 * Takes out of any text that might be logged: the given secrets wherever they
 * appear, an Authorization header's value, a cPanel session address and its
 * session key, and any password, token or session parameter. Whatever the
 * server sent back goes through this before a log line is written.
 */
export function redact(text: string, secrets: readonly (string | null | undefined)[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join(REDACTED);
  }
  return out
    .replace(/(authorization["']?\s*[:=]\s*["']?)(?:whm|bearer|basic|cpanel)\s+[^\s"',}]+/gi, `$1${REDACTED}`)
    .replace(/\b(whm|cpanel)\s+[a-z0-9_.-]+:[^\s"',}]+/gi, `$1 ${REDACTED}`)
    .replace(/cpsess\d+/gi, `cpsess${REDACTED}`)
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

/** The kinds New service makes. Hosting and email-only are both a cPanel account. */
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
export function isStorefront(row: { provider: string | null; hostingAccount?: unknown }): boolean {
  return row.provider === STOREFRONT && !row.hostingAccount;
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
export const NEEDS_ATTENTION: readonly ServiceStateKey[] = ['failed', 'suspended', 'stopped', 'past_renewal', 'over_storage'];

/** How much storage a mailbox may be given, in MB: 1, 2, 5 and 10 GB. */
export const MAILBOX_SIZES_MB = [1024, 2048, 5120, 10240] as const;

/**
 * The sizes a mailbox may be given on a plan whose largest mailbox is
 * `largestMb` (null for no limit). When even the smallest is too big, the
 * plan's own limit is the one choice.
 */
export function mailboxSizes(largestMb: number | null): number[] {
  const fitting = MAILBOX_SIZES_MB.filter((size) => largestMb === null || size <= largestMb);
  if (fitting.length > 0) return fitting;
  return largestMb && largestMb > 0 ? [Math.floor(largestMb)] : [];
}

/**
 * Whether what was typed to confirm a removal is the thing being removed.
 * Case and spaces round it are forgiven; the point is that someone read it.
 */
export function typedMatches(typed: string, expected: string): boolean {
  const plain = (value: string) => value.trim().toLowerCase();
  return plain(typed) !== '' && plain(typed) === plain(expected);
}

/** "1.2 GB of 5 GB", "300 MB", or null when nothing is known. */
export function storageWords(usedMb: number | null, limitMb: number | null): string | null {
  if (usedMb === null && limitMb === null) return null;
  if (usedMb === null) return `${formatMegabytes(limitMb)} allowed`;
  if (limitMb === null) return `${formatMegabytes(usedMb)} used`;
  return `${formatMegabytes(usedMb)} of ${formatMegabytes(limitMb)}`;
}

/** The share of a limit used, 0 to 1, or null when there is no limit to measure against. */
export function storageShare(usedMb: number | null, limitMb: number | null): number | null {
  if (usedMb === null || limitMb === null || limitMb <= 0) return null;
  return Math.min(1, usedMb / limitMb);
}

/**
 * Who it is for, typed beside a new mailbox for our own record: one line,
 * at most 80 characters, nothing that looks like markup.
 */
export function cleanNote(text: string): string {
  return text.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

// ── The portal ──────────────────────────────────────────────────────────────

/** How long a portal password given again counts for (rule 12). */
export const REAUTH_MINUTES = 15;

/** Whether a session proved its password recently enough to reset, remove or open cPanel. */
export function recentlyConfirmed(reauthAt: Date | null | undefined, now: Date): boolean {
  if (!reauthAt) return false;
  const age = now.getTime() - reauthAt.getTime();
  return age >= 0 && age < REAUTH_MINUTES * 60_000;
}

/**
 * The limits on what one portal contact does to services (rule 16), counted
 * per contact in RateLimitHit by a check that refuses when it cannot count.
 */
export const PORTAL_LIMITS = {
  changes: { bucket: 'portal-service-change', limit: 20, windowMinutes: 60 },
  removals: { bucket: 'portal-service-removal', limit: 5, windowMinutes: 24 * 60 },
  cpanel: { bucket: 'portal-service-cpanel', limit: 10, windowMinutes: 60 },
  password: { bucket: 'portal-service-password', limit: 5, windowMinutes: 15 },
} as const;

/** The states that put a service in front of the client: theirs to act on or ask about. */
export const NEEDS_CLIENT: readonly ServiceStateKey[] = ['suspended', 'stopped', 'past_renewal', 'over_storage'];

/**
 * Who may manage a service in the portal: the main contact always, a
 * colleague when the main contact has given them the switch.
 */
export function contactMayManage(contact: { isPrimary: boolean; canManageServices: boolean }): boolean {
  return contact.isPrimary || contact.canManageServices;
}

/**
 * A plan's name as a client reads it: the server's "ubunifu_business" is
 * "Business". The reseller's prefix is ours, not theirs, and so are the
 * underscores.
 */
export function planWords(plan: string | null): string | null {
  if (!plan) return null;
  const words = plan.replace(/^[a-z0-9]+_(?=.)/i, '').replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : null;
}

/** Who looks after a service, as the Services table says it. */
export function lookedAfterBy(selfService: boolean): string {
  return selfService ? 'You and Ubunifu' : 'Ubunifu';
}

/**
 * What a client is told when the server says no. The server's own sentence
 * is passed on only where it is about what they typed (invalid, conflict);
 * anything else is said in our words, since it is about the server or the
 * token, which are ours to fix.
 */
/**
 * Why a page could not read the server, for a client. Nothing was being
 * changed, so it says nothing about changes or requests, and never the
 * server's own words.
 */
export function clientReadSentence(problem: string): string {
  return problem === 'unreachable'
    ? 'The server that holds your email is not answering just now.'
    : 'The server did not give us your account just now.';
}

export function clientProblemSentence(result: { problem: string; detail?: string }): string {
  const said = result.detail?.trim();
  switch (result.problem) {
    case 'invalid':
      return said ? `That was not accepted: ${/[.!?]$/.test(said) ? said : `${said}.`}` : 'That was not accepted. Check what you typed and try again.';
    case 'conflict':
      return said ? `That is already taken: ${/[.!?]$/.test(said) ? said : `${said}.`}` : 'That is already taken. Choose another.';
    case 'unreachable':
      return 'The server that holds your email is not answering just now. Nothing was changed. Try again in a few minutes.';
    case 'not_found':
      return 'The server could not find that. Reload the page to see how things stand now.';
    default:
      return 'This could not be done from here just now. Nothing was changed. Raise a request and we will do it for you.';
  }
}

/**
 * One mailbox's state, in the same words as a service's: storage first,
 * then whether anyone can sign in to it.
 */
export function mailboxState(box: { usedBytes: number | null; quotaBytes: number | null; signInStopped: boolean }): ServiceState {
  const share = storageShare(box.usedBytes, box.quotaBytes);
  if (share !== null && share >= 1) return { key: 'over_storage', word: 'Storage full', tone: 'warn' };
  if (box.signInStopped) return { key: 'active', word: 'Sign-in stopped', tone: 'neutral' };
  if (share !== null && share >= NEAR_STORAGE) return { key: 'near_storage', word: 'Nearly full', tone: 'warn' };
  return { key: 'active', word: 'Active', tone: 'good' };
}
