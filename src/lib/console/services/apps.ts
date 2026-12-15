import 'server-only';
import { db } from '@/lib/db';
import { Prisma } from '@/generated/prisma/client';
import { auditData, can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { VERCEL_PROJECT_ID } from '@/lib/console/hosting-rules';
import { appPlatform } from '@/lib/console/integrations';
import type { PlatformProject } from '@/lib/console/integrations/types';
import { listVercelProjects, ownVercelProjectId, vercelConfigured, vercelProblemSentence } from '@/lib/console/integrations/vercel';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { clientAndFee, type Common, type ServiceResult } from './managed-services';
import { OWN_PROJECT } from './service-stop';

/**
 * A client's website on Vercel, as a service: linking a Vercel project we
 * already run to a client, which makes a website service with the project
 * as its one part, and unlinking it again. Nothing is changed on Vercel by
 * either. Stopping and resuming are in service-stop.ts.
 *
 * Every rule is checked here each time, whatever a page showed: the
 * `services` permission, never the Vercel project this console runs on
 * (VERCEL_PROJECT_ID), never a project already linked, and never while it is
 * stopped. The platform's id is read from Vercel when the token is set; only
 * a well-formed id is kept, unchecked, while it is not, so links can be
 * filled in before the token is. From then on it is read from our row, never
 * from a request.
 *
 * The console assistant can reach none of this; a check fails if it tries.
 */

const mayManage = (staff: StaffActor) => can(staff, 'services');
const ENTER_ID = 'Enter the project id from Vercel. It starts with prj_.';

/** Thrown inside a transaction to undo it when a row changed under it. */
class Changed extends Error {}

function uniqueClash(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** Where a Vercel project is linked now, if it is. */
async function linkedTo(externalId: string) {
  return db.hostedApp.findFirst({
    where: { platform: 'vercel', account: 'primary', externalId, status: { not: 'removed' } },
    select: { managedService: { select: { label: true, client: { select: { name: true } } } } },
  });
}

/**
 * The Vercel projects no service points at, for Add a service. Never the
 * console's own. Empty, with the reason, when Vercel is not connected.
 */
export async function unlinkedProjects(staff: StaffActor): Promise<ServiceResult<{ projects: PlatformProject[] }>> {
  if (!mayManage(staff)) return { ok: false, message: NO_PERMISSION };
  if (!vercelConfigured()) {
    return { ok: false, message: 'Vercel is not connected, so its projects cannot be listed. Enter the project id instead.' };
  }
  const listed = await listVercelProjects();
  if (!listed.ok) return { ok: false, message: vercelProblemSentence(listed) };
  const linked = new Set(
    (
      await db.hostedApp.findMany({
        where: { platform: 'vercel', account: 'primary', status: { not: 'removed' } },
        select: { externalId: true },
      })
    ).map((row) => row.externalId),
  );
  const own = ownVercelProjectId();
  return {
    ok: true,
    message: '',
    projects: listed.value
      .filter((project) => project.id !== own && !linked.has(project.id))
      .map((project) => ({ id: project.id, name: project.name, stopped: project.paused })),
  };
}

/**
 * Links a Vercel project to a client as a website. With the token set, the
 * id is looked up on Vercel and a project name is accepted in its place.
 * The website takes its project's name, or the client's when it has none:
 * the client reads it, so never Vercel's name or id for it.
 */
export async function linkWebsite(
  input: Common & { projectId: string; vercelProject: string },
): Promise<ServiceResult<{ serviceId: string }>> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION };
  const typed = input.vercelProject.trim();
  if (!typed || typed.length > 100 || !/^[A-Za-z0-9._-]+$/.test(typed)) {
    return { ok: false, message: ENTER_ID, field: 'vercelProject' };
  }
  const checked = await clientAndFee(input);
  if (!checked.ok) return checked;

  // The project it is for: the one chosen, or the fee's.
  const projectId = input.projectId || checked.fee?.projectId || '';
  const project = projectId
    ? await db.project.findFirst({
        where: { id: projectId, clientId: checked.client.id, deletedAt: null },
        select: { id: true, name: true },
      })
    : null;
  if (projectId && !project) return { ok: false, message: 'That project is not one of this client’s.', field: 'projectId' };
  if (checked.fee && project && checked.fee.projectId !== project.id) {
    return { ok: false, message: 'That fee is on another project. Choose a fee on this one, or none.', field: 'lineItemId' };
  }

  let found: { id: string; name: string; stopped: boolean; checked: boolean };
  if (vercelConfigured()) {
    const read = await appPlatform('vercel').getProject(typed);
    if (!read.ok) return { ok: false, message: vercelProblemSentence(read), field: 'vercelProject' };
    found = { ...read.value, checked: true };
  } else {
    if (!VERCEL_PROJECT_ID.test(typed)) return { ok: false, message: ENTER_ID, field: 'vercelProject' };
    found = { id: typed, name: typed, stopped: false, checked: false };
  }
  if (found.id === ownVercelProjectId()) return { ok: false, message: OWN_PROJECT, field: 'vercelProject' };

  const elsewhere = await linkedTo(found.id);
  if (elsewhere) {
    return {
      ok: false,
      message: `That Vercel project is already linked to ${elsewhere.managedService.label} for ${elsewhere.managedService.client.name}.`,
      field: 'vercelProject',
    };
  }

  // The client reads the label, so never the platform's name or id for it.
  const label = project?.name ?? checked.client.name;
  const now = new Date();
  // Found paused: kept as it is, and said so. Resume brings it back.
  const part = {
    clientId: checked.client.id,
    name: found.name,
    role: 'site' as const,
    status: found.stopped ? ('stopped' as const) : ('active' as const),
    stoppedAt: found.stopped ? now : null,
    stoppedReason: found.stopped ? 'Already paused on Vercel when it was linked' : null,
    lastError: null,
    removedAt: null,
    syncedAt: found.checked ? now : null,
  };
  try {
    const serviceId = await db.$transaction(async (tx) => {
      const service = await tx.managedService.create({
        data: {
          clientId: checked.client.id,
          projectId: project?.id ?? null,
          lineItemId: checked.fee?.id ?? null,
          kind: 'website',
          label,
          selfService: input.selfService,
          renewsAt: checked.fee?.nextDueAt ?? null,
        },
        select: { id: true },
      });
      // A project unlinked before keeps its row, so its history stays with it.
      const before = await tx.hostedApp.findFirst({
        where: { platform: 'vercel', account: 'primary', externalId: found.id, status: 'removed' },
        select: { id: true },
      });
      if (before) {
        // Only while it is still unlinked: a second press that got here first has it.
        const taken = await tx.hostedApp.updateMany({
          where: { id: before.id, status: 'removed' },
          data: { ...part, managedServiceId: service.id },
        });
        if (taken.count !== 1) throw new Changed();
      } else {
        await tx.hostedApp.create({
          data: { ...part, managedServiceId: service.id, platform: 'vercel', account: 'primary', externalId: found.id },
        });
      }
      await tx.auditEvent.create({
        data: await auditData({
          actorType: 'staff',
          actorId: input.staff.id,
          action: 'service.linked',
          entityType: 'ManagedService',
          entityId: service.id,
          summary: `${label === checked.client.name ? label : `${label}, for ${checked.client.name}`}, linked to ${found.name} on Vercel${
            checked.fee ? `, billed by ${checked.fee.label}` : ', not billed'
          }`,
          metadata: { platform: 'vercel', externalId: found.id, checked: found.checked },
        }),
      });
      return service.id;
    });
    return {
      ok: true,
      message: found.checked
        ? found.stopped
          ? `Linked to ${found.name}. Vercel has it paused, so it shows as stopped.`
          : `Linked to ${found.name}.`
        : 'Saved. It will be checked with Vercel once the access token is set.',
      serviceId,
    };
  } catch (error) {
    if (uniqueClash(error) || error instanceof Changed) {
      return { ok: false, message: 'That Vercel project is already linked to a service here.', field: 'vercelProject' };
    }
    throw error;
  }
}

/**
 * Unlinks a website from its Vercel project: the service is no longer in
 * use here, and nothing changes on Vercel. Refused while it is stopped,
 * because Resume needs the link, and while a fee still bills it.
 */
export async function unlinkWebsite(input: { staff: StaffActor; serviceId: string }): Promise<ServiceResult> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION };
  const row = await db.managedService.findFirst({
    where: { id: input.serviceId, isActive: true, kind: { in: ['website', 'app'] }, client: { deletedAt: null } },
    select: {
      id: true,
      label: true,
      lineItem: { select: { label: true, status: true } },
      hostedApps: { where: { status: { not: 'removed' } }, select: { id: true, name: true, status: true } },
    },
  });
  if (!row) return { ok: false, message: 'That service no longer exists.' };
  if (row.hostedApps.some((part) => part.status === 'stopped')) {
    return { ok: false, message: 'It is stopped. Resume it before unlinking it.' };
  }
  if (row.lineItem && ['planned', 'active'].includes(row.lineItem.status)) {
    return { ok: false, message: `${row.lineItem.label} still bills this service. Pause or cancel that fee on its project’s Fees tab first.` };
  }

  const ids = row.hostedApps.map((part) => part.id);
  const removedAt = new Date();
  // Only parts still as they were read: one stopped since is not unlinked.
  const done = await db
    .$transaction(async (tx) => {
      const claimed = await tx.managedService.updateMany({ where: { id: row.id, isActive: true }, data: { isActive: false } });
      if (claimed.count !== 1) throw new Changed();
      const parts = await tx.hostedApp.updateMany({
        where: { id: { in: ids }, status: { notIn: ['removed', 'stopped'] } },
        data: { status: 'removed', removedAt },
      });
      if (parts.count !== ids.length) throw new Changed();
      return true;
    })
    .catch((error: unknown) => {
      if (error instanceof Changed) return false;
      throw error;
    });
  if (!done) return { ok: false, message: 'It changed a moment ago. Reload to see it.' };
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'service.unlinked',
    entityType: 'ManagedService',
    entityId: row.id,
    summary: `${row.label}: no longer linked to ${row.hostedApps.map((part) => part.name).join(', ') || 'anything'} on Vercel. Nothing was changed there.`,
  });
  return { ok: true, message: 'Unlinked. Nothing was changed on Vercel.' };
}
