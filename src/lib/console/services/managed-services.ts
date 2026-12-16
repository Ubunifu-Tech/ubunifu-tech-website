import 'server-only';
import { db } from '@/lib/db';
import { Prisma, type ManagedServiceKind } from '@/generated/prisma/client';
import { can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { hostingProvider, problemSentence, protectedDomains } from '@/lib/console/integrations';
import type { Account, Mailbox, ProviderProblem } from '@/lib/console/integrations/types';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { isRecurring } from '@/lib/console/fee-labels';
import { formatShortDate, formatTime, numbers, type Numbers } from '@/lib/console/money';
import { hostingLimits } from './hosting-server';
import { settleStaleProvisioning } from './accounts';
import {
  describePrivileges,
  formatMegabytes,
  isProtectedDomain,
  isStorefront,
  NEEDS_ATTENTION,
  PROTECTED_DOMAIN,
  SERVICE_KIND_LABEL,
  serviceState,
  storageWords,
  websiteStatus,
  type ServiceState,
} from '@/lib/console/service-rules';

/**
 * Clients' hosting, email and domains, as the console runs them: the list,
 * one service with what the server says about it now, its one state, and
 * whether the client's own people may manage it.
 *
 * Creating, linking, the plan, opening cPanel and removing are in
 * accounts.ts; a domain we look after is in domains.ts; mailboxes are in
 * mailboxes.ts. The helpers those share (the client and fee a form names,
 * the row an action reads) are here.
 *
 * Every rule is checked each time, whatever a page showed: the `services`
 * permission for all of it, never a protected domain, and never an account
 * that is not linked to a client here. The console assistant can reach none
 * of this; a check fails if it tries.
 */

export type ServiceResult<Extra = object> =
  | ({ ok: true; message: string } & Extra)
  | { ok: false; message: string; field?: string };

const GONE = 'That service no longer exists.';
/** When a row still being set up is asked about again. */
const PROVISIONING_STALE_MS = 2 * 60_000;

const mayManage = (staff: StaffActor) => can(staff, 'services');
const guarded = (domain: string) => isProtectedDomain(domain, protectedDomains());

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
  selfService: true,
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
  hostingAccount: {
    select: {
      id: true,
      server: true,
      username: true,
      domain: true,
      plan: true,
      status: true,
      lastError: true,
      suspendedAt: true,
      diskUsedMb: true,
      diskLimitMb: true,
      mailboxCount: true,
      mailboxLimit: true,
      syncedAt: true,
      createdAt: true,
      updatedAt: true,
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
  const account = row.hostingAccount;
  if (!row.isActive && (!account || account.status === 'removed')) {
    return { key: 'removed', word: 'Removed', tone: 'neutral' };
  }
  const isApp = row.kind === 'website' || row.kind === 'app';
  return serviceState({
    status: isApp ? websiteStatus(row.hostedApps) : (account?.status ?? null),
    renewsAt: renewsOn(row),
    storage: account ? [{ usedMb: account.diskUsedMb, limitMb: account.diskLimitMb }] : [],
    now,
  });
}

export type ServiceRow = Row & { state: ServiceState; renews: Date | null; usage: string | null; isBilled: boolean };

function toListRow(row: Row, now: Date): ServiceRow {
  const account = row.hostingAccount;
  return {
    ...row,
    state: storedState(row, now),
    renews: renewsOn(row),
    usage: account ? storageWords(account.diskUsedMb, account.diskLimitMb) : null,
    isBilled: billed(row),
  };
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
 * The Services list: every service in use, from what is stored. The list
 * never asks the server; usage is what was read last, with its time.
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
                { hostingAccount: { domain: like } },
                { hostingAccount: { username: like } },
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
 * The services that need someone, for Home: could not be set up, suspended,
 * renewal overdue, storage full. From what is stored, so Home never waits on
 * the server. Null for a person who does not look after services.
 */
export async function servicesNeedingSomeone(staff: StaffActor, now = new Date()): Promise<ServiceRow[] | null> {
  if (!mayManage(staff)) return null;
  const rows = numbers(await db.managedService.findMany({ where: LIVE, select: ROW }));
  return rows.map((row) => toListRow(row, now)).filter((row) => NEEDS_ATTENTION.includes(row.state.key));
}

/**
 * The line above the Services list: how full our plan with the host is,
 * from the accounts linked here and what was last read of them. Null when
 * there is nothing to say.
 */
export async function capacityLine(staff: StaffActor): Promise<string | null> {
  if (!mayManage(staff)) return null;
  const [accounts, limits] = await Promise.all([
    db.hostingAccount.findMany({
      where: { status: { not: 'removed' }, client: { deletedAt: null } },
      select: { diskUsedMb: true, syncedAt: true },
    }),
    hostingLimits(),
  ]);
  if (accounts.length === 0 && !limits.accountLimit) return null;
  const used = accounts.reduce((sum, account) => sum + (account.diskUsedMb ?? 0), 0);
  const read = accounts.flatMap((account) => (account.syncedAt ? [account.syncedAt] : []));
  const oldest = read.length ? new Date(Math.min(...read.map((at) => at.getTime()))) : null;
  const count = limits.accountLimit
    ? `${accounts.length} of ${limits.accountLimit} accounts`
    : `${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'}`;
  const disk = limits.diskLimitMb ? `${formatMegabytes(used)} of ${formatMegabytes(limits.diskLimitMb)}` : `${formatMegabytes(used)} used`;
  const asOf = oldest
    ? `as of ${oldest.toDateString() === new Date().toDateString() ? formatTime(oldest) : `${formatShortDate(oldest)}, ${formatTime(oldest)}`}`
    : 'not read yet';
  return `${count}, ${disk}, ${asOf}`;
}

// ── One service ─────────────────────────────────────────────────────────────

export type LiveRead =
  | {
      ok: true;
      at: Date;
      mailboxes: Mailbox[];
      account: Account;
      /** Whether Open cPanel can be offered: the token may open sessions. */
      sessions: boolean;
    }
  | { ok: false; message: string; problem: ProviderProblem };

export type ServiceDetail = {
  row: ServiceRow;
  /** Null when the service has no account, or when the account is not readable now (being set up, failed, removed). */
  live: LiveRead | null;
  state: ServiceState;
};

/**
 * How long a service's page waits for the server before it shows what was
 * stored, with its time. Shorter than a call's own limit (15 seconds), so a
 * slow server makes a page that says so rather than a page that hangs.
 */
export const LIVE_READ_TIMEOUT_MS = 5_000;

/**
 * What the server says about an account now, in three calls at most, side by
 * side: its summary, its mailboxes, and whether the token may open cPanel.
 * What was read is kept as the cache the lists show. Used by the console's
 * page for a service and by the portal's, so both read it the same way.
 * The caller has already checked who may see it. After LIVE_READ_TIMEOUT_MS
 * it stops waiting and answers that the server did not answer; the page then
 * shows what was stored. A read that finishes later still updates the cache.
 */
export async function readAccountLive(
  current: {
    id: string;
    server: string;
    username: string;
    plan: string | null;
  },
  timeoutMs = LIVE_READ_TIMEOUT_MS,
): Promise<{
  live: LiveRead;
  cache: {
    plan: string | null;
    diskUsedMb: number | null;
    diskLimitMb: number | null;
    mailboxCount: number;
    mailboxLimit: number | null;
    syncedAt: Date;
  } | null;
}> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Awaited<ReturnType<typeof readAccountNow>>>((resolve) => {
    timer = setTimeout(
      () =>
        resolve({
          live: {
            ok: false,
            message: `The hosting server did not answer within ${Math.round(timeoutMs / 1000)} ${Math.round(timeoutMs / 1000) === 1 ? 'second' : 'seconds'}.`,
            problem: 'unreachable',
          },
          cache: null,
        }),
      timeoutMs,
    );
  });
  const reading = readAccountNow(current);
  // A read that is abandoned still settles; its failure is not anyone's to see.
  reading.catch(() => undefined);
  try {
    return await Promise.race([reading, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function readAccountNow(current: {
  id: string;
  server: string;
  username: string;
  plan: string | null;
}): Promise<{
  live: LiveRead;
  cache: {
    plan: string | null;
    diskUsedMb: number | null;
    diskLimitMb: number | null;
    mailboxCount: number;
    mailboxLimit: number | null;
    syncedAt: Date;
  } | null;
}> {
  const provider = hostingProvider(current.server);
  const [summary, mailboxes, capabilities] = await Promise.all([
    provider.getAccount(current.username),
    provider.listMailboxes(current.username),
    provider.capabilities(),
  ]);
  if (!summary.ok) return { live: { ok: false, message: problemSentence(summary), problem: summary.problem }, cache: null };
  if (!mailboxes.ok) return { live: { ok: false, message: problemSentence(mailboxes), problem: mailboxes.problem }, cache: null };
  const at = new Date();
  const cache = {
    plan: summary.value.plan ?? current.plan,
    diskUsedMb: summary.value.diskUsedMb === null ? null : Math.round(summary.value.diskUsedMb),
    diskLimitMb: summary.value.diskLimitMb === null ? null : Math.round(summary.value.diskLimitMb),
    mailboxCount: mailboxes.value.length,
    mailboxLimit: summary.value.mailboxLimit,
    syncedAt: at,
  };
  await db.hostingAccount.update({ where: { id: current.id }, data: cache });
  return {
    live: {
      ok: true,
      at,
      account: summary.value,
      mailboxes: mailboxes.value,
      sessions: capabilities.ok && describePrivileges(capabilities.value.privileges).sessions,
    },
    cache,
  };
}

/**
 * One service, for its page. An account that is in use is read from the
 * server as the page opens, in three calls at most, side by side, and what
 * was read is kept as the cache the lists show. When the server does not
 * answer, the page shows what was read last and says so.
 *
 * A row still being set up two minutes after it was written is asked about
 * once: it is made Active if the server has it.
 */
export async function serviceDetail(staff: StaffActor, serviceId: string, now = new Date()): Promise<ServiceDetail | null> {
  if (!mayManage(staff)) return null;
  const found = numbers(
    await db.managedService.findFirst({ where: { id: serviceId, client: { deletedAt: null } }, select: ROW }),
  );
  if (!found) return null;
  let row = found;
  const account = row.hostingAccount;

  if (account?.status === 'provisioning' && now.getTime() - account.updatedAt.getTime() > PROVISIONING_STALE_MS) {
    await settleStaleProvisioning(account.id);
    row = numbers(await db.managedService.findFirst({ where: { id: serviceId }, select: ROW })) ?? row;
  }

  const current = row.hostingAccount;
  let live: LiveRead | null = null;
  if (current && (current.status === 'active' || current.status === 'suspended') && !guarded(current.domain)) {
    const read = await readAccountLive(current);
    live = read.live;
    if (read.cache) row = { ...row, hostingAccount: { ...current, ...read.cache } };
  }

  const listed = toListRow(row, now);
  const storage =
    live?.ok
      ? [
          { usedMb: live.account.diskUsedMb, limitMb: live.account.diskLimitMb },
          ...live.mailboxes.map((box) => ({
            usedMb: box.usedBytes === null ? null : box.usedBytes / 1024 / 1024,
            limitMb: box.quotaBytes === null ? null : box.quotaBytes / 1024 / 1024,
          })),
        ]
      : undefined;
  // A website or app is read from what is stored; its platform is not asked here.
  const state =
    listed.state.key === 'removed' || row.kind === 'website' || row.kind === 'app'
      ? listed.state
      : serviceState({
          status: current?.status ?? null,
          renewsAt: listed.renews,
          storage: storage ?? (current ? [{ usedMb: current.diskUsedMb, limitMb: current.diskLimitMb }] : []),
          unansweredSince: live && !live.ok ? (current?.syncedAt ?? null) : undefined,
          now,
        });
  return { row: listed, live, state };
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

// ── Shared by the actions in accounts.ts and domains.ts ─────────────────────

export type Common = {
  staff: StaffActor;
  clientId: string;
  selfService: boolean;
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

/** The service and its account, for an action on it: never a client that has been removed. */
export async function forAction(serviceId: string) {
  return numbers(
    await db.managedService.findFirst({
      where: { id: serviceId, isActive: true, client: { deletedAt: null } },
      select: ROW,
    }),
  );
}

// ── Changing ────────────────────────────────────────────────────────────────

/** Whether the client's own people may manage this service in the portal. */
export async function setSelfService(input: { staff: StaffActor; serviceId: string; on: boolean }): Promise<ServiceResult> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION };
  const row = await forAction(input.serviceId);
  if (!row) return { ok: false, message: GONE };
  if (row.hostingAccount && guarded(row.hostingAccount.domain)) return { ok: false, message: PROTECTED_DOMAIN };
  if (row.selfService === input.on) return { ok: true, message: 'Nothing changed.' };
  await db.managedService.update({ where: { id: row.id }, data: { selfService: input.on } });
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'service.self_service_changed',
    entityType: 'ManagedService',
    entityId: row.id,
    summary: `${row.label}, ${input.on ? 'now the client’s people and us' : 'now us alone'}`,
  });
  return {
    ok: true,
    message: input.on ? 'Their people may manage it, once the portal offers it.' : 'We manage it for them.',
  };
}

/** The kinds a service can be, for a label on a form. */
/** The platforms' names, for staff only: the portal never says them. */
export const PLATFORM_LABEL: Record<string, string> = { vercel: 'Vercel', railway: 'Railway' };

/**
 * Where a service runs, for staff: the hosting server for an account, the
 * platforms of a website's parts, the registrar for a domain, the
 * storefront for hosting or email bought there. Null when nothing of ours
 * runs it.
 */
export function runsOn(row: Pick<Row, 'kind' | 'provider' | 'hostingAccount' | 'hostedApps'>): string | null {
  if (row.hostingAccount) return 'Our hosting server';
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
