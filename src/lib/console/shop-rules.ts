import { ORDER_CEILING_MINOR, ORDER_CURRENCY } from './domain-order-rules';

/**
 * The rules for buying what the registrar sells besides domains. No
 * database and no registrar: a check script runs these as they are.
 */

export type ShopStatus = 'open' | 'submitted' | 'completed' | 'failed';

export const SHOP_STATUS: Record<ShopStatus, { word: string; tone: 'live' | 'good' | 'bad' | 'neutral' }> = {
  open: { word: 'Not bought yet', tone: 'neutral' },
  submitted: { word: 'In progress', tone: 'live' },
  completed: { word: 'Bought', tone: 'good' },
  failed: { word: 'Not bought', tone: 'bad' },
};
export const shopStatus = (status: string) => SHOP_STATUS[status as ShopStatus] ?? SHOP_STATUS.failed;

/** The kind of service a product becomes, from the registrar's id for it. */
export function shopKind(productId: string): 'email' | 'hosting' | 'ssl' | 'other' {
  const id = productId.toLowerCase();
  if (/(^|[-_])(email|mail|m365|microsoft-365)/.test(id)) return 'email';
  if (/(^|[-_])(hosting|wordpress|vps)/.test(id)) return 'hosting';
  if (/(^|[-_])(ssl|certificate)/.test(id)) return 'ssl';
  return 'other';
}

export const SHOP_KIND_WORD: Record<string, string> = { email: 'Email', hosting: 'Hosting', ssl: 'Certificates', other: 'Other' };

/** Why a price cannot be paid from here, or null. The same ceiling and currency as a domain. */
export function shopPriceProblem(price: { minor: number; currency: string }): string | null {
  if (price.currency !== ORDER_CURRENCY) return `The price is in ${price.currency}. Purchases here are in US dollars only.`;
  if (!Number.isSafeInteger(price.minor) || price.minor <= 0) return 'There is no price for that.';
  if (price.minor > ORDER_CEILING_MINOR) return 'That costs more than can be spent here in one purchase.';
  return null;
}

/** The only thing a product may need to be told that this page can ask: which domain it is for. */
export function shopNeedsProblem(needs: readonly string[]): string | null {
  return needs.every((name) => name === 'domain') ? null : 'That needs details this page cannot take yet.';
}

/** What the registrar's codes mean in words. One not here gets a plain sentence. */
export const SHOP_REFUSAL: Record<string, string> = {
  PAYMENT_INSTRUMENT_INVALID: 'The card on the account was declined. Nothing was bought.',
  PAYMENT_INSTRUMENT_REQUIRED: 'The account has no card.',
  ITEM_NOT_FOUND: 'That is no longer sold.',
  PRODUCT_NOT_FOUND: 'That is no longer sold.',
  INVALID_DOMAIN: 'That cannot be bought for this domain.',
  INVALID_TERM: 'That term is not offered.',
  UNSUPPORTED_CURRENCY: 'Purchases here are in US dollars only.',
  CHECKOUT_NOT_FOUND: 'The price ran out before it was sent. Start again.',
  CHECKOUT_COMPLETED: 'That was already bought.',
};
