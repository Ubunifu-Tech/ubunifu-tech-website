import 'server-only';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * A stand-in for a WHM server, for a laptop and for the checks. It stands in
 * for fetch, not for the provider: it answers each WHM call in the shapes the
 * research (section 7) gives, so integrations/whm.ts reads its answers with
 * exactly the code that will read a real server's. It knows only the calls
 * whm.ts makes.
 *
 * It starts with two accounts and keeps what is done to it in a file
 * (FAKE_WHM_STATE, by default .next/fake-whm.json), so restarting the dev
 * server does not leave the database pointing at accounts that have vanished.
 * Delete the file to start again.
 *
 * FAKE_WHM_FAULT makes it misbehave, so every state the screens have can be
 * seen: `unreachable` (no answer at all), `refused` (the token is turned
 * away, as a 403 with no WHM answer in it), `slow` (every answer takes eight
 * seconds, inside the fifteen a read waits), `no_sessions` (the token lacks
 * create-user-session, so Open cPanel is refused). Several can be given,
 * separated by commas.
 *
 * Never in production: integrations/index.ts refuses it there, and so does
 * this file.
 */

export const FAKE_HOST = 'stand-in.whm.invalid';
export const FAKE_FAULTS = ['unreachable', 'refused', 'slow', 'no_sessions'] as const;
export type FakeFault = (typeof FAKE_FAULTS)[number];
const SLOW_MS = 8_000;

/** The faults named in FAKE_WHM_FAULT that this stand-in knows. */
export function readFaults(value: string | undefined): FakeFault[] {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part): part is FakeFault => (FAKE_FAULTS as readonly string[]).includes(part));
}

export function defaultStateFile(): string {
  return process.env.FAKE_WHM_STATE?.trim() || join(process.cwd(), '.next', 'fake-whm.json');
}

// ── What it holds ───────────────────────────────────────────────────────────

type FakeMailbox = { usedBytes: number; quotaMb: number; signInStopped: boolean; incomingStopped: boolean };
type FakeAccount = {
  user: string;
  domain: string;
  extraDomains: string[];
  plan: string;
  email: string;
  suspended: boolean;
  suspendReason: string | null;
  suspendTime: number | null;
  startUnix: number;
  /** What the site and everything but mail take up. */
  filesMb: number;
  mailboxes: Record<string, FakeMailbox>;
};
type FakeState = { version: 1; accounts: Record<string, FakeAccount> };

const MB = 1024 * 1024;

/** The plans on the stand-in. Sizes in MB; 'unlimited' as the server writes it. */
const PLANS = [
  { name: 'ubunifu_email', QUOTA: 5120, BWLIMIT: 51200, MAXPOP: 10, MAX_EMAILACCT_QUOTA: 2048 },
  { name: 'ubunifu_business', QUOTA: 20480, BWLIMIT: 'unlimited', MAXPOP: 25, MAX_EMAILACCT_QUOTA: 5120 },
  { name: 'ubunifu_site', QUOTA: 10240, BWLIMIT: 'unlimited', MAXPOP: 'unlimited', MAX_EMAILACCT_QUOTA: 'unlimited' },
] as const;

const NEEDED = [
  'basic-whm-functions',
  'list-accts',
  'acct-summary',
  'list-pkgs',
  'create-acct',
  'suspend-acct',
  'upgrade-account',
  'kill-acct',
  'cpanel-api',
  'create-user-session',
];

/** Which privilege each call needs, as WHM's documentation says. */
const PRIVILEGE: Record<string, string[]> = {
  myprivs: ['basic-whm-functions'],
  listpkgs: ['list-pkgs'],
  listaccts: ['list-accts'],
  accountsummary: ['acct-summary'],
  verify_new_username: ['create-acct'],
  createacct: ['create-acct'],
  suspendacct: ['suspend-acct'],
  unsuspendacct: ['suspend-acct'],
  changepackage: ['upgrade-account'],
  removeacct: ['kill-acct'],
  uapi_cpanel: ['cpanel-api', 'list-accts'],
  create_user_session: ['create-user-session'],
};

/** Mid-December 2026, so "created" dates read sensibly. */
const STARTED = 1_765_000_000;

function initialState(): FakeState {
  const box = (usedMb: number, quotaMb: number, over: Partial<FakeMailbox> = {}): FakeMailbox => ({
    usedBytes: Math.round(usedMb * MB),
    quotaMb,
    signInStopped: false,
    incomingStopped: false,
    ...over,
  });
  return {
    version: 1,
    accounts: {
      mwangaba: {
        user: 'mwangaba',
        domain: 'mwangabakery.example',
        extraDomains: ['mwangacakes.example'],
        plan: 'ubunifu_business',
        email: 'owner@mwangabakery.example',
        suspended: false,
        suspendReason: null,
        suspendTime: null,
        startUnix: STARTED - 200 * 86_400,
        filesMb: 840,
        mailboxes: {
          'info@mwangabakery.example': box(1230, 5120),
          'orders@mwangabakery.example': box(4480, 5120),
          'baraka@mwangabakery.example': box(310, 2048),
          'hello@mwangacakes.example': box(12, 1024, { signInStopped: true }),
        },
      },
      pwanilod: {
        user: 'pwanilod',
        domain: 'pwanilodge.example',
        extraDomains: [],
        plan: 'ubunifu_email',
        email: 'manager@pwanilodge.example',
        suspended: false,
        suspendReason: null,
        suspendTime: null,
        startUnix: STARTED - 40 * 86_400,
        filesMb: 25,
        mailboxes: {
          'reservations@pwanilodge.example': box(1024, 1024),
          'manager@pwanilodge.example': box(220, 2048),
        },
      },
    },
  };
}

// ── The answers ─────────────────────────────────────────────────────────────

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function whm(command: string, data: unknown, result: 0 | 1 = 1, reason = 'OK', raw?: string): Response {
  return json({
    ...(data === undefined ? {} : { data }),
    metadata: { command, reason, result, version: 1, ...(raw ? { output: { raw } } : {}) },
  });
}

/**
 * A cPanel function's answer through uapi_cpanel. A failure keeps WHM's
 * result at 1 with cPanel's status at 0: the documentation does not say which
 * a real server does, and this is the harder case for the reader.
 */
function uapi(data: unknown, errors: string[] | null = null): Response {
  return whm('uapi_cpanel', {
    uapi: { data: errors ? null : data, errors, messages: null, warnings: null, status: errors ? 0 : 1, metadata: {} },
  });
}

const accountDisk = (account: FakeAccount) =>
  account.filesMb + Object.values(account.mailboxes).reduce((sum, box) => sum + box.usedBytes / MB, 0);
const planOf = (account: FakeAccount) => PLANS.find((plan) => plan.name === account.plan) ?? PLANS[0];

function accountRow(account: FakeAccount) {
  const plan = planOf(account);
  return {
    user: account.user,
    domain: account.domain,
    plan: account.plan,
    owner: 'ubunifu',
    email: account.email,
    suspended: account.suspended ? 1 : 0,
    suspendreason: account.suspended ? (account.suspendReason ?? 'Suspended') : 'not suspended',
    suspendtime: account.suspendTime,
    diskused: `${Math.round(accountDisk(account))}M`,
    disklimit: `${plan.QUOTA}M`,
    startdate: new Date(account.startUnix * 1000).toUTCString(),
    unix_startdate: account.startUnix,
    maxpop: String(plan.MAXPOP),
    max_emailacct_quota: String(plan.MAX_EMAILACCT_QUOTA),
  };
}

const sleep = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

export function createFakeWhm(options: { stateFile?: string; faults?: FakeFault[]; slowMs?: number } = {}) {
  if (process.env.VERCEL_ENV === 'production') {
    throw new Error('The stand-in WHM server is never used in production.');
  }
  const stateFile = options.stateFile ?? defaultStateFile();
  const faults = new Set(options.faults ?? []);

  function load(): FakeState {
    try {
      const state = JSON.parse(readFileSync(stateFile, 'utf8')) as FakeState;
      if (state.version === 1 && state.accounts) return state;
    } catch {
      // No file yet, or one this version cannot read: start again.
    }
    const fresh = initialState();
    save(fresh);
    return fresh;
  }

  function save(state: FakeState) {
    mkdirSync(dirname(stateFile), { recursive: true });
    const temporary = `${stateFile}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(state, null, 2));
    renameSync(temporary, stateFile);
  }

  return async function fakeFetch(input: string, init: RequestInit): Promise<Response> {
    if (faults.has('unreachable')) throw new TypeError('fetch failed');
    if (faults.has('slow')) await sleep(options.slowMs ?? SLOW_MS, init.signal);

    const url = new URL(input);
    const fn = url.pathname.replace(/^\/json-api\//, '');
    const auth = new Headers(init.headers).get('authorization') ?? '';
    if (faults.has('refused') || !/^whm [^\s:]+:\S+$/.test(auth)) {
      // What a refused token is widely reported to get: 403 and no WHM answer.
      return json({ cpanelresult: { apiversion: 2, error: 'Access denied', data: { reason: 'Access denied', result: '0' } } }, 403);
    }
    if (init.method !== 'POST') {
      return whm(fn, undefined, 0, 'The stand-in answers POST only, so that no password travels in an address.');
    }
    if (url.search) return whm(fn, undefined, 0, 'The stand-in reads parameters from the body only.');
    const params = new URLSearchParams(typeof init.body === 'string' ? init.body : '');
    if (params.get('api.version') !== '1') return whm(fn, undefined, 0, 'api.version=1 is required.');

    const granted = NEEDED.filter((key) => !(key === 'create-user-session' && faults.has('no_sessions')));
    const needs = PRIVILEGE[fn];
    if (!needs) return whm(fn, undefined, 0, `Unknown app (“${fn}”) requested for this version (1) of the API.`);
    if (!needs.every((key) => granted.includes(key))) {
      return whm(fn, undefined, 0, `Permission denied: You do not have the required privileges to run “${fn}”.`);
    }

    const state = load();
    const param = (name: string) => params.get(name)?.trim() ?? '';
    const find = (user: string) => state.accounts[user.toLowerCase()];
    const missing = (user: string) => whm(fn, undefined, 0, `The “${user}” account does not exist.`);

    switch (fn) {
      case 'myprivs':
        return whm(fn, { privileges: [Object.fromEntries(NEEDED.map((key) => [key, granted.includes(key) ? 1 : 0]))] });

      case 'listpkgs':
        return whm(fn, { pkg: PLANS.map((plan) => ({ ...plan, FEATURELIST: 'default', HASSHELL: 'n', CGI: 'y' })) });

      case 'listaccts':
        return whm(fn, { acct: Object.values(state.accounts).map(accountRow) });

      case 'accountsummary': {
        const account = find(param('user'));
        return account ? whm(fn, { acct: [accountRow(account)] }) : missing(param('user'));
      }

      case 'verify_new_username': {
        const user = param('user');
        if (!/^[a-z][a-z0-9]{0,15}$/.test(user) || user.startsWith('test')) {
          return whm(fn, undefined, 0, `“${user}” is not a valid username.`);
        }
        const clash = Object.keys(state.accounts).find((other) => other.slice(0, 8) === user.slice(0, 8));
        if (clash) return whm(fn, undefined, 0, `The username “${user}” conflicts with the existing account “${clash}”.`);
        return whm(fn, undefined, 1, 'OK');
      }

      case 'createacct': {
        const user = param('username');
        const domain = param('domain').toLowerCase();
        const plan = PLANS.find((candidate) => candidate.name === param('plan'));
        if (find(user)) return whm(fn, undefined, 0, `The account “${user}” already exists.`);
        if (Object.values(state.accounts).some((account) => account.domain === domain || account.extraDomains.includes(domain))) {
          return whm(fn, undefined, 0, `The domain “${domain}” already exists on this server.`);
        }
        if (!plan) return whm(fn, undefined, 0, `The package “${param('plan')}” does not exist.`);
        state.accounts[user] = {
          user,
          domain,
          extraDomains: [],
          plan: plan.name,
          email: param('contactemail'),
          suspended: false,
          suspendReason: null,
          suspendTime: null,
          startUnix: Math.floor(Date.now() / 1000),
          filesMb: 0,
          mailboxes: {},
        };
        save(state);
        // The raw output holds the password, as a real server's does, so the
        // checks can prove it is dropped unread.
        return whm(
          fn,
          { ip: '192.0.2.10', nameserver: 'ns1.stand-in.invalid', nameserver2: 'ns2.stand-in.invalid', package: plan.name },
          1,
          'Account Creation Ok',
          `+===================================+\n| New Account Info |\n| Domain: ${domain}\n| UserName: ${user}\n| PassWord: ${param('password')}\n+===================================+`,
        );
      }

      case 'suspendacct':
      case 'unsuspendacct': {
        const account = find(param('user'));
        if (!account) return missing(param('user'));
        account.suspended = fn === 'suspendacct';
        account.suspendReason = account.suspended ? param('reason') || null : null;
        account.suspendTime = account.suspended ? Math.floor(Date.now() / 1000) : null;
        save(state);
        return whm(fn, undefined, 1, 'OK', `${account.suspended ? 'Suspending' : 'Unsuspending'} ${account.user}… Done.`);
      }

      case 'changepackage': {
        const account = find(param('user'));
        if (!account) return missing(param('user'));
        if (!PLANS.some((plan) => plan.name === param('pkg'))) {
          return whm(fn, undefined, 0, `Specified package “${param('pkg')}” does not exist.`);
        }
        account.plan = param('pkg');
        save(state);
        return whm(fn, undefined, 1, 'Account Upgraded/Downgraded', `Changing package to ${account.plan}… Done.`);
      }

      case 'removeacct': {
        const account = find(param('username'));
        if (!account) return missing(param('username'));
        delete state.accounts[account.user];
        save(state);
        return whm(fn, undefined, 1, `${account.user} account removed`, `Removing ${account.user}… Done.`);
      }

      case 'create_user_session': {
        const account = find(param('user'));
        if (!account) return whm(fn, undefined, 0, `You do not have permission to create sessions for the user “${param('user')}”.`);
        const security = `/cpsess${String(Date.now()).slice(-10)}`;
        const session = `${account.user}:${Math.random().toString(36).slice(2, 18)}`;
        return whm(fn, {
          cp_security_token: security,
          expires: Math.floor(Date.now() / 1000) + 900,
          service: param('service'),
          session,
          url: `https://${FAKE_HOST}:2083${security}/login/?session=${session}`,
        }, 1, 'Created session');
      }

      case 'uapi_cpanel':
        return cpanel(state, params, save);
    }
    return whm(fn, undefined, 0, `Unknown app (“${fn}”) requested for this version (1) of the API.`);
  };
}

/** The cPanel functions whm.ts calls, as the account's user. */
function cpanel(state: FakeState, params: URLSearchParams, save: (state: FakeState) => void): Response {
  const user = params.get('cpanel.user') ?? '';
  const account = state.accounts[user.toLowerCase()];
  const call = `${params.get('cpanel.module')}::${params.get('cpanel.function')}`;
  if (!account) return whm('uapi_cpanel', undefined, 0, `The “${user}” account does not exist.`);
  const domains = [account.domain, ...account.extraDomains];
  const plan = planOf(account);
  const local = (params.get('email') ?? '').toLowerCase();
  const domain = (params.get('domain') ?? account.domain).toLowerCase();
  const address = local.includes('@') ? local : `${local}@${domain}`;
  const box = account.mailboxes[address];
  const noSuch = () => uapi(null, [`You do not have an email account named “${address}”.`]);

  switch (call) {
    case 'Email::list_mail_domains':
      return uapi(domains.map((name) => ({ domain: name })));

    case 'Email::list_pops_with_disk':
      return uapi([
        // The account's own system mailbox, which whm.ts must leave out.
        {
          email: 'Main Account', login: account.user, user: account.user, domain: account.domain,
          _diskquota: 0, _diskused: 18_432, diskquota: 'unlimited', diskused: 0.02, diskusedpercent: 0,
          suspended_login: 0, suspended_incoming: 0,
        },
        ...Object.entries(account.mailboxes).map(([name, mailbox]) => {
          const [mailUser, mailDomain] = name.split('@');
          return {
            email: name, login: name, user: mailUser, domain: mailDomain,
            _diskquota: mailbox.quotaMb * MB, _diskused: mailbox.usedBytes,
            diskquota: mailbox.quotaMb === 0 ? 'unlimited' : String(mailbox.quotaMb),
            diskused: Math.round((mailbox.usedBytes / MB) * 100) / 100,
            diskusedpercent: mailbox.quotaMb ? Math.round((mailbox.usedBytes / (mailbox.quotaMb * MB)) * 100) : 0,
            suspended_login: mailbox.signInStopped ? 1 : 0,
            suspended_incoming: mailbox.incomingStopped ? 1 : 0,
          };
        }),
      ]);

    case 'Email::add_pop': {
      const password = params.get('password') ?? '';
      const quota = Number(params.get('quota') ?? 0);
      if (!domains.includes(domain)) return uapi(null, [`The domain “${domain}” does not belong to this account.`]);
      if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(local)) return uapi(null, [`“${local}” is not a valid email account name.`]);
      if (box) return uapi(null, [`The account ${address} already exists!`]);
      if (typeof plan.MAXPOP === 'number' && Object.keys(account.mailboxes).length >= plan.MAXPOP) {
        return uapi(null, ['You have reached the maximum number of email accounts allowed by your plan.']);
      }
      if (typeof plan.MAX_EMAILACCT_QUOTA === 'number' && (quota === 0 || quota > plan.MAX_EMAILACCT_QUOTA)) {
        return uapi(null, [`The quota may not exceed ${plan.MAX_EMAILACCT_QUOTA} MB.`]);
      }
      // The words of a weak-password refusal are not documented; these stand in.
      if (password.length < 12) {
        return uapi(null, ['Sorry, the password you selected cannot be used because it is too weak and would be too easy to guess.']);
      }
      account.mailboxes[address] = { usedBytes: 0, quotaMb: quota, signInStopped: false, incomingStopped: false };
      save(state);
      return uapi(`${local}+${domain}`);
    }

    case 'Email::passwd_pop':
      if (!box) return noSuch();
      if ((params.get('password') ?? '').length < 12) {
        return uapi(null, ['Sorry, the password you selected cannot be used because it is too weak and would be too easy to guess.']);
      }
      return uapi(null);

    case 'Email::edit_pop_quota': {
      if (!box) return noSuch();
      const quota = Number(params.get('quota') ?? 0);
      if (typeof plan.MAX_EMAILACCT_QUOTA === 'number' && (quota === 0 || quota > plan.MAX_EMAILACCT_QUOTA)) {
        return uapi(null, [`The quota may not exceed ${plan.MAX_EMAILACCT_QUOTA} MB.`]);
      }
      box.quotaMb = quota;
      save(state);
      return uapi(null);
    }

    case 'Email::suspend_login':
    case 'Email::unsuspend_login':
      if (!box) return noSuch();
      box.signInStopped = call === 'Email::suspend_login';
      save(state);
      return uapi(null);

    case 'Email::delete_pop':
      if (!box) return noSuch();
      delete account.mailboxes[address];
      save(state);
      return uapi(null);

    case 'Email::get_client_settings': {
      const named = (params.get('account') ?? '').toLowerCase();
      if (!account.mailboxes[named]) return uapi(null, [`You do not have an email account named “${named}”.`]);
      const host = `mail.${named.split('@')[1]}`;
      return uapi({
        account: named, display: named, domain: named.split('@')[1],
        inbox_service: 'imap', inbox_host: host, inbox_port: 993, inbox_insecure_port: 143, inbox_username: named,
        smtp_host: host, smtp_port: 465, smtp_insecure_port: 587, smtp_username: named,
        has_plaintext_authentication: 1, mail_domain: named.split('@')[1],
      });
    }

    case 'StatsBar::get_stats': {
      const wanted = (params.get('display') ?? '').split('|');
      const rows = [];
      if (wanted.includes('diskusage')) {
        rows.push({
          id: 'diskusage', item: 'Disk Space Usage', name: 'disk_usage',
          _count: (Math.round(accountDisk(account) * 100) / 100).toFixed(2), _max: `${plan.QUOTA}.00`,
          count: `${Math.round(accountDisk(account))} MB`, max: `${plan.QUOTA} MB`, units: 'MB',
          percent: Math.round((accountDisk(account) / plan.QUOTA) * 100),
        });
      }
      if (wanted.includes('emailaccounts')) {
        rows.push({
          id: 'emailaccounts', item: 'Email Accounts', name: 'email_accounts',
          _count: String(Object.keys(account.mailboxes).length), _max: String(plan.MAXPOP),
          count: String(Object.keys(account.mailboxes).length), max: String(plan.MAXPOP), percent: 0,
        });
      }
      return uapi(rows);
    }
  }
  return uapi(null, [`The function “${call}” is not available on the stand-in.`]);
}
