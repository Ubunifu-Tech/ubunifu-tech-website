import 'server-only';
import { readProtectedDomains } from '@/lib/console/service-rules';
import type { AppPlatformClient, AppPlatformName, ProviderResult } from './types';
import { vercelClient } from './vercel';

/**
 * Where the outside systems the console talks to are reached from: Vercel
 * for websites (vercel.ts) and the domain registrar (godaddy.ts). Railway
 * and a payment gateway will follow.
 */

const NOT_CONFIGURED: ProviderResult<never> = { ok: false, problem: 'not_configured' };

const unconfiguredPlatform = new Proxy({} as AppPlatformClient, {
  // Not `then`, or awaiting the client itself would never settle.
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
 * Our own domains, which no service is ever recorded on and whose DNS is
 * never changed from here (PROTECTED_DOMAINS, ours by default): staff sign
 * in with a link sent to a mailbox there.
 */
export function protectedDomains(): string[] {
  return readProtectedDomains(process.env.PROTECTED_DOMAINS);
}
