import 'server-only';
import { db } from '@/lib/db';
import { auditData, can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { protectedDomains } from '@/lib/console/integrations';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { formatShortDate, parseDateInput, toDateInputValue } from '@/lib/console/money';
import {
  cleanNote,
  domainProblem,
  isProtectedDomain,
  isStorefront,
  normaliseDomain,
  PROTECTED_DOMAIN,
  readStorefrontUrl,
  SERVICE_KIND_LABEL,
  STOREFRONT,
  STOREFRONT_KINDS,
  type StorefrontKind,
} from '@/lib/console/service-rules';
import { clientAndFee, forAction, type Common, type ServiceResult } from './managed-services';

/**
 * Hosting and email a client buys in the storefront: the shop under our
 * name, run by a reseller programme, where the client signs in, pays and
 * manages what they bought. Decided on 16 December 2026, in place of a
 * hosting server of our own to run.
 *
 * Nothing here reaches the storefront. The console keeps the record: whose
 * it is, what they bought, when it renews and the fee that bills it, typed
 * by a person. The portal sends the client to the shop in a new tab; its
 * pages refuse to be shown inside another site, so it is never embedded.
 *
 * The console assistant can reach none of this; a check fails if it tries.
 */

const OWNERS_ONLY = 'Only an owner can do this.';
const GONE = 'That service no longer exists.';

const mayManage = (staff: StaffActor) => can(staff, 'services');
const guarded = (domain: string) => isProtectedDomain(domain, protectedDomains());

/** The storefront's address, or null when an owner has not entered one. */
export async function storefrontUrl(): Promise<string | null> {
  const settings = await db.orgSettings.findUnique({ where: { id: 'default' }, select: { storefrontUrl: true } });
  return settings?.storefrontUrl ?? null;
}

/** Saves the storefront's address, or clears it. Owners only. */
export async function saveStorefrontUrl(input: { staff: StaffActor; url: string }): Promise<{ ok: boolean; message: string }> {
  if (input.staff.role !== 'owner') return { ok: false, message: OWNERS_ONLY };
  const read = readStorefrontUrl(input.url);
  if (!read.ok) return read;
  const before = await storefrontUrl();
  if (before === read.url) return { ok: true, message: 'Nothing changed.' };
  await db.orgSettings.upsert({
    where: { id: 'default' },
    update: { storefrontUrl: read.url },
    create: { id: 'default', storefrontUrl: read.url },
  });
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'settings.storefront_saved',
    entityType: 'HostingSettings',
    entityId: 'default',
    summary: `The storefront’s address: ${read.url ?? 'none'} (was ${before ?? 'none'})`,
  });
  return { ok: true, message: read.url ? 'Saved. The portal now sends clients there.' : 'Cleared. The portal no longer sends clients anywhere.' };
}

/** What a client bought, as typed: one line. */
const product = (text: string) => cleanNote(text) || null;

function renewal(typed: string): { ok: true; date: Date | null } | { ok: false } {
  const value = typed.trim();
  if (!value) return { ok: true, date: null };
  const date = parseDateInput(value);
  return date ? { ok: true, date } : { ok: false };
}

/**
 * Hosting or email a client bought in the storefront, recorded here. Nothing
 * is made anywhere: the storefront already has it.
 */
export async function createStorefrontService(
  input: Common & { kind: string; domain: string; product: string; renews: string; autoRenew: boolean },
): Promise<ServiceResult<{ serviceId: string }>> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION };
  if (!STOREFRONT_KINDS.includes(input.kind as StorefrontKind)) {
    return { ok: false, message: 'Choose what kind of service it is.', field: 'kind' };
  }
  const kind = input.kind as StorefrontKind;
  const domain = normaliseDomain(input.domain);
  const said = domainProblem(domain);
  if (said) return { ok: false, message: said, field: 'domain' };
  if (guarded(domain)) return { ok: false, message: PROTECTED_DOMAIN, field: 'domain' };
  const renews = renewal(input.renews);
  if (!renews.ok) return { ok: false, message: 'Choose the day it renews.', field: 'renews' };
  const checked = await clientAndFee(input);
  if (!checked.ok) return checked;
  const already = await db.managedService.findFirst({
    where: { kind, identifier: domain, isActive: true },
    select: { client: { select: { name: true } } },
  });
  if (already) {
    return { ok: false, message: `${SERVICE_KIND_LABEL[kind]} for ${domain} is already recorded for ${already.client.name}.`, field: 'domain' };
  }

  const bought = product(input.product);
  const serviceId = await db.$transaction(async (tx) => {
    const service = await tx.managedService.create({
      data: {
        clientId: checked.client.id,
        projectId: checked.fee?.projectId ?? null,
        lineItemId: checked.fee?.id ?? null,
        kind,
        label: domain,
        identifier: domain,
        provider: STOREFRONT,
        notes: bought,
        autoRenew: input.autoRenew,
        // They manage it themselves, in the storefront; the portal's own
        // self-service is for an account on a server of ours.
        selfService: false,
        renewsAt: renews.date ?? checked.fee?.nextDueAt ?? null,
      },
      select: { id: true },
    });
    await tx.auditEvent.create({
      data: await auditData({
        actorType: 'staff',
        actorId: input.staff.id,
        action: 'service.created',
        entityType: 'ManagedService',
        entityId: service.id,
        summary: `${SERVICE_KIND_LABEL[kind]} for ${checked.client.name}, ${domain}, bought in the storefront${bought ? ` (${bought})` : ''}${
          renews.date ? `, renews ${formatShortDate(renews.date)}` : ''
        }${checked.fee ? `, billed by ${checked.fee.label}` : ', not billed'}`,
      }),
    });
    return service.id;
  });
  return { ok: true, message: 'Added.', serviceId };
}

/**
 * What they bought, when it renews and whether the storefront renews it by
 * itself, corrected by hand: the storefront does not tell us.
 */
export async function updateStorefrontService(input: {
  staff: StaffActor;
  serviceId: string;
  product: string;
  renews: string;
  autoRenew: boolean;
}): Promise<ServiceResult> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION };
  const row = await forAction(input.serviceId);
  if (!row || !isStorefront(row)) return { ok: false, message: GONE };
  const renews = renewal(input.renews);
  if (!renews.ok) return { ok: false, message: 'Choose the day it renews.', field: 'renews' };
  const bought = product(input.product);
  const sameDay = (a: Date | null, b: Date | null) => 
    (a ? toDateInputValue(a) : null) === (b ? toDateInputValue(b) : null);
  if (row.notes === bought && sameDay(row.renewsAt, renews.date) && row.autoRenew === input.autoRenew) {
    return { ok: true, message: 'Nothing changed.' };
  }
  await db.managedService.update({
    where: { id: row.id },
    data: { notes: bought, renewsAt: renews.date, autoRenew: input.autoRenew },
  });
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'service.storefront_updated',
    entityType: 'ManagedService',
    entityId: row.id,
    summary: `${row.label}, ${bought ?? 'what they bought not noted'}, ${
      renews.date ? `renews ${formatShortDate(renews.date)}` : 'no renewal date'
    }${input.autoRenew ? ', renewed by the storefront itself' : ''}`,
  });
  return { ok: true, message: 'Saved.' };
}
