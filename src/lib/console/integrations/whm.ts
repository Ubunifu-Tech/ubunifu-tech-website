import 'server-only';
import { randomInt } from 'node:crypto';
import {
  generatePassword,
  parseBytes,
  parseCount,
  parseMegabytes,
  redact,
  serverFlag,
} from '@/lib/console/service-rules';
import type {
  Account,
  Capabilities,
  HostingProvider,
  Mailbox,
  MailSettings,
  Plan,
  ProviderProblem,
  ProviderResult,
  Usage,
} from './types';

/**
 * The cPanel and WHM server, through WHM's JSON API with an API token: what
 * to send for each HostingProvider call, and how to read what comes back.
 * Nothing here decides whether a call is allowed; the services do that. The
 * shapes come from cPanel's published API description (research, section 7)
 * and have not yet been run against a live server: the plan's section 8 is
 * where that happens, and integrations/fake-whm.ts answers in the same shapes
 * so the reading below is what the checks exercise.
 *
 * WHM_API_TOKEN is read here and nowhere else. It goes into one header on one
 * kind of request and is taken out of anything logged. Every call is a POST
 * with its parameters in the body, never in the address, because an address
 * ends up in the server's access log and some of these carry a password.
 */

export const READ_TIMEOUT_MS = 15_000;
/** Creating and removing an account can take the server a while. */
export const LONG_TIMEOUT_MS = 90_000;
const DEFAULT_PORT = 2087;

export type WhmConfig = { host: string; port: number; username: string; token: string };

/** fetch, or the stand-in for it. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Which WHM variables are set, for the settings page: never the token itself,
 * only whether there is one. `problems` names what is missing or misread.
 */
export function whmSettings(): {
  host: string | null;
  port: number;
  username: string | null;
  tokenSet: boolean;
  problems: string[];
} {
  const host = process.env.WHM_HOST?.trim() || null;
  const username = process.env.WHM_USERNAME?.trim() || null;
  const tokenSet = Boolean(process.env.WHM_API_TOKEN?.trim());
  const portText = process.env.WHM_PORT?.trim() ?? '';
  const port = portText === '' ? DEFAULT_PORT : Number(portText);
  const problems: string[] = [];
  if (!host) problems.push('WHM_HOST is not set.');
  else if (!/^[a-z0-9.-]+$/i.test(host)) {
    problems.push('WHM_HOST should be the server’s name alone, such as server123.example.com, with no https:// or port.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65_535) problems.push('WHM_PORT should be a port number, or empty for 2087.');
  if (!username) problems.push('WHM_USERNAME is not set.');
  if (!tokenSet) problems.push('WHM_API_TOKEN is not set.');
  return { host, port: Number.isInteger(port) ? port : DEFAULT_PORT, username, tokenSet, problems };
}

/** The provider for the real server named in the environment, or null when it is not all there. */
export function whmFromEnv(fetchImpl: FetchLike = fetch): HostingProvider | null {
  const settings = whmSettings();
  const token = process.env.WHM_API_TOKEN?.trim();
  if (settings.problems.length > 0 || !settings.host || !settings.username || !token) return null;
  return createWhm({ host: settings.host, port: settings.port, username: settings.username, token }, fetchImpl);
}

// ── Reading an answer ───────────────────────────────────────────────────────

type Answer = { data: unknown; reason: string };

const UNRECOGNISED = 'The server answered in a way the console does not recognise.';

/**
 * Which problem a server's refusal is, from its sentence. The documentation
 * gives the words for a missing privilege and an account that does not
 * exist; the rest are read generously, and anything not recognised is
 * `invalid` with the server's own sentence beside it.
 */
export function classifyReason(reason: string): ProviderProblem {
  // A wrong port or a function the server does not have.
  if (/unknown app|function not found|not a valid (api )?function/i.test(reason)) return 'refused';
  // A reseller is told about someone else's account as if it did not exist;
  // a session for one is refused with "permission ... for the user".
  if (/do not have permission to [^.]*\bfor the user\b/i.test(reason)) return 'not_found';
  if (/permission denied|required privileges|not permitted|access denied|not authori[sz]ed/i.test(reason)) {
    return 'not_allowed';
  }
  if (/does not exist|doesn.t exist|no such|could not find|cannot find|not found|do not have an? [a-z ]*account named/i.test(reason)) {
    return 'not_found';
  }
  if (/already|is taken|in use|conflict|not available|exists/i.test(reason)) return 'conflict';
  return 'invalid';
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** A field whatever its case: listpkgs writes QUOTA, MAXPOP. */
function field(row: Record<string, unknown>, name: string): unknown {
  if (name in row) return row[name];
  const lower = name.toLowerCase();
  const key = Object.keys(row).find((candidate) => candidate.toLowerCase() === lower);
  return key === undefined ? undefined : row[key];
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function split(address: string): { local: string; domain: string } | null {
  const lower = address.trim().toLowerCase();
  const at = lower.lastIndexOf('@');
  if (at <= 0 || at === lower.length - 1) return null;
  return { local: lower.slice(0, at), domain: lower.slice(at + 1) };
}

const NOT_AN_ADDRESS = { ok: false as const, problem: 'invalid' as const, detail: 'That is not a whole email address.' };

function toAccount(raw: unknown): Account | null {
  const row = record(raw);
  const username = text(row?.user);
  const domain = text(row?.domain);
  if (!row || !username || !domain) return null;
  const reason = text(row.suspendreason);
  const started = Number(row.unix_startdate);
  const email = text(row.email);
  return {
    username,
    domain,
    plan: text(row.plan),
    contactEmail: email && email.includes('@') ? email : null,
    suspended: serverFlag(row.suspended),
    suspendedReason: serverFlag(row.suspended) && reason && reason !== 'not suspended' ? reason : null,
    diskUsedMb: parseMegabytes(row.diskused),
    diskLimitMb: parseMegabytes(row.disklimit),
    mailboxLimit: parseCount(row.maxpop),
    createdAt: Number.isFinite(started) && started > 0 ? new Date(started * 1000) : null,
  };
}

// ── The provider ────────────────────────────────────────────────────────────

export function createWhm(config: WhmConfig, fetchImpl: FetchLike = fetch): HostingProvider {
  const base = `https://${config.host}:${config.port}/json-api/`;
  const secrets = [config.token, `${config.username}:${config.token}`];

  function fail(
    fn: string,
    problem: ProviderProblem,
    detail?: string,
    /** Values sent with this call that must not come back out, such as a mailbox password. */
    sent: readonly string[] = [],
  ): { ok: false; problem: ProviderProblem; detail?: string } {
    const said = detail ? redact(detail, [...secrets, ...sent]).replace(/\s+/g, ' ').trim().slice(0, 300) : undefined;
    // What is logged is the function, the problem and the server's sentence,
    // redacted. Never the parameters, which can hold a password, and never
    // the body, which can hold a session address.
    console.warn(`[whm] ${fn}: ${problem}${said ? `: ${said}` : ''}`);
    return said ? { ok: false, problem, detail: said } : { ok: false, problem };
  }

  async function call(
    fn: string,
    params: Record<string, string | number> = {},
    timeoutMs = READ_TIMEOUT_MS,
  ): Promise<ProviderResult<Answer>> {
    const body = new URLSearchParams({ 'api.version': '1' });
    for (const [name, value] of Object.entries(params)) body.set(name, String(value));
    // A server that repeats a password in its refusal must not have it logged
    // or shown: whatever was sent as one is taken out of the sentence.
    const sent = typeof params.password === 'string' ? [params.password] : [];

    let response: Response;
    try {
      response = await fetchImpl(`${base}${fn}`, {
        method: 'POST',
        headers: {
          Authorization: `whm ${config.username}:${config.token}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
        cache: 'no-store',
        // A redirect would carry the token, and for some calls a password,
        // somewhere this code did not choose.
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      return fail(
        fn,
        'unreachable',
        name === 'TimeoutError' || name === 'AbortError'
          ? `The server did not answer within ${Math.round(timeoutMs / 1000)} seconds.`
          : undefined,
      );
    }

    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = record(JSON.parse(await response.text()));
    } catch {
      parsed = null;
    }
    const metadata = record(parsed?.metadata);
    // createacct, suspendacct and others put free text here, and createacct's
    // holds the new account's password. It is dropped unread.
    if (metadata) delete metadata.output;

    if (!metadata) {
      // A bad, expired or blocked token is widely reported as 403 with a body
      // that is not the usual shape. Not documented: see the plan, section 8.
      if (response.status === 401 || response.status === 403) return fail(fn, 'refused', undefined, sent);
      return fail(fn, 'unreachable', response.ok ? UNRECOGNISED : `The server answered with HTTP ${response.status}.`, sent);
    }
    const reason = text(metadata.reason) ?? '';
    if (!serverFlag(metadata.result)) {
      return fail(fn, reason ? classifyReason(reason) : response.status === 403 ? 'refused' : 'invalid', reason || undefined, sent);
    }
    return { ok: true, value: { data: parsed?.data, reason } };
  }

  /**
   * A cPanel function, run as the account's user through WHM. Both levels
   * must say yes: WHM's metadata, then cPanel's own status. The documentation
   * does not say whether a failed cPanel function also sets WHM's result to 0,
   * so either is read as a failure.
   */
  async function uapi(
    username: string,
    module: string,
    func: string,
    params: Record<string, string | number> = {},
  ): Promise<ProviderResult<unknown>> {
    const name = `${module}::${func}`;
    const answered = await call('uapi_cpanel', {
      'cpanel.user': username.toLowerCase(),
      'cpanel.module': module,
      'cpanel.function': func,
      ...params,
    });
    if (!answered.ok) return answered;
    const data = record(answered.value.data);
    const result = record(data?.uapi) ?? (data && 'status' in data ? data : null);
    if (!result) return fail(name, 'unreachable', UNRECOGNISED);
    if (!serverFlag(result.status)) {
      const errors = Array.isArray(result.errors) ? result.errors.filter((line) => typeof line === 'string').join(' ') : '';
      const sent = typeof params.password === 'string' ? [params.password] : [];
      return fail(name, errors ? classifyReason(errors) : 'invalid', errors || undefined, sent);
    }
    return { ok: true, value: result.data };
  }

  async function nothing(answer: Promise<ProviderResult<unknown>>): Promise<ProviderResult<null>> {
    const result = await answer;
    return result.ok ? { ok: true, value: null } : result;
  }

  const provider: HostingProvider = {
    async capabilities(): Promise<ProviderResult<Capabilities>> {
      const answered = await call('myprivs');
      if (!answered.ok) return answered;
      const data = record(answered.value.data);
      // Documented as privileges[0], a map of name to 0 or 1. A map in place
      // of the list is read the same.
      const list = data?.privileges;
      const map = record(Array.isArray(list) ? list[0] : list);
      if (!map) return fail('myprivs', 'unreachable', UNRECOGNISED);
      return {
        ok: true,
        value: { privileges: Object.keys(map).filter((key) => serverFlag(map[key])).sort() },
      };
    },

    async listPlans(): Promise<ProviderResult<Plan[]>> {
      const answered = await call('listpkgs', { want: 'creatable' });
      if (!answered.ok) return answered;
      const data = answered.value.data;
      const rows = Array.isArray(record(data)?.pkg) ? (record(data)!.pkg as unknown[]) : Array.isArray(data) ? data : null;
      if (!rows) return fail('listpkgs', 'unreachable', UNRECOGNISED);
      const plans = rows.flatMap((raw): Plan[] => {
        const row = record(raw);
        const name = row ? text(field(row, 'name')) : null;
        if (!row || !name) return [];
        return [
          {
            name,
            diskMb: parseMegabytes(field(row, 'QUOTA')),
            bandwidthMb: parseMegabytes(field(row, 'BWLIMIT')),
            mailboxLimit: parseCount(field(row, 'MAXPOP')),
            mailboxQuotaMb: parseMegabytes(field(row, 'MAX_EMAILACCT_QUOTA')),
          },
        ];
      });
      return { ok: true, value: plans.sort((a, b) => a.name.localeCompare(b.name)) };
    },

    async listAccounts(): Promise<ProviderResult<Account[]>> {
      const answered = await call('listaccts', {
        want: 'user,domain,plan,email,suspended,suspendreason,diskused,disklimit,maxpop,unix_startdate',
      });
      if (!answered.ok) return answered;
      const data = record(answered.value.data);
      // A reseller with no accounts may be answered with no list at all.
      const rows = Array.isArray(data?.acct) ? (data!.acct as unknown[]) : [];
      return { ok: true, value: rows.flatMap((row) => toAccount(row) ?? []) };
    },

    async getAccount(username: string): Promise<ProviderResult<Account>> {
      const answered = await call('accountsummary', { user: username.toLowerCase() });
      if (!answered.ok) return answered;
      const rows = record(answered.value.data)?.acct;
      const account = Array.isArray(rows) ? toAccount(rows[0]) : null;
      if (!account) return fail('accountsummary', 'not_found');
      return { ok: true, value: account };
    },

    async createAccount(input): Promise<ProviderResult<Account>> {
      const username = input.username.trim().toLowerCase();
      const domain = input.domain.trim().toLowerCase();
      const free = await call('verify_new_username', { user: username });
      if (!free.ok) return free;

      // The account's own password is made here and dropped: nobody signs in
      // to cPanel with it. Staff and clients open cPanel through a session.
      const created = await call(
        'createacct',
        {
          username,
          domain,
          plan: input.plan,
          contactemail: input.contactEmail,
          password: generatePassword(randomInt),
        },
        LONG_TIMEOUT_MS,
      );
      if (!created.ok) return created;
      const data = record(created.value.data);
      return {
        ok: true,
        value: {
          username,
          domain,
          plan: text(data?.package) ?? input.plan,
          contactEmail: input.contactEmail,
          suspended: false,
          suspendedReason: null,
          diskUsedMb: 0,
          diskLimitMb: null,
          mailboxLimit: null,
          createdAt: new Date(),
        },
      };
    },

    async setSuspended(username, suspended, reason) {
      const user = username.toLowerCase();
      const answered = suspended
        ? await call('suspendacct', reason ? { user, reason: reason.slice(0, 200) } : { user })
        : await call('unsuspendacct', { user });
      return answered.ok ? { ok: true, value: { suspended } } : answered;
    },

    async changePlan(username, plan) {
      const answered = await call('changepackage', { user: username.toLowerCase(), pkg: plan });
      if (!answered.ok) return answered;
      return provider.getAccount(username);
    },

    async removeAccount(username) {
      return nothing(call('removeacct', { username: username.toLowerCase() }, LONG_TIMEOUT_MS));
    },

    async listMailDomains(username) {
      const answered = await uapi(username, 'Email', 'list_mail_domains');
      if (!answered.ok) return answered;
      if (!Array.isArray(answered.value)) return fail('Email::list_mail_domains', 'unreachable', UNRECOGNISED);
      const domains = answered.value.flatMap((row) => {
        const name = typeof row === 'string' ? row : text(record(row)?.domain);
        return name ? [name.toLowerCase()] : [];
      });
      return { ok: true, value: domains };
    },

    async listMailboxes(username) {
      const answered = await uapi(username, 'Email', 'list_pops_with_disk');
      if (!answered.ok) return answered;
      if (!Array.isArray(answered.value)) return fail('Email::list_pops_with_disk', 'unreachable', UNRECOGNISED);
      const user = username.toLowerCase();
      const mailboxes = answered.value.flatMap((raw): Mailbox[] => {
        const row = record(raw);
        const address = text(row?.email) ?? text(row?.login);
        // The account's own system mailbox is listed as "Main Account", with
        // the cPanel username as its login. It is not anyone's mailbox.
        if (!row || !address || !address.includes('@') || text(row.login) === user) return [];
        const quota = parseBytes(row._diskquota);
        return [
          {
            address: address.toLowerCase(),
            usedBytes: parseBytes(row._diskused),
            quotaBytes: quota === 0 ? null : quota,
            signInStopped: serverFlag(row.suspended_login),
            incomingStopped: serverFlag(row.suspended_incoming),
          },
        ];
      });
      return { ok: true, value: mailboxes };
    },

    async createMailbox(username, input) {
      const parts = split(input.address);
      if (!parts) return NOT_AN_ADDRESS;
      return nothing(
        uapi(username, 'Email', 'add_pop', {
          email: parts.local,
          domain: parts.domain,
          password: input.password,
          quota: input.quotaMb,
          send_welcome_email: 0,
        }),
      );
    },

    async setMailboxPassword(username, address, password) {
      const parts = split(address);
      if (!parts) return NOT_AN_ADDRESS;
      return nothing(uapi(username, 'Email', 'passwd_pop', { email: parts.local, domain: parts.domain, password }));
    },

    async setMailboxQuota(username, address, quotaMb) {
      const parts = split(address);
      if (!parts) return NOT_AN_ADDRESS;
      return nothing(uapi(username, 'Email', 'edit_pop_quota', { email: parts.local, domain: parts.domain, quota: quotaMb }));
    },

    async setMailboxSignIn(username, address, allowed) {
      const parts = split(address);
      if (!parts) return NOT_AN_ADDRESS;
      return nothing(
        uapi(username, 'Email', allowed ? 'unsuspend_login' : 'suspend_login', { email: `${parts.local}@${parts.domain}` }),
      );
    },

    async removeMailbox(username, address) {
      const parts = split(address);
      if (!parts) return NOT_AN_ADDRESS;
      return nothing(uapi(username, 'Email', 'delete_pop', { email: parts.local, domain: parts.domain }));
    },

    async mailSettings(username, address): Promise<ProviderResult<MailSettings>> {
      const parts = split(address);
      if (!parts) return NOT_AN_ADDRESS;
      const answered = await uapi(username, 'Email', 'get_client_settings', { account: `${parts.local}@${parts.domain}` });
      if (!answered.ok) return answered;
      const row = record(answered.value);
      const inboxHost = text(row?.inbox_host);
      const smtpHost = text(row?.smtp_host);
      if (!row || !inboxHost || !smtpHost) return fail('Email::get_client_settings', 'unreachable', UNRECOGNISED);
      return {
        ok: true,
        value: {
          username: text(row.inbox_username) ?? `${parts.local}@${parts.domain}`,
          incoming: {
            protocol: (text(row.inbox_service) ?? 'imap').toUpperCase(),
            host: inboxHost,
            port: parseCount(row.inbox_port),
            insecurePort: parseCount(row.inbox_insecure_port),
          },
          outgoing: {
            host: smtpHost,
            port: parseCount(row.smtp_port),
            insecurePort: parseCount(row.smtp_insecure_port),
          },
        },
      };
    },

    async usage(username): Promise<ProviderResult<Usage>> {
      const answered = await uapi(username, 'StatsBar', 'get_stats', { display: 'diskusage|emailaccounts' });
      if (!answered.ok) return answered;
      if (!Array.isArray(answered.value)) return fail('StatsBar::get_stats', 'unreachable', UNRECOGNISED);
      const rows = answered.value.flatMap((row): Record<string, unknown>[] => {
        const read = record(row);
        return read ? [read] : [];
      });
      const disk = rows.find((row) => row.id === 'diskusage');
      const mail = rows.find((row) => row.id === 'emailaccounts');
      // Disk is given with its units, MB as documented; GB is read too.
      const scale = /^g/i.test(String(disk?.units ?? '')) ? 1024 : 1;
      const inMb = (value: unknown) => {
        const parsed = parseMegabytes(value);
        return parsed === null ? null : parsed * scale;
      };
      return {
        ok: true,
        value: {
          diskUsedMb: disk ? inMb(disk._count) : null,
          diskLimitMb: disk ? inMb(disk._max) : null,
          mailboxes: mail ? parseCount(mail._count) : null,
          mailboxLimit: mail ? parseCount(mail._max) : null,
        },
      };
    },

    async openControlPanel(username) {
      const answered = await call('create_user_session', { user: username.toLowerCase(), service: 'cpaneld' });
      if (!answered.ok) return answered;
      const url = text(record(answered.value.data)?.url);
      if (!url || !url.startsWith('https://')) return fail('create_user_session', 'unreachable', UNRECOGNISED);
      return { ok: true, value: { url } };
    },
  };
  return provider;
}
