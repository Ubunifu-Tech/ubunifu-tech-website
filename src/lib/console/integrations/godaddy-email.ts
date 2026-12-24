import 'server-only';
import { registrarCall } from './godaddy';
import type { ProviderResult } from './types';

/**
 * Mailboxes on a domain, at the registrar.
 *
 * The contract is GoDaddy's Email API, version 1, read on 23 December 2026
 * (developer.godaddy.com/docs/api-users/email). It lists mailboxes, says
 * whether an address can have one, and makes one. It does not remove a
 * mailbox, change one or set a password. A mailbox needs an entitlement on
 * its domain: a plan that was bought, or the trial that comes with a
 * domain, which wants the buyer's consent to it renewing by itself.
 *
 * The Email API's pages speak of "the authenticated account" and do not
 * mention acting in a customer's account. We send `X-Shopper-Id` as the
 * Domains API describes for resellers. Not confirmed by GoDaddy, and so
 * only ever run against the stand-in.
 *
 * Only services/registrar-mailboxes.ts imports this file.
 */

const EMAIL = '/v1/email';
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

export type RegistrarMailbox = {
  id: string;
  address: string;
  name: string | null;
  /** EXECUTING, COMPLETED, FAILED or DELETED. */
  status: string;
  createdAt: Date | null;
};

/** A plan or trial an address can be made on. */
export type MailboxEntitlement = {
  accountId: string;
  name: string | null;
  /** What the buyer has to consent to before it is used, in the registrar's own codes. */
  requirements: string[];
};

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

function readMailbox(value: unknown): RegistrarMailbox | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const id = text(row.mailboxId);
  const address = text(row.emailAddress)?.toLowerCase();
  const status = text(row.status);
  if (!id || !address || !status) return null;
  const made = text(row.createdAt);
  const when = made ? new Date(made) : null;
  return {
    id,
    address,
    name: text(row.displayName) ?? ([text(row.firstName), text(row.lastName)].filter(Boolean).join(' ') || null),
    status,
    createdAt: when && !Number.isNaN(when.getTime()) ? when : null,
  };
}

/** Every mailbox in the account acted in, across its domains. */
export async function listRegistrarMailboxes(as?: string | null): Promise<ProviderResult<RegistrarMailbox[]>> {
  const all: RegistrarMailbox[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const read = await registrarCall('GET', `${EMAIL}/mailboxes?page=${page}&pageSize=${PAGE_SIZE}`, undefined, { whole: true, as });
    if (!read.ok) return read;
    const items = (read.value as { items?: unknown } | null)?.items;
    const rows = Array.isArray(items) ? items : Array.isArray(read.value) ? read.value : [];
    all.push(...rows.map(readMailbox).filter((row): row is RegistrarMailbox => row !== null));
    if (rows.length < PAGE_SIZE) break;
  }
  return { ok: true, value: all.filter((row) => row.status !== 'DELETED') };
}

/** Whether an address can have a mailbox, and on what. No entitlement is answered as an empty list, not a failure. */
export async function mailboxEntitlements(address: string, as?: string | null): Promise<ProviderResult<MailboxEntitlement[]>> {
  const read = await registrarCall('GET', `${EMAIL}/check-mailbox-eligibility?email=${encodeURIComponent(address)}`, undefined, { whole: true, as });
  if (!read.ok) return read.problem === 'invalid' ? { ok: true, value: [] } : read;
  const body = read.value as { isEligible?: unknown; eligibleAccounts?: unknown } | null;
  if (body?.isEligible !== true || !Array.isArray(body.eligibleAccounts)) return { ok: true, value: [] };
  const found = body.eligibleAccounts.flatMap((value): MailboxEntitlement[] => {
    const row = (value ?? {}) as Record<string, unknown>;
    const accountId = text(row.accountId);
    if (!accountId) return [];
    const requirements = Array.isArray(row.requirements) ? row.requirements.map((item) => text((item as { type?: unknown } | null)?.type)).filter((type): type is string => type !== null) : [];
    return [{ accountId, name: text(row.accountName), requirements }];
  });
  // The registrar's own choice first.
  const preferred = body.eligibleAccounts.findIndex((value) => (value as { default?: unknown } | null)?.default === true);
  if (preferred > 0 && found[preferred]) found.unshift(...found.splice(preferred, 1));
  return { ok: true, value: found };
}

/** Makes a mailbox. `once` makes a second sending of the same request make nothing more. */
export async function createMailbox(
  input: { address: string; accountId: string; firstName: string; lastName: string; consents: string[]; once: string },
  as?: string | null,
): Promise<ProviderResult<RegistrarMailbox>> {
  const made = await registrarCall(
    'POST',
    `${EMAIL}/mailboxes`,
    { emailAddress: input.address, accountId: input.accountId, firstName: input.firstName, lastName: input.lastName, ...(input.consents.length ? { consents: input.consents.map((type) => ({ type })) } : {}) },
    { whole: true, as, once: input.once },
  );
  if (!made.ok) return made;
  const mailbox = readMailbox(made.value);
  return mailbox ? { ok: true, value: mailbox } : { ok: false, problem: 'unreachable' };
}
