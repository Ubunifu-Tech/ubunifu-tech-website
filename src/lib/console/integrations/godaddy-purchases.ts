import 'server-only';
import { registrarCall } from './godaddy';
import type { ProviderResult } from './types';

/**
 * What can cost money at the registrar: finding a name and its price, a
 * registration, a renewal, and whether a domain renews by itself. Kept apart
 * from godaddy.ts so that the file every page may read from sends none of it.
 *
 * Only services/domain-orders.ts imports this file, and a check fails if
 * anything else does. Nothing here decides whether a purchase is allowed:
 * that an owner agreed, to which price and when, is settled there before a
 * call below is made.
 *
 * The contract is GoDaddy's Domains API, version 3, read on 17 December 2026
 * (developer.godaddy.com/openapi/domains-v3.json and its guides):
 *
 * - A price is asked for first (a quote). It holds for a few minutes and
 *   commits to nothing. Prices are in minor units and leave out the ICANN
 *   fee and tax, so the card is charged a little more.
 * - A purchase sends the quote's token back with the moment a person agreed
 *   and an Idempotency-Key. It charges the card saved on our account and
 *   cannot be undone. The registrant is the profile of the account the
 *   call acts in: the quote says whose name that is, and this file never
 *   sends another.
 * - `as` on a call is a customer account of ours to act in. A reseller
 *   sends it as X-Shopper-Id and everything is then scoped to that
 *   customer; without it the call acts in our own account. Whether our
 *   plan may do this, and whose payment method is then charged, is not in
 *   the contract and is GoDaddy's to confirm.
 * - A purchase is answered at once with "accepted" and finishes later, so
 *   its record is read again until it says COMPLETED or FAILED.
 *
 * The token needs domains.domain:create to register and
 * domains.domain:update to renew or change auto-renew.
 */

export type Money = { minor: number; currency: string };

function money(value: unknown): Money | null {
  const price = value as { currencyCode?: unknown; value?: unknown } | null;
  if (typeof price?.currencyCode !== 'string' || typeof price.value !== 'number' || !Number.isSafeInteger(price.value) || price.value < 0) return null;
  return { minor: price.value, currency: price.currencyCode.toUpperCase() };
}

const date = (value: unknown): Date | null => {
  if (typeof value !== 'string') return null;
  const read = new Date(value);
  return Number.isNaN(read.getTime()) ? null : read;
};

const BROKEN = { ok: false, problem: 'unreachable' } as const;

/** A name someone might buy: whether it is free, and roughly what a year costs. */
export type DomainOffer = {
  domain: string;
  available: boolean;
  /** One year, as a guide. The quote is the price. */
  price: Money | null;
  renewal: Money | null;
  /** A name sold at a one-off premium on top. The console does not buy these. */
  premium: boolean;
};

function readOffer(value: unknown, assumeAvailable: boolean): DomainOffer | null {
  const row = value as { domain?: unknown; available?: unknown; prices?: unknown } | null;
  if (typeof row?.domain !== 'string') return null;
  const terms = Array.isArray(row.prices) ? (row.prices as { period?: unknown; price?: unknown; renewalPrice?: unknown; fees?: unknown }[]) : [];
  const year = terms.find((term) => term?.period === 1) ?? terms[0];
  return {
    domain: row.domain.toLowerCase(),
    available: assumeAvailable || row.available === true,
    price: money(year?.price),
    renewal: money(year?.renewalPrice),
    premium: terms.some((term) => Array.isArray(term?.fees) && term.fees.length > 0),
  };
}

/** Whether one name is free. Reads only; never charges. */
export async function checkDomain(domain: string): Promise<ProviderResult<DomainOffer>> {
  const read = await registrarCall('GET', `/check-availability?domain=${encodeURIComponent(domain)}`);
  if (!read.ok) return read;
  const offer = readOffer(read.value, false);
  return offer ? { ok: true, value: offer } : BROKEN;
}

/** Free names close to what was typed. Reads only. */
export async function suggestDomains(query: string, limit: number): Promise<ProviderResult<DomainOffer[]>> {
  const read = await registrarCall('GET', `/suggestions?query=${encodeURIComponent(query)}&pageSize=${Math.min(50, Math.max(1, limit))}`);
  if (!read.ok) return read;
  const items = (read.value as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return BROKEN;
  return { ok: true, value: items.map((row) => readOffer(row, true)).filter((offer): offer is DomainOffer => offer !== null) };
}

export type Agreement = { type: string; title: string; url: string | null };

function readAgreements(value: unknown): Agreement[] | null {
  if (!Array.isArray(value)) return [];
  const out: Agreement[] = [];
  for (const row of value as { agreementType?: unknown; title?: unknown; url?: unknown }[]) {
    if (typeof row?.agreementType !== 'string' || !row.agreementType) return null;
    out.push({
      type: row.agreementType,
      title: typeof row.title === 'string' && row.title ? row.title : row.agreementType,
      url: typeof row.url === 'string' && /^https:\/\//.test(row.url) ? row.url : null,
    });
  }
  return out;
}

/** A price the registrar holds for a registration. Commits to nothing. */
export type RegistrationQuote = {
  domain: string;
  period: number;
  token: string;
  expiresAt: Date;
  price: Money;
  renewal: Money | null;
  agreements: Agreement[];
  /** Whose name it will be registered in, in the registrar's words. */
  registrant: string | null;
  autoRenew: boolean | null;
  privacy: boolean | null;
  /** One-off fees on top: a premium name. */
  fees: number;
};

export type QuoteRefusal = { ok: false; problem: 'unavailable' };

/** Asks what registering a name for so many years costs. Never charges. */
export async function quoteRegistration(domain: string, period: number, as?: string | null): Promise<ProviderResult<RegistrationQuote> | QuoteRefusal> {
  const read = await registrarCall('POST', '/registration-quotes', { domain, period }, { as });
  if (!read.ok) return read;
  const row = read.value as Record<string, unknown> | null;
  if (row?.available === false) return { ok: false, problem: 'unavailable' };
  const price = money(row?.price);
  const expiresAt = date(row?.expiresAt);
  const agreements = readAgreements(row?.requiredAgreements);
  if (typeof row?.quoteToken !== 'string' || !row.quoteToken || !price || !expiresAt || !agreements) return BROKEN;
  const resolved = row.resolved as { registrantSummary?: unknown; autoRenew?: unknown; privacy?: unknown } | undefined;
  return {
    ok: true,
    value: {
      domain: typeof row.domain === 'string' ? row.domain.toLowerCase() : domain,
      period: typeof row.period === 'number' ? row.period : period,
      token: row.quoteToken,
      expiresAt,
      price,
      renewal: money(row.renewalPrice),
      agreements,
      registrant: typeof resolved?.registrantSummary === 'string' ? resolved.registrantSummary.slice(0, 200) : null,
      autoRenew: typeof resolved?.autoRenew === 'boolean' ? resolved.autoRenew : null,
      privacy: typeof resolved?.privacy === 'boolean' ? resolved.privacy : null,
      fees: Array.isArray(row.fees) ? row.fees.length : 0,
    },
  };
}

/** How a purchase stands. CONFIRMED and EXECUTING mean it is still going. */
export type PurchaseState = {
  id: string;
  status: 'pending' | 'completed' | 'failed';
  /** When the domain now expires, once the registrar says. */
  expiresAt: Date | null;
};

function readPurchase(value: unknown, idField: 'registrationId' | 'renewalId'): PurchaseState | null {
  const row = value as Record<string, unknown> | null;
  const id = row?.[idField];
  if (typeof id !== 'string' || !id || typeof row?.status !== 'string') return null;
  const status = row.status === 'COMPLETED' ? 'completed' : row.status === 'FAILED' ? 'failed' : 'pending';
  return { id, status, expiresAt: date(row.expiresAt) };
}

/**
 * Buys the name at the quoted price. Charges the card on our account and
 * cannot be undone. `agreedAt` is the moment a person agreed, and `once`
 * makes a second sending of the same purchase buy nothing more.
 */
export async function buyRegistration(input: {
  token: string;
  domain: string;
  period: number;
  agreedAt: Date;
  agreementTypes: string[];
  once: string;
  as?: string | null;
}): Promise<ProviderResult<PurchaseState>> {
  const sent = await registrarCall(
    'POST',
    '/registrations',
    {
      quoteToken: input.token,
      domain: input.domain,
      period: input.period,
      consent: { agreedAt: input.agreedAt.toISOString(), agreementTypes: input.agreementTypes },
    },
    { once: input.once, as: input.as },
  );
  if (!sent.ok) return sent;
  const read = readPurchase(sent.value, 'registrationId');
  return read ? { ok: true, value: read } : BROKEN;
}

/** How a registration stands now. Reads only. */
export async function readRegistration(id: string, as?: string | null): Promise<ProviderResult<PurchaseState>> {
  const got = await registrarCall('GET', `/registrations/${encodeURIComponent(id)}`, undefined, { as });
  if (!got.ok) return got;
  const read = readPurchase(got.value, 'registrationId');
  return read ? { ok: true, value: read } : BROKEN;
}

/** A price the registrar holds for renewing a domain we hold. Commits to nothing. */
export type RenewalQuote = {
  domain: string;
  period: number;
  token: string;
  expiresAt: Date;
  price: Money;
  /** When it expires now, and when it would after. */
  from: Date | null;
  to: Date | null;
};

export async function quoteRenewal(domain: string, period: number, as?: string | null): Promise<ProviderResult<RenewalQuote>> {
  const read = await registrarCall('POST', '/renewal-quotes', { domain, period }, { as });
  if (!read.ok) return read;
  const row = read.value as Record<string, unknown> | null;
  const price = money(row?.price);
  const expiresAt = date(row?.expiresAt);
  if (typeof row?.quoteToken !== 'string' || !row.quoteToken || !price || !expiresAt) return BROKEN;
  return {
    ok: true,
    value: {
      domain: typeof row.domain === 'string' ? row.domain.toLowerCase() : domain,
      period: typeof row.period === 'number' ? row.period : period,
      token: row.quoteToken,
      expiresAt,
      price,
      from: date(row.currentExpiresAt),
      to: date(row.resolvedNewExpiresAt),
    },
  };
}

/** Renews at the quoted price. Charges the card on our account and cannot be undone. */
export async function buyRenewal(input: { token: string; domain: string; period: number; agreedAt: Date; once: string; as?: string | null }): Promise<ProviderResult<PurchaseState>> {
  const sent = await registrarCall(
    'POST',
    '/renewals',
    { quoteToken: input.token, domain: input.domain, period: input.period, consent: { agreedAt: input.agreedAt.toISOString() } },
    { once: input.once, as: input.as },
  );
  if (!sent.ok) return sent;
  const read = readPurchase(sent.value, 'renewalId');
  return read ? { ok: true, value: read } : BROKEN;
}

export async function readRenewal(id: string, as?: string | null): Promise<ProviderResult<PurchaseState>> {
  const got = await registrarCall('GET', `/renewals/${encodeURIComponent(id)}`, undefined, { as });
  if (!got.ok) return got;
  const read = readPurchase(got.value, 'renewalId');
  return read ? { ok: true, value: read } : BROKEN;
}

/**
 * Says whether a domain renews by itself. Free to change, but on means the
 * registrar charges our card each time it comes due. The body is the bare
 * word true or false, as the contract has it.
 */
export async function setAutoRenew(domain: string, on: boolean, once: string, as?: string | null): Promise<ProviderResult<null>> {
  const sent = await registrarCall('POST', `/domain-names/${encodeURIComponent(domain)}/auto-renew`, on, { once, as });
  return sent.ok ? { ok: true, value: null } : sent;
}
