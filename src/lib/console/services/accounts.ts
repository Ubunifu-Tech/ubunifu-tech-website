import 'server-only';
import { db } from '@/lib/db';
import { Prisma, type HostingAccountStatus } from '@/generated/prisma/client';
import { auditData, can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { hostingProvider, problemSentence, protectedDomains } from '@/lib/console/integrations';
import type { Account, Plan, ProviderProblem } from '@/lib/console/integrations/types';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { TEAM_INBOX } from '@/lib/console/alerts';
import {
  domainProblem,
  isProtectedDomain,
  normaliseDomain,
  PROTECTED_DOMAIN,
  SERVICE_KIND_LABEL,
  typedMatches,
  usernameProblem,
  type CreatableKind,
} from '@/lib/console/service-rules';
import { billed, clientAndFee, forAction, type Common, type Later, type ServiceResult } from './managed-services';

/**
 * A client's hosting account on our server, as the console runs it:
 * creating one or linking one that exists, the plan, opening cPanel, and
 * removing a service. Moved here from managed-services.ts unchanged, which
 * keeps the list, the detail and the state.
 *
 * Every rule is here and is checked each time, whatever a page showed: the
 * `services` permission for all of it, an owner to remove anything, never a
 * protected domain, and never an account that is not linked to a client here.
 * A cPanel username is always read from our own row, never from a request.
 *
 * The console assistant can reach none of this; a check fails if it tries.
 */

const OWNERS_ONLY = 'Only an owner can do this.';
const GONE = 'That service no longer exists.';
const NO_ACCOUNT = 'This service has no hosting account.';

const mayManage = (staff: StaffActor) => can(staff, 'services');
const isOwner = (staff: StaffActor) => staff.role === 'owner';
const guarded = (domain: string) => isProtectedDomain(domain, protectedDomains());

// ── Choices for the forms ───────────────────────────────────────────────────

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
export async function settleStaleProvisioning(accountId: string) {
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

// ── Changing ────────────────────────────────────────────────────────────────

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

/**
 * What removing a service takes with it, for the confirmation: the domain to
 * type, the mailboxes that go, and why it cannot be removed yet when it
 * cannot.
 */
export async function removalFacts(staff: StaffActor, serviceId: string) {
  if (!isOwner(staff)) return null;
  const row = await forAction(serviceId);
  if (!row) return null;
  // A website is unlinked instead (apps.ts), by whoever may manage services.
  if (row.kind === 'website' || row.kind === 'app') return null;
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
  if (row.kind === 'website' || row.kind === 'app') {
    return { ok: false, message: 'A website is unlinked from its menu instead. Nothing on the platform is removed from here.' };
  }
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
