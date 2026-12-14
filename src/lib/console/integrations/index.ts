import 'server-only';
import { readProtectedDomains } from '@/lib/console/service-rules';
import { createFakeWhm, defaultStateFile, FAKE_HOST, readFaults, type FakeFault } from './fake-whm';
import type { AppPlatformClient, AppPlatformName, HostingProvider, ProviderProblem, ProviderResult } from './types';
import { vercelClient } from './vercel';
import { createWhm, whmFromEnv, whmSettings } from './whm';

/**
 * Where every outside system the console talks to is reached from. Today
 * that is one hosting server and Vercel; Railway, a registrar and a payment
 * gateway will follow.
 *
 * WHM_HOST names the server. Empty means there is none, and every call says
 * so. "fake" means the stand-in in fake-whm.ts, which is refused when
 * VERCEL_ENV is production.
 */

export type HostingConnection =
  | { kind: 'none' }
  | { kind: 'incomplete'; host: string | null; problems: string[] }
  | { kind: 'fake'; faults: FakeFault[]; stateFile: string }
  | { kind: 'fake_refused' }
  | { kind: 'whm'; host: string; port: number; username: string };

/** What is set, for the settings page. Never the token: only whether there is one. */
export function hostingConnection(): HostingConnection {
  const host = process.env.WHM_HOST?.trim() ?? '';
  if (!host) return { kind: 'none' };
  if (host === 'fake') {
    if (process.env.VERCEL_ENV === 'production') return { kind: 'fake_refused' };
    return { kind: 'fake', faults: readFaults(process.env.FAKE_WHM_FAULT), stateFile: defaultStateFile() };
  }
  const settings = whmSettings();
  if (settings.problems.length > 0 || !settings.host || !settings.username) {
    return { kind: 'incomplete', host: settings.host, problems: settings.problems };
  }
  return { kind: 'whm', host: settings.host, port: settings.port, username: settings.username };
}

const NOT_CONFIGURED: ProviderResult<never> = { ok: false, problem: 'not_configured' };

/** Every call answers not_configured, so a caller needs no second path for "no server". */
const unconfigured = new Proxy({} as HostingProvider, {
  // Not `then`, or awaiting the provider itself would never settle.
  get: (_target, name) => (name === 'then' || typeof name === 'symbol' ? undefined : async () => NOT_CONFIGURED),
});

let fake: { key: string; provider: HostingProvider } | null = null;

/**
 * The provider for a server key. There is one server today, "primary"; the
 * key is a column on HostingAccount so a second is not a migration.
 */
export function hostingProvider(server = 'primary'): HostingProvider {
  if (server !== 'primary') return unconfigured;
  const connection = hostingConnection();
  if (connection.kind === 'fake') {
    // Made once per process and per fault setting; its state is in a file.
    const key = `${connection.stateFile}|${connection.faults.join(',')}`;
    if (fake?.key !== key) {
      const fetchImpl = createFakeWhm({ stateFile: connection.stateFile, faults: connection.faults });
      fake = { key, provider: createWhm({ host: FAKE_HOST, port: 2087, username: 'ubunifu', token: 'stand-in' }, fetchImpl) };
    }
    return fake.provider;
  }
  if (connection.kind !== 'whm') return unconfigured;
  return whmFromEnv() ?? unconfigured;
}

const unconfiguredPlatform = new Proxy({} as AppPlatformClient, {
  get: (_target, name) => (name === 'then' || typeof name === 'symbol' ? undefined : async () => NOT_CONFIGURED),
});

/**
 * The client for a platform that runs websites and apps, and the team or
 * workspace on it. There is one of each today, "primary"; the key is a
 * column on HostedApp so a second is not a migration. Railway answers
 * not_configured until phase 8.
 */
export function appPlatform(platform: AppPlatformName, account = 'primary'): AppPlatformClient {
  if (account !== 'primary') return unconfiguredPlatform;
  if (platform === 'vercel') return vercelClient();
  return unconfiguredPlatform;
}

/**
 * What each problem means, said to staff. `detail`, the server's own
 * sentence, goes after it when there is one. A client is shown `detail` only
 * for invalid and conflict, where it is about what they typed.
 */
export const PROVIDER_PROBLEM: Record<ProviderProblem, string> = {
  not_configured: 'The hosting server is not connected yet. An owner sets it up under Settings, Hosting.',
  refused:
    'The hosting server turned the console away. The API token may have expired or been removed, or WHM_HOST or WHM_PORT may point at the wrong place.',
  not_allowed:
    'The API token is not allowed to do this. An owner can see what it may do under Settings, Hosting, and make a new token with the missing privilege.',
  not_found: 'The hosting server has no such account, or it is not one of ours.',
  conflict: 'That is already taken on the hosting server.',
  invalid: 'The hosting server did not accept that.',
  unreachable:
    'The hosting server did not answer. Try again in a minute. If something was being changed, check whether it went through before trying it again.',
};

/** One sentence for staff: what the problem means, then what the server said. */
export function problemSentence(result: { problem: ProviderProblem; detail?: string }): string {
  const said = result.detail?.trim();
  if (!said) return PROVIDER_PROBLEM[result.problem];
  return `${PROVIDER_PROBLEM[result.problem]} The server said: ${/[.!?]$/.test(said) ? said : `${said}.`}`;
}

/** The domains no account or mailbox is ever made on (WHM_PROTECTED_DOMAINS). */
export function protectedDomains(): string[] {
  return readProtectedDomains(process.env.WHM_PROTECTED_DOMAINS);
}

/**
 * The names clients are given for their mail app and for webmail. MAIL_HOST
 * replaces what the server reports for every mailbox; empty leaves the
 * server's own answer, usually mail.<their domain>. WEBMAIL_URL empty means
 * the server's webmail port.
 */
export function mailNames(): { mailHost: string | null; webmailUrl: string | null } {
  const mailHost = process.env.MAIL_HOST?.trim() || null;
  const explicit = process.env.WEBMAIL_URL?.trim();
  if (explicit) return { mailHost, webmailUrl: explicit };
  const connection = hostingConnection();
  const host = connection.kind === 'whm' ? connection.host : connection.kind === 'fake' ? FAKE_HOST : null;
  return { mailHost, webmailUrl: host ? `https://${host}:2096` : null };
}

/**
 * Where a person signs in to cPanel by hand, for when Open cPanel cannot open
 * it for them: the server's cPanel port. Null with no server.
 */
export function controlPanelSignIn(): string | null {
  const connection = hostingConnection();
  const host = connection.kind === 'whm' ? connection.host : connection.kind === 'fake' ? FAKE_HOST : null;
  return host ? `https://${host}:2083` : null;
}
