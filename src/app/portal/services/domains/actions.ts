'use server';

import { revalidatePath } from 'next/cache';
import { CLIENT_SIGNED_OUT, clientForAction } from '@/lib/console/auth';
import { formText } from '@/lib/console/form';
import type { MailboxState } from '@/components/services/AddMailbox';
import {
  clientAddMailbox,
  clientAgree,
  clientCheck,
  clientOpenAccount,
  clientQuoteNew,
  clientQuoteRenewal,
  clientSetAutoRenew,
} from '@/lib/console/services/client-domain-orders';

/**
 * A client's own domain purchases. Each action finds who is signed in and
 * hands only that to the service, which holds everything to their own
 * client: no form says whose account or whose domain.
 */

export type DomainState = {
  status: 'idle' | 'done' | 'error';
  message?: string;
  field?: string;
  goTo?: string;
  signedOut?: boolean;
  /** Their account has no card yet: the form offers the hosting shop. */
  needsCard?: boolean;
};

const signedOut: DomainState = { status: 'error', signedOut: true, message: CLIENT_SIGNED_OUT };

function refresh(orderId?: string) {
  revalidatePath('/portal/services', 'layout');
  if (orderId) revalidatePath(`/portal/services/domains/orders/${orderId}`);
}

/** Makes their account at the registrar, in the main contact's own name. */
export async function openAccountAction(): Promise<DomainState> {
  const contact = await clientForAction();
  if (!contact) return signedOut;
  const result = await clientOpenAccount(contact);
  if (result.ok) refresh();
  return result.ok ? { status: 'done', message: result.message } : { status: 'error', message: result.message };
}

/** Holds a price on a new name. Buys nothing. */
export async function quoteNewAction(_previous: DomainState, formData: FormData): Promise<DomainState> {
  const contact = await clientForAction();
  if (!contact) return signedOut;
  const result = await clientQuoteNew({ contact, domain: formText(formData, 'domain'), years: formText(formData, 'years') });
  if (!result.ok) return { status: 'error', message: result.message, field: result.field, needsCard: result.needsCard };
  return { status: 'done', goTo: `/services/domains/orders/${result.orderId}` };
}

/** Holds a price on renewing one of their domains. Buys nothing. */
export async function quoteRenewalAction(_previous: DomainState, formData: FormData): Promise<DomainState> {
  const contact = await clientForAction();
  if (!contact) return signedOut;
  const result = await clientQuoteRenewal({ contact, serviceId: formText(formData, 'serviceId'), years: formText(formData, 'years') });
  if (!result.ok) return { status: 'error', message: result.message, field: result.field, needsCard: result.needsCard };
  return { status: 'done', goTo: `/services/domains/orders/${result.orderId}` };
}

/** They agree to the price shown, and the registrar charges the card on their account. */
export async function agreeAction(_previous: DomainState, formData: FormData): Promise<DomainState> {
  const contact = await clientForAction();
  if (!contact) return signedOut;
  const orderId = formText(formData, 'orderId');
  const result = await clientAgree({ contact, orderId, agreed: formData.get('agreed') === 'on', typed: formText(formData, 'typed') });
  refresh(orderId);
  return result.ok ? { status: 'done', message: result.message } : { status: 'error', message: result.message, field: result.field, needsCard: result.needsCard };
}

/** Looks again at a purchase that has not finished. */
export async function checkAction(_previous: DomainState, formData: FormData): Promise<DomainState> {
  const contact = await clientForAction();
  if (!contact) return signedOut;
  const orderId = formText(formData, 'orderId');
  const result = await clientCheck({ contact, orderId });
  refresh(orderId);
  return result.ok ? { status: 'done', message: result.message } : { status: 'error', message: result.message };
}

/** Turns auto-renew on or off for one of their domains. */
export async function autoRenewAction(_previous: DomainState, formData: FormData): Promise<DomainState> {
  const contact = await clientForAction();
  if (!contact) return signedOut;
  const result = await clientSetAutoRenew({ contact, serviceId: formText(formData, 'serviceId'), on: formText(formData, 'on') === 'yes' });
  if (result.ok) refresh();
  return result.ok ? { status: 'done', message: result.message } : { status: 'error', message: result.message };
}

/** Adds a mailbox on one of their domains. Comes back with what must be agreed to, when the plan wants that. */
export async function addMailboxAction(_previous: MailboxState, formData: FormData): Promise<MailboxState> {
  const contact = await clientForAction();
  if (!contact) return signedOut;
  const result = await clientAddMailbox({
    contact,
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
  return { status: 'error', message: result.message, field: result.field, consent: result.consent, needsPlan: result.needsPlan };
}
