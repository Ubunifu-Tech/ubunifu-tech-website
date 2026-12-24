import 'server-only';
import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { auditData, can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { registrarConfigured, registrarProblemSentence } from '@/lib/console/integrations/godaddy';
import { completeCheckout, getCheckout, lookupVariant, openCheckout, searchCatalog, type ShopAgreement, type ShopCheckout } from '@/lib/console/integrations/godaddy-shopping';
import type { ProviderResult } from '@/lib/console/integrations/types';
import { formatMoney } from '@/lib/console/money';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { normaliseDomain } from '@/lib/console/service-rules';
import { SHOP_REFUSAL, shopKind, shopNeedsProblem, shopPriceProblem, type ShopStatus } from '@/lib/console/shop-rules';

/**
 * Buying what the registrar sells besides domains, for a client: an email
 * plan, hosting, a certificate. Always in the client's own customer
 * account, and paid with the card saved on it. We never see a card.
 *
 * The order of things is fixed. Choosing something makes a checkout at the
 * registrar and keeps it here as a ShopOrder, status `open`: it has a
 * price and has bought nothing. Agreeing is written down (`submitted`,
 * who, when) before the registrar is asked to complete, and that moment is
 * what the registrar is told. Each order has its own key, so completing
 * twice charges once. When it is bought, the service it is appears under
 * the client's services.
 *
 * In the console only an owner buys. The portal's caller is
 * services/client-domain-orders.ts, for the client's main contact.
 */

const OWNER_ONLY = 'Only an owner can buy at the registrar.';
const NOT_CONNECTED = 'The registrar is not connected.';
const GONE = 'That order no longer exists.';
const NO_ACCOUNT = 'There is no account at the registrar to buy in yet.';
const NO_CARD = 'The account has no card.';
const SENT = 'This was already sent to the registrar.';
const SILENT = 'The registrar did not answer, so this may or may not have gone through. Check again in a minute.';
export const SHOP_PROVIDER = 'GoDaddy';

const isOwner = (staff: StaffActor) => staff.role === 'owner';
export type ShopPlacer = { type: 'staff' | 'client'; id: string };
const auditAs = (by: ShopPlacer) => (by.type === 'staff' ? ('staff' as const) : ('client_contact' as const));

export type ShopResult<Extra = object> = ({ ok: true; message: string } & Extra) | { ok: false; message: string; field?: string; /** NO_CARD, or the registrar's own name for why. */ code?: string };

function refusal(result: { problem: Parameters<typeof registrarProblemSentence>[0]['problem']; detail?: string; code?: string }): string {
  return (result.code && SHOP_REFUSAL[result.code]) || registrarProblemSentence(result);
}

export type ShopOffer = { variantId: string; product: string; title: string; kind: string; price: string; renewal: string | null; needsDomain: boolean };

/** The client's own account, and the domains in it that something could be bought for. */
async function accountOf(clientId: string): Promise<{ name: string; shopperId: string; domains: string[] } | null> {
  const client = await db.client.findFirst({
    where: { id: clientId, deletedAt: null },
    select: { name: true, registrarShopperId: true, managedServices: { where: { kind: 'domain', isActive: true, registrarShopperId: { not: null } }, select: { identifier: true, registrarShopperId: true } } },
  });
  if (!client?.registrarShopperId) return null;
  const domains = client.managedServices.filter((row) => row.identifier && row.registrarShopperId === client.registrarShopperId).map((row) => normaliseDomain(row.identifier!));
  return { name: client.name, shopperId: client.registrarShopperId, domains: [...new Set(domains)].sort() };
}

/** What can be bought for a client, with prices, and the domains it can be bought for. Keeps nothing. */
export async function shopFor(clientId: string): Promise<{ ok: true; offers: ShopOffer[]; domains: string[] } | { ok: false; message: string }> {
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const account = await accountOf(clientId);
  if (!account) return { ok: false, message: NO_ACCOUNT };
  const read = await searchCatalog(account.shopperId);
  if (!read.ok) return { ok: false, message: registrarProblemSentence(read) };
  const offers = read.value
    .filter((variant) => !shopPriceProblem(variant.price) && !shopNeedsProblem(variant.needs))
    .map((variant) => ({
      variantId: variant.id,
      product: variant.product,
      title: variant.title,
      kind: shopKind(variant.productId),
      price: formatMoney(variant.price.minor, variant.price.currency),
      renewal: variant.renewal ? formatMoney(variant.renewal.minor, variant.renewal.currency) : null,
      needsDomain: variant.needs.includes('domain'),
    }));
  return { ok: true, offers, domains: account.domains };
}

type Chosen = { clientId: string; variantId: string; domain: string };

/** An owner chooses something for a client: a checkout is made and kept. Buys nothing. */
export async function startShopOrder(input: { staff: StaffActor } & Chosen): Promise<ShopResult<{ orderId: string }>> {
  if (!isOwner(input.staff)) return { ok: false, message: can(input.staff, 'services') ? OWNER_ONLY : NO_PERMISSION };
  return startShopFor({ type: 'staff', id: input.staff.id }, input);
}

/** The same, for whoever may: the caller has settled that. */
export async function startShopFor(by: ShopPlacer, input: Chosen): Promise<ShopResult<{ orderId: string }>> {
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const account = await accountOf(input.clientId);
  if (!account) return { ok: false, message: NO_ACCOUNT };
  if (!/^[\w.:-]{1,80}$/.test(input.variantId)) return { ok: false, message: SHOP_REFUSAL.ITEM_NOT_FOUND! };

  // Today's price and name, from the registrar and not from the form.
  const found = await lookupVariant(input.variantId, account.shopperId);
  if (!found.ok) return { ok: false, message: refusal(found), code: found.code };
  const variant = found.value;
  const unfit = shopPriceProblem(variant.price) ?? shopNeedsProblem(variant.needs);
  if (unfit) return { ok: false, message: unfit };
  const domain = variant.needs.includes('domain') ? normaliseDomain(input.domain) : null;
  if (domain !== null && !account.domains.includes(domain)) return { ok: false, message: 'Choose one of the domains in the account.', field: 'domain' };

  const opened = await openCheckout({ variantId: variant.id, input: domain ? { domain } : undefined, once: randomUUID() }, account.shopperId);
  if (!opened.ok) return { ok: false, message: refusal(opened), code: opened.code };
  const checkout = opened.value;
  // What is charged is what the checkout says, and it has to be what was shown.
  const total = checkout.total ?? variant.price;
  const off = shopPriceProblem(total);
  if (off) return { ok: false, message: off };
  if (checkout.line?.variantId !== variant.id) return { ok: false, message: SHOP_REFUSAL.ITEM_NOT_FOUND! };

  const order = await db.shopOrder.create({
    data: {
      clientId: input.clientId,
      shopperId: account.shopperId,
      placedBy: by.type,
      variantId: variant.id,
      title: `${variant.product}, ${variant.title}`.slice(0, 160),
      kind: shopKind(variant.productId),
      domain,
      totalMinor: total.minor,
      currency: total.currency,
      renewalMinor: variant.renewal?.currency === total.currency ? variant.renewal.minor : null,
      agreements: checkout.agreements,
      sessionId: checkout.id,
      idempotencyKey: randomUUID(),
      startedById: by.id,
    },
    select: { id: true },
  });
  return { ok: true, message: 'Price held.', orderId: order.id };
}

const ORDER = {
  id: true,
  status: true,
  clientId: true,
  shopperId: true,
  placedBy: true,
  variantId: true,
  title: true,
  kind: true,
  domain: true,
  totalMinor: true,
  currency: true,
  renewalMinor: true,
  agreements: true,
  sessionId: true,
  idempotencyKey: true,
  externalId: true,
  serviceId: true,
  agreedAt: true,
  agreedById: true,
  failure: true,
  createdAt: true,
  client: { select: { name: true, slug: true, deletedAt: true } },
} as const;
type Order = NonNullable<Awaited<ReturnType<typeof loadOrder>>>;
const loadOrder = (id: string) => db.shopOrder.findUnique({ where: { id }, select: ORDER });
const totalWords = (order: Pick<Order, 'totalMinor' | 'currency'>) => formatMoney(order.totalMinor, order.currency);

function agreementsOf(order: Pick<Order, 'agreements'>): ShopAgreement[] {
  const rows = Array.isArray(order.agreements) ? (order.agreements as { type?: unknown; title?: unknown; url?: unknown }[]) : [];
  return rows.filter((row) => typeof row?.type === 'string').map((row) => ({ type: row.type as string, title: typeof row.title === 'string' ? row.title : (row.type as string), url: typeof row.url === 'string' ? row.url : null }));
}

/** An owner agrees to an order's price, and the registrar is asked to complete it. */
export async function agreeShopOrder(input: { staff: StaffActor; orderId: string; agreed: boolean; now?: Date }): Promise<ShopResult> {
  if (!isOwner(input.staff)) return { ok: false, message: can(input.staff, 'services') ? OWNER_ONLY : NO_PERMISSION };
  return agreeShopFor({ type: 'staff', id: input.staff.id }, input);
}

/** The same, for whoever may. With `clientId`, only that client's order. The only way a purchase here starts. */
export async function agreeShopFor(by: ShopPlacer, input: { orderId: string; agreed: boolean; now?: Date; clientId?: string }): Promise<ShopResult> {
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const order = await loadOrder(input.orderId);
  if (!order || order.client.deletedAt || (input.clientId && order.clientId !== input.clientId)) return { ok: false, message: GONE };
  if (order.status !== 'open' || !order.sessionId) return { ok: false, message: SENT };
  if (!input.agreed) return { ok: false, message: 'Tick the box to agree.', field: 'agreed' };

  // The checkout as it stands now: the price that will be charged, and what will be charged.
  const read = await getCheckout(order.sessionId, order.shopperId);
  if (!read.ok) return { ok: false, message: refusal(read), code: read.code };
  const checkout = read.value;
  if (checkout.status === 'completed') return { ok: false, message: SHOP_REFUSAL.CHECKOUT_COMPLETED! };
  if (!checkout.total || checkout.total.minor !== order.totalMinor || checkout.total.currency !== order.currency || checkout.line?.variantId !== order.variantId) {
    await db.shopOrder.updateMany({ where: { id: order.id, status: 'open' }, data: { status: 'failed', failure: 'The price changed before it was agreed to.', sessionId: null } });
    return { ok: false, message: 'The price changed. Start again to see the new one.' };
  }
  if (!checkout.instrument || checkout.status !== 'ready_for_complete') return { ok: false, message: NO_CARD, code: 'NO_CARD' };
  // Every agreement the registrar wants now has to be one the buyer was shown.
  const shown = new Set(agreementsOf(order).map((agreement) => agreement.type));
  if (checkout.agreements.some((agreement) => !shown.has(agreement.type))) {
    await db.shopOrder.update({ where: { id: order.id }, data: { agreements: checkout.agreements } });
    return { ok: false, message: 'The terms changed. Read them and agree again.', field: 'agreed' };
  }

  // Written before the registrar is asked. Only one click wins.
  const now = input.now ?? new Date();
  const claimed = await db.shopOrder.updateMany({ where: { id: order.id, status: 'open' }, data: { status: 'submitted', agreedAt: now, agreedById: by.id, placedBy: by.type } });
  if (claimed.count !== 1) return { ok: false, message: SENT };
  await recordAudit({
    actorType: auditAs(by),
    actorId: by.id,
    action: 'shop_order.agreed',
    entityType: 'ShopOrder',
    entityId: order.id,
    summary: `${order.title}${order.domain ? ` for ${order.domain}` : ''}, ${order.client.name}, ${totalWords(order)}`,
  });
  return send({ ...order, status: 'submitted', agreedAt: now, agreedById: by.id, placedBy: by.type }, checkout);
}

/** Completes an agreed order, with its own key, and deals with the answer. */
async function send(order: Order, checkout: ShopCheckout): Promise<ShopResult> {
  if (order.status !== 'submitted' || !order.agreedAt || !order.sessionId || !checkout.instrument) return { ok: false, message: 'There is nothing to send.' };
  const sent: ProviderResult<ShopCheckout> = await completeCheckout(
    { id: order.sessionId, instrument: checkout.instrument, agreementTypes: checkout.agreements.map((agreement) => agreement.type), agreedAt: order.agreedAt, once: order.idempotencyKey },
    order.shopperId,
  );
  if (!sent.ok) {
    // No answer: it may have gone through. Left as it is, to be looked at again.
    if (sent.problem === 'unreachable') return { ok: false, message: SILENT };
    const why = refusal(sent);
    const changed = await db.shopOrder.updateMany({ where: { id: order.id, status: 'submitted' }, data: { status: 'failed', failure: why.slice(0, 500), sessionId: null } });
    if (changed.count === 1) {
      await recordAudit({ actorType: 'system', actorId: null, action: 'shop_order.failed', entityType: 'ShopOrder', entityId: order.id, summary: `${order.title}, ${order.client.name}: ${why}`.slice(0, 400) });
    }
    return { ok: false, message: why, code: sent.code };
  }
  if (sent.value.status !== 'completed' || !sent.value.order) return { ok: false, message: SILENT };
  await complete(order, sent.value.order.id);
  return { ok: true, message: 'Bought.' };
}

/** Marks an order bought, once, and puts what was bought under the client's services. */
async function complete(order: Order, externalId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const changed = await tx.shopOrder.updateMany({ where: { id: order.id, status: 'submitted' }, data: { status: 'completed', externalId, sessionId: null, failure: null } });
    if (changed.count !== 1) return;
    const service = await tx.managedService.create({
      data: {
        clientId: order.clientId,
        kind: order.kind === 'email' || order.kind === 'hosting' || order.kind === 'ssl' ? order.kind : 'other',
        label: order.title,
        identifier: order.domain,
        provider: SHOP_PROVIDER,
        registrarShopperId: order.shopperId,
        autoRenew: true,
        startsAt: order.agreedAt,
        notes: `Order ${externalId} at the registrar.`,
      },
      select: { id: true },
    });
    await tx.shopOrder.update({ where: { id: order.id }, data: { serviceId: service.id } });
    await tx.auditEvent.create({
      data: await auditData({
        actorType: order.placedBy === 'client' ? 'client_contact' : 'staff',
        actorId: order.agreedById,
        action: 'shop_order.bought',
        entityType: 'ManagedService',
        entityId: service.id,
        summary: `${order.title}${order.domain ? ` for ${order.domain}` : ''}, ${totalWords(order)}, order ${externalId}`,
      }),
    });
  });
}

/** Looks again at an order the registrar did not answer for. With `resend`, the same completion is sent again under the same key, which charges nothing more. */
export async function checkShopFor(input: { orderId: string; resend: boolean; clientId?: string }): Promise<ShopResult> {
  if (!registrarConfigured()) return { ok: false, message: NOT_CONNECTED };
  const order = await loadOrder(input.orderId);
  if (!order || (input.clientId && order.clientId !== input.clientId)) return { ok: false, message: GONE };
  if (order.status !== 'submitted' || !order.sessionId) return { ok: true, message: 'Nothing to check.' };
  const read = await getCheckout(order.sessionId, order.shopperId);
  if (read.ok && read.value.status === 'completed' && read.value.order) {
    await complete(order, read.value.order.id);
    return { ok: true, message: 'Bought.' };
  }
  if (!read.ok || !input.resend) return { ok: false, message: 'The registrar has not answered yet.' };
  return send(order, read.value);
}

/** An owner checks again. */
export async function checkShopOrder(input: { staff: StaffActor; orderId: string }): Promise<ShopResult> {
  if (!can(input.staff, 'services')) return { ok: false, message: NO_PERMISSION };
  return checkShopFor({ orderId: input.orderId, resend: isOwner(input.staff) });
}

export type ShopOrderView = {
  id: string;
  status: ShopStatus;
  title: string;
  domain: string | null;
  price: string;
  renewal: string | null;
  agreements: ShopAgreement[];
  agreedAt: Date | null;
  failure: string | null;
  serviceId: string | null;
  externalId: string | null;
  createdAt: Date;
  mayBuy: boolean;
};

/** One order, for its page. With `clientId`, null unless it is that client's. Asks the registrar nothing. */
export async function shopOrderViewFor(id: string, scope: { mayBuy: boolean; clientId?: string }): Promise<ShopOrderView | null> {
  const order = await loadOrder(id);
  if (!order || (scope.clientId && order.clientId !== scope.clientId)) return null;
  return {
    id: order.id,
    status: order.status as ShopStatus,
    title: order.title,
    domain: order.domain,
    price: totalWords(order),
    renewal: order.renewalMinor !== null ? formatMoney(order.renewalMinor, order.currency) : null,
    agreements: agreementsOf(order),
    agreedAt: order.agreedAt,
    failure: order.failure,
    serviceId: order.serviceId,
    externalId: order.externalId,
    createdAt: order.createdAt,
    mayBuy: scope.mayBuy,
  };
}

export type ShopOrderLine = Pick<ShopOrderView, 'id' | 'status' | 'title' | 'domain' | 'price' | 'agreedAt'>;

/** A client's purchases that were agreed to, newest first. */
export async function shopOrdersFor(clientId: string, take = 10): Promise<ShopOrderLine[]> {
  const rows = await db.shopOrder.findMany({ where: { clientId, agreedAt: { not: null } }, orderBy: { agreedAt: 'desc' }, take, select: { id: true, status: true, title: true, domain: true, totalMinor: true, currency: true, agreedAt: true } });
  return rows.map((row) => ({ id: row.id, status: row.status as ShopStatus, title: row.title, domain: row.domain, price: formatMoney(row.totalMinor, row.currency), agreedAt: row.agreedAt }));
}
