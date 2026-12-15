'use server';

import { revalidatePath } from 'next/cache';
import { CLIENT_SIGNED_OUT, portalActorForAction } from '@/lib/console/auth';
import { formText } from '@/lib/console/form';
import { portalHref } from '@/lib/portal-path';
import { setColleagueServicesAccess, type ClientResult } from '@/lib/console/services/client-services';
import {
  clientAddMailbox,
  clientAskToRemoveMailbox,
  clientChangeMailboxSize,
  clientMailboxChoices,
  clientRemoveMailbox,
  clientResetMailboxPassword,
  clientSetMailboxSignIn,
} from '@/lib/console/services/client-mailboxes';
import type { FormState, ShownState } from '@/components/services/MailboxControls';

/**
 * The forms on a service's page in the portal. Each reads the form and calls
 * the client's own service functions, where every rule is checked again. A
 * new password comes back in an action's result once and goes nowhere else;
 * the portal password, when asked for, is read from the form and checked
 * there, and is never sent back.
 */

const signedOut: FormState = { status: 'error', message: CLIENT_SIGNED_OUT };

function said(result: ClientResult): FormState {
  if (result.ok) return { status: 'done', message: result.message };
  return {
    status: 'error',
    message: result.message,
    needsPassword: result.code === 'needs_password' || result.code === 'wrong_password' ? true : undefined,
  };
}

function refresh(serviceId: string) {
  revalidatePath('/portal/services');
  revalidatePath(`/portal/services/${serviceId}`);
}

/** What the dialog asked for, if it asked: the portal password given again. */
const givenPassword = (formData: FormData) => {
  const value = formData.get('portalPassword');
  return typeof value === 'string' && value ? value : null;
};

function sizeOf(formData: FormData): number {
  const value = Number(formText(formData, 'sizeMb'));
  return Number.isFinite(value) ? value : 0;
}

export async function loadClientMailboxChoices(serviceId: string) {
  const actor = await portalActorForAction();
  if (!actor) return { ok: false as const, message: CLIENT_SIGNED_OUT };
  const result = await clientMailboxChoices(actor, serviceId);
  return result.ok ? result : { ok: false as const, message: result.message };
}

export async function clientAddMailboxAction(_previous: ShownState, formData: FormData): Promise<ShownState> {
  const actor = await portalActorForAction();
  if (!actor) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await clientAddMailbox({
    actor,
    serviceId,
    name: formText(formData, 'name'),
    domain: formText(formData, 'domain'),
    sizeMb: sizeOf(formData),
    forWhom: formText(formData, 'forWhom'),
  });
  if (!result.ok) return said(result);
  refresh(serviceId);
  return { status: 'done', message: result.message, address: result.address, password: result.password };
}

export async function clientResetPasswordAction(_previous: ShownState, formData: FormData): Promise<ShownState> {
  const actor = await portalActorForAction();
  if (!actor) return signedOut;
  const result = await clientResetMailboxPassword({
    actor,
    serviceId: formText(formData, 'serviceId'),
    address: formText(formData, 'address'),
    password: givenPassword(formData),
  });
  if (!result.ok) return said(result);
  return { status: 'done', message: result.message, address: result.address, password: result.password };
}

export async function clientChangeSizeAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await portalActorForAction();
  if (!actor) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await clientChangeMailboxSize({ actor, serviceId, address: formText(formData, 'address'), sizeMb: sizeOf(formData) });
  if (result.ok) refresh(serviceId);
  return said(result);
}

export async function clientSignInAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await portalActorForAction();
  if (!actor) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await clientSetMailboxSignIn({
    actor,
    serviceId,
    address: formText(formData, 'address'),
    allowed: formText(formData, 'allowed') === '1',
  });
  if (result.ok) refresh(serviceId);
  return said(result);
}

export async function clientRemoveMailboxAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await portalActorForAction();
  if (!actor) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await clientRemoveMailbox({
    actor,
    serviceId,
    address: formText(formData, 'address'),
    typed: formText(formData, 'confirmAddress'),
    password: givenPassword(formData),
  });
  if (result.ok) refresh(serviceId);
  return said(result);
}

export async function clientAskToRemoveAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await portalActorForAction();
  if (!actor) return signedOut;
  const result = await clientAskToRemoveMailbox({
    actor,
    serviceId: formText(formData, 'serviceId'),
    address: formText(formData, 'address'),
  });
  if (!result.ok) return said(result);
  revalidatePath('/portal/requests');
  return { status: 'done', message: result.message, href: portalHref(`/portal/requests/${result.reference}`) };
}

/** The Team page's switch: whether a colleague may manage email and hosting. */
export async function servicesAccessAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await portalActorForAction();
  if (!actor) return signedOut;
  const result = await setColleagueServicesAccess({
    actor,
    contactId: formText(formData, 'contactId'),
    on: formText(formData, 'on') === '1',
  });
  if (result.ok) revalidatePath('/portal/team');
  return said(result);
}
