import 'server-only';
import { registrarCall, SHOPPER_ID } from './godaddy';
import type { ProviderResult } from './types';

/**
 * Customer accounts at the registrar: one per client, made by us as a
 * reseller, so that a client's domains sit in an account of their own and
 * are registered in their own name.
 *
 * The contract is GoDaddy's Shoppers API, version 1, read on 17 December
 * 2026 (developer.godaddy.com/openapi/shoppers.json). It is for "API
 * Resellers". Not confirmed by GoDaddy for our plan, and so only ever run
 * against the stand-in: that a reseller plan may call it, and that a
 * personal access token is accepted where the reference shows the older
 * key.
 *
 * Only services/registrar-accounts.ts imports this file.
 */

const SHOPPERS = '/v1/shoppers';

export type RegistrarShopper = { shopperId: string; email: string | null; name: string | null };

/**
 * Makes a customer account. The registrar wants a password for it; the one
 * sent is made by the caller for this call alone and kept nowhere, so the
 * client sets their own through the storefront's forgotten-password link.
 */
export async function createCustomerAccount(input: { email: string; firstName: string; lastName: string; password: string }): Promise<ProviderResult<RegistrarShopper>> {
  const made = await registrarCall(
    'POST',
    `${SHOPPERS}/subaccount`,
    { email: input.email, password: input.password, nameFirst: input.firstName, nameLast: input.lastName },
    { whole: true },
  );
  if (!made.ok) return made;
  const id = (made.value as { shopperId?: unknown } | null)?.shopperId;
  if (typeof id !== 'string' || !SHOPPER_ID.test(id)) return { ok: false, problem: 'unreachable' };
  return { ok: true, value: { shopperId: id, email: input.email, name: `${input.firstName} ${input.lastName}` } };
}

/** Reads a customer account by its number, to see that it is one of ours before it is tied to a client. */
export async function getCustomerAccount(shopperId: string): Promise<ProviderResult<RegistrarShopper>> {
  if (!SHOPPER_ID.test(shopperId)) return { ok: false, problem: 'invalid' };
  const read = await registrarCall('GET', `${SHOPPERS}/${shopperId}`, undefined, { whole: true });
  if (!read.ok) return read;
  const row = read.value as { shopperId?: unknown; email?: unknown; nameFirst?: unknown; nameLast?: unknown } | null;
  if (typeof row?.shopperId !== 'string' || row.shopperId !== shopperId) return { ok: false, problem: 'unreachable' };
  const name = [row.nameFirst, row.nameLast].filter((part): part is string => typeof part === 'string' && part.length > 0).join(' ');
  return { ok: true, value: { shopperId, email: typeof row.email === 'string' ? row.email : null, name: name || null } };
}
