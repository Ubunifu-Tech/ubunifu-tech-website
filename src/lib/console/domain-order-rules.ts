import { domainProblem, normaliseDomain } from './service-rules';

/**
 * The rules for buying at the registrar that need no database and no
 * registrar: what may be searched for, how many years, the most one
 * purchase may cost, and what an owner must do to agree. Shared by the
 * service, the pages and the check.
 */

/** Years a name may be registered or renewed for in one purchase. */
export const ORDER_YEARS = [1, 2, 3, 5] as const;
export const DEFAULT_YEARS = 1;

export function readYears(value: string | number | null | undefined): number | null {
  const years = typeof value === 'number' ? value : Number(String(value ?? '').trim() || NaN);
  return (ORDER_YEARS as readonly number[]).includes(years) ? years : null;
}

export const yearsWords = (years: number) => `${years} ${years === 1 ? 'year' : 'years'}`;

/**
 * The most one purchase may cost before tax, in minor units. Ordinary names
 * cost a small fraction of this for every length of time offered, so a
 * price above it is a premium name or a mistake, and either is bought at
 * the registrar itself with the price in front of a person there.
 */
export const ORDER_CEILING_MINOR = 30_000;
/** The registrar charges our account in dollars; another currency is refused, not converted. */
export const ORDER_CURRENCY = 'USD';

export type OrderStatus = 'quoted' | 'submitted' | 'completed' | 'failed';

/** Why a quoted price cannot be bought from the console, or null. */
export function priceProblem(price: { minor: number; currency: string }, fees: number): string | null {
  if (fees > 0) return 'This is a premium name with a one-off fee on top. Buy it at the registrar itself.';
  if (price.currency !== ORDER_CURRENCY) return `The registrar quoted in ${price.currency}. The console buys in US dollars only.`;
  if (!Number.isSafeInteger(price.minor) || price.minor <= 0) return 'The registrar gave no price.';
  if (price.minor > ORDER_CEILING_MINOR) return 'That costs more than the console may spend in one purchase. Buy it at the registrar itself.';
  return null;
}

/**
 * What was typed into the search box: a whole domain to check, and the word
 * to ask suggestions for. A bare word has no domain to check.
 */
export function readSearch(input: string): { ok: true; domain: string | null; word: string } | { ok: false; message: string } {
  const typed = normaliseDomain(input).replace(/^www\./, '');
  if (!typed) return { ok: false, message: 'Type a name to look for.' };
  if (typed.length > 100) return { ok: false, message: 'That is too long.' };
  if (!/^[a-z0-9.-]+$/.test(typed)) return { ok: false, message: 'Use letters, numbers and hyphens only.' };
  if (!typed.includes('.')) return { ok: true, domain: null, word: typed };
  if (domainProblem(typed)) return { ok: false, message: 'That is not a domain name. Write it like example.com.' };
  return { ok: true, domain: typed, word: typed.split('.')[0]! };
}

/** Whether a quote can still be bought: unused, and with time left to send it. */
export function quoteUsable(order: { status: OrderStatus; quoteToken: string | null; quoteExpiresAt: Date }, now: Date): boolean {
  return order.status === 'quoted' && Boolean(order.quoteToken) && order.quoteExpiresAt.getTime() - now.getTime() > 20_000;
}

/**
 * What an owner must have done for a purchase to go ahead: ticked that they
 * agree, and typed the domain. Returns what is missing, or null.
 */
export function consentProblem(input: { agreed: boolean; typed: string; domain: string }): { message: string; field: 'agreed' | 'typed' } | null {
  if (normaliseDomain(input.typed) !== input.domain) return { message: `Type ${input.domain} to confirm.`, field: 'typed' };
  if (!input.agreed) return { message: 'Tick the box to agree.', field: 'agreed' };
  return null;
}

export const ORDER_STATUS: Record<OrderStatus, { word: string; tone: 'live' | 'good' | 'bad' | 'neutral' }> = {
  quoted: { word: 'Price held', tone: 'neutral' },
  submitted: { word: 'In progress', tone: 'live' },
  completed: { word: 'Bought', tone: 'good' },
  failed: { word: 'Not bought', tone: 'bad' },
};

/** The registrar's reasons a purchase did not happen, said to staff. */
export const ORDER_REFUSAL: Record<string, string> = {
  QUOTE_EXPIRED: 'The price ran out before it was sent. Nothing was bought. Get a new price.',
  QUOTE_CONSUMED: 'That price was already used.',
  QUOTE_MISMATCH: 'The registrar no longer accepts that price. Nothing was bought. Get a new price.',
  DOMAIN_UNAVAILABLE: 'Someone else registered it first. Nothing was bought.',
  PAYMENT_PROFILE_REQUIRED: 'The account at the registrar has no payment method. Add a card there first.',
  NO_PAYMENT_PROFILE: 'The account at the registrar has no payment method. Add a card there first.',
  MISSING_CONTACT: 'The account at the registrar has no phone number or address yet. Complete them there first.',
  INVALID_PAYMENT_INFO: 'The card on the account was declined. Nothing was bought.',
  UNSUPPORTED_TLD: 'The registrar does not sell that ending through the console.',
  RESELLER_REQUIRED: 'Our account at the registrar is not allowed to buy for a customer account. GoDaddy has to turn that on for our reseller plan.',
  SUBACCOUNT_NOT_OWNED: 'That customer account is not one of ours at the registrar.',
  INVALID_AGREEMENT_KEYS: 'The registrar changed its agreements. Nothing was bought. Get a new price.',
};

/** The registrar's reasons that mean the account has no card to charge yet. */
export const NEEDS_CARD = ['PAYMENT_PROFILE_REQUIRED', 'NO_PAYMENT_PROFILE'] as const;
