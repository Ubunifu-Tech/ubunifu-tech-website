import 'server-only';
import { db } from '@/lib/db';
import { auditData, can, type StaffActor } from '@/lib/console/auth';
import { protectedDomains } from '@/lib/console/integrations';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { formatShortDate, parseDateInput } from '@/lib/console/money';
import { domainProblem, isProtectedDomain, normaliseDomain, PROTECTED_DOMAIN } from '@/lib/console/service-rules';
import { clientAndFee, type Common, type ServiceResult } from './managed-services';

/**
 * Domains we look after for a client: tracked here, renewed by a person.
 * Moved here from managed-services.ts unchanged. Nothing is registered or
 * changed at a registrar from the console.
 *
 * The console assistant can reach none of this; a check fails if it tries.
 */

const mayManage = (staff: StaffActor) => can(staff, 'services');
const guarded = (domain: string) => isProtectedDomain(domain, protectedDomains());

/** A domain we look after for a client: tracked here, renewed by a person. */
export async function createDomainService(
  input: Common & { name: string; registrar: string; registrant: string; expires: string; autoRenew: boolean },
): Promise<ServiceResult<{ serviceId: string }>> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION };
  const name = normaliseDomain(input.name);
  const said = domainProblem(name);
  if (said) return { ok: false, message: said, field: 'name' };
  if (guarded(name)) return { ok: false, message: PROTECTED_DOMAIN, field: 'name' };
  const expires = input.expires.trim() ? parseDateInput(input.expires.trim()) : null;
  if (input.expires.trim() && !expires) return { ok: false, message: 'Choose the day it expires.', field: 'expires' };
  const checked = await clientAndFee(input);
  if (!checked.ok) return checked;
  const already = await db.managedService.findFirst({
    where: { kind: 'domain', identifier: name, isActive: true },
    select: { client: { select: { name: true } } },
  });
  if (already) return { ok: false, message: `${name} is already tracked for ${already.client.name}.`, field: 'name' };

  const registrar = input.registrar.trim().slice(0, 120) || null;
  const registrant = input.registrant.trim().slice(0, 160) || null;
  const serviceId = await db.$transaction(async (tx) => {
    const service = await tx.managedService.create({
      data: {
        clientId: checked.client.id,
        projectId: checked.fee?.projectId ?? null,
        lineItemId: checked.fee?.id ?? null,
        kind: 'domain',
        label: name,
        identifier: name,
        provider: registrar,
        registrant,
        autoRenew: input.autoRenew,
        selfService: input.selfService,
        renewsAt: expires ?? checked.fee?.nextDueAt ?? null,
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
        summary: `Domain name for ${checked.client.name}, ${name}${expires ? `, expires ${formatShortDate(expires)}` : ''}${
          checked.fee ? `, billed by ${checked.fee.label}` : ', not billed'
        }`,
      }),
    });
    return service.id;
  });
  return { ok: true, message: 'Added.', serviceId };
}
