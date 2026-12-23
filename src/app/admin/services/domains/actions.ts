'use server';

import { revalidatePath } from 'next/cache';
import { staffForAction } from '@/lib/console/auth';
import { formText } from '@/lib/console/form';
import { STAFF_SIGNED_OUT } from '@/lib/console/permissions';
import { agreeAndBuy, checkOrder, quoteDomainRenewal, quoteNewDomain, setDomainAutoRenew } from '@/lib/console/services/domain-orders';
import { linkClientAccount, openClientAccount } from '@/lib/console/services/registrar-accounts';
import { addMailbox } from '@/lib/console/services/registrar-mailboxes';
import type { MailboxState } from '@/components/services/AddMailbox';
import type { FormState } from '../actions';

/**
 * The forms that buy at the registrar. Each reads the form and calls the
 * service, where who may do it and what was agreed are checked again: a
 * page showing a button is never what allows a purchase.
 */

const signedOut: FormState = { status: 'error', message: STAFF_SIGNED_OUT };

function refresh(orderId?: string) {
  revalidatePath('/admin/services', 'layout');
  revalidatePath('/admin/clients/[slug]', 'page');
  revalidatePath('/admin/renewals');
  if (orderId) revalidatePath(`/admin/services/domains/orders/${orderId}`);
}

/** Asks the registrar for a price on a new name. Buys nothing. */
export async function quoteNewDomainAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const result = await quoteNewDomain({
    staff,
    clientId: formText(formData, 'clientId'),
    domain: formText(formData, 'domain'),
    years: formText(formData, 'years'),
  });
  if (!result.ok) return { status: 'error', message: result.message, field: result.field };
  return { status: 'done', goTo: `/services/domains/orders/${result.orderId}` };
}

/** Asks the registrar for a price on a renewal. Buys nothing. */
export async function quoteRenewalAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const result = await quoteDomainRenewal({ staff, serviceId: formText(formData, 'serviceId'), years: formText(formData, 'years') });
  if (!result.ok) return { status: 'error', message: result.message, field: result.field };
  return { status: 'done', goTo: `/services/domains/orders/${result.orderId}` };
}

/** An owner agrees to the price shown and the registrar is asked to buy. */
export async function agreeAndBuyAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const orderId = formText(formData, 'orderId');
  const result = await agreeAndBuy({ staff, orderId, agreed: formData.get('agreed') === 'on', typed: formText(formData, 'typed') });
  // Whatever came of it, the order changed and the page says how it stands.
  refresh(orderId);
  return result.ok ? { status: 'done', message: result.message } : { status: 'error', message: result.message, field: result.field };
}

/** Looks again at a purchase the registrar has not finished. */
export async function checkOrderAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const orderId = formText(formData, 'orderId');
  const result = await checkOrder({ staff, orderId });
  refresh(orderId);
  return result.ok ? { status: 'done', message: result.message } : { status: 'error', message: result.message };
}

/** Turns a domain's auto-renew on or off at the registrar. */
export async function setAutoRenewAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await setDomainAutoRenew({ staff, serviceId, on: formText(formData, 'on') === 'yes' });
  if (result.ok) refresh();
  return result.ok ? { status: 'done', message: result.message } : { status: 'error', message: result.message };
}

/** Makes a client's own customer account at the registrar. */
export async function openAccountAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const result = await openClientAccount({
    staff,
    clientId: formText(formData, 'clientId'),
    firstName: formText(formData, 'firstName'),
    lastName: formText(formData, 'lastName'),
    email: formText(formData, 'email'),
  });
  if (result.ok) refresh();
  return result.ok ? { status: 'done', message: result.message } : { status: 'error', message: result.message, field: result.field };
}

/** Ties a client to a customer account they already have at the registrar. */
export async function linkAccountAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const result = await linkClientAccount({ staff, clientId: formText(formData, 'clientId'), shopperId: formText(formData, 'shopperId') });
  if (result.ok) refresh();
  return result.ok ? { status: 'done', message: result.message } : { status: 'error', message: result.message, field: result.field };
}

/** An owner adds a mailbox on a client's domain. Comes back with what must be agreed to, when the plan wants that. */
export async function addMailboxAction(_previous: MailboxState, formData: FormData): Promise<MailboxState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const result = await addMailbox({
    staff,
    serviceId: formText(formData, 'serviceId'),
    local: formText(formData, 'local'),
    firstName: formText(formData, 'firstName'),
    lastName: formText(formData, 'lastName'),
    agreed: formData.get('agreed') === 'on',
  });
  if (result.ok) {
    refresh();
    return { status: 'done', message: result.message };
  }
  return { status: 'error', message: result.message, field: result.field, consent: result.consent };
}
