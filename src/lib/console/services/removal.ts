import 'server-only';
import { db } from '@/lib/db';
import { recordAudit, type StaffActor } from '@/lib/console/auth';
import { SERVICE_KIND_LABEL, typedMatches } from '@/lib/console/service-rules';
import { billed, forAction, type ServiceResult } from './managed-services';

/**
 * Removing a service from the console's record. Nothing outside is touched:
 * a domain stays at its registrar and what was bought in the storefront
 * stays there. Owners only, with the name typed, and refused while a fee
 * still bills it. A website is unlinked instead (apps.ts).
 *
 * The console assistant can reach none of this; a check fails if it tries.
 */

const OWNERS_ONLY = 'Only an owner can do this.';
const GONE = 'That service no longer exists.';

const stillBilled = (label: string) => `${label} still bills this service. Pause or cancel that fee on its project’s Fees tab first.`;

/** What the confirmation needs: the name to type, and why it cannot be removed yet when it cannot. */
export async function removalFacts(staff: StaffActor, serviceId: string) {
  if (staff.role !== 'owner') return null;
  const row = await forAction(serviceId);
  if (!row) return null;
  if (row.kind === 'website' || row.kind === 'app') return null;
  return { name: row.identifier ?? row.label, blocked: billed(row) ? stillBilled(row.lineItem!.label) : null };
}

/** Removes a service from our record. The row is claimed first, so two presses remove once. */
export async function removeService(input: { staff: StaffActor; serviceId: string; typed: string }): Promise<ServiceResult> {
  if (input.staff.role !== 'owner') return { ok: false, message: OWNERS_ONLY };
  const row = await forAction(input.serviceId);
  if (!row) return { ok: false, message: GONE };
  if (row.kind === 'website' || row.kind === 'app') {
    return { ok: false, message: 'A website is unlinked from its menu instead. Nothing on the platform is removed from here.' };
  }
  const name = row.identifier ?? row.label;
  if (!typedMatches(input.typed, name)) return { ok: false, message: `Type ${name} to confirm.`, field: 'confirmName' };
  if (billed(row)) return { ok: false, message: stillBilled(row.lineItem!.label) };

  const claimed = await db.managedService.updateMany({ where: { id: row.id, isActive: true }, data: { isActive: false } });
  if (claimed.count !== 1) return { ok: false, message: 'It was removed a moment ago. Reload to see it.' };
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'service.removed',
    entityType: 'ManagedService',
    entityId: row.id,
    summary: `${SERVICE_KIND_LABEL[row.kind] ?? row.kind}, ${row.label}`,
  });
  return { ok: true, message: 'Removed.' };
}
