import 'server-only';
import { db } from '@/lib/db';
import { Prisma, type HostingAccountStatus, type ManagedServiceKind } from '@/generated/prisma/client';
import { auditData, can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { hostingProvider, problemSentence, protectedDomains } from '@/lib/console/integrations';
import type { Account, Mailbox, Plan, ProviderProblem } from '@/lib/console/integrations/types';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { TEAM_INBOX } from '@/lib/console/alerts';
import { isRecurring } from '@/lib/console/fee-labels';
import { formatShortDate, formatTime, numbers, parseDateInput, type Numbers } from '@/lib/console/money';
import { hostingLimits } from './hosting-server';
import {
  describePrivileges,
  domainProblem,
  formatMegabytes,
  isProtectedDomain,
  NEEDS_ATTENTION,
  normaliseDomain,
  PROTECTED_DOMAIN,
  SERVICE_KIND_LABEL,
  serviceState,
  storageWords,
  typedMatches,
  usernameProblem,
  type CreatableKind,
  type ServiceState,
} from '@/lib/console/service-rules';

/**
 * Clients' hosting, email and domains, as the console runs them: the list,
 * one service with what the server says about it now, creating an account or
 * linking one that exists, a domain we look after, the plan, whether the
 * client's own people may manage it, opening cPanel, and removing.
 *
 * Every rule is here and is checked each time, whatever a page showed: the
 * `services` permission for all of it, an owner to remove anything, never a
 * protected domain, and never an account that is not linked to a client here.
 * A cPanel username is always read from our own row, never from a request.
 *
 * Mailboxes are in mailboxes.ts. The console assistant can reach none of
 * this; a check fails if it tries.
 */

export type ServiceResult<Extra = object> =
  | ({ ok: true; message: string } & Extra)
  | { ok: false; message: string; field?: string };

const OWNERS_ONLY = 'Only an owner can do this.';
const GONE = 'That service no longer exists.';
const NO_ACCOUNT = 'This service has no hosting account.';
/** When a row still being set up is asked about again. */
const PROVISIONING_STALE_MS = 2 * 60_000;

const mayManage = (staff: StaffActor) => can(staff, 'services');
const isOwner = (staff: StaffActor) => staff.role === 'owner';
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
  return serviceState({
    status: account?.status ?? null,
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
  { key: 'domains', label: 'Domains' },
] as const;
export type ServiceView = (typeof SERVICE_VIEWS)[number]['key'];

function inView(row: ServiceRow, view: ServiceView): boolean {
  switch (view) {
    case 'attention':
      return NEEDS_ATTENTION.includes(row.state.key);
    case 'hosting':
      return row.kind === 'hosting' || row.kind === 'email';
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
  const state =
    listed.state.key === 'removed'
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

/** The plans the server offers, for New service and Change plan. */
export async function plansOnServer(staff: StaffActor): Promise<ServiceResult<{ plans: Plan[] }>> {
  if (!mayManage(staff)) return { ok: false, message: NO_PERMISSION };
  const plans = await hostingProvider().listPlans();
  if (!plans.ok) return { ok: false, message: problemSentence(plans) };
  return { ok: true, message: '', plans: plans.value };
}

/**
 * Accounts on the server that no service here points at, for Link an
 * account that already exists. A protected domain's account is left out.
 */
export async function unlinkedAccounts(staff: StaffActor): Promise<ServiceResult<{ accounts: Account[] }>> {
  if (!mayManage(staff)) return { ok: false, message: NO_PERMISSION };
  const listed = await hostingProvider().listAccounts();
  if (!listed.ok) return { ok: false, message: problemSentence(listed) };
  const linked = new Set(
    (await db.hostingAccount.findMany({ where: { server: 'primary' }, select: { username: true } })).map((row) =>
      row.username.toLowerCase(),
    ),
  );
  const accounts = listed.value.filter(
    (account) => !linked.has(account.username.toLowerCase()) && !guarded(account.domain),
  );
  return { ok: true, message: '', accounts };
}

/** Usernames already used here, so a suggestion does not clash with one. */
export async function usernamesInUse(): Promise<string[]> {
  return (await db.hostingAccount.findMany({ select: { username: true } })).map((row) => row.username);
}

// ── Creating ────────────────────────────────────────────────────────────────

type Common = {
  staff: StaffActor;
  clientId: string;
  selfService: boolean;
  /** A recurring fee of this client's to bill it, or empty for none. */
  lineItemId: string;
};

/** The client, and the fee if one was chosen, both checked to be theirs. */
async function clientAndFee(input: Common) {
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

/** Whether a domain already has an account or a hosting service here. */
async function domainInUse(domain: string): Promise<boolean> {
  const [account, service] = await Promise.all([
    db.hostingAccount.findFirst({ where: { domain, status: { not: 'removed' } }, select: { id: true } }),
    db.managedService.findFirst({
      where: { identifier: domain, isActive: true, kind: { in: ['hosting', 'email'] } },
      select: { id: true },
    }),
  ]);
  return Boolean(account || service);
}

function uniqueClash(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Creates a hosting account for a client: the service and the account row,
 * written as being set up, with the line saying so, in one transaction. The
 * call to the server then runs later, so a slow server does not hold the
 * form, and a timeout leaves a row that says what was meant.
 */
export async function createHostingService(
  input: Common & {
    kind: Extract<CreatableKind, 'hosting' | 'email'>;
    domain: string;
    plan: string;
    username: string;
    contactEmail: string;
    later: Later;
  },
): Promise<ServiceResult<{ serviceId: string }>> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION };
  const domain = normaliseDomain(input.domain);
  const domainSaid = domainProblem(domain);
  if (domainSaid) return { ok: false, message: domainSaid, field: 'domain' };
  if (guarded(domain)) return { ok: false, message: PROTECTED_DOMAIN, field: 'domain' };
  const username = input.username.trim().toLowerCase();
  const inUse = await usernamesInUse();
  if (inUse.includes(username)) {
    return { ok: false, message: 'That cPanel username is already used by a service here.', field: 'username' };
  }
  const usernameSaid = usernameProblem(username, inUse);
  if (usernameSaid) return { ok: false, message: usernameSaid, field: 'username' };
  const contactEmail = input.contactEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail) || contactEmail.length > 200) {
    return { ok: false, message: 'Enter the email address the server sends notices about this account to.', field: 'contactEmail' };
  }
  const checked = await clientAndFee(input);
  if (!checked.ok) return checked;
  if (await domainInUse(domain)) return { ok: false, message: `${domain} already has an account here.`, field: 'domain' };

  // The plan is checked against the server's own list before anything is written.
  const plans = await hostingProvider().listPlans();
  if (!plans.ok) return { ok: false, message: problemSentence(plans) };
  const plan = plans.value.find((candidate) => candidate.name === input.plan.trim());
  if (!plan) return { ok: false, message: 'Choose one of the plans on the server.', field: 'plan' };

  const kindWord = SERVICE_KIND_LABEL[input.kind]!;
  let created: { serviceId: string; accountId: string };
  try {
    created = await db.$transaction(async (tx) => {
      const service = await tx.managedService.create({
        data: {
          clientId: checked.client.id,
          projectId: checked.fee?.projectId ?? null,
          lineItemId: checked.fee?.id ?? null,
          kind: input.kind,
          label: domain,
          identifier: domain,
          provider: 'cPanel',
          selfService: input.selfService,
          startsAt: new Date(),
          renewsAt: checked.fee?.nextDueAt ?? null,
        },
        select: { id: true },
      });
      const account = await tx.hostingAccount.create({
        data: {
          clientId: checked.client.id,
          managedServiceId: service.id,
          username,
          domain,
          plan: plan.name,
          status: 'provisioning',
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
          summary: `${kindWord} for ${checked.client.name}, ${domain}, account ${username} on ${plan.name}, being set up${
            checked.fee ? `, billed by ${checked.fee.label}` : ', not billed'
          }`,
          metadata: { username, domain, plan: plan.name },
        }),
      });
      return { serviceId: service.id, accountId: account.id };
    });
  } catch (error) {
    if (uniqueClash(error)) return { ok: false, message: 'That cPanel username is already used by a service here.', field: 'username' };
    throw error;
  }

  input.later(() => provisionAccount(created.accountId, input.staff.id, contactEmail));
  return { ok: true, message: 'Being set up.', serviceId: created.serviceId };
}

/**
 * Asks the server to create an account whose row is being set up, and writes
 * down what came of it. Runs after the form has answered. When no answer
 * comes, the account is read once to see whether it was made after all; if
 * that cannot be read either, the row stays as it is and is asked about the
 * next time someone opens it.
 */
export async function provisionAccount(accountId: string, staffId: string, contactEmail: string): Promise<void> {
  const account = await db.hostingAccount.findUnique({
    where: { id: accountId },
    select: { id: true, server: true, username: true, domain: true, plan: true, status: true, managedServiceId: true },
  });
  if (!account || account.status !== 'provisioning' || !account.plan) return;
  if (guarded(account.domain)) {
    await fail(account, staffId, PROTECTED_DOMAIN);
    return;
  }
  const provider = hostingProvider(account.server);
  const created = await provider.createAccount({
    username: account.username,
    domain: account.domain,
    plan: account.plan,
    contactEmail,
  });
  if (created.ok) {
    await succeed(account, staffId, created.value);
    return;
  }
  // No answer, or a clash that may be our own earlier attempt: is it there?
  if (created.problem === 'unreachable' || created.problem === 'conflict') {
    const there = await provider.getAccount(account.username);
    if (there.ok && normaliseDomain(there.value.domain) === account.domain) {
      await succeed(account, staffId, there.value);
      return;
    }
    if (!there.ok && there.problem === 'unreachable') {
      await db.hostingAccount.updateMany({
        where: { id: account.id, status: 'provisioning' },
        data: { lastError: problemSentence(created) },
      });
      return;
    }
  }
  await fail(account, staffId, problemSentence(created));
}

type Provisioning = { id: string; username: string; domain: string; managedServiceId: string };

async function succeed(account: Provisioning, staffId: string | null, made: Account) {
  const settled = await db.hostingAccount.updateMany({
    where: { id: account.id, status: 'provisioning' },
    data: {
      status: 'active',
      lastError: null,
      plan: made.plan,
      diskUsedMb: made.diskUsedMb === null ? null : Math.round(made.diskUsedMb),
      diskLimitMb: made.diskLimitMb === null ? null : Math.round(made.diskLimitMb),
      mailboxLimit: made.mailboxLimit,
      mailboxCount: 0,
      syncedAt: new Date(),
    },
  });
  if (settled.count !== 1) return;
  await recordAudit({
    actorType: staffId ? 'staff' : 'system',
    actorId: staffId,
    action: 'hosting_account.created',
    entityType: 'ManagedService',
    entityId: account.managedServiceId,
    summary: `${account.domain}, account ${account.username}`,
  });
}

async function fail(account: Provisioning, staffId: string | null, sentence: string) {
  const settled = await db.hostingAccount.updateMany({
    where: { id: account.id, status: 'provisioning' },
    data: { status: 'failed', lastError: sentence.slice(0, 600) },
  });
  if (settled.count !== 1) return;
  await recordAudit({
    actorType: staffId ? 'staff' : 'system',
    actorId: staffId,
    action: 'hosting_account.failed',
    entityType: 'ManagedService',
    entityId: account.managedServiceId,
    summary: `${account.domain}, account ${account.username}. ${sentence}`.slice(0, 600),
  });
}

/** A row still being set up after two minutes: asked about once. */
async function settleStaleProvisioning(accountId: string) {
  const account = await db.hostingAccount.findUnique({
    where: { id: accountId },
    select: { id: true, server: true, username: true, domain: true, status: true, managedServiceId: true },
  });
  if (!account || account.status !== 'provisioning') return;
  const there = await hostingProvider(account.server).getAccount(account.username);
  if (there.ok && normaliseDomain(there.value.domain) === account.domain) {
    await succeed(account, null, there.value);
  } else if (!there.ok && there.problem === 'not_found') {
    await fail(account, null, 'The server has no such account. It was not created; Retry asks again.');
  } else if (!there.ok) {
    // Still no answer: touch the row so the next look waits two minutes again.
    await db.hostingAccount.updateMany({
      where: { id: account.id, status: 'provisioning' },
      data: { lastError: problemSentence(there) },
    });
  }
}

/**
 * Asks the server again for an account that could not be set up. The row is
 * claimed first, so two presses ask once. The contact email for the account
 * is the client's main contact's, or our own inbox when they have none.
 */
export async function retryHostingAccount(input: { staff: StaffActor; serviceId: string; later: Later }): Promise<ServiceResult> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION };
  const account = await db.hostingAccount.findFirst({
    where: { managedServiceId: input.serviceId, client: { deletedAt: null } },
    select: { id: true, status: true, domain: true, username: true, client: { select: { id: true } } },
  });
  if (!account) return { ok: false, message: NO_ACCOUNT };
  if (guarded(account.domain)) return { ok: false, message: PROTECTED_DOMAIN };
  if (account.status !== 'failed') return { ok: false, message: 'Only an account that could not be set up can be tried again.' };
  const claimed = await db.hostingAccount.updateMany({
    where: { id: account.id, status: 'failed' },
    data: { status: 'provisioning', lastError: null },
  });
  if (claimed.count !== 1) return { ok: false, message: 'It is already being tried again. Reload to see it.' };
  const main = await db.clientContact.findFirst({
    where: { clientId: account.client.id, isPrimary: true, deletedAt: null, email: { not: null } },
    select: { email: true },
  });
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'service.updated',
    entityType: 'ManagedService',
    entityId: input.serviceId,
    summary: `${account.domain}, the server was asked again to create account ${account.username}`,
  });
  input.later(() => provisionAccount(account.id, input.staff.id, main?.email ?? TEAM_INBOX));
  return { ok: true, message: 'Asked again. This page updates when the server answers.' };
}

/**
 * Links an account that already exists on the server to a client here. The
 * account is read from the server first; one that a service here already
 * points at, or that is on a protected domain, is refused.
 */
export async function linkHostingService(
  input: Common & { kind: Extract<CreatableKind, 'hosting' | 'email'>; username: string },
): Promise<ServiceResult<{ serviceId: string }>> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION };
  const username = input.username.trim().toLowerCase();
  if (!username) return { ok: false, message: 'Choose the account to link.', field: 'username' };
  const checked = await clientAndFee(input);
  if (!checked.ok) return checked;
  const linked = await db.hostingAccount.findFirst({ where: { server: 'primary', username }, select: { id: true } });
  if (linked) return { ok: false, message: 'That account is already linked to a service here.', field: 'username' };

  const read = await hostingProvider().getAccount(username);
  if (!read.ok) return { ok: false, message: problemSentence(read), field: 'username' };
  const account = read.value;
  const domain = normaliseDomain(account.domain);
  if (guarded(domain)) return { ok: false, message: PROTECTED_DOMAIN, field: 'username' };

  const kindWord = SERVICE_KIND_LABEL[input.kind]!;
  try {
    const serviceId = await db.$transaction(async (tx) => {
      const service = await tx.managedService.create({
        data: {
          clientId: checked.client.id,
          projectId: checked.fee?.projectId ?? null,
          lineItemId: checked.fee?.id ?? null,
          kind: input.kind,
          label: domain,
          identifier: domain,
          provider: 'cPanel',
          selfService: input.selfService,
          startsAt: account.createdAt,
          renewsAt: checked.fee?.nextDueAt ?? null,
        },
        select: { id: true },
      });
      await tx.hostingAccount.create({
        data: {
          clientId: checked.client.id,
          managedServiceId: service.id,
          username,
          domain,
          plan: account.plan,
          status: account.suspended ? 'suspended' : 'active',
          suspendedReason: account.suspended ? account.suspendedReason : null,
          diskUsedMb: account.diskUsedMb === null ? null : Math.round(account.diskUsedMb),
          diskLimitMb: account.diskLimitMb === null ? null : Math.round(account.diskLimitMb),
          mailboxLimit: account.mailboxLimit,
          syncedAt: new Date(),
        },
      });
      await tx.auditEvent.create({
        data: await auditData({
          actorType: 'staff',
          actorId: input.staff.id,
          action: 'hosting_account.linked',
          entityType: 'ManagedService',
          entityId: service.id,
          summary: `${kindWord} for ${checked.client.name}, ${domain}, account ${username}${
            checked.fee ? `, billed by ${checked.fee.label}` : ', not billed'
          }`,
          metadata: { username, domain },
        }),
      });
      return service.id;
    });
    return { ok: true, message: 'Linked.', serviceId };
  } catch (error) {
    if (uniqueClash(error)) return { ok: false, message: 'That account is already linked to a service here.', field: 'username' };
    throw error;
  }
}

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

// ── Changing ────────────────────────────────────────────────────────────────

/** The service and its account, for an action on it: never a client that has been removed. */
async function forAction(serviceId: string) {
  return numbers(
    await db.managedService.findFirst({
      where: { id: serviceId, isActive: true, client: { deletedAt: null } },
      select: ROW,
    }),
  );
}

/** Moves an account to another plan on the server. */
export async function changeHostingPlan(input: { staff: StaffActor; serviceId: string; plan: string }): Promise<ServiceResult> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION };
  const row = await forAction(input.serviceId);
  if (!row) return { ok: false, message: GONE };
  const account = row.hostingAccount;
  if (!account) return { ok: false, message: NO_ACCOUNT };
  if (guarded(account.domain)) return { ok: false, message: PROTECTED_DOMAIN };
  if (account.status !== 'active') return { ok: false, message: 'The plan can be changed once the account is active.' };
  const plan = input.plan.trim();
  if (plan === account.plan) return { ok: true, message: 'It is already on that plan.' };
  const provider = hostingProvider(account.server);
  const plans = await provider.listPlans();
  if (!plans.ok) return { ok: false, message: problemSentence(plans) };
  if (!plans.value.some((candidate) => candidate.name === plan)) {
    return { ok: false, message: 'Choose one of the plans on the server.', field: 'plan' };
  }
  const changed = await provider.changePlan(account.username, plan);
  if (!changed.ok) return { ok: false, message: problemSentence(changed) };
  await db.hostingAccount.update({
    where: { id: account.id },
    data: {
      plan: changed.value.plan ?? plan,
      diskLimitMb: changed.value.diskLimitMb === null ? null : Math.round(changed.value.diskLimitMb),
      mailboxLimit: changed.value.mailboxLimit,
      syncedAt: new Date(),
    },
  });
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'hosting_account.plan_changed',
    entityType: 'ManagedService',
    entityId: row.id,
    summary: `${account.domain}, from ${account.plan ?? 'no plan'} to ${plan}`,
  });
  return { ok: true, message: `Moved to ${plan}.` };
}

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

/**
 * What removing a service takes with it, for the confirmation: the domain to
 * type, the mailboxes that go, and why it cannot be removed yet when it
 * cannot.
 */
export async function removalFacts(staff: StaffActor, serviceId: string) {
  if (!isOwner(staff)) return null;
  const row = await forAction(serviceId);
  if (!row) return null;
  const account = row.hostingAccount;
  const blocked = billed(row)
    ? `${row.lineItem!.label} still bills this service. Pause or cancel that fee on its project’s Fees tab first.`
    : account?.status === 'provisioning'
      ? 'It is still being set up. Wait for the server to answer.'
      : null;
  return { name: account?.domain ?? row.identifier ?? row.label, mailboxes: account?.mailboxCount ?? null, blocked, hasAccount: Boolean(account) };
}

/**
 * Removes a service. With an account, the account and every mailbox on it
 * are removed from the server, which cannot be undone. Owners only, with the
 * domain typed, and refused while a fee still bills it. The row is claimed
 * first, so two presses remove once; if the server says no, it is put back.
 */
export async function removeService(input: { staff: StaffActor; serviceId: string; typed: string }): Promise<ServiceResult> {
  if (!isOwner(input.staff)) return { ok: false, message: OWNERS_ONLY };
  const row = await forAction(input.serviceId);
  if (!row) return { ok: false, message: GONE };
  const account = row.hostingAccount;
  const name = account?.domain ?? row.identifier ?? row.label;
  if (!typedMatches(input.typed, name)) return { ok: false, message: `Type ${name} to confirm.`, field: 'confirmName' };
  if (billed(row)) {
    return { ok: false, message: `${row.lineItem!.label} still bills this service. Pause or cancel that fee on its project’s Fees tab first.` };
  }

  if (!account) {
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

  if (guarded(account.domain)) return { ok: false, message: PROTECTED_DOMAIN };
  if (account.status === 'provisioning') return { ok: false, message: 'It is still being set up. Wait for the server to answer.' };
  if (account.status === 'removed') return { ok: false, message: 'It was removed a moment ago. Reload to see it.' };
  const before: HostingAccountStatus = account.status;
  const removedAt = new Date();
  const claimed = await db.hostingAccount.updateMany({
    where: { id: account.id, status: before },
    data: { status: 'removed', removedAt },
  });
  if (claimed.count !== 1) return { ok: false, message: 'It changed a moment ago. Reload to see it.' };

  const gone = await hostingProvider(account.server).removeAccount(account.username);
  // An account that never got as far as the server has nothing to remove there.
  if (!gone.ok && !(gone.problem === 'not_found' && before === 'failed')) {
    await db.hostingAccount.updateMany({ where: { id: account.id, status: 'removed', removedAt }, data: { status: before, removedAt: null } });
    return { ok: false, message: problemSentence(gone) };
  }
  await db.managedService.update({ where: { id: row.id }, data: { isActive: false } });
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'hosting_account.removed',
    entityType: 'ManagedService',
    entityId: row.id,
    summary: `${account.domain}, account ${account.username}, removed from the server${
      account.mailboxCount ? `, with ${account.mailboxCount} ${account.mailboxCount === 1 ? 'mailbox' : 'mailboxes'}` : ''
    }`,
  });
  return { ok: true, message: 'Removed.' };
}

/**
 * A one-time address that signs a member of staff in to a client's cPanel.
 * Recorded under their name on the client's record. The address is handed
 * straight back to be followed and is not kept, logged or written down.
 */
export type ControlPanelRefusal = 'not_found' | 'protected' | 'inactive' | ProviderProblem;

export async function openStaffControlPanel(input: {
  staff: StaffActor;
  serviceId: string;
}): Promise<{ ok: true; url: string } | { ok: false; message: string; code: ControlPanelRefusal }> {
  if (!mayManage(input.staff)) return { ok: false, message: NO_PERMISSION, code: 'not_found' };
  const row = await forAction(input.serviceId);
  if (!row?.hostingAccount) return { ok: false, message: GONE, code: 'not_found' };
  const account = row.hostingAccount;
  if (guarded(account.domain)) return { ok: false, message: PROTECTED_DOMAIN, code: 'protected' };
  if (account.status !== 'active') return { ok: false, message: CPANEL_INACTIVE, code: 'inactive' };
  const opened = await hostingProvider(account.server).openControlPanel(account.username);
  if (!opened.ok) return { ok: false, message: problemSentence(opened), code: opened.problem };
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'hosting_account.session_opened',
    entityType: 'ManagedService',
    entityId: row.id,
    summary: `${account.domain}, as ${account.username}`,
  });
  return { ok: true, url: opened.value.url };
}

export const CPANEL_INACTIVE = 'cPanel can be opened once the account is active.';

/** The kinds a service can be, for a label on a form. */
export function kindLabel(kind: ManagedServiceKind): string {
  return SERVICE_KIND_LABEL[kind] ?? kind;
}
