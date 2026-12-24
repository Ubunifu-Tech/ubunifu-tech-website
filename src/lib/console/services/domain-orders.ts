import 'server-only';
import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { auditData, can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { protectedDomains } from '@/lib/console/integrations';
import { getRegistrarDomain, registrarConfigured, registrarProblemSentence } from '@/lib/console/integrations/godaddy';
import {
  buyRegistration,
  buyRenewal,
  checkDomain,
  quoteRegistration,
  quoteRenewal,
  readRegistration,
  readRenewal,
  setAutoRenew,
  suggestDomains,
  type Agreement,
  type DomainOffer,
  type PurchaseState,
} from '@/lib/console/integrations/godaddy-purchases';
import type { ProviderResult } from '@/lib/console/integrations/types';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { formatMoney, formatShortDate } from '@/lib/console/money';
import {
  consentProblem,
  ORDER_REFUSAL,
  priceProblem,
  quoteUsable,
  readSearch,
  readYears,
  yearsWords,
} from '@/lib/console/domain-order-rules';
import { domainProblem, isProtectedDomain, normaliseDomain, PROTECTED_DOMAIN } from '@/lib/console/service-rules';
import { forAction } from './managed-services';
import { REGISTRAR } from './registrar';

/**
 * Buying at the registrar: a new domain for a client, a renewal, and whether
 * a domain renews by itself.
 *
 * A new name is bought inside the client's own customer account at the
 * registrar (services/registrar-accounts.ts), so it is registered in their
 * name; a renewal is bought in whichever account holds the domain. The
 * registrar takes payment at once and a purchase cannot be undone, so the
 * order of things here is fixed:
 *
 * 1. A price is asked for and kept as a DomainOrder, status `quoted`.
 *    Nothing is bought. The registrar holds the price for a few minutes.
 * 2. An owner, and only an owner, opens that order, sees the price, whose
 *    name it will be in and the registrar's agreements, types the domain and
 *    ticks that they agree. That moment is written down first (`submitted`,
 *    agreedAt, agreedById), so a call that never answers is not a mystery.
 * 3. Only then is the registrar asked to buy, with that moment and the
 *    order's own key, so sending it twice buys once.
 * 4. The registrar finishes later. Its record is read until it says done or
 *    failed; a registration makes the domain's service when it is done.
 *
 * Nobody but an owner's click starts step 3: there is no schedule and no
 * retry of its own, and the console assistant can reach none of this. A
 * check fails if any of that changes.
 */

const OWNER_ONLY = 'Only an owner can buy at the registrar.';
const NOT_CONNECTED = 'The registrar is not connected.';
const GONE = 'That order no longer exists.';
const GONE_SERVICE = 'That service no longer exists.';
const NO_ACCOUNT = (client: string) => `${client} has no account at the registrar yet. Make one first.`;
const mayManage = (staff: StaffActor) => can(staff, 'services');
const isOwner = (staff: StaffActor) => staff.role === 'owner';

/**
 * Who is asking: someone on our staff, or the client's own contact in the
 * portal. Each exported function for staff checks the role and calls the
 * function beside it that does the work; services/client-domain-orders.ts
 * checks the contact and calls the same one, always with `clientId`, which
 * holds everything to that client and to their own account.
 */
export type Placer = { type: 'staff' | 'client'; id: string };
const auditAs = (by: Placer) => (by.type === 'staff' ? ('staff' as const) : ('client_contact' as const));
const guarded = (domain: string) => isProtectedDomain(domain, protectedDomains());

export type OrderResult<Extra = object> = ({ ok: true; message: string } & Extra) | { ok: false; message: string; field?: string; /** The registrar's own name for why, when it gave one. */ code?: string };

/** What the registrar said no with, in our words where we have them. */
function refusal(result: { problem: Parameters<typeof registrarProblemSentence>[0]['problem']; detail?: string; code?: string }): string {
  return (result.code && ORDER_REFUSAL[result.code]) || registrarProblemSentence(result);
}

// ── Finding a name ──────────────────────────────────────────────────────────

export type FoundDomain = DomainOffer & {
  /** Why it cannot be bought from here though the registrar would sell it, or null. */
  blocked: string | null;
};

export type Found = { ok: true; exact: string | null; offers: FoundDomain[] } | { ok: false; message: string };

/** Looks for a name: the one typed, if it was a whole domain, and free names like it. Reads only. */
export async function findDomains(staff: StaffActor, typed: string): Promise<Found> {
  if (!mayManage(staff)) return { ok: false, message: NO_PERMISSION };
  return findFor(typed);
}

/** The same, for whoever may look. */
export async function findFor(typed: string): Promise<Found> {
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const search = readSearch(typed);
  if (!search.ok) return search;

  const [exact, like] = await Promise.all([
    search.domain && !guarded(search.domain) ? checkDomain(search.domain) : null,
    suggestDomains(search.word, 8),
  ]);
  // The name asked for decides whether the search worked; suggestions are extra.
  if (exact && !exact.ok) return { ok: false, message: refusal(exact) };
  if (!exact && !like.ok) return { ok: false, message: refusal(like) };

  const offers = new Map<string, DomainOffer>();
  if (exact?.ok) offers.set(exact.value.domain, exact.value);
  if (like.ok) for (const offer of like.value) if (!offers.has(offer.domain)) offers.set(offer.domain, offer);
  const names = [...offers.keys()];
  const tracked = names.length
    ? await db.managedService.findMany({
        where: { kind: 'domain', isActive: true, identifier: { in: names, mode: 'insensitive' } },
        select: { identifier: true },
      })
    : [];
  const have = new Set(tracked.map((row) => row.identifier!.toLowerCase()));
  return {
    ok: true,
    exact: search.domain,
    offers: [...offers.values()].map((offer) => ({
      ...offer,
      blocked: guarded(offer.domain)
        ? 'Ours'
        : have.has(offer.domain)
          ? 'Already a service'
          : !offer.available
            ? null
            : offer.premium
              ? 'Premium'
              : offer.price && priceProblem(offer.price, 0)
                ? 'Over the limit'
                : null,
    })),
  };
}

// ── A price ─────────────────────────────────────────────────────────────────

function stored(agreements: Agreement[]) {
  return agreements.map((agreement) => ({ type: agreement.type, title: agreement.title, url: agreement.url }));
}

/** Asks the registrar what registering a name for a client costs, and keeps the answer. Buys nothing. */
export async function quoteNewDomain(input: {
  staff: StaffActor;
  clientId: string;
  domain: string;
  years: string | number;
}): Promise<OrderResult<{ orderId: string }>> {
  if (!isOwner(input.staff)) return { ok: false, message: OWNER_ONLY };
  return quoteNewFor({ type: 'staff', id: input.staff.id }, input);
}

/** The same, for whoever may: the caller has settled that. */
export async function quoteNewFor(by: Placer, input: { clientId: string; domain: string; years: string | number }): Promise<OrderResult<{ orderId: string }>> {
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const domain = normaliseDomain(input.domain);
  const said = domainProblem(domain);
  if (said) return { ok: false, message: said, field: 'domain' };
  if (guarded(domain)) return { ok: false, message: PROTECTED_DOMAIN, field: 'domain' };
  const years = readYears(input.years);
  if (!years) return { ok: false, message: 'Choose how many years.', field: 'years' };
  const client = await db.client.findFirst({ where: { id: input.clientId, deletedAt: null }, select: { id: true, name: true, registrarShopperId: true } });
  if (!client) return { ok: false, message: 'That client no longer exists.' };
  // A new name is always bought in the client's own account, never in ours.
  if (!client.registrarShopperId) return { ok: false, message: NO_ACCOUNT(client.name) };
  const as = client.registrarShopperId;
  const already = await db.managedService.findFirst({
    where: { kind: 'domain', isActive: true, identifier: { equals: domain, mode: 'insensitive' } },
    select: { client: { select: { name: true } } },
  });
  if (already) return { ok: false, message: `${domain} is already tracked for ${already.client.name}.`, field: 'domain' };
  const underway = await db.domainOrder.findFirst({ where: { kind: 'register', domain, status: 'submitted' }, select: { id: true } });
  if (underway) return { ok: false, message: `${domain} is already being bought.`, field: 'domain' };

  const quote = await quoteRegistration(domain, years, as);
  if (!quote.ok) {
    if (quote.problem === 'unavailable') return { ok: false, message: `${domain} is taken.`, field: 'domain' };
    return { ok: false, message: refusal(quote), code: 'code' in quote ? quote.code : undefined };
  }
  const tooMuch = priceProblem(quote.value.price, quote.value.fees);
  if (tooMuch) return { ok: false, message: tooMuch };
  if (quote.value.domain !== domain || quote.value.period !== years) return { ok: false, message: 'The registrar answered for something else. Try again.' };

  const order = await db.domainOrder.create({
    data: {
      kind: 'register',
      domain,
      period: years,
      clientId: client.id,
      shopperId: as,
      priceMinor: quote.value.price.minor,
      currency: quote.value.price.currency,
      renewalMinor: quote.value.renewal?.currency === quote.value.price.currency ? quote.value.renewal.minor : null,
      registrant: quote.value.registrant,
      agreements: stored(quote.value.agreements),
      quoteToken: quote.value.token,
      quoteExpiresAt: quote.value.expiresAt,
      idempotencyKey: randomUUID(),
      quotedById: by.id,
      placedBy: by.type,
    },
    select: { id: true },
  });
  return { ok: true, message: 'Price held.', orderId: order.id };
}

/** Asks the registrar what renewing a domain service costs, and keeps the answer. Buys nothing. */
export async function quoteDomainRenewal(input: { staff: StaffActor; serviceId: string; years: string | number }): Promise<OrderResult<{ orderId: string }>> {
  if (!isOwner(input.staff)) return { ok: false, message: OWNER_ONLY };
  return quoteRenewalFor({ type: 'staff', id: input.staff.id }, input);
}

/** The same, for whoever may. With `clientId`, only that client's domain, and only one in their own account. */
export async function quoteRenewalFor(by: Placer, input: { serviceId: string; years: string | number; clientId?: string }): Promise<OrderResult<{ orderId: string }>> {
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const years = readYears(input.years);
  if (!years) return { ok: false, message: 'Choose how many years.', field: 'years' };
  const on = await domainService(input.serviceId);
  if (!on.ok) return on;
  if (input.clientId && (on.row.client.id !== input.clientId || !on.row.registrarShopperId)) return { ok: false, message: GONE_SERVICE };
  const underway = await db.domainOrder.findFirst({ where: { kind: 'renew', serviceId: on.row.id, status: 'submitted' }, select: { id: true } });
  if (underway) return { ok: false, message: 'A renewal is already in progress.' };

  const quote = await quoteRenewal(on.domain, years, on.row.registrarShopperId);
  if (!quote.ok) {
    if (quote.problem === 'not_found') return { ok: false, message: `${on.domain} is not in our account at the registrar.` };
    return { ok: false, message: refusal(quote), code: 'code' in quote ? quote.code : undefined };
  }
  const tooMuch = priceProblem(quote.value.price, 0);
  if (tooMuch) return { ok: false, message: tooMuch };
  if (quote.value.domain !== on.domain || quote.value.period !== years) return { ok: false, message: 'The registrar answered for something else. Try again.' };

  const order = await db.domainOrder.create({
    data: {
      kind: 'renew',
      domain: on.domain,
      period: years,
      clientId: on.row.client.id,
      serviceId: on.row.id,
      shopperId: on.row.registrarShopperId,
      priceMinor: quote.value.price.minor,
      currency: quote.value.price.currency,
      quoteToken: quote.value.token,
      quoteExpiresAt: quote.value.expiresAt,
      expiresBefore: quote.value.from,
      expiresAfter: quote.value.to,
      idempotencyKey: randomUUID(),
      quotedById: by.id,
      placedBy: by.type,
    },
    select: { id: true },
  });
  return { ok: true, message: 'Price held.', orderId: order.id };
}

type Row = NonNullable<Awaited<ReturnType<typeof forAction>>>;

/** A domain service and its domain, refused when it is not one or is ours. */
async function domainService(serviceId: string): Promise<{ ok: true; row: Row; domain: string } | { ok: false; message: string }> {
  const row = await forAction(serviceId);
  if (!row) return { ok: false, message: 'That service no longer exists.' };
  const domain = row.kind === 'domain' && row.identifier ? normaliseDomain(row.identifier) : '';
  if (!domain || domainProblem(domain)) return { ok: false, message: 'That service is not a domain name.' };
  if (guarded(domain)) return { ok: false, message: PROTECTED_DOMAIN };
  return { ok: true, row, domain };
}

// ── Agreeing, and the purchase ──────────────────────────────────────────────

const ORDER = {
  id: true,
  kind: true,
  status: true,
  domain: true,
  period: true,
  clientId: true,
  serviceId: true,
  shopperId: true,
  priceMinor: true,
  currency: true,
  renewalMinor: true,
  registrant: true,
  agreements: true,
  quoteToken: true,
  quoteExpiresAt: true,
  idempotencyKey: true,
  externalId: true,
  expiresBefore: true,
  expiresAfter: true,
  quotedById: true,
  agreedAt: true,
  agreedById: true,
  placedBy: true,
  failure: true,
  createdAt: true,
  client: { select: { name: true, slug: true, deletedAt: true } },
} as const;

type Order = NonNullable<Awaited<ReturnType<typeof loadOrder>>>;

function loadOrder(id: string) {
  return db.domainOrder.findUnique({ where: { id }, select: ORDER });
}

function agreementsOf(order: Pick<Order, 'agreements'>): Agreement[] {
  const rows = Array.isArray(order.agreements) ? (order.agreements as { type?: unknown; title?: unknown; url?: unknown }[]) : [];
  return rows
    .filter((row) => typeof row?.type === 'string')
    .map((row) => ({ type: row.type as string, title: typeof row.title === 'string' ? row.title : (row.type as string), url: typeof row.url === 'string' ? row.url : null }));
}

const priceWords = (order: Pick<Order, 'priceMinor' | 'currency'>) => formatMoney(order.priceMinor, order.currency);

/**
 * An owner agrees to a held price, and the registrar is asked to buy. The
 * only way a purchase starts. `now` is the moment of the click as the server
 * received it, and is what the registrar is told.
 */
export async function agreeAndBuy(input: { staff: StaffActor; orderId: string; agreed: boolean; typed: string; now?: Date }): Promise<OrderResult> {
  if (!isOwner(input.staff)) return { ok: false, message: OWNER_ONLY };
  return agreeFor({ type: 'staff', id: input.staff.id }, input);
}

/** The same, for whoever may. With `clientId`, only that client's order, and only one in their own account. */
export async function agreeFor(by: Placer, input: { orderId: string; agreed: boolean; typed: string; now?: Date; clientId?: string }): Promise<OrderResult> {
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const order = await loadOrder(input.orderId);
  if (!order || order.client.deletedAt) return { ok: false, message: GONE };
  if (input.clientId && (order.clientId !== input.clientId || !order.shopperId)) return { ok: false, message: GONE };
  if (order.status !== 'quoted') return { ok: false, message: 'This was already sent to the registrar.' };
  const now = input.now ?? new Date();
  if (!quoteUsable(order, now)) return { ok: false, message: ORDER_REFUSAL.QUOTE_EXPIRED! };
  if (guarded(order.domain)) return { ok: false, message: PROTECTED_DOMAIN };
  const missing = consentProblem({ agreed: input.agreed, typed: input.typed, domain: order.domain });
  if (missing) return { ok: false, ...missing };

  // Written before the registrar is asked. Only one click wins.
  const claimed = await db.domainOrder.updateMany({
    where: { id: order.id, status: 'quoted' },
    data: { status: 'submitted', agreedAt: now, agreedById: by.id, placedBy: by.type },
  });
  if (claimed.count !== 1) return { ok: false, message: 'This was already sent to the registrar.' };
  await recordAudit({
    actorType: auditAs(by),
    actorId: by.id,
    action: order.kind === 'register' ? 'domain_order.registration_agreed' : 'domain_order.renewal_agreed',
    entityType: 'DomainOrder',
    entityId: order.id,
    summary: `${order.domain} for ${order.client.name}, ${yearsWords(order.period)}, ${priceWords(order)} before tax and fees`,
  });

  return send({ ...order, status: 'submitted', agreedAt: now, agreedById: by.id, placedBy: by.type });
}

/** Sends an agreed order, with its own key, and deals with the answer. */
async function send(order: Order): Promise<OrderResult> {
  if (order.status !== 'submitted' || !order.agreedAt || !order.quoteToken) return { ok: false, message: 'There is nothing to send.' };
  const common = { token: order.quoteToken, domain: order.domain, period: order.period, agreedAt: order.agreedAt, once: order.idempotencyKey, as: order.shopperId };
  const sent: ProviderResult<PurchaseState> =
    order.kind === 'register'
      ? await buyRegistration({ ...common, agreementTypes: agreementsOf(order).map((agreement) => agreement.type) })
      : await buyRenewal(common);

  if (!sent.ok) {
    // No answer: it may have gone through. Left as it is, to be looked at again.
    if (sent.problem === 'unreachable') {
      return { ok: false, message: 'The registrar did not answer, so this may or may not have gone through. Check again in a minute.' };
    }
    const why = refusal(sent);
    await fail(order, why);
    return { ok: false, message: why };
  }
  await db.domainOrder.update({ where: { id: order.id }, data: { externalId: sent.value.id } });
  return settle({ ...order, externalId: sent.value.id }, sent.value);
}

async function fail(order: Pick<Order, 'id' | 'kind' | 'domain' | 'client' | 'agreedById'>, why: string) {
  const changed = await db.domainOrder.updateMany({ where: { id: order.id, status: 'submitted' }, data: { status: 'failed', failure: why.slice(0, 500), quoteToken: null } });
  if (changed.count !== 1) return;
  await recordAudit({
    actorType: 'system',
    actorId: null,
    action: order.kind === 'register' ? 'domain_order.registration_failed' : 'domain_order.renewal_failed',
    entityType: 'DomainOrder',
    entityId: order.id,
    summary: `${order.domain} for ${order.client.name}: ${why}`.slice(0, 400),
  });
}

/** Marks an order bought, once, and does what follows: a registration makes the service, a renewal moves its date. */
async function complete(order: Order, expiresAt: Date | null): Promise<void> {
  // What the registrar holds now, for the date and whether it renews by itself. Best effort.
  const held = await getRegistrarDomain(order.domain, order.shopperId);
  const expires = expiresAt ?? (held.ok ? held.value.expiresAt : null) ?? order.expiresAfter;
  await db.$transaction(async (tx) => {
    const changed = await tx.domainOrder.updateMany({
      where: { id: order.id, status: 'submitted' },
      data: { status: 'completed', expiresAfter: expires, quoteToken: null, failure: null },
    });
    if (changed.count !== 1) return;

    let serviceId = order.serviceId;
    if (order.kind === 'register') {
      const existing = await tx.managedService.findFirst({
        where: { kind: 'domain', isActive: true, identifier: { equals: order.domain, mode: 'insensitive' } },
        select: { id: true },
      });
      serviceId =
        existing?.id ??
        (
          await tx.managedService.create({
            data: {
              clientId: order.clientId,
              kind: 'domain',
              label: order.domain,
              identifier: order.domain,
              provider: REGISTRAR,
              registrant: order.registrant?.slice(0, 160) ?? null,
              registrarShopperId: order.shopperId,
              autoRenew: held.ok ? held.value.autoRenew : true,
              startsAt: order.agreedAt,
              renewsAt: expires,
            },
            select: { id: true },
          })
        ).id;
      await tx.domainOrder.update({ where: { id: order.id }, data: { serviceId } });
    } else if (serviceId && expires) {
      await tx.managedService.updateMany({ where: { id: serviceId, isActive: true }, data: { renewsAt: expires, provider: REGISTRAR } });
    }
    await tx.auditEvent.create({
      data: await auditData({
        actorType: order.placedBy === 'client' ? 'client_contact' : 'staff',
        actorId: order.agreedById,
        action: order.kind === 'register' ? 'service.domain_registered' : 'service.domain_renewed',
        entityType: serviceId ? 'ManagedService' : 'DomainOrder',
        entityId: serviceId ?? order.id,
        summary: `${order.domain} for ${order.client.name}, ${yearsWords(order.period)}, ${priceWords(order)} before tax and fees${
          expires ? `, expires ${formatShortDate(expires)}` : ''
        }`,
      }),
    });
  });
}

/**
 * Where a sent order stands, asked of the registrar: finished, failed, or
 * still going. `known` is an answer already in hand.
 */
async function settle(order: Order, known?: PurchaseState, resend = false): Promise<OrderResult> {
  if (order.status !== 'submitted') return { ok: true, message: 'Nothing to check.' };

  if (!order.externalId) {
    // It was sent and no answer came. While the price still stands, an owner
    // pressing Check again sends the same purchase with the same key, which
    // buys once at most. Nothing else sends it again.
    if (order.quoteToken && order.quoteExpiresAt.getTime() > Date.now()) {
      if (resend) return send(order);
      return { ok: true, message: 'The registrar has not answered yet.' };
    }
    // After that, the registrar's own list says whether it happened.
    const held = await getRegistrarDomain(order.domain, order.shopperId);
    if (held.ok) {
      const moved = order.kind === 'register' || (held.value.expiresAt && order.expiresBefore && held.value.expiresAt.getTime() > order.expiresBefore.getTime());
      if (moved) {
        await complete(order, held.value.expiresAt);
        return { ok: true, message: 'Bought.' };
      }
      const why = 'Its expiry date at the registrar has not moved, so it was not renewed.';
      await fail(order, why);
      return { ok: false, message: why };
    }
    if (held.problem === 'not_found') {
      const why = 'The registrar holds no such domain in our account, so it was not bought.';
      await fail(order, why);
      return { ok: false, message: why };
    }
    return { ok: false, message: registrarProblemSentence(held) };
  }

  let state = known;
  if (!state) {
    const read = await (order.kind === 'register' ? readRegistration(order.externalId, order.shopperId) : readRenewal(order.externalId, order.shopperId));
    if (!read.ok) return { ok: false, message: registrarProblemSentence(read) };
    state = read.value;
  }
  if (state.status === 'completed') {
    await complete(order, state.expiresAt);
    return { ok: true, message: 'Bought.' };
  }
  if (state.status === 'failed') {
    const why = 'The registrar could not complete it. Look at the orders on our account there before trying again.';
    await fail(order, why);
    return { ok: false, message: why };
  }
  // The registrar is still working. One more look, straight away, catches the usual case.
  if (known) return settle(order);
  return { ok: true, message: 'The registrar is still working on it.' };
}

/**
 * Looks again at an order that was sent and has not finished. Anyone who
 * manages services may ask. It buys nothing new: at most, for an owner, it
 * sends again the purchase that owner's click already made.
 */
export async function checkOrder(input: { staff: StaffActor; orderId: string }): Promise<OrderResult> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION };
  return checkFor({ orderId: input.orderId, resend: isOwner(input.staff) });
}

/** The same, for whoever may. `resend` only for someone who could have agreed to it. */
export async function checkFor(input: { orderId: string; resend: boolean; clientId?: string }): Promise<OrderResult> {
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const order = await loadOrder(input.orderId);
  if (!order) return { ok: false, message: GONE };
  if (input.clientId && (order.clientId !== input.clientId || !order.shopperId)) return { ok: false, message: GONE };
  return settle(order, undefined, input.resend);
}

// ── Auto-renew ──────────────────────────────────────────────────────────────

/** Says at the registrar whether a domain renews by itself. On means our card is charged when it comes due, so an owner decides. */
export async function setDomainAutoRenew(input: { staff: StaffActor; serviceId: string; on: boolean }): Promise<OrderResult> {
  if (!isOwner(input.staff)) return { ok: false, message: 'Only an owner can change this.' };
  return autoRenewFor({ type: 'staff', id: input.staff.id }, input);
}

/** The same, for whoever may. With `clientId`, only that client's domain, and only one in their own account. */
export async function autoRenewFor(by: Placer, input: { serviceId: string; on: boolean; clientId?: string }): Promise<OrderResult> {
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const on = await domainService(input.serviceId);
  if (!on.ok) return on;
  if (input.clientId && (on.row.client.id !== input.clientId || !on.row.registrarShopperId)) return { ok: false, message: GONE_SERVICE };
  const changed = await setAutoRenew(on.domain, input.on, randomUUID(), on.row.registrarShopperId);
  if (!changed.ok) {
    if (changed.problem === 'not_found') return { ok: false, message: `${on.domain} is not in our account at the registrar.` };
    return { ok: false, message: refusal(changed) };
  }
  await db.managedService.update({ where: { id: on.row.id }, data: { autoRenew: input.on, provider: REGISTRAR } });
  await recordAudit({
    actorType: auditAs(by),
    actorId: by.id,
    action: 'service.auto_renew_changed',
    entityType: 'ManagedService',
    entityId: on.row.id,
    summary: `${on.domain} ${input.on ? (on.row.registrarShopperId ? 'renews by itself at the registrar' : 'renews by itself at the registrar, charged to our card') : 'no longer renews by itself'}`,
  });
  return { ok: true, message: input.on ? 'It renews by itself now.' : 'It no longer renews by itself.' };
}

// ── For the pages ───────────────────────────────────────────────────────────

export type OrderView = {
  id: string;
  kind: 'register' | 'renew';
  status: 'quoted' | 'submitted' | 'completed' | 'failed';
  domain: string;
  years: number;
  client: { name: string; slug: string };
  serviceId: string | null;
  price: string;
  renewal: string | null;
  registrant: string | null;
  agreements: Agreement[];
  quoteExpiresAt: Date;
  /** Whether the price can still be agreed to. */
  usable: boolean;
  expiresBefore: Date | null;
  expiresAfter: Date | null;
  agreedAt: Date | null;
  agreedBy: string | null;
  failure: string | null;
  /** Whether this person may agree to it. */
  mayBuy: boolean;
  /** The customer account at the registrar it is bought in. Null: our own. */
  account: string | null;
};

/**
 * One order, for its page. An order that was sent and has not finished is
 * looked at again first, so opening the page is how it moves on.
 */
export async function orderView(staff: StaffActor, id: string, now: Date): Promise<OrderView | null> {
  if (!mayManage(staff)) return null;
  return orderViewFor(id, now, { mayBuy: isOwner(staff) });
}

/** The same, for whoever may see it. With `clientId`, only that client's order in their own account. */
export async function orderViewFor(id: string, now: Date, scope: { mayBuy: boolean; clientId?: string }): Promise<OrderView | null> {
  let order = await loadOrder(id);
  if (!order || order.client.deletedAt) return null;
  if (scope.clientId && (order.clientId !== scope.clientId || !order.shopperId)) return null;
  if (order.status === 'submitted' && registrarConfigured()) {
    await settle(order);
    order = (await loadOrder(id)) ?? order;
  }
  const agreedBy = !order.agreedById
    ? null
    : order.placedBy === 'client'
      ? await db.clientContact.findUnique({ where: { id: order.agreedById }, select: { name: true } })
      : await db.staffUser.findUnique({ where: { id: order.agreedById }, select: { name: true } });
  return {
    id: order.id,
    kind: order.kind,
    status: order.status,
    domain: order.domain,
    years: order.period,
    client: { name: order.client.name, slug: order.client.slug },
    serviceId: order.serviceId,
    price: priceWords(order),
    renewal: order.renewalMinor ? formatMoney(order.renewalMinor, order.currency) : null,
    registrant: order.registrant,
    agreements: agreementsOf(order),
    quoteExpiresAt: order.quoteExpiresAt,
    usable: quoteUsable(order, now),
    expiresBefore: order.expiresBefore,
    expiresAfter: order.expiresAfter,
    agreedAt: order.agreedAt,
    agreedBy: agreedBy?.name ?? null,
    failure: order.failure,
    mayBuy: scope.mayBuy,
    account: order.shopperId,
  };
}

export type OrderLine = { id: string; kind: 'register' | 'renew'; status: 'submitted' | 'completed' | 'failed'; domain: string; client: string; price: string; agreedAt: Date | null };

/** The purchases an owner agreed to, newest first: for the page where names are found, or one service's own. */
export async function ordersAgreed(staff: StaffActor, where: { serviceId?: string } = {}, take = 10): Promise<OrderLine[]> {
  if (!mayManage(staff)) return [];
  return ordersFor(where, take);
}

/** The same, for whoever may see them. With `clientId`, only that client's, in their own account. */
export async function ordersFor(where: { serviceId?: string; clientId?: string }, take = 10): Promise<OrderLine[]> {
  const rows = await db.domainOrder.findMany({
    where: {
      status: { not: 'quoted' },
      client: { deletedAt: null },
      ...(where.serviceId ? { serviceId: where.serviceId } : {}),
      ...(where.clientId ? { clientId: where.clientId, shopperId: { not: null } } : {}),
    },
    orderBy: { agreedAt: 'desc' },
    take,
    select: { id: true, kind: true, status: true, domain: true, priceMinor: true, currency: true, agreedAt: true, client: { select: { name: true } } },
  });
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status as OrderLine['status'],
    domain: row.domain,
    client: row.client.name,
    price: formatMoney(row.priceMinor, row.currency),
    agreedAt: row.agreedAt,
  }));
}

/** Whether there is a registrar to buy at. For pages, which never import the registrar's client. */
export function registrarOn(): boolean {
  return registrarConfigured();
}
