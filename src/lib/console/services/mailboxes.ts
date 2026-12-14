import 'server-only';
import { randomInt } from 'node:crypto';
import { db } from '@/lib/db';
import { can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { hostingProvider, problemSentence, protectedDomains } from '@/lib/console/integrations';
import type { HostingProvider } from '@/lib/console/integrations/types';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { tellMainContact } from './mailbox-notice';
import {
  cleanNote,
  formatMegabytes,
  generatePassword,
  isProtectedDomain,
  MAILBOX_SIZES_MB,
  mailboxSizes,
  parseMailboxAddress,
  PROTECTED_DOMAIN,
  typedMatches,
} from '@/lib/console/service-rules';

/**
 * Mailboxes on a client's hosting account, as staff manage them: add one,
 * reset its password, change its storage, stop or allow its sign-in, remove
 * it. They are not stored here: the server is the truth, and each action asks
 * it.
 *
 * Each action finds the account through the service's own row, never through
 * a username, domain or address taken from the request. An address is split
 * and its domain must be one the server lists for that account, and not one
 * of ours, before anything typed is sent.
 *
 * A new or reset password is made here, sent to the server in a POST body,
 * and handed back once in the result for the person who asked. It is not
 * stored, logged or written to Activity. A reset or a removal is emailed to
 * the client's main contact, saying who and when (rule 15).
 *
 * The portal's own mailbox actions are in client-services.ts, with the
 * client's rules; both use the same pure rules and the same provider.
 */

export type MailboxResult<Extra = object> = ({ ok: true; message: string } & Extra) | { ok: false; message: string };

/** A password shown once: the address it opens, and the password. */
export type ShownOnce = { address: string; password: string };

type Usable =
  | { ok: true; serviceId: string; clientId: string; username: string; domain: string; server: string; provider: HostingProvider }
  | { ok: false; message: string };

/**
 * The account behind a service, if a mailbox may be touched on it now: the
 * person may manage services, the service is in use for a client still on
 * the books, its account is active, and it is not on a protected domain.
 */
async function usableAccount(staff: StaffActor, serviceId: string): Promise<Usable> {
  if (!can(staff, 'services')) return { ok: false, message: NO_PERMISSION };
  const account = await db.hostingAccount.findFirst({
    where: { managedServiceId: serviceId, managedService: { isActive: true }, client: { deletedAt: null } },
    select: { clientId: true, username: true, domain: true, server: true, status: true },
  });
  if (!account) return { ok: false, message: 'This service has no hosting account.' };
  if (isProtectedDomain(account.domain, protectedDomains())) return { ok: false, message: PROTECTED_DOMAIN };
  if (account.status === 'suspended') return { ok: false, message: 'The account is suspended. Mailboxes can be changed once it is resumed.' };
  if (account.status !== 'active') return { ok: false, message: 'Mailboxes can be managed once the account is active.' };
  return { ok: true, serviceId, ...account, provider: hostingProvider(account.server) };
}

/** Checks an address against the account's own mail domains before it is sent anywhere. */
async function checkedAddress(account: Extract<Usable, { ok: true }>, typed: string) {
  const domains = await account.provider.listMailDomains(account.username);
  if (!domains.ok) return { ok: false as const, message: problemSentence(domains) };
  const parsed = parseMailboxAddress(typed, domains.value, protectedDomains());
  return parsed.ok ? { ok: true as const, address: parsed.address } : { ok: false as const, message: parsed.reason };
}

async function audit(
  staff: StaffActor,
  serviceId: string,
  action: 'mailbox.created' | 'mailbox.password_reset' | 'mailbox.quota_changed' | 'mailbox.sign_in_changed' | 'mailbox.removed',
  summary: string,
) {
  await recordAudit({ actorType: 'staff', actorId: staff.id, action, entityType: 'ManagedService', entityId: serviceId, summary });
}

/** Counts the mailbox cache down or up after a mailbox is added or removed. */
async function recount(serviceId: string, by: 1 | -1) {
  await db.hostingAccount.updateMany({
    where: { managedServiceId: serviceId, mailboxCount: by === -1 ? { gt: 0 } : { not: null } },
    data: { mailboxCount: { increment: by } },
  });
}

/**
 * What Add a mailbox offers: the account's mail domains, without ours, and
 * the sizes its plan allows. Asked for when the dialog opens.
 */
export async function mailboxChoices(
  staff: StaffActor,
  serviceId: string,
): Promise<MailboxResult<{ domains: string[]; sizesMb: number[] }>> {
  const account = await usableAccount(staff, serviceId);
  if (!account.ok) return account;
  const [domains, summary, plans] = await Promise.all([
    account.provider.listMailDomains(account.username),
    account.provider.getAccount(account.username),
    account.provider.listPlans(),
  ]);
  if (!domains.ok) return { ok: false, message: problemSentence(domains) };
  const guarded = protectedDomains();
  const plan = summary.ok && plans.ok ? plans.value.find((candidate) => candidate.name === summary.value.plan) : undefined;
  return {
    ok: true,
    message: '',
    domains: domains.value.filter((domain) => !isProtectedDomain(domain, guarded)),
    // Without the plan's limit every size is offered; the server refuses one too big, in its own words.
    sizesMb: plan ? mailboxSizes(plan.mailboxQuotaMb) : [...MAILBOX_SIZES_MB],
  };
}

function sizeProblem(sizeMb: number): string | null {
  return (MAILBOX_SIZES_MB as readonly number[]).includes(sizeMb) ? null : 'Choose 1, 2, 5 or 10 GB.';
}

/** Adds a mailbox with a password made here, shown once to the person who asked. */
export async function addMailbox(input: {
  staff: StaffActor;
  serviceId: string;
  name: string;
  domain: string;
  sizeMb: number;
  forWhom: string;
}): Promise<MailboxResult<ShownOnce>> {
  const account = await usableAccount(input.staff, input.serviceId);
  if (!account.ok) return account;
  const sized = sizeProblem(input.sizeMb);
  if (sized) return { ok: false, message: sized };
  const checked = await checkedAddress(account, `${input.name.trim()}@${input.domain.trim()}`);
  if (!checked.ok) return checked;

  const password = generatePassword(randomInt);
  const made = await account.provider.createMailbox(account.username, { address: checked.address, password, quotaMb: input.sizeMb });
  if (!made.ok) return { ok: false, message: problemSentence(made) };
  await recount(input.serviceId, 1);
  const note = cleanNote(input.forWhom);
  await audit(
    input.staff,
    input.serviceId,
    'mailbox.created',
    `${checked.address}, ${formatMegabytes(input.sizeMb)}${note ? `, for ${note}` : ''}`,
  );
  return { ok: true, message: 'Added.', address: checked.address, password };
}

/** Gives a mailbox a new password, made here and shown once. Whoever had the old one is signed out of it. */
export async function resetMailboxPassword(input: {
  staff: StaffActor;
  serviceId: string;
  address: string;
}): Promise<MailboxResult<ShownOnce>> {
  const account = await usableAccount(input.staff, input.serviceId);
  if (!account.ok) return account;
  const checked = await checkedAddress(account, input.address);
  if (!checked.ok) return checked;
  const password = generatePassword(randomInt);
  const set = await account.provider.setMailboxPassword(account.username, checked.address, password);
  if (!set.ok) return { ok: false, message: problemSentence(set) };
  await audit(input.staff, input.serviceId, 'mailbox.password_reset', checked.address);
  await tellMainContact({
    clientId: account.clientId,
    serviceId: input.serviceId,
    address: checked.address,
    change: 'password_reset',
    by: { side: 'staff', name: input.staff.name },
  });
  return { ok: true, message: 'Reset.', address: checked.address, password };
}

/** Changes how much a mailbox may hold. */
export async function changeMailboxSize(input: {
  staff: StaffActor;
  serviceId: string;
  address: string;
  sizeMb: number;
}): Promise<MailboxResult> {
  const account = await usableAccount(input.staff, input.serviceId);
  if (!account.ok) return account;
  const sized = sizeProblem(input.sizeMb);
  if (sized) return { ok: false, message: sized };
  const checked = await checkedAddress(account, input.address);
  if (!checked.ok) return checked;
  const set = await account.provider.setMailboxQuota(account.username, checked.address, input.sizeMb);
  if (!set.ok) return { ok: false, message: problemSentence(set) };
  await audit(input.staff, input.serviceId, 'mailbox.quota_changed', `${checked.address}, now ${formatMegabytes(input.sizeMb)}`);
  return { ok: true, message: `${checked.address} can now hold ${formatMegabytes(input.sizeMb)}.` };
}

/** Stops or allows signing in to a mailbox. Mail still arrives either way. */
export async function setMailboxSignIn(input: {
  staff: StaffActor;
  serviceId: string;
  address: string;
  allowed: boolean;
}): Promise<MailboxResult> {
  const account = await usableAccount(input.staff, input.serviceId);
  if (!account.ok) return account;
  const checked = await checkedAddress(account, input.address);
  if (!checked.ok) return checked;
  const set = await account.provider.setMailboxSignIn(account.username, checked.address, input.allowed);
  if (!set.ok) return { ok: false, message: problemSentence(set) };
  await audit(
    input.staff,
    input.serviceId,
    'mailbox.sign_in_changed',
    `${checked.address}, ${input.allowed ? 'allowed again' : 'stopped'}`,
  );
  return {
    ok: true,
    message: input.allowed ? `${checked.address} can be signed in to again.` : `Nobody can sign in to ${checked.address} now. Mail still arrives.`,
  };
}

/** Removes a mailbox and all its mail, with the address typed to confirm. */
export async function removeMailbox(input: {
  staff: StaffActor;
  serviceId: string;
  address: string;
  typed: string;
}): Promise<MailboxResult> {
  const account = await usableAccount(input.staff, input.serviceId);
  if (!account.ok) return account;
  const checked = await checkedAddress(account, input.address);
  if (!checked.ok) return checked;
  if (!typedMatches(input.typed, checked.address)) return { ok: false, message: `Type ${checked.address} to confirm.` };
  const gone = await account.provider.removeMailbox(account.username, checked.address);
  if (!gone.ok) return { ok: false, message: problemSentence(gone) };
  await recount(input.serviceId, -1);
  await audit(input.staff, input.serviceId, 'mailbox.removed', checked.address);
  await tellMainContact({
    clientId: account.clientId,
    serviceId: input.serviceId,
    address: checked.address,
    change: 'removed',
    by: { side: 'staff', name: input.staff.name },
  });
  return { ok: true, message: `${checked.address} and its mail are removed.` };
}
