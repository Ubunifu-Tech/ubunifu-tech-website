import 'server-only';
import { db } from '@/lib/db';
import type { ClientActor } from '@/lib/console/auth';
import { NEEDS_CARD } from '@/lib/console/domain-order-rules';
import { allow } from '@/lib/console/rate-limit';
import {
  agreeFor,
  autoRenewFor,
  checkFor,
  findFor,
  orderViewFor,
  ordersFor,
  quoteNewFor,
  quoteRenewalFor,
  registrarOn,
  type OrderLine,
  type OrderResult,
  type OrderView,
  type Placer,
} from '@/lib/console/services/domain-orders';
import { openAccountFor } from '@/lib/console/services/registrar-accounts';
import { addMailboxFor, mailboxesFor, type MailboxList } from '@/lib/console/services/registrar-mailboxes';
import type { MailboxField } from '@/lib/console/mailbox-rules';
import { agreeShopFor, checkShopFor, shopFor, shopOrderViewFor, shopOrdersFor, startShopFor, type ShopOffer, type ShopOrderLine, type ShopOrderView, type ShopResult } from '@/lib/console/services/shop-orders';
import { storefrontUrl } from '@/lib/console/services/storefront';

/**
 * A client finding, buying and renewing a domain themselves, in the portal.
 *
 * It is the client's own purchase: made in their own customer account at
 * the registrar, registered in their name, and paid with the card they put
 * on that account in the hosting shop. We never see or hold the card. The
 * client's own click is the agreement the registrar is told about.
 *
 * Every function here takes the signed-in contact and nothing else that
 * says whose it is: the client is the contact's own, never one from the
 * request. Only the main contact, who signs for the client, may spend.
 * What staff are told when something fails is not always fit for a client
 * (it can name the registrar or our own account), so only sentences known
 * to be safe pass through and anything else becomes one plain line.
 *
 * Neither assistant imports this; a check fails if one does.
 */

const MAIN_ONLY = 'Only your main contact can buy.';
const LATER = 'We could not do that just now. Raise a request and we will sort it out.';
const TOO_MANY = 'That is a lot at once. Try again in a little while.';

const maySpend = (contact: ClientActor) => contact.isPrimary && contact.isActivated;
const placer = (contact: ClientActor): Placer => ({ type: 'client', id: contact.id });

/** What a client may be told as it stands. Everything else is said as LATER. */
const SAFE = [
  /^Type .+ to confirm\.$/,
  /^Tick the box to agree\.$/,
  /^Type a name to look for\.$/,
  /^That is too long\.$/,
  /^Use letters, numbers and hyphens only\.$/,
  /^That is not a domain name\./,
  /^Choose how many years\.$/,
  /^The price ran out before it was sent\./,
  /^That price was already used\.$/,
  /^Someone else registered it first\./,
  /^The card on the account was declined\./,
  /^\S+ is taken\.$/,
  /^\S+ is already being bought\.$/,
  /^A renewal is already in progress\.$/,
  /^This was already sent to the registrar\.$/,
  /^The registrar did not answer, so this may or may not have gone through\./,
  /^The registrar (is still working on it|has not answered yet)\.$/,
  /^(Bought|Price held|Nothing to check|Account made)\.$/,
  /^It (renews by itself now|no longer renews by itself)\.$/,
  /^That (order|service) no longer exists\.$/,
  /^Type (the address|only the part before the @|a first name|a last name)\.$/,
  /^Use letters, numbers, dots and hyphens only\.$/,
  /^Added\. It can take a few minutes to be ready\.$/,
  /^This domain has no email plan with room for another mailbox\.$/,
  /^That is no longer sold\.$/,
  /^That cannot be bought for this domain\.$/,
  /^That term is not offered\.$/,
  /^That was already bought\.$/,
  /^The price ran out before it was sent\. Start again\.$/,
  /^The price changed\. Start again to see the new one\.$/,
  /^The terms changed\. Read them and agree again\.$/,
  /^Choose one of the domains in the account\.$/,
  /^That costs more than can be spent here in one purchase\.$/,
  /^The card on the account was declined\. Nothing was bought\.$/,
];
const forClient = (message: string) => (SAFE.some((safe) => safe.test(message)) ? message : LATER);

export type ClientResult<Extra = object> = ({ ok: true; message: string } & Extra) | { ok: false; message: string; field?: string; needsCard?: boolean };

function said<Extra extends object>(result: OrderResult<Extra>): ClientResult<Extra> {
  if (result.ok) return { ...result, message: forClient(result.message) };
  if (result.code && (NEEDS_CARD as readonly string[]).includes(result.code)) {
    return { ok: false, message: 'Add a card to your account first.', needsCard: true };
  }
  return { ok: false, message: forClient(result.message), field: result.field };
}

export type ClientShop = {
  /** Whether domains can be bought here at all. */
  on: boolean;
  hasAccount: boolean;
  maySpend: boolean;
  /** Where the client signs in to their account, to add a card. */
  shopUrl: string | null;
};

/** What the portal's domain pages need to know before they draw anything. */
export async function clientShop(contact: ClientActor): Promise<ClientShop> {
  const [client, shopUrl] = await Promise.all([
    db.client.findFirst({ where: { id: contact.clientId, deletedAt: null }, select: { registrarShopperId: true } }),
    storefrontUrl(),
  ]);
  return { on: registrarOn() && Boolean(client), hasAccount: Boolean(client?.registrarShopperId), maySpend: maySpend(contact), shopUrl };
}

export type ClientOffer = { domain: string; priceMinor: number | null; currency: string | null; renewalMinor: number | null };

/** Names that are free to register, with a guide price. Looking keeps nothing. */
export async function clientFind(contact: ClientActor, typed: string): Promise<{ ok: true; exact: string | null; taken: boolean; offers: ClientOffer[] } | { ok: false; message: string }> {
  if (!registrarOn()) return { ok: false, message: LATER };
  if (!(await allow('domain-find', contact.clientId, { limit: 60, windowMinutes: 60 }))) return { ok: false, message: TOO_MANY };
  const found = await findFor(typed);
  if (!found.ok) return { ok: false, message: forClient(found.message) };
  // Only what this client could buy: free, ordinary, and not already somebody's service with us.
  const open = found.offers.filter((offer) => offer.available && !offer.blocked);
  return {
    ok: true,
    exact: found.exact,
    taken: Boolean(found.exact) && !open.some((offer) => offer.domain === found.exact),
    offers: open.map((offer) => ({
      domain: offer.domain,
      priceMinor: offer.price?.minor ?? null,
      currency: offer.price?.currency ?? null,
      renewalMinor: offer.renewal?.minor ?? null,
    })),
  };
}

/** Makes the client's own account at the registrar, in the main contact's name. */
export async function clientOpenAccount(contact: ClientActor): Promise<ClientResult> {
  if (!maySpend(contact)) return { ok: false, message: MAIN_ONLY };
  const [firstName = '', ...rest] = contact.name.trim().split(/\s+/);
  const result = await openAccountFor(placer(contact), { clientId: contact.clientId, firstName, lastName: rest.join(' ') || firstName, email: contact.email });
  return result.ok ? { ok: true, message: 'Account made.' } : { ok: false, message: forClient(result.message) };
}

/** Asks what registering a name costs, and holds the price. Buys nothing. */
export async function clientQuoteNew(input: { contact: ClientActor; domain: string; years: string | number }): Promise<ClientResult<{ orderId: string }>> {
  if (!maySpend(input.contact)) return { ok: false, message: MAIN_ONLY };
  if (!(await allow('domain-quote', input.contact.clientId, { limit: 30, windowMinutes: 60 }))) return { ok: false, message: TOO_MANY };
  return said(await quoteNewFor(placer(input.contact), { clientId: input.contact.clientId, domain: input.domain, years: input.years }));
}

/** Asks what renewing one of their own domains costs. Buys nothing. */
export async function clientQuoteRenewal(input: { contact: ClientActor; serviceId: string; years: string | number }): Promise<ClientResult<{ orderId: string }>> {
  if (!maySpend(input.contact)) return { ok: false, message: MAIN_ONLY };
  if (!(await allow('domain-quote', input.contact.clientId, { limit: 30, windowMinutes: 60 }))) return { ok: false, message: TOO_MANY };
  return said(await quoteRenewalFor(placer(input.contact), { serviceId: input.serviceId, years: input.years, clientId: input.contact.clientId }));
}

/** The main contact agrees to a held price, and the registrar is asked to buy with the card on their account. */
export async function clientAgree(input: { contact: ClientActor; orderId: string; agreed: boolean; typed: string; now?: Date }): Promise<ClientResult> {
  if (!maySpend(input.contact)) return { ok: false, message: MAIN_ONLY };
  return said(await agreeFor(placer(input.contact), { orderId: input.orderId, agreed: input.agreed, typed: input.typed, now: input.now, clientId: input.contact.clientId }));
}

/** Looks again at a purchase that has not finished. */
export async function clientCheck(input: { contact: ClientActor; orderId: string }): Promise<ClientResult> {
  return said(await checkFor({ orderId: input.orderId, resend: maySpend(input.contact), clientId: input.contact.clientId }));
}

/** Turns auto-renew on or off for one of their own domains. On means their card is charged when it comes due. */
export async function clientSetAutoRenew(input: { contact: ClientActor; serviceId: string; on: boolean }): Promise<ClientResult> {
  if (!maySpend(input.contact)) return { ok: false, message: MAIN_ONLY };
  return said(await autoRenewFor(placer(input.contact), { serviceId: input.serviceId, on: input.on, clientId: input.contact.clientId }));
}

/** One of this client's orders, for its page. Null when it is not theirs. */
export async function clientOrderView(contact: ClientActor, id: string, now: Date): Promise<OrderView | null> {
  const view = await orderViewFor(id, now, { mayBuy: maySpend(contact), clientId: contact.clientId });
  // What staff were told when it failed is not for the client.
  return view && { ...view, account: null, failure: view.failure ? forClient(view.failure) : null };
}

/** This client's purchases, newest first. */
export async function clientOrders(contact: ClientActor, where: { serviceId?: string } = {}, take = 10): Promise<OrderLine[]> {
  return ordersFor({ ...where, clientId: contact.clientId }, take);
}

/** Whether one of their domains can be renewed here: it has to sit in their own account. */
export async function clientDomainControls(contact: ClientActor, serviceId: string): Promise<{ autoRenew: boolean; maySpend: boolean } | null> {
  if (!registrarOn()) return null;
  const service = await db.managedService.findFirst({
    where: { id: serviceId, clientId: contact.clientId, kind: 'domain', isActive: true, registrarShopperId: { not: null } },
    select: { autoRenew: true },
  });
  return service && { autoRenew: service.autoRenew, maySpend: maySpend(contact) };
}

// ── Mailboxes ────────────────────────────────────────────────────────────────

/** The mailboxes on one of their own domains. Null when it is not one of theirs in their own account. */
export async function clientMailboxes(contact: ClientActor, serviceId: string): Promise<(MailboxList & { mayAdd: boolean }) | null> {
  const list = await mailboxesFor(serviceId, { clientId: contact.clientId });
  return list && { ...list, problem: list.problem ? LATER : null, mayAdd: maySpend(contact) };
}

export type ClientMailboxResult = { ok: true; message: string } | { ok: false; message: string; field?: MailboxField; consent?: string[]; needsPlan?: boolean };

/** The main contact adds a mailbox on one of their own domains. A trial that renews by itself is theirs to agree to. */
export async function clientAddMailbox(input: { contact: ClientActor; serviceId: string; local: string; firstName: string; lastName: string; agreed: boolean }): Promise<ClientMailboxResult> {
  if (!maySpend(input.contact)) return { ok: false, message: MAIN_ONLY };
  if (!(await allow('mailbox-add', input.contact.clientId, { limit: 20, windowMinutes: 60 }))) return { ok: false, message: TOO_MANY };
  const { contact, ...typed } = input;
  const result = await addMailboxFor(placer(contact), { ...typed, clientId: contact.clientId });
  if (result.ok) return { ok: true, message: forClient(result.message) };
  if (result.consent) return { ok: false, message: result.message, field: result.field, consent: result.consent };
  return { ok: false, message: forClient(result.message), field: result.field, needsPlan: result.code === 'NO_PLAN' };
}

// ── The shop: email plans, hosting, certificates ─────────────────────────────

function saidShop<Extra extends object>(result: ShopResult<Extra>): ClientResult<Extra> {
  if (result.ok) return { ...result, message: forClient(result.message) };
  if (result.code === 'NO_CARD' || result.code === 'PAYMENT_INSTRUMENT_REQUIRED') return { ok: false, message: 'Add a card to your account first.', needsCard: true };
  return { ok: false, message: forClient(result.message), field: result.field };
}

/** What they can buy, with prices, and the domains of theirs it can be for. Null when there is nothing to show yet. */
export async function clientShopOffers(contact: ClientActor): Promise<{ offers: ShopOffer[]; domains: string[] } | null> {
  if (!registrarOn()) return null;
  const found = await shopFor(contact.clientId);
  return found.ok ? { offers: found.offers, domains: found.domains } : null;
}

/** The main contact chooses something: its price is held. Buys nothing. */
export async function clientStartShopOrder(input: { contact: ClientActor; variantId: string; domain: string }): Promise<ClientResult<{ orderId: string }>> {
  if (!maySpend(input.contact)) return { ok: false, message: MAIN_ONLY };
  if (!(await allow('shop-start', input.contact.clientId, { limit: 30, windowMinutes: 60 }))) return { ok: false, message: TOO_MANY };
  return saidShop(await startShopFor(placer(input.contact), { clientId: input.contact.clientId, variantId: input.variantId, domain: input.domain }));
}

/** The main contact agrees, and the card on their account is charged. */
export async function clientAgreeShopOrder(input: { contact: ClientActor; orderId: string; agreed: boolean; now?: Date }): Promise<ClientResult> {
  if (!maySpend(input.contact)) return { ok: false, message: MAIN_ONLY };
  return saidShop(await agreeShopFor(placer(input.contact), { orderId: input.orderId, agreed: input.agreed, now: input.now, clientId: input.contact.clientId }));
}

/** Looks again at a purchase that has not finished. */
export async function clientCheckShopOrder(input: { contact: ClientActor; orderId: string }): Promise<ClientResult> {
  return saidShop(await checkShopFor({ orderId: input.orderId, resend: maySpend(input.contact), clientId: input.contact.clientId }));
}

/** One of this client's shop orders. Null when it is not theirs. */
export async function clientShopOrderView(contact: ClientActor, id: string): Promise<ShopOrderView | null> {
  const view = await shopOrderViewFor(id, { mayBuy: maySpend(contact), clientId: contact.clientId });
  return view && { ...view, failure: view.failure ? forClient(view.failure) : null };
}

/** This client's shop purchases, newest first. */
export async function clientShopOrders(contact: ClientActor, take = 10): Promise<ShopOrderLine[]> {
  return shopOrdersFor(contact.clientId, take);
}
