import 'server-only';
import { registrarCall } from './godaddy';
import type { ProviderResult } from './types';

/**
 * Buying what the registrar sells besides domains: email plans, hosting,
 * certificates.
 *
 * The contract is GoDaddy's Shopping API, version 1, read on 23 December
 * 2026 (developer.godaddy.com/docs/api-users/shopping). A purchase is a
 * checkout session: made with what is bought, read for its total, its
 * agreements and the saved payment method it would charge, then
 * completed. Completing charges that payment method and cannot be undone.
 * A payment method cannot be added through the API.
 *
 * Its changelog entry says "Reseller (private label) accounts aren't
 * supported". We send `X-Shopper-Id` as the Domains API describes, which
 * GoDaddy has not said works here. Only ever run against the stand-in
 * until it does.
 *
 * Only services/shop-orders.ts imports this file.
 */

const SHOPPING = '/v1/shopping';
const CONTEXT = { address_country: 'US', currency: 'USD', language: 'en' };

export type Money = { minor: number; currency: string };
export type ShopVariant = {
  id: string;
  /** The product it is a term or size of. */
  productId: string;
  product: string;
  title: string;
  price: Money;
  renewal: Money | null;
  /** What it has to be told before it can be bought, by field name. */
  needs: string[];
};
export type ShopAgreement = { type: string; title: string; url: string | null };
/** The saved payment method a checkout would charge, as the registrar names it. Never a card number. */
export type ShopInstrument = { id: string; handlerId: string; type: string };
export type ShopCheckout = {
  id: string;
  /** incomplete, ready_for_complete or completed. */
  status: string;
  total: Money | null;
  agreements: ShopAgreement[];
  instrument: ShopInstrument | null;
  /** The line as the registrar holds it, to send back unchanged. */
  line: { id: string; variantId: string; quantity: number; input?: Record<string, unknown> } | null;
  order: { id: string; receiptUrl: string | null } | null;
};

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

function money(value: unknown, currency?: unknown): Money | null {
  const row = value as { amount?: unknown; currency?: unknown } | null;
  const code = text(row?.currency) ?? text(currency);
  return typeof row?.amount === 'number' && Number.isInteger(row.amount) && row.amount >= 0 && code ? { minor: row.amount, currency: code.toUpperCase() } : null;
}

function readVariants(body: unknown): ShopVariant[] {
  const products = (body as { products?: unknown } | null)?.products;
  if (!Array.isArray(products)) return [];
  return products.flatMap((value): ShopVariant[] => {
    const product = (value ?? {}) as Record<string, unknown>;
    const productId = text(product.id);
    if (!productId || !Array.isArray(product.variants)) return [];
    return product.variants.flatMap((item): ShopVariant[] => {
      const variant = (item ?? {}) as Record<string, unknown>;
      const id = text(variant.id);
      const price = money(variant.price);
      if (!id || !price || (variant.availability as { available?: unknown } | null)?.available !== true) return [];
      const required = (variant.input_schema as { required?: unknown } | null)?.required;
      return [
        {
          id,
          productId,
          product: text(product.title) ?? productId,
          title: text(variant.title) ?? id,
          price,
          renewal: money(variant.renewal_price),
          needs: Array.isArray(required) ? required.filter((name): name is string => typeof name === 'string') : [],
        },
      ];
    });
  });
}

/** What can be bought, with prices. */
export async function searchCatalog(as?: string | null): Promise<ProviderResult<ShopVariant[]>> {
  const read = await registrarCall('POST', `${SHOPPING}/catalog/search`, { context: CONTEXT, pagination: { limit: 50 } }, { whole: true, trace: true, as });
  return read.ok ? { ok: true, value: readVariants(read.value) } : read;
}

/** One thing that can be bought, by its id, at today's price. */
export async function lookupVariant(id: string, as?: string | null): Promise<ProviderResult<ShopVariant>> {
  const read = await registrarCall('POST', `${SHOPPING}/catalog/lookup`, { ids: [id], context: CONTEXT }, { whole: true, trace: true, as });
  if (!read.ok) return read;
  const found = readVariants(read.value).find((variant) => variant.id === id);
  return found ? { ok: true, value: found } : { ok: false, problem: 'not_found' };
}

function readCheckout(body: unknown): ShopCheckout | null {
  const row = (body ?? {}) as Record<string, unknown>;
  const id = text(row.id);
  const status = text(row.status);
  if (!id || !status) return null;
  const totals = Array.isArray(row.totals) ? (row.totals as { type?: unknown; amount?: unknown }[]) : [];
  const total = totals.find((entry) => entry?.type === 'total');
  const instruments = Array.isArray((row.payment as { instruments?: unknown } | null)?.instruments) ? ((row.payment as { instruments: unknown[] }).instruments as Record<string, unknown>[]) : [];
  const chosen = instruments.find((entry) => entry?.selected === true) ?? instruments[0];
  const first = Array.isArray(row.line_items) ? ((row.line_items as Record<string, unknown>[])[0] ?? null) : null;
  const lineId = text(first?.id);
  const variantId = text((first?.item as { id?: unknown } | null)?.id);
  const order = row.order as { id?: unknown; permalink_url?: unknown } | null;
  const orderId = text(order?.id) ?? (typeof order?.id === 'number' ? String(order.id) : null);
  return {
    id,
    status,
    total: total ? money({ amount: total.amount }, row.currency) : null,
    agreements: (Array.isArray(row.required_agreements) ? (row.required_agreements as Record<string, unknown>[]) : [])
      .filter((entry) => entry?.required === true && text(entry.key))
      .map((entry) => ({ type: text(entry.key)!, title: text(entry.title) ?? text(entry.key)!, url: text(entry.url) })),
    instrument: chosen && text(chosen.id) && text(chosen.handler_id) && text(chosen.type) ? { id: text(chosen.id)!, handlerId: text(chosen.handler_id)!, type: text(chosen.type)! } : null,
    line: lineId && variantId ? { id: lineId, variantId, quantity: typeof first?.quantity === 'number' ? first.quantity : 1, ...(first?.input && typeof first.input === 'object' ? { input: first.input as Record<string, unknown> } : {}) } : null,
    order: orderId ? { id: orderId, receiptUrl: text(order?.permalink_url) } : null,
  };
}

/** Makes a checkout for one of one thing. Buys nothing. `once` makes a second sending answer with the same checkout. */
export async function openCheckout(input: { variantId: string; input?: Record<string, string>; once: string }, as?: string | null): Promise<ProviderResult<ShopCheckout>> {
  const made = await registrarCall(
    'POST',
    `${SHOPPING}/checkout-sessions`,
    { context: { currency: CONTEXT.currency }, line_items: [{ item: { id: input.variantId }, quantity: 1, ...(input.input ? { input: input.input } : {}) }] },
    { whole: true, trace: true, as, once: input.once },
  );
  if (!made.ok) return made;
  const checkout = readCheckout(made.value);
  return checkout ? { ok: true, value: checkout } : { ok: false, problem: 'unreachable' };
}

/** A checkout as it stands now. */
export async function getCheckout(id: string, as?: string | null): Promise<ProviderResult<ShopCheckout>> {
  const read = await registrarCall('GET', `${SHOPPING}/checkout-sessions/${encodeURIComponent(id)}`, undefined, { whole: true, trace: true, as });
  if (!read.ok) return read;
  const checkout = readCheckout(read.value);
  return checkout ? { ok: true, value: checkout } : { ok: false, problem: 'unreachable' };
}

/**
 * Completes a checkout: the saved payment method is charged. `agreedAt` is
 * the moment a person agreed, and `once` makes a second sending of the same
 * completion charge nothing more.
 */
export async function completeCheckout(
  input: { id: string; instrument: ShopInstrument; agreementTypes: string[]; agreedAt: Date; once: string },
  as?: string | null,
): Promise<ProviderResult<ShopCheckout>> {
  const done = await registrarCall(
    'POST',
    `${SHOPPING}/checkout-sessions/${encodeURIComponent(input.id)}/complete`,
    {
      payment: { instruments: [{ id: input.instrument.id, handler_id: input.instrument.handlerId, type: input.instrument.type, selected: true }] },
      ...(input.agreementTypes.length ? { consent: { agreement_types: input.agreementTypes, agreed_at: input.agreedAt.toISOString() } } : {}),
    },
    { whole: true, trace: true, as, once: input.once },
  );
  if (!done.ok) return done;
  const checkout = readCheckout(done.value);
  return checkout ? { ok: true, value: checkout } : { ok: false, problem: 'unreachable' };
}
