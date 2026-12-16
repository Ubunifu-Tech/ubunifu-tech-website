import 'server-only';
import { db } from '@/lib/db';
import { Prisma, type ManagedServiceKind } from '@/generated/prisma/client';
import { can, type StaffActor } from '@/lib/console/auth';
import { isRecurring } from '@/lib/console/fee-labels';
import { numbers, type Numbers } from '@/lib/console/money';
import {
  isStorefront,
  NEEDS_ATTENTION,
  SERVICE_KIND_LABEL,
  serviceState,
  websiteStatus,
  type ServiceState,
} from '@/lib/console/service-rules';

/**
 * What we run or look after for a client, as the console keeps it: the
 * list, one service, and its one state. A website on a platform, a domain,
 * and hosting or email bought in the storefront. Everything here reads what
 * is stored; nothing outside is asked.
 *
 * A domain we look after is in domains.ts, one bought in the storefront in
 * storefront.ts, a website's link in apps.ts, removing in removal.ts. The
 * helpers those share (the client and fee a form names, the row an action
 * reads) are here.
 *
 * Every rule is checked each time, whatever a page showed. The console
 * assistant can reach none of this; a check fails if it tries.
 */

export type ServiceResult<Extra = object> =
  | ({ ok: true; message: string } & Extra)
  | { ok: false; message: string; field?: string };

const mayManage = (staff: StaffActor) => can(staff, 'services');

/** A later task: after() in a server action, awaited directly in the checks. */
export type Later = (task: () => Promise<void>) => void;

// ── Reading ─────────────────────────────────────────────────────────────────

/** What a service row is read with, here and in the portal's own reading of it. */
export const ROW = {
  id: true,
  kind: true,
  label: true,
  identifier: true,
  provider: true,
  isActive: true,
  autoRenew: true,
  renewsAt: true,
  registrant: true,
  notes: true,
  createdAt: true,
  client: { select: { id: true, name: true, slug: true } },
  project: { select: { id: true, name: true, slug: true, deletedAt: true } },
  lineItem: {
    select: {
      id: true,
      label: true,
      amountMinor: true,
      quantity: true,
      currency: true,
      billingKind: true,
      status: true,
      nextDueAt: true,
      project: { select: { name: true, slug: true } },
    },
  },
  /** A website or app's parts. The platform's ids and names are for staff: the portal maps what it shows. */
  hostedApps: {
    where: { status: { not: 'removed' } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      platform: true,
      externalId: true,
      name: true,
      role: true,
      status: true,
      stoppedAt: true,
      stoppedReason: true,
      lastError: true,
      address: true,
      lastDeployState: true,
      lastDeployAt: true,
      syncedAt: true,
      updatedAt: true,
    },
  },
} satisfies Prisma.ManagedServiceSelect;

export type Row = Numbers<Prisma.ManagedServiceGetPayload<{ select: typeof ROW }>>;

/** The date a service renews: its fee's next date when a fee bills it, else its own. */
export function renewsOn(row: {
  renewsAt: Date | null;
  lineItem: { status: string; nextDueAt: Date | null } | null;
}): Date | null {
  const fee = row.lineItem;
  if (fee && ['planned', 'active'].includes(fee.status) && fee.nextDueAt) return fee.nextDueAt;
  return row.renewsAt;
}

/** Whether a fee is still billing this service. */
export function billed(row: Pick<Row, 'lineItem'>): boolean {
  return Boolean(row.lineItem && ['planned', 'active'].includes(row.lineItem.status));
}

/** The one state a row shows, from what is stored: no server is asked. */
export function storedState(row: Row, now: Date): ServiceState {
  if (!row.isActive) return { key: 'removed', word: 'Removed', tone: 'neutral' };
  const isApp = row.kind === 'website' || row.kind === 'app';
  return serviceState({ status: isApp ? websiteStatus(row.hostedApps) : null, renewsAt: renewsOn(row), now });
}

export type ServiceRow = Row & { state: ServiceState; renews: Date | null; isBilled: boolean };

function toListRow(row: Row, now: Date): ServiceRow {
  return { ...row, state: storedState(row, now), renews: renewsOn(row), isBilled: billed(row) };
}

export const SERVICE_VIEWS = [
  { key: 'all', label: 'All' },
  { key: 'attention', label: 'Needs attention' },
  { key: 'hosting', label: 'Hosting and email' },
  { key: 'websites', label: 'Websites and apps' },
  { key: 'domains', label: 'Domains' },
] as const;
export type ServiceView = (typeof SERVICE_VIEWS)[number]['key'];

function inView(row: ServiceRow, view: ServiceView): boolean {
  switch (view) {
    case 'attention':
      return NEEDS_ATTENTION.includes(row.state.key);
    case 'hosting':
      return row.kind === 'hosting' || row.kind === 'email';
    case 'websites':
      return row.kind === 'website' || row.kind === 'app';
    case 'domains':
      return row.kind === 'domain';
    default:
      return true;
  }
}

/** Services that are in use, for clients still on the books. */
const LIVE: Prisma.ManagedServiceWhereInput = { isActive: true, client: { deletedAt: null } };

/**
 * The Services list: every service in use, from what is stored.
 */
export async function listServices(
  staff: StaffActor,
  options: { view: ServiceView; query?: string; now?: Date },
): Promise<{ rows: ServiceRow[]; counts: Record<ServiceView, number> } | null> {
  if (!mayManage(staff)) return null;
  const now = options.now ?? new Date();
  const like = options.query ? { contains: options.query, mode: 'insensitive' as const } : null;
  const rows = numbers(
    await db.managedService.findMany({
      where: {
        ...LIVE,
        ...(like
          ? {
              OR: [
                { label: like },
                { identifier: like },
                { hostedApps: { some: { name: like, status: { not: 'removed' } } } },
                { client: { name: like } },
              ],
            }
          : {}),
      },
      orderBy: [{ client: { name: 'asc' } }, { label: 'asc' }],
      select: ROW,
    }),
  ).map((row) => toListRow(row, now));
  const counts = Object.fromEntries(
    SERVICE_VIEWS.map((view) => [view.key, rows.filter((row) => inView(row, view.key)).length]),
  ) as Record<ServiceView, number>;
  return { rows: rows.filter((row) => inView(row, options.view)), counts };
}

/** One client's services, for the Services section on their page. */
export async function clientServices(staff: StaffActor, clientId: string, now = new Date()): Promise<ServiceRow[] | null> {
  if (!mayManage(staff)) return null;
  const rows = numbers(
    await db.managedService.findMany({
      where: { clientId, isActive: true },
      orderBy: [{ kind: 'asc' }, { label: 'asc' }],
      select: ROW,
    }),
  );
  return rows.map((row) => toListRow(row, now));
}

/**
 * A project's services: those it was set up for, and those a fee on it
 * bills. For the line per service on the project's page, from what is
 * stored. Anyone who may open the project sees them; opening one takes the
 * services permission.
 */
export async function projectServices(projectId: string, now = new Date()): Promise<ServiceRow[]> {
  const rows = numbers(
    await db.managedService.findMany({
      where: { ...LIVE, OR: [{ projectId }, { lineItem: { projectId } }] },
      orderBy: [{ kind: 'asc' }, { label: 'asc' }],
      select: ROW,
    }),
  );
  return rows.map((row) => toListRow(row, now));
}

/** How many services need someone, for the sidebar. From what is stored. */
export async function servicesNeedingAttention(now = new Date()): Promise<number> {
  const rows = numbers(await db.managedService.findMany({ where: LIVE, select: ROW }));
  return rows.filter((row) => NEEDS_ATTENTION.includes(storedState(row, now).key)).length;
}

/**
 * The services that need someone, for Home: a website stopped or not set
 * up, a renewal overdue. From what is stored. Null for a person who does not
 * look after services.
 */
export async function servicesNeedingSomeone(staff: StaffActor, now = new Date()): Promise<ServiceRow[] | null> {
  if (!mayManage(staff)) return null;
  const rows = numbers(await db.managedService.findMany({ where: LIVE, select: ROW }));
  return rows.map((row) => toListRow(row, now)).filter((row) => NEEDS_ATTENTION.includes(row.state.key));
}

// ── One service ─────────────────────────────────────────────────────────────

export type ServiceDetail = { row: ServiceRow; state: ServiceState };

/** One service, for its page, from what is stored. */
export async function serviceDetail(staff: StaffActor, serviceId: string, now = new Date()): Promise<ServiceDetail | null> {
  if (!mayManage(staff)) return null;
  const found = numbers(
    await db.managedService.findFirst({ where: { id: serviceId, client: { deletedAt: null } }, select: ROW }),
  );
  if (!found) return null;
  const row = toListRow(found, now);
  return { row, state: row.state };
}

// ── Choices for the forms ───────────────────────────────────────────────────

/** A client's recurring fees that no service is billed by yet: what New service may link. */
export async function feesToLink(clientId: string) {
  const lines = numbers(
    await db.lineItem.findMany({
      where: {
        project: { clientId, deletedAt: null },
        status: { in: ['planned', 'active'] },
        billingKind: { in: ['recurring_monthly', 'recurring_annual'] },
        managedService: null,
      },
      orderBy: [{ project: { name: 'asc' } }, { position: 'asc' }],
      select: {
        id: true,
        label: true,
        amountMinor: true,
        quantity: true,
        currency: true,
        billingKind: true,
        nextDueAt: true,
        project: { select: { name: true } },
      },
    }),
  );
  return lines;
}

// ── Shared by the actions in domains.ts and storefront.ts ─────────────────────

export type Common = {
  staff: StaffActor;
  clientId: string;
  /** A recurring fee of this client's to bill it, or empty for none. */
  lineItemId: string;
};

/** The client, and the fee if one was chosen, both checked to be theirs. */
export async function clientAndFee(input: Common) {
  const client = await db.client.findFirst({
    where: { id: input.clientId, deletedAt: null },
    select: { id: true, name: true },
  });
  if (!client) return { ok: false as const, message: 'That client no longer exists.' };
  if (!input.lineItemId) return { ok: true as const, client, fee: null };
  const fee = numbers(
    await db.lineItem.findFirst({
      where: { id: input.lineItemId, project: { clientId: client.id, deletedAt: null } },
      select: {
        id: true,
        label: true,
        billingKind: true,
        status: true,
        nextDueAt: true,
        projectId: true,
        managedService: { select: { id: true } },
      },
    }),
  );
  if (!fee) return { ok: false as const, message: 'That fee is not one of this client’s.', field: 'lineItemId' };
  if (!isRecurring(fee.billingKind) || !['planned', 'active'].includes(fee.status)) {
    return { ok: false as const, message: 'Choose a fee that renews and is still billed.', field: 'lineItemId' };
  }
  if (fee.managedService) {
    return { ok: false as const, message: 'That fee already bills another service.', field: 'lineItemId' };
  }
  return { ok: true as const, client, fee };
}

/** The service, for an action on it: never a client that has been removed. */
export async function forAction(serviceId: string) {
  return numbers(
    await db.managedService.findFirst({
      where: { id: serviceId, isActive: true, client: { deletedAt: null } },
      select: ROW,
    }),
  );
}

/** The platforms' names, for staff only: the portal never says them. */
export const PLATFORM_LABEL: Record<string, string> = { vercel: 'Vercel', railway: 'Railway' };

/**
 * Where a service runs, for staff: the platforms of a website's parts, the
 * registrar for a domain, the storefront for hosting or email bought there.
 * Null when nothing of ours runs it.
 */
export function runsOn(row: Pick<Row, 'kind' | 'provider' | 'hostedApps'>): string | null {
  if (row.kind === 'website' || row.kind === 'app') {
    const names = [...new Set(row.hostedApps.map((part) => PLATFORM_LABEL[part.platform] ?? part.platform))];
    return names.length ? names.join(' and ') : null;
  }
  if (row.kind === 'domain') return row.provider ? `${row.provider}, the registrar` : null;
  if (isStorefront(row)) return 'The storefront';
  return null;
}

export function kindLabel(kind: ManagedServiceKind): string {
  return SERVICE_KIND_LABEL[kind] ?? kind;
}
