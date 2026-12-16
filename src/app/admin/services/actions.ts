'use server';

import { after } from 'next/server';
import { revalidatePath } from 'next/cache';
import { staffForAction } from '@/lib/console/auth';
import { formText } from '@/lib/console/form';
import { STAFF_SIGNED_OUT } from '@/lib/console/permissions';
import { CREATABLE_KINDS, formatMegabytes, STOREFRONT_KINDS, type CreatableKind, type StorefrontKind } from '@/lib/console/service-rules';
import { setSelfService, type ServiceResult } from '@/lib/console/services/managed-services';
import {
  changeHostingPlan,
  createHostingService,
  linkHostingService,
  plansOnServer,
  removeService,
  retryHostingAccount,
  unlinkedAccounts,
} from '@/lib/console/services/accounts';
import { createDomainService } from '@/lib/console/services/domains';
import { createStorefrontService, updateStorefrontService } from '@/lib/console/services/storefront';
import { addDnsRecord, changeDnsRecord, removeDnsRecord, copyRegistrarFacts } from '@/lib/console/services/registrar';
import { linkWebsite, unlinkWebsite } from '@/lib/console/services/apps';
import { resumeService, stopService } from '@/lib/console/services/service-stop';
import {
  addMailbox,
  changeMailboxSize,
  mailboxChoices,
  removeMailbox,
  resetMailboxPassword,
  setMailboxSignIn,
} from '@/lib/console/services/mailboxes';

/**
 * The forms on the Services pages. Each reads the form and calls the
 * service, where every rule is checked again: a page showing a button is
 * never what allows it. A password comes back in an action's result once and
 * goes nowhere else.
 */

/**
 * goTo is where the form sends the browser once it is done. Not redirect():
 * Next fetches a redirect's page from the server's own address, where the
 * console's host check answers Not found, so the person saw that instead of
 * the service they had just added.
 */
export type FormState = { status: 'idle' | 'done' | 'error'; message?: string; field?: string; goTo?: string };
export type ShownState = FormState & { address?: string; password?: string };

const signedOut: FormState = { status: 'error', message: STAFF_SIGNED_OUT };

function said(result: ServiceResult | { ok: boolean; message: string }): FormState {
  return result.ok
    ? { status: 'done', message: result.message }
    : { status: 'error', message: result.message, field: 'field' in result ? result.field : undefined };
}

function refresh(serviceId?: string) {
  revalidatePath('/admin/services');
  if (serviceId) revalidatePath(`/admin/services/${serviceId}`);
  revalidatePath('/admin/clients/[slug]', 'page');
}

/** A task to run once the answer has gone back: the call that creates an account. */
const later = (task: () => Promise<void>) => after(task);

/**
 * New service: record one bought in the storefront, create an account, link
 * one, link a website on Vercel, or track a domain.
 */
export async function addService(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const kind = formText(formData, 'kind') as CreatableKind | 'website';
  const from = formText(formData, 'from');
  if (!CREATABLE_KINDS.includes(kind as CreatableKind) && kind !== 'website') {
    return { status: 'error', message: 'Choose what kind of service it is.', field: 'kind' };
  }
  const common = {
    staff,
    clientId: formText(formData, 'clientId'),
    selfService: formData.get('selfService') === 'on',
    lineItemId: formText(formData, 'lineItemId'),
  };

  let result: ServiceResult<{ serviceId: string }>;
  if (from === 'storefront') {
    if (!STOREFRONT_KINDS.includes(kind as StorefrontKind)) {
      return { status: 'error', message: 'Choose what kind of service it is.', field: 'kind' };
    }
    result = await createStorefrontService({
      ...common,
      kind,
      domain: formText(formData, 'domain'),
      product: formText(formData, 'product'),
      renews: formText(formData, 'renews'),
      autoRenew: formData.get('autoRenew') === 'on',
    });
  } else if (kind === 'website') {
    result = await linkWebsite({
      ...common,
      projectId: formText(formData, 'projectId'),
      vercelProject: formText(formData, 'vercelProject'),
    });
  } else if (kind === 'domain') {
    result = await createDomainService({
      ...common,
      name: formText(formData, 'name'),
      registrar: formText(formData, 'registrar'),
      registrant: formText(formData, 'registrant'),
      expires: formText(formData, 'expires'),
      autoRenew: formData.get('autoRenew') === 'on',
    });
  } else if (formText(formData, 'how') === 'link') {
    result = await linkHostingService({ ...common, kind, username: formText(formData, 'account') });
  } else {
    result = await createHostingService({
      ...common,
      kind,
      domain: formText(formData, 'domain'),
      plan: formText(formData, 'plan'),
      username: formText(formData, 'username'),
      contactEmail: formText(formData, 'contactEmail'),
      later,
    });
  }
  if (!result.ok) return said(result);
  refresh(result.serviceId);
  return { status: 'done', goTo: `/services/${result.serviceId}` };
}

/** What a storefront service is, when it renews and whether it renews by itself, corrected by hand. */
export async function saveStorefrontService(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await updateStorefrontService({
    staff,
    serviceId,
    product: formText(formData, 'product'),
    renews: formText(formData, 'renews'),
    autoRenew: formData.get('autoRenew') === 'on',
  });
  if (result.ok) {
    refresh(serviceId);
    revalidatePath('/admin/renewals');
  }
  return said(result);
}

export async function retryAccount(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await retryHostingAccount({ staff, serviceId, later });
  refresh(serviceId);
  return said(result);
}

export async function changePlan(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await changeHostingPlan({ staff, serviceId, plan: formText(formData, 'plan') });
  if (result.ok) refresh(serviceId);
  return said(result);
}

export async function setClientMayManage(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await setSelfService({ staff, serviceId, on: formText(formData, 'on') === '1' });
  if (result.ok) refresh(serviceId);
  return said(result);
}

export async function removeWholeService(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await removeService({ staff, serviceId, typed: formText(formData, 'confirmName') });
  if (!result.ok) return said(result);
  // The page stays, and says the service was removed.
  refresh(serviceId);
  return said(result);
}

/**
 * Stop and Resume (Suspend and Resume for an account), for owners. The rule
 * is checked again in the service; the invoices and receipts that offer
 * Resume read the same state.
 */
function refreshMoney(serviceId: string) {
  refresh(serviceId);
  revalidatePath('/admin/invoices/[number]', 'page');
  revalidatePath('/admin/receipts/[number]', 'page');
  revalidatePath('/admin/projects/[slug]', 'page');
  revalidatePath('/admin');
}

/** Unlink a website from its Vercel project. Nothing changes on Vercel. */
export async function unlinkWebsiteAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await unlinkWebsite({ staff, serviceId });
  if (result.ok) refresh(serviceId);
  return said(result);
}

export async function stopServiceAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await stopService({ staff, serviceId });
  if (result.ok) refreshMoney(serviceId);
  return said(result);
}

export async function resumeServiceAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await resumeService({ staff, serviceId });
  if (result.ok) refreshMoney(serviceId);
  return said(result);
}

/** The plans, for Change plan, asked for when it is opened. */
export async function loadPlans(): Promise<{ ok: true; plans: { name: string; detail: string }[] } | { ok: false; message: string }> {
  const staff = await staffForAction();
  if (!staff) return { ok: false, message: STAFF_SIGNED_OUT };
  const result = await plansOnServer(staff);
  if (!result.ok) return result;
  return {
    ok: true,
    plans: result.plans.map((plan) => ({
      name: plan.name,
      detail: `${formatMegabytes(plan.diskMb)}, ${plan.mailboxLimit === null ? 'any number of mailboxes' : `${plan.mailboxLimit} mailboxes`}`,
    })),
  };
}

/** The accounts on the server no service points at, for Link an account. */
export async function loadUnlinked(): Promise<{ ok: true; accounts: { username: string; domain: string; plan: string | null }[] } | { ok: false; message: string }> {
  const staff = await staffForAction();
  if (!staff) return { ok: false, message: STAFF_SIGNED_OUT };
  const result = await unlinkedAccounts(staff);
  if (!result.ok) return result;
  return {
    ok: true,
    accounts: result.accounts.map((account) => ({ username: account.username, domain: account.domain, plan: account.plan })),
  };
}

// ── Mailboxes ───────────────────────────────────────────────────────────────

/** The domains and sizes Add a mailbox offers, asked for when it opens. */
export async function loadMailboxChoices(serviceId: string) {
  const staff = await staffForAction();
  if (!staff) return { ok: false as const, message: STAFF_SIGNED_OUT };
  return mailboxChoices(staff, serviceId);
}

function sizeOf(formData: FormData): number {
  const value = Number(formText(formData, 'sizeMb'));
  return Number.isFinite(value) ? value : 0;
}

export async function addMailboxAction(_previous: ShownState, formData: FormData): Promise<ShownState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await addMailbox({
    staff,
    serviceId,
    name: formText(formData, 'name'),
    domain: formText(formData, 'domain'),
    sizeMb: sizeOf(formData),
    forWhom: formText(formData, 'forWhom'),
  });
  if (!result.ok) return { status: 'error', message: result.message };
  refresh(serviceId);
  return { status: 'done', message: result.message, address: result.address, password: result.password };
}

export async function resetPasswordAction(_previous: ShownState, formData: FormData): Promise<ShownState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await resetMailboxPassword({ staff, serviceId, address: formText(formData, 'address') });
  if (!result.ok) return { status: 'error', message: result.message };
  return { status: 'done', message: result.message, address: result.address, password: result.password };
}

export async function changeSizeAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await changeMailboxSize({ staff, serviceId, address: formText(formData, 'address'), sizeMb: sizeOf(formData) });
  if (result.ok) refresh(serviceId);
  return said(result);
}

export async function signInAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await setMailboxSignIn({
    staff,
    serviceId,
    address: formText(formData, 'address'),
    allowed: formText(formData, 'allowed') === '1',
  });
  if (result.ok) refresh(serviceId);
  return said(result);
}

export async function removeMailboxAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await removeMailbox({
    staff,
    serviceId,
    address: formText(formData, 'address'),
    typed: formText(formData, 'confirmAddress'),
  });
  if (result.ok) refresh(serviceId);
  return said(result);
}

// ── A domain at the registrar ───────────────────────────────────────────────

/** Adds a DNS record on a domain service's domain. The service checks everything again. */
export async function addDnsRecordAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await addDnsRecord({
    staff,
    serviceId,
    type: formText(formData, 'type'),
    name: formText(formData, 'name'),
    data: formText(formData, 'data'),
    ttl: formText(formData, 'ttl'),
    priority: formText(formData, 'priority'),
  });
  if (result.ok) refresh(serviceId);
  return said(result);
}

export async function changeDnsRecordAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await changeDnsRecord({
    staff,
    serviceId,
    recordId: formText(formData, 'recordId'),
    name: formText(formData, 'name'),
    data: formText(formData, 'data'),
    ttl: formText(formData, 'ttl'),
    priority: formText(formData, 'priority'),
  });
  if (result.ok) refresh(serviceId);
  return said(result);
}

export async function removeDnsRecordAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await removeDnsRecord({ staff, serviceId, recordId: formText(formData, 'recordId') });
  if (result.ok) refresh(serviceId);
  return said(result);
}

/** Copies the registrar's expiry date and auto-renew onto the service. Nothing changes at the registrar. */
export async function copyRegistrarFactsAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const staff = await staffForAction();
  if (!staff) return signedOut;
  const serviceId = formText(formData, 'serviceId');
  const result = await copyRegistrarFacts({ staff, serviceId });
  if (result.ok) {
    refresh(serviceId);
    revalidatePath('/admin/renewals');
  }
  return said(result);
}
