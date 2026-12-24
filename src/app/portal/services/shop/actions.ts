'use server';

import { revalidatePath } from 'next/cache';
import { CLIENT_SIGNED_OUT, clientForAction } from '@/lib/console/auth';
import { formText } from '@/lib/console/form';
import { clientAgreeShopOrder, clientCheckShopOrder, clientStartShopOrder } from '@/lib/console/services/client-domain-orders';
import type { DomainState } from '../domains/actions';

/**
 * A client buying an email plan, hosting or a certificate for themselves.
 * Each action finds who is signed in and hands only that to the service,
 * which holds everything to their own client and account.
 */

const signedOut: DomainState = { status: 'error', signedOut: true, message: CLIENT_SIGNED_OUT };

function refresh(orderId: string) {
  revalidatePath('/portal/services', 'layout');
  revalidatePath(`/portal/services/shop/orders/${orderId}`);
}

/** Holds a price on something. Buys nothing. */
export async function startShopOrderAction(_previous: DomainState, formData: FormData): Promise<DomainState> {
  const contact = await clientForAction();
  if (!contact) return signedOut;
  const result = await clientStartShopOrder({ contact, variantId: formText(formData, 'variantId'), domain: formText(formData, 'domain') });
  if (!result.ok) return { status: 'error', message: result.message, field: result.field, needsCard: result.needsCard };
  return { status: 'done', goTo: `/services/shop/orders/${result.orderId}` };
}

/** They agree to the price shown, and the card on their account is charged. */
export async function agreeShopOrderAction(_previous: DomainState, formData: FormData): Promise<DomainState> {
  const contact = await clientForAction();
  if (!contact) return signedOut;
  const orderId = formText(formData, 'orderId');
  const result = await clientAgreeShopOrder({ contact, orderId, agreed: formData.get('agreed') === 'on' });
  refresh(orderId);
  return result.ok ? { status: 'done', message: result.message } : { status: 'error', message: result.message, field: result.field, needsCard: result.needsCard };
}

/** Looks again at a purchase that has not finished. */
export async function checkShopOrderAction(_previous: DomainState, formData: FormData): Promise<DomainState> {
  const contact = await clientForAction();
  if (!contact) return signedOut;
  const orderId = formText(formData, 'orderId');
  const result = await clientCheckShopOrder({ contact, orderId });
  refresh(orderId);
  return result.ok ? { status: 'done', message: result.message } : { status: 'error', message: result.message };
}
