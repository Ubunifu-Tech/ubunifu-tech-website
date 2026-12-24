import 'server-only';
import { randomBytes } from 'node:crypto';
import { db } from '@/lib/db';
import { can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { registrarConfigured, registrarProblemSentence, SHOPPER_ID } from '@/lib/console/integrations/godaddy';
import { createCustomerAccount, getCustomerAccount } from '@/lib/console/integrations/godaddy-accounts';

/**
 * A client's own customer account at the registrar. Their domains are
 * bought inside it, so they are registered in the client's name and sit in
 * an account that is theirs, as they would had the client bought in the
 * storefront.
 *
 * An owner makes the account, or ties the client to one they already have.
 * The registrar wants a password when an account is made: one is made here
 * for that call alone and kept nowhere, not in the database and not in
 * Activity. The client sets their own from the storefront's
 * forgotten-password link.
 */

const OWNER_ONLY = 'Only an owner can set up a client’s account at the registrar.';
const NOT_CONNECTED = 'The registrar is not connected.';
const NOT_RESELLER = 'Our account at the registrar is not allowed to make or use customer accounts. GoDaddy has to turn that on for our reseller plan.';
const isOwner = (staff: StaffActor) => staff.role === 'owner';

export type AccountResult = { ok: true; message: string } | { ok: false; message: string; field?: string };

export type ClientAccount = {
  /** The account, when the client has one. */
  account: { shopperId: string; email: string | null; since: Date | null } | null;
  /** Who to make it for, from the client's first contact. Only a suggestion. */
  suggested: { firstName: string; lastName: string; email: string };
  mayChange: boolean;
};

/** The client's account at the registrar, for the pages that buy. */
export async function clientAccount(staff: StaffActor, clientId: string): Promise<ClientAccount | null> {
  if (!can(staff, 'services')) return null;
  const client = await db.client.findFirst({
    where: { id: clientId, deletedAt: null },
    select: {
      registrarShopperId: true,
      registrarAccountEmail: true,
      registrarAccountAt: true,
      contacts: { orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }], take: 1, select: { name: true, email: true } },
    },
  });
  if (!client) return null;
  const contact = client.contacts[0];
  const [firstName = '', ...rest] = (contact?.name ?? '').trim().split(/\s+/);
  return {
    account: client.registrarShopperId ? { shopperId: client.registrarShopperId, email: client.registrarAccountEmail, since: client.registrarAccountAt } : null,
    suggested: { firstName, lastName: rest.join(' '), email: contact?.email ?? '' },
    mayChange: isOwner(staff),
  };
}

const clean = (value: string) => value.trim().replace(/\s+/g, ' ');

/** Makes a customer account at the registrar for a client, and keeps its number. */
export async function openClientAccount(input: { staff: StaffActor; clientId: string; firstName: string; lastName: string; email: string }): Promise<AccountResult> {
  if (!isOwner(input.staff)) return { ok: false, message: OWNER_ONLY };
  return openAccountFor({ type: 'staff', id: input.staff.id }, input);
}

/**
 * The same, for whoever may: the caller has settled that. The portal's
 * caller is services/client-domain-orders.ts, for the client's own main
 * contact, in their own name.
 */
export async function openAccountFor(by: { type: 'staff' | 'client'; id: string }, input: { clientId: string; firstName: string; lastName: string; email: string }): Promise<AccountResult> {
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const firstName = clean(input.firstName);
  const lastName = clean(input.lastName);
  const email = input.email.trim().toLowerCase();
  if (!firstName || firstName.length > 60) return { ok: false, message: 'Give a first name.', field: 'firstName' };
  if (!lastName || lastName.length > 60) return { ok: false, message: 'Give a last name.', field: 'lastName' };
  if (email.length > 160 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, message: 'Give an email address.', field: 'email' };
  const client = await db.client.findFirst({ where: { id: input.clientId, deletedAt: null }, select: { id: true, name: true, registrarShopperId: true } });
  if (!client) return { ok: false, message: 'That client no longer exists.' };
  if (client.registrarShopperId) return { ok: false, message: `${client.name} already has an account at the registrar.` };

  // For this call alone. Never stored, logged or shown.
  const password = `${randomBytes(24).toString('base64url')}aA1!`;
  const made = await createCustomerAccount({ email, firstName, lastName, password });
  if (!made.ok) {
    if (made.problem === 'not_allowed') return { ok: false, message: NOT_RESELLER };
    if (made.problem === 'unreachable') {
      return { ok: false, message: 'The registrar did not answer, so the account may or may not have been made. Look at our customers there before trying again.' };
    }
    if (made.problem === 'invalid') return { ok: false, message: made.detail ?? 'The registrar did not accept those details.', field: 'email' };
    return { ok: false, message: registrarProblemSentence(made) };
  }
  const kept = await db.client.updateMany({
    where: { id: client.id, registrarShopperId: null },
    data: { registrarShopperId: made.value.shopperId, registrarAccountEmail: email, registrarAccountAt: new Date() },
  });
  if (kept.count !== 1) return { ok: false, message: `${client.name} already has an account at the registrar.` };
  await recordAudit({
    actorType: by.type === 'staff' ? 'staff' : 'client_contact',
    actorId: by.id,
    action: 'client.registrar_account_opened',
    entityType: 'Client',
    entityId: client.id,
    summary: `${client.name}: customer account ${made.value.shopperId} at the registrar, for ${firstName} ${lastName}, ${email}`,
  });
  return { ok: true, message: 'Account made.' };
}

/** Ties a client to a customer account they already have with us at the registrar, by its number. */
export async function linkClientAccount(input: { staff: StaffActor; clientId: string; shopperId: string }): Promise<AccountResult> {
  if (!isOwner(input.staff)) return { ok: false, message: OWNER_ONLY };
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const shopperId = input.shopperId.trim();
  if (!SHOPPER_ID.test(shopperId)) return { ok: false, message: 'A customer number is up to ten digits.', field: 'shopperId' };
  const client = await db.client.findFirst({ where: { id: input.clientId, deletedAt: null }, select: { id: true, name: true, registrarShopperId: true } });
  if (!client) return { ok: false, message: 'That client no longer exists.' };
  if (client.registrarShopperId) return { ok: false, message: `${client.name} already has an account at the registrar.` };
  const taken = await db.client.findFirst({ where: { registrarShopperId: shopperId }, select: { name: true } });
  if (taken) return { ok: false, message: `That account belongs to ${taken.name}.`, field: 'shopperId' };

  const found = await getCustomerAccount(shopperId);
  if (!found.ok) {
    if (found.problem === 'not_found') return { ok: false, message: 'We have no customer with that number at the registrar.', field: 'shopperId' };
    if (found.problem === 'not_allowed') return { ok: false, message: NOT_RESELLER };
    return { ok: false, message: registrarProblemSentence(found) };
  }
  const kept = await db.client.updateMany({
    where: { id: client.id, registrarShopperId: null },
    data: { registrarShopperId: shopperId, registrarAccountEmail: found.value.email, registrarAccountAt: new Date() },
  });
  if (kept.count !== 1) return { ok: false, message: `${client.name} already has an account at the registrar.` };
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'client.registrar_account_linked',
    entityType: 'Client',
    entityId: client.id,
    summary: `${client.name}: tied to customer account ${shopperId} at the registrar${found.value.name ? `, ${found.value.name}` : ''}`,
  });
  return { ok: true, message: 'Account tied.' };
}
