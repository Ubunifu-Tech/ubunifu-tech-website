import 'server-only';
import { randomInt } from 'node:crypto';
import { db } from '@/lib/db';
import { hostingProvider, mailNames, protectedDomains } from '@/lib/console/integrations';
import type { MailSettings, ProviderProblem } from '@/lib/console/integrations/types';
import { allow } from '@/lib/console/rate-limit';
import { createTicket } from '@/lib/console/ticket-create';
import {
  cleanNote,
  clientProblemSentence,
  clientReadSentence,
  formatMegabytes,
  generatePassword,
  isProtectedDomain,
  MAILBOX_SIZES_MB,
  mailboxSizes,
  parseMailboxAddress,
  typedMatches,
} from '@/lib/console/service-rules';
import { tellMainContact } from './mailbox-notice';
import {
  audit,
  CLIENT_NOT_FOUND,
  forChange,
  freshContact,
  liveSession,
  manageAnswer,
  refuse,
  SIGNED_OUT,
  type ClientResult,
  type PortalActor,
  type ShownOnce,
  type Usable,
} from './client-services';

/**
 * A client's own mailboxes, as the portal shows and changes them: the mail
 * app settings, Add a mailbox, Reset password, Change storage, Stop or Allow
 * sign-in, Remove, and Ask us to remove it. Moved here from
 * client-services.ts unchanged; the rules they share (who is asking, whether
 * they may manage, the password, the limits) stay there, in forChange.
 *
 * A new password is made here, sent to the server in a POST body and handed
 * back once to the person who asked. It is not stored, logged, emailed or
 * written to Activity. A reset or a removal is emailed to the main contact.
 *
 * Neither assistant imports this; scripts/check-services.mts fails if one does.
 */

const guarded = (domain: string) => isProtectedDomain(domain, protectedDomains());

/**
 * The settings a mail app needs, for Set up a phone or computer: read for one
 * of the account's own mailboxes, since they are the same for all of them.
 * Anyone at the client may read them; nothing here changes anything.
 */
export async function clientMailSettings(
  actor: PortalActor,
  serviceId: string,
): Promise<
  | { ok: true; name: string; serviceId: string; settings: MailSettings | null; webmailUrl: string | null }
  | { ok: false; code: 'not_found' | 'server'; message: string; name?: string }
> {
  const [contact, row] = await Promise.all([
    freshContact(actor.contact),
    db.managedService.findFirst({
      where: { id: serviceId, clientId: actor.contact.clientId, isActive: true, client: { deletedAt: null } },
      select: { id: true, label: true, hostingAccount: { select: { server: true, username: true, domain: true, status: true } } },
    }),
  ]);
  const account = row?.hostingAccount;
  if (!contact || !row || !account || guarded(account.domain)) return { ok: false, code: 'not_found', message: CLIENT_NOT_FOUND };
  const name = account.domain;
  if (account.status !== 'active' && account.status !== 'suspended') {
    return { ok: true, name, serviceId: row.id, settings: null, webmailUrl: null };
  }
  const provider = hostingProvider(account.server);
  const boxes = await provider.listMailboxes(account.username);
  if (!boxes.ok) return { ok: false, code: 'server', message: clientReadSentence(boxes.problem), name };
  const first = boxes.value[0];
  if (!first) return { ok: true, name, serviceId: row.id, settings: null, webmailUrl: mailNames().webmailUrl };
  const read = await provider.mailSettings(account.username, first.address);
  if (!read.ok) return { ok: false, code: 'server', message: clientReadSentence(read.problem), name };
  const { mailHost, webmailUrl } = mailNames();
  const settings = mailHost
    ? { ...read.value, incoming: { ...read.value.incoming, host: mailHost }, outgoing: { ...read.value.outgoing, host: mailHost } }
    : read.value;
  return { ok: true, name, serviceId: row.id, settings, webmailUrl };
}

// ── Changing ────────────────────────────────────────────────────────────────

/** Checks an address against the account's own mail domains before anything typed is sent. */
async function checkedAddress(account: Usable, typed: string) {
  const domains = await account.provider.listMailDomains(account.username);
  if (!domains.ok) return refuse('server', clientProblemSentence(domains));
  const parsed = parseMailboxAddress(typed, domains.value, protectedDomains());
  return parsed.ok ? { ok: true as const, address: parsed.address } : refuse('invalid', parsed.reason);
}

/** The server said no: in our words unless it was about what they typed. */
function serverRefused(result: { problem: ProviderProblem; detail?: string }) {
  return refuse(result.problem === 'invalid' || result.problem === 'conflict' ? 'invalid' : 'server', clientProblemSentence(result));
}

async function recount(serviceId: string, by: 1 | -1) {
  await db.hostingAccount.updateMany({
    where: { managedServiceId: serviceId, mailboxCount: by === -1 ? { gt: 0 } : { not: null } },
    data: { mailboxCount: { increment: by } },
  });
}

function sizeProblem(sizeMb: number) {
  return (MAILBOX_SIZES_MB as readonly number[]).includes(sizeMb) ? null : refuse('invalid', 'Choose 1, 2, 5 or 10 GB.');
}

/** What Add a mailbox offers: the account's mail domains, without ours, and the sizes its plan allows. */
export async function clientMailboxChoices(
  actor: PortalActor,
  serviceId: string,
): Promise<ClientResult<{ domains: string[]; sizesMb: number[] }>> {
  // Reading the choices is not a change, so it is not counted; it still needs everything else.
  const [contact, row] = await Promise.all([
    freshContact(actor.contact),
    db.managedService.findFirst({
      where: { id: serviceId, clientId: actor.contact.clientId, isActive: true, client: { deletedAt: null } },
      select: { selfService: true, hostingAccount: { select: { server: true, username: true, domain: true, status: true } } },
    }),
  ]);
  if (!contact || !row) return refuse('not_found', CLIENT_NOT_FOUND);
  const manage = manageAnswer(row, row.hostingAccount, contact);
  if (!manage.may) return refuse(manage.code, manage.why);
  const account = row.hostingAccount!;
  const provider = hostingProvider(account.server);
  const [domains, summary, plans] = await Promise.all([
    provider.listMailDomains(account.username),
    provider.getAccount(account.username),
    provider.listPlans(),
  ]);
  if (!domains.ok) return refuse('server', clientProblemSentence(domains));
  const plan = summary.ok && plans.ok ? plans.value.find((candidate) => candidate.name === summary.value.plan) : undefined;
  return {
    ok: true,
    message: '',
    domains: domains.value.filter((domain) => !guarded(domain)),
    sizesMb: plan ? mailboxSizes(plan.mailboxQuotaMb) : [...MAILBOX_SIZES_MB],
  };
}

/** Adds a mailbox with a password made here, shown once to the person who asked. */
export async function clientAddMailbox(input: {
  actor: PortalActor;
  serviceId: string;
  name: string;
  domain: string;
  sizeMb: number;
  forWhom: string;
}): Promise<ClientResult<ShownOnce>> {
  const sized = sizeProblem(input.sizeMb);
  const account = await forChange(input.actor, input.serviceId, { limit: 'changes' });
  if (!account.ok) return account;
  if (sized) return sized;
  const checked = await checkedAddress(account, `${input.name.trim()}@${input.domain.trim()}`);
  if (!checked.ok) return checked;
  const password = generatePassword(randomInt);
  const made = await account.provider.createMailbox(account.username, { address: checked.address, password, quotaMb: input.sizeMb });
  if (!made.ok) return serverRefused(made);
  await recount(account.serviceId, 1);
  const note = cleanNote(input.forWhom);
  await audit(input.actor, account.serviceId, 'mailbox.created', `${checked.address}, ${formatMegabytes(input.sizeMb)}${note ? `, for ${note}` : ''}`);
  return { ok: true, message: 'Added.', address: checked.address, password };
}

/** A new password for a mailbox, made here and shown once. Needs the portal password recently. */
export async function clientResetMailboxPassword(input: {
  actor: PortalActor;
  serviceId: string;
  address: string;
  /** The portal password, when the dialog asked for it. */
  password: string | null;
}): Promise<ClientResult<ShownOnce>> {
  const account = await forChange(input.actor, input.serviceId, { limit: 'changes', password: { given: input.password } });
  if (!account.ok) return account;
  const checked = await checkedAddress(account, input.address);
  if (!checked.ok) return checked;
  const password = generatePassword(randomInt);
  const set = await account.provider.setMailboxPassword(account.username, checked.address, password);
  if (!set.ok) return serverRefused(set);
  await audit(input.actor, account.serviceId, 'mailbox.password_reset', checked.address);
  await tellMainContact({
    clientId: account.clientId,
    serviceId: account.serviceId,
    address: checked.address,
    change: 'password_reset',
    by: { side: 'client', name: account.contactName },
  });
  return { ok: true, message: 'Reset.', address: checked.address, password };
}

/** Changes how much a mailbox may hold. */
export async function clientChangeMailboxSize(input: {
  actor: PortalActor;
  serviceId: string;
  address: string;
  sizeMb: number;
}): Promise<ClientResult> {
  const account = await forChange(input.actor, input.serviceId, { limit: 'changes' });
  if (!account.ok) return account;
  const sized = sizeProblem(input.sizeMb);
  if (sized) return sized;
  const checked = await checkedAddress(account, input.address);
  if (!checked.ok) return checked;
  const set = await account.provider.setMailboxQuota(account.username, checked.address, input.sizeMb);
  if (!set.ok) return serverRefused(set);
  await audit(input.actor, account.serviceId, 'mailbox.quota_changed', `${checked.address}, now ${formatMegabytes(input.sizeMb)}`);
  return { ok: true, message: `${checked.address} can now hold ${formatMegabytes(input.sizeMb)}.` };
}

/** Stops or allows signing in to a mailbox. Mail still arrives either way. */
export async function clientSetMailboxSignIn(input: {
  actor: PortalActor;
  serviceId: string;
  address: string;
  allowed: boolean;
}): Promise<ClientResult> {
  const account = await forChange(input.actor, input.serviceId, { limit: 'changes' });
  if (!account.ok) return account;
  const checked = await checkedAddress(account, input.address);
  if (!checked.ok) return checked;
  const set = await account.provider.setMailboxSignIn(account.username, checked.address, input.allowed);
  if (!set.ok) return serverRefused(set);
  await audit(input.actor, account.serviceId, 'mailbox.sign_in_changed', `${checked.address}, ${input.allowed ? 'allowed again' : 'stopped'}`);
  return {
    ok: true,
    message: input.allowed ? `${checked.address} can be signed in to again.` : `Nobody can sign in to ${checked.address} now. Mail still arrives.`,
  };
}

/**
 * Removes a mailbox and its mail, for someone who may manage the service:
 * with the address typed and the portal password given recently, at most
 * five a day, and the main contact is told. Asking us to do it is still
 * offered beside it (clientAskToRemoveMailbox).
 */
export async function clientRemoveMailbox(input: {
  actor: PortalActor;
  serviceId: string;
  address: string;
  typed: string;
  password: string | null;
}): Promise<ClientResult> {
  if (!typedMatches(input.typed, input.address)) return refuse('invalid', `Type ${input.address.trim().toLowerCase()} to confirm.`);
  const account = await forChange(input.actor, input.serviceId, { limit: 'removals', password: { given: input.password } });
  if (!account.ok) return account;
  const checked = await checkedAddress(account, input.address);
  if (!checked.ok) return checked;
  const gone = await account.provider.removeMailbox(account.username, checked.address);
  if (!gone.ok) return serverRefused(gone);
  await recount(account.serviceId, -1);
  await audit(input.actor, account.serviceId, 'mailbox.removed', checked.address);
  await tellMainContact({
    clientId: account.clientId,
    serviceId: account.serviceId,
    address: checked.address,
    change: 'removed',
    by: { side: 'client', name: account.contactName },
  });
  return { ok: true, message: `${checked.address} and its mail are removed.` };
}

/**
 * "Ask us to remove it": a request to staff, by the same path as the
 * Requests form, with the address in it. For someone who may manage the
 * service, so the request is theirs to make; nothing on the server changes.
 */
export async function clientAskToRemoveMailbox(input: {
  actor: PortalActor;
  serviceId: string;
  address: string;
}): Promise<ClientResult<{ reference: string }>> {
  const [contact, row, session] = await Promise.all([
    freshContact(input.actor.contact),
    db.managedService.findFirst({
      where: { id: input.serviceId, clientId: input.actor.contact.clientId, isActive: true, client: { deletedAt: null } },
      select: { id: true, label: true, selfService: true, hostingAccount: { select: { server: true, username: true, domain: true, status: true } } },
    }),
    liveSession(input.actor, new Date()),
  ]);
  if (!contact || !session) return refuse('not_found', SIGNED_OUT);
  if (!row?.hostingAccount) return refuse('not_found', CLIENT_NOT_FOUND);
  const manage = manageAnswer(row, row.hostingAccount, contact);
  if (!manage.may) return refuse(manage.code, manage.why);
  const usable: Usable = {
    ok: true,
    serviceId: row.id,
    label: row.label,
    clientId: input.actor.contact.clientId,
    contactName: contact.name,
    username: row.hostingAccount.username,
    domain: row.hostingAccount.domain,
    provider: hostingProvider(row.hostingAccount.server),
  };
  const checked = await checkedAddress(usable, input.address);
  if (!checked.ok) return checked;
  if (!(await allow('ticket-raise', input.actor.contact.clientId, { limit: 20, windowMinutes: 24 * 60 }))) {
    return refuse('limited', 'You have raised a lot of requests today. Reply to an open request instead.');
  }
  const ticket = await createTicket({
    actor: input.actor.contact,
    kind: 'email',
    subject: `Remove the mailbox ${checked.address}`,
    body: `Please remove the mailbox ${checked.address} and every message in it.\n\nAsked from the page for ${row.label} in the portal.`,
    project: null,
    service: { id: row.id, label: row.label },
  });
  return { ok: true, message: `Sent to us as ${ticket.reference}. We will reply there when it is done.`, reference: ticket.reference };
}
