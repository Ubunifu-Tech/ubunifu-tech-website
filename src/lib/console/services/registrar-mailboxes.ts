import 'server-only';
import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { protectedDomains } from '@/lib/console/integrations';
import { registrarConfigured, registrarProblemSentence } from '@/lib/console/integrations/godaddy';
import { createMailbox, listRegistrarMailboxes, mailboxEntitlements, type RegistrarMailbox } from '@/lib/console/integrations/godaddy-email';
import { MAILBOX_CONSENT, readMailbox, type MailboxField } from '@/lib/console/mailbox-rules';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { domainProblem, isProtectedDomain, normaliseDomain } from '@/lib/console/service-rules';

/**
 * Mailboxes on a client's domain, at the registrar. Nothing is kept here:
 * the list is read from the registrar each time, and a mailbox is made
 * there. Activity keeps who made one.
 *
 * A mailbox uses a plan on the domain, or the trial that comes with it. A
 * trial renews by itself and charges the card on the account, so making a
 * mailbox on one is an owner's action here and the main contact's in the
 * portal, and it is never done without the tick that says so.
 *
 * The registrar offers no way to remove a mailbox or set its password.
 *
 * The portal's caller is services/client-domain-orders.ts.
 */

const isOwner = (staff: StaffActor) => staff.role === 'owner';
const GONE = 'That service no longer exists.';
const OWNER_ONLY = 'Only an owner can add a mailbox.';
export const NO_PLAN = 'This domain has no email plan with room for another mailbox.';

export type Mailbox = Pick<RegistrarMailbox, 'id' | 'address' | 'name' | 'status' | 'createdAt'>;
export type MailboxList = { domain: string; mailboxes: Mailbox[]; problem: string | null };
export type MailboxResult =
  | { ok: true; message: string }
  | { ok: false; message: string; field?: MailboxField; /** NO_PLAN, or the registrar's own name for why. */ code?: string; /** What has to be agreed to first, in words. */ consent?: string[] };

type Scope = { clientId?: string };

/** The domain service a mailbox would sit on, when there is one to act on. With a client, only theirs and only in their own account. */
async function domainFor(serviceId: string, scope: Scope): Promise<{ id: string; clientId: string; domain: string; as: string | null } | null> {
  if (!registrarConfigured()) return null;
  const row = await db.managedService.findFirst({
    where: { id: serviceId, kind: 'domain', isActive: true, ...(scope.clientId ? { clientId: scope.clientId, registrarShopperId: { not: null } } : {}) },
    select: { id: true, clientId: true, identifier: true, registrarShopperId: true },
  });
  if (!row?.identifier) return null;
  const domain = normaliseDomain(row.identifier);
  if (domainProblem(domain) || isProtectedDomain(domain, protectedDomains())) return null;
  return { id: row.id, clientId: row.clientId, domain, as: row.registrarShopperId };
}

/** The mailboxes on a service's domain. Null when the service is not one that can have any. */
export async function mailboxesFor(serviceId: string, scope: Scope = {}): Promise<MailboxList | null> {
  const on = await domainFor(serviceId, scope);
  if (!on) return null;
  const read = await listRegistrarMailboxes(on.as);
  if (!read.ok) return { domain: on.domain, mailboxes: [], problem: registrarProblemSentence(read) };
  const mailboxes = read.value
    .filter((row) => row.address.endsWith(`@${on.domain}`))
    .sort((a, b) => a.address.localeCompare(b.address))
    .map(({ id, address, name, status, createdAt }) => ({ id, address, name, status, createdAt }));
  return { domain: on.domain, mailboxes, problem: null };
}

/** For staff who manage services. */
export async function mailboxList(staff: StaffActor, serviceId: string): Promise<MailboxList | null> {
  return can(staff, 'services') ? mailboxesFor(serviceId) : null;
}

type Typed = { serviceId: string; local: string; firstName: string; lastName: string; agreed: boolean };

/** An owner adds a mailbox on a client's domain. */
export async function addMailbox(input: { staff: StaffActor } & Typed): Promise<MailboxResult> {
  if (!isOwner(input.staff)) return { ok: false, message: can(input.staff, 'services') ? OWNER_ONLY : NO_PERMISSION };
  return addMailboxFor({ type: 'staff', id: input.staff.id }, input);
}

/** The same, for whoever may: the caller has settled that. */
export async function addMailboxFor(by: { type: 'staff' | 'client'; id: string }, input: Typed & Scope): Promise<MailboxResult> {
  const on = await domainFor(input.serviceId, { clientId: input.clientId });
  if (!on) return { ok: false, message: GONE };
  const read = readMailbox(input, on.domain);
  if (!read.ok) return read;

  const found = await mailboxEntitlements(read.address, on.as);
  if (!found.ok) return { ok: false, message: registrarProblemSentence(found), code: found.code };
  const plan = found.value[0];
  if (!plan) return { ok: false, message: NO_PLAN, code: 'NO_PLAN' };
  // Nothing is agreed to that this page cannot say in words.
  const consent = plan.requirements.map((type) => MAILBOX_CONSENT[type]);
  if (consent.some((sentence) => !sentence)) return { ok: false, message: 'The registrar wants an agreement this page cannot show. Nothing was made.' };
  if (consent.length > 0 && !input.agreed) return { ok: false, message: 'Tick the box to agree.', field: 'agreed', consent: consent as string[] };

  const made = await createMailbox({ address: read.address, accountId: plan.accountId, firstName: read.firstName, lastName: read.lastName, consents: plan.requirements, once: randomUUID() }, on.as);
  if (!made.ok) return { ok: false, message: registrarProblemSentence(made), code: made.code };
  await recordAudit({
    actorType: by.type === 'staff' ? 'staff' : 'client_contact',
    actorId: by.id,
    action: 'service.mailbox_added',
    entityType: 'ManagedService',
    entityId: on.id,
    summary: `${read.address} for ${read.firstName} ${read.lastName}${plan.requirements.length ? `, agreeing to ${plan.requirements.join(', ')}` : ''}`,
  });
  return { ok: true, message: 'Added. It can take a few minutes to be ready.' };
}
