'use server';

import { revalidatePath } from 'next/cache';
import { staffForAction } from '@/lib/console/auth';
import { formText } from '@/lib/console/form';
import { STAFF_SIGNED_OUT } from '@/lib/console/permissions';
import { CREATABLE_KINDS, STOREFRONT_KINDS, type CreatableKind, type StorefrontKind } from '@/lib/console/service-rules';
import type { ServiceResult } from '@/lib/console/services/managed-services';
import { removeService } from '@/lib/console/services/removal';
import { createDomainService } from '@/lib/console/services/domains';
import { createStorefrontService, updateStorefrontService } from '@/lib/console/services/storefront';
import { addDnsRecord, changeDnsRecord, removeDnsRecord, copyRegistrarFacts } from '@/lib/console/services/registrar';
import { linkWebsite, unlinkWebsite } from '@/lib/console/services/apps';
import { resumeService, stopService } from '@/lib/console/services/service-stop';

/**
 * The forms on the Services pages. Each reads the form and calls the
 * service, where every rule is checked again: a page showing a button is
 * never what allows it.
 */

/**
 * goTo is where the form sends the browser once it is done. Not redirect():
 * Next fetches a redirect's page from the server's own address, where the
 * console's host check answers Not found, so the person saw that instead of
 * the service they had just added.
 */
export type FormState = { status: 'idle' | 'done' | 'error'; message?: string; field?: string; goTo?: string };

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

/**
 * New service: record one bought in the storefront, link a website on
 * Vercel, or track a domain.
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
  } else {
    return { status: 'error', message: 'Hosting and email are bought in the storefront. Choose that, then note what was bought.', field: 'kind' };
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
 * Stop and Resume for a website, for owners. The rule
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
