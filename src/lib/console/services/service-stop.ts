import 'server-only';
import { db } from '@/lib/db';
import type { AppPlatform, Prisma } from '@/generated/prisma/client';
import { recordAudit, type StaffActor } from '@/lib/console/auth';
import { consoleEnv } from '@/lib/console/env';
import { pauseStanding, suspendStanding, type HostingInvoice, type PauseStanding } from '@/lib/console/hosting-rules';
import { appPlatform, hostingProvider, problemSentence, protectedDomains } from '@/lib/console/integrations';
import type { ProviderProblem } from '@/lib/console/integrations/types';
import { ownVercelProjectId, vercelProblemSentence } from '@/lib/console/integrations/vercel';
import { liveInvoice } from '@/lib/console/live';
import { sendConsoleEmail } from '@/lib/console/mailer';
import { formatMoney, formatShortDate, numbers } from '@/lib/console/money';
import { isProtectedDomain, PROTECTED_DOMAIN } from '@/lib/console/service-rules';
import { suspensionNotice } from './notice-settings';
import { hostingSuspensionEmail, websiteStoppedEmail } from '@/lib/emails';
import { portalHref } from '@/lib/portal-path';

/**
 * Stopping a client's service for an unpaid invoice, and bringing it back:
 * one way for whatever is behind the service.
 *
 * - A hosting or email account is suspended on the hosting server: the
 *   website and every mailbox on it stop together.
 * - A website or app has its parts paused on the platform that runs each.
 *   A part whose role is `database` is never stopped.
 *
 * Nothing is deleted either way. The rule is hosting-rules.ts, unchanged,
 * read with the invoices that count for the service (decision 5 of the
 * plan): for an account, only an invoice that bills its own fee; for a
 * website or app, any overdue invoice on its project, or one that bills its
 * own fee. The notice period and the number of notices are the owner's,
 * from Settings, Hosting. Every part is checked here each time, whatever a
 * page showed, and only an owner can stop or resume.
 *
 * The rows are claimed first, in one statement each, so two presses act
 * once; each platform is asked once; and if any answer is no, everything
 * claimed is put back. One Activity line is written for each outcome, and the
 * client's main contact is emailed once, in plain words: never a username,
 * a server, a platform's name or its ids. A payment never resumes anything by
 * itself: a person does.
 *
 * The platform's id is always read from the row found by the service's id,
 * never taken from a request. The console assistant can reach none of this;
 * a check fails if it tries.
 */

export type StopResult = { ok: true; message: string } | { ok: false; message: string };

const OWNERS_ONLY = 'Only an owner can do this.';
const GONE = 'That service no longer exists.';
const NO_FEE = 'No fee bills this service, so there is no invoice to suspend it for.';
const NOT_ACTIVE = 'Only an account that is active can be suspended.';
const NOTHING_BEHIND = 'Nothing behind this service can be stopped from here.';
export const OWN_PROJECT =
  'That is the Vercel project this console runs on. Pausing it would take the console down, so it cannot be linked to a client project.';

const isOwner = (staff: StaffActor) => staff.role === 'owner';
const guarded = (domain: string) => isProtectedDomain(domain, protectedDomains());
const UNPAID = ['sent', 'part_paid', 'overdue'] as const;

/** Which parts of a website or app stopping reaches: every part but a database. */
const STOPPABLE: Prisma.HostedAppWhereInput = { role: { not: 'database' }, status: { in: ['active', 'stopped'] } };

const INVOICE = {
  number: true,
  status: true,
  dueAt: true,
  totalMinor: true,
  paidMinor: true,
  currency: true,
  overdueNotices: { select: { givenAt: true } },
} satisfies Prisma.InvoiceSelect;

/** What a part's platform said, in a sentence for staff. */
function platformSentence(platform: AppPlatform, result: { problem: ProviderProblem; detail?: string }): string {
  return platform === 'vercel' ? vercelProblemSentence(result) : problemSentence(result);
}

/**
 * The invoices that count for a service (decision 5), as a where clause:
 * those billing its own fee, and for a website or app any on its project.
 */
function countingInvoices(service: {
  clientId: string;
  lineItemId: string | null;
  projectId: string | null;
  isApp: boolean;
}): Prisma.InvoiceWhereInput | null {
  const either: Prisma.InvoiceWhereInput[] = [];
  if (service.lineItemId) either.push({ clientId: service.clientId, lines: { some: { lineItemId: service.lineItemId } } });
  if (service.isApp && service.projectId) either.push({ projectId: service.projectId });
  return either.length ? { OR: either } : null;
}

/**
 * What the rule reads about a service, and what its page, the invoice and
 * the receipt say: what is behind it, whether it is stopped and since when,
 * the invoices that count, the rule's answer, and a payment since the stop.
 */
export async function stopFacts(serviceId: string, now = new Date()) {
  const row = await db.managedService.findFirst({
    where: { id: serviceId, isActive: true, client: { deletedAt: null } },
    select: {
      id: true,
      label: true,
      kind: true,
      clientId: true,
      projectId: true,
      lineItemId: true,
      project: { select: { name: true, slug: true, deletedAt: true } },
      hostingAccount: {
        select: {
          id: true,
          server: true,
          username: true,
          domain: true,
          status: true,
          suspendedAt: true,
          suspendedReason: true,
        },
      },
      hostedApps: {
        where: STOPPABLE,
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          platform: true,
          account: true,
          externalId: true,
          name: true,
          role: true,
          status: true,
          stoppedAt: true,
          stoppedReason: true,
        },
      },
    },
  });
  if (!row) return null;
  const account = row.hostingAccount;
  const isApp = row.kind === 'website' || row.kind === 'app';
  const behind: 'account' | 'app' | null = account ? 'account' : isApp ? 'app' : null;
  const parts = isApp ? row.hostedApps : [];

  const counting = behind ? countingInvoices({ ...row, isApp }) : null;
  const unpaid = counting
    ? numbers(
        await db.invoice.findMany({
          where: { ...liveInvoice, ...counting, status: { in: [...UNPAID] } },
          orderBy: { dueAt: 'asc' },
          select: INVOICE,
        }),
      )
    : [];
  const invoices: (HostingInvoice & { currency: string })[] = unpaid.map(({ overdueNotices, ...invoice }) => ({
    ...invoice,
    notices: overdueNotices,
  }));

  // A website or app is stopped while any part is: the earliest stop is when.
  const stoppedParts = parts.filter((part) => part.status === 'stopped');
  const stoppedAt =
    behind === 'account'
      ? account?.status === 'suspended'
        ? account.suspendedAt
        : null
      : stoppedParts.reduce<Date | null>(
          (first, part) => (part.stoppedAt && (!first || part.stoppedAt < first) ? part.stoppedAt : first),
          null,
        );
  const stopped = behind === 'account' ? account?.status === 'suspended' : stoppedParts.length > 0;
  const stoppedReason =
    behind === 'account' ? (account?.suspendedReason ?? null) : (stoppedParts.find((part) => part.stoppedReason)?.stoppedReason ?? null);

  const notice = await suspensionNotice();
  let standing: PauseStanding;
  if (behind === 'account') {
    if (account!.status === 'suspended') {
      standing = suspendStanding({ hasAccount: true, suspendedAt: account!.suspendedAt ?? now, invoices, now, notice });
      if (!account!.suspendedAt) standing = { allowed: false, reason: 'The account is suspended.' };
    } else if (account!.status !== 'active') {
      standing = { allowed: false, reason: NOT_ACTIVE };
    } else if (!row.lineItemId) {
      standing = { allowed: false, reason: NO_FEE };
    } else {
      standing = suspendStanding({ hasAccount: true, suspendedAt: null, invoices, now, notice });
    }
  } else if (behind === 'app') {
    // The words a site on Vercel has always been refused in.
    standing = pauseStanding({
      linked: parts.length > 0,
      pausedAt: stopped ? (stoppedAt ?? now) : null,
      invoices,
      now,
      noticeDays: notice.days,
      noticesNeeded: notice.notices,
    });
  } else {
    standing = { allowed: false, reason: NOTHING_BEHIND };
  }

  // A payment on an invoice that counts, since the stop, is the usual reason to resume.
  const paidSince =
    stopped && stoppedAt && counting
      ? await db.payment.findFirst({
          where: { reversedAt: null, createdAt: { gt: stoppedAt }, invoice: counting },
          orderBy: { createdAt: 'desc' },
          select: { receivedAt: true, invoice: { select: { number: true } } },
        })
      : null;

  return {
    service: { id: row.id, label: row.label, kind: row.kind, clientId: row.clientId, projectId: row.projectId },
    project: row.project && !row.project.deletedAt ? { name: row.project.name, slug: row.project.slug } : null,
    behind,
    account,
    parts,
    stopped,
    stoppedAt,
    stoppedReason,
    standing,
    notice,
    invoices,
    paidSince: paidSince ? { receivedAt: paidSince.receivedAt, invoiceNumber: paidSince.invoice.number } : null,
  };
}

export type StopFacts = NonNullable<Awaited<ReturnType<typeof stopFacts>>>;

// ── Each kind's own business ────────────────────────────────────────────────

type Asked = { ok: true } | { ok: false; problem: ProviderProblem; detail?: string };

/**
 * Asks the hosting server to suspend or resume. When no answer comes, the
 * account is read once to see whether it changed after all.
 */
async function askServer(account: { server: string; username: string }, suspended: boolean, reason?: string): Promise<Asked> {
  const provider = hostingProvider(account.server);
  const asked = await provider.setSuspended(account.username, suspended, reason);
  if (asked.ok) return { ok: true };
  if (asked.problem === 'unreachable') {
    const there = await provider.getAccount(account.username);
    if (there.ok && there.value.suspended === suspended) return { ok: true };
  }
  return asked;
}

/** Asks a part's platform to stop or start it. The transport reads back once when no answer comes. */
async function askPlatform(part: { platform: AppPlatform; account: string; externalId: string }, stopped: boolean): Promise<Asked> {
  const asked = await appPlatform(part.platform, part.account).setStopped(part.externalId, stopped);
  return asked.ok ? { ok: true } : asked;
}

/** Whether a part is our own, and so never touched. */
function isOurs(part: { platform: AppPlatform; externalId: string }): boolean {
  return part.platform === 'vercel' && part.externalId === ownVercelProjectId();
}

// ── Stop ────────────────────────────────────────────────────────────────────

/**
 * Stops a service for an unpaid invoice. Refused unless an owner asks, an
 * invoice that counts for it is overdue today, and the client was given the
 * notices the owner's settings ask for, the first long enough ago.
 */
export async function stopService(input: { staff: StaffActor; serviceId: string }): Promise<StopResult> {
  if (!isOwner(input.staff)) return { ok: false, message: OWNERS_ONLY };
  const facts = await stopFacts(input.serviceId);
  if (!facts) return { ok: false, message: GONE };
  if (facts.behind === 'account') return stopAccount(input.staff, facts);
  if (facts.behind === 'app') return stopApp(input.staff, facts);
  return { ok: false, message: NOTHING_BEHIND };
}

async function stopAccount(staff: StaffActor, facts: StopFacts): Promise<StopResult> {
  const { standing, service } = facts;
  const account = facts.account!;
  if (guarded(account.domain)) return { ok: false, message: PROTECTED_DOMAIN };
  if (!standing.allowed) return { ok: false, message: standing.reason };

  // Claimed first, in one statement, so two presses suspend and record it once.
  const suspendedAt = new Date();
  const reason = `Unpaid invoice ${standing.invoice.number}`;
  const claimed = await db.hostingAccount.updateMany({
    where: { id: account.id, status: 'active', suspendedAt: null },
    data: { status: 'suspended', suspendedAt, suspendedReason: reason },
  });
  if (claimed.count !== 1) return { ok: false, message: 'It was suspended a moment ago. Reload to see it.' };

  const asked = await askServer(account, true, reason);
  if (!asked.ok) {
    await db.hostingAccount.updateMany({
      where: { id: account.id, status: 'suspended', suspendedAt },
      data: { status: 'active', suspendedAt: null, suspendedReason: null },
    });
    const sentence = problemSentence(asked);
    await failed(staff, service, 'stop', sentence);
    return { ok: false, message: sentence };
  }

  await stoppedLine(staff, facts, standing);
  await tellMainContact(facts, 'stopped', standing.invoice.number);
  return { ok: true, message: 'Suspended. The website and its mail are stopped, and the main contact has been told.' };
}

async function stopApp(staff: StaffActor, facts: StopFacts): Promise<StopResult> {
  const { standing, service, parts } = facts;
  if (parts.some(isOurs)) return { ok: false, message: OWN_PROJECT };
  if (!standing.allowed) return { ok: false, message: standing.reason };

  // Claimed first, every part in one statement, so two presses stop and record it once.
  const stoppedAt = new Date();
  const reason = `Unpaid invoice ${standing.invoice.number}`;
  const ids = parts.map((part) => part.id);
  const claimed = await claimAll(ids, {
    where: { status: 'active', stoppedAt: null },
    data: { status: 'stopped', stoppedAt, stoppedReason: reason },
  });
  if (!claimed) return { ok: false, message: 'It was stopped a moment ago. Reload to see it.' };

  // Each platform once. On the first no, what was stopped is started again.
  const done: StopFacts['parts'] = [];
  for (const part of parts) {
    const asked = await askPlatform(part, true);
    if (!asked.ok) {
      const sentence = platformSentence(part.platform, asked);
      const stuck: string[] = [];
      for (const back of done) {
        if (!(await askPlatform(back, false)).ok) stuck.push(back.id);
      }
      await putBack(ids.filter((id) => !stuck.includes(id)), stoppedAt);
      await failed(staff, service, 'stop', stuck.length ? `${sentence} One part stopped and could not be started again; it is shown as stopped.` : sentence);
      return { ok: false, message: sentence };
    }
    done.push(part);
  }

  await stoppedLine(staff, facts, standing);
  await tellMainContact(facts, 'stopped', standing.invoice.number);
  return { ok: true, message: 'Stopped. The website now shows that it is unavailable, and the main contact has been told.' };
}

/** Thrown inside a claim to undo it when a part had changed. */
class Changed extends Error {}

/**
 * Claims every part in one transaction, or none: each must still be as it
 * was read. A second press waits on the first's rows, then finds them changed
 * and claims nothing, so two presses act once.
 */
async function claimAll(
  ids: string[],
  change: { where: Prisma.HostedAppWhereInput; data: Prisma.HostedAppUpdateManyMutationInput },
): Promise<boolean> {
  return db
    .$transaction(async (tx) => {
      const claimed = await tx.hostedApp.updateMany({ where: { ...change.where, id: { in: ids } }, data: change.data });
      if (claimed.count !== ids.length) throw new Changed();
      return true;
    })
    .catch((error: unknown) => {
      if (error instanceof Changed) return false;
      throw error;
    });
}

/** Puts parts claimed at `stoppedAt` back as they were. */
async function putBack(ids: string[], stoppedAt: Date) {
  if (ids.length === 0) return;
  await db.hostedApp.updateMany({
    where: { id: { in: ids }, status: 'stopped', stoppedAt },
    data: { status: 'active', stoppedAt: null, stoppedReason: null },
  });
}

async function stoppedLine(staff: StaffActor, facts: StopFacts, standing: Extract<PauseStanding, { allowed: true }>) {
  await recordAudit({
    actorType: 'staff',
    actorId: staff.id,
    action: 'service.stopped',
    entityType: 'ManagedService',
    entityId: facts.service.id,
    summary: `${facts.service.label}, for ${standing.invoice.number}, overdue since ${formatShortDate(standing.invoice.dueAt)}, notice given ${formatShortDate(standing.notice.givenAt)}`,
    metadata: { invoice: standing.invoice.number, behind: facts.behind },
  });
}

async function failed(staff: StaffActor, service: StopFacts['service'], what: 'stop' | 'resume', sentence: string) {
  await recordAudit({
    actorType: 'staff',
    actorId: staff.id,
    action: what === 'stop' ? 'service.stop_failed' : 'service.resume_failed',
    entityType: 'ManagedService',
    entityId: service.id,
    summary: `${service.label}. ${sentence}`.slice(0, 600),
  });
}

// ── Resume ──────────────────────────────────────────────────────────────────

/**
 * Brings a stopped service back. An owner can do this at any time: a payment
 * is the usual reason, but a stop made by mistake must be undoable without
 * one. Claimed first, and put back if any platform says no.
 */
export async function resumeService(input: { staff: StaffActor; serviceId: string }): Promise<StopResult> {
  if (!isOwner(input.staff)) return { ok: false, message: OWNERS_ONLY };
  const facts = await stopFacts(input.serviceId);
  if (!facts) return { ok: false, message: GONE };
  if (facts.behind === 'account') return resumeAccount(input.staff, facts);
  if (facts.behind === 'app') return resumeApp(input.staff, facts);
  return { ok: false, message: NOTHING_BEHIND };
}

async function resumeAccount(staff: StaffActor, facts: StopFacts): Promise<StopResult> {
  const { service } = facts;
  const account = facts.account!;
  if (guarded(account.domain)) return { ok: false, message: PROTECTED_DOMAIN };
  if (account.status !== 'suspended') return { ok: false, message: 'The account is not suspended.' };

  const claimed = await db.hostingAccount.updateMany({
    where: { id: account.id, status: 'suspended' },
    data: { status: 'active', suspendedAt: null, suspendedReason: null },
  });
  if (claimed.count !== 1) return { ok: false, message: 'It was resumed a moment ago. Reload to see it.' };

  const asked = await askServer(account, false);
  if (!asked.ok) {
    await db.hostingAccount.updateMany({
      where: { id: account.id, status: 'active', suspendedAt: null },
      data: { status: 'suspended', suspendedAt: account.suspendedAt, suspendedReason: account.suspendedReason },
    });
    const sentence = problemSentence(asked);
    await failed(staff, service, 'resume', sentence);
    return { ok: false, message: sentence };
  }

  await resumedLine(staff, facts);
  await tellMainContact(facts, 'resumed', null);
  return { ok: true, message: 'Resumed. The website and its mail are working again, and the main contact has been told.' };
}

async function resumeApp(staff: StaffActor, facts: StopFacts): Promise<StopResult> {
  const { service, parts } = facts;
  if (parts.some(isOurs)) return { ok: false, message: OWN_PROJECT };
  const stopped = parts.filter((part) => part.status === 'stopped');
  if (stopped.length === 0) return { ok: false, message: 'The website is not stopped.' };

  const claimed = await claimAll(
    stopped.map((part) => part.id),
    { where: { status: 'stopped' }, data: { status: 'active', stoppedAt: null, stoppedReason: null } },
  );
  if (!claimed) return { ok: false, message: 'It was resumed a moment ago. Reload to see it.' };

  const done: StopFacts['parts'] = [];
  for (const part of stopped) {
    const asked = await askPlatform(part, false);
    if (!asked.ok) {
      const sentence = platformSentence(part.platform, asked);
      const stuck: string[] = [];
      for (const back of done) {
        if (!(await askPlatform(back, true)).ok) stuck.push(back.id);
      }
      await restore(stopped.filter((each) => !stuck.includes(each.id)));
      await failed(staff, service, 'resume', sentence);
      return { ok: false, message: sentence };
    }
    done.push(part);
  }

  await resumedLine(staff, facts);
  await tellMainContact(facts, 'resumed', null);
  return { ok: true, message: 'Resumed. The website is serving again, and the main contact has been told.' };
}

/** Puts parts that were resumed by this press back as stopped, as they were. */
async function restore(parts: StopFacts['parts']) {
  for (const part of parts) {
    await db.hostedApp.updateMany({
      where: { id: part.id, status: 'active', stoppedAt: null },
      data: { status: 'stopped', stoppedAt: part.stoppedAt, stoppedReason: part.stoppedReason },
    });
  }
}

async function resumedLine(staff: StaffActor, facts: StopFacts) {
  const { paidSince } = facts;
  await recordAudit({
    actorType: 'staff',
    actorId: staff.id,
    action: 'service.resumed',
    entityType: 'ManagedService',
    entityId: facts.service.id,
    summary: `${facts.service.label}${
      paidSince ? `, after a payment on ${paidSince.invoiceNumber}` : ', with no payment recorded since it was stopped'
    }`,
    metadata: { behind: facts.behind },
  });
}

// ── Telling the client ──────────────────────────────────────────────────────

/**
 * The main contact hears once when their service is stopped and once when
 * it is back. A send that fails is logged by the mailer and does not undo
 * what was done. An account keeps the email it has always had; a website or
 * app gets its own, which names neither a platform nor anything of its.
 */
async function tellMainContact(facts: StopFacts, change: 'stopped' | 'resumed', invoiceNumber: string | null): Promise<void> {
  try {
    const main = await db.clientContact.findFirst({
      where: { clientId: facts.service.clientId, isPrimary: true, deletedAt: null, email: { not: null } },
      select: { name: true, email: true },
    });
    if (!main?.email) return;
    const named = invoiceNumber ? facts.invoices.find((invoice) => invoice.number === invoiceNumber) : null;
    const invoice = named
      ? {
          number: named.number,
          outstanding: named.totalMinor > named.paidMinor ? formatMoney(named.totalMinor - named.paidMinor, named.currency) : null,
        }
      : null;
    const path = invoice ? `/portal/invoices/${encodeURIComponent(invoice.number)}` : `/portal/services/${facts.service.id}`;
    const url = `${consoleEnv.portalOrigin}${portalHref(path)}`;

    if (facts.behind === 'account') {
      const domain = facts.account!.domain;
      await sendConsoleEmail({
        to: main.email,
        subject: change === 'stopped' ? `The hosting for ${domain} is suspended` : `The hosting for ${domain} is working again`,
        html: hostingSuspensionEmail({ name: main.name, domain, change: change === 'stopped' ? 'suspended' : 'resumed', invoice, url }),
        template: change === 'stopped' ? 'hosting_account_suspended' : 'hosting_account_resumed',
        entityType: 'ManagedService',
        entityId: facts.service.id,
      });
      return;
    }
    const site = facts.service.label;
    await sendConsoleEmail({
      to: main.email,
      subject: change === 'stopped' ? `Your website ${site} is stopped` : `Your website ${site} is working again`,
      html: websiteStoppedEmail({ name: main.name, site, change, invoice, url }),
      template: change === 'stopped' ? 'website_stopped' : 'website_resumed',
      entityType: 'ManagedService',
      entityId: facts.service.id,
    });
  } catch (error) {
    console.error('[service-stop] the main contact could not be told', change, error);
  }
}

// ── What an invoice could stop, and what it has stopped ─────────────────────

/** Services an invoice counts for (decision 5), by where clause. */
function countedBy(invoice: { clientId: string; projectId: string | null; feeIds: string[] }): Prisma.ManagedServiceWhereInput {
  const either: Prisma.ManagedServiceWhereInput[] = [];
  if (invoice.feeIds.length) either.push({ lineItemId: { in: invoice.feeIds } });
  if (invoice.projectId) either.push({ projectId: invoice.projectId, kind: { in: ['website', 'app'] } });
  return either.length
    ? { clientId: invoice.clientId, isActive: true, client: { deletedAt: null }, OR: either }
    : { id: { in: [] } };
}

/**
 * What would be stopped for an invoice, each as a phrase for the client: the
 * active accounts its fees bill, never on a protected domain, and the
 * websites and apps it counts for while they are running. Empty when nothing
 * would be, and then no reminder is ever sent about it.
 */
export async function stopsFor(invoice: {
  clientId: string;
  projectId: string | null;
  lines: { lineItemId: string | null }[];
}): Promise<string[]> {
  const feeIds = [...new Set(invoice.lines.flatMap((line) => (line.lineItemId ? [line.lineItemId] : [])))];
  const where = countedBy({ clientId: invoice.clientId, projectId: invoice.projectId, feeIds });
  const services = await db.managedService.findMany({
    where: {
      AND: [
        where,
        {
          OR: [
            { lineItemId: { in: feeIds }, hostingAccount: { status: 'active' } },
            { kind: { in: ['website', 'app'] }, hostedApps: { some: { ...STOPPABLE, status: 'active' } }, NOT: { hostedApps: { some: { status: 'stopped' } } } },
          ],
        },
      ],
    },
    orderBy: { createdAt: 'asc' },
    select: { label: true, kind: true, hostingAccount: { select: { domain: true } } },
  });
  const guardedList = protectedDomains();
  const domains = services.flatMap((service) => (service.hostingAccount ? [service.hostingAccount.domain] : []));
  const stops = [...new Set(domains)]
    .filter((domain) => !isProtectedDomain(domain, guardedList))
    .map((domain) => `the website and email for ${domain}`);
  for (const service of services) {
    if (!service.hostingAccount && (service.kind === 'website' || service.kind === 'app')) {
      stops.push(`the ${service.kind === 'app' ? 'app' : 'website'} for ${service.label}`);
    }
  }
  return [...new Set(stops)];
}

/**
 * The services an invoice counts for that are stopped now, each with its
 * facts: for the callout on the invoice and on its receipts.
 */
export async function stoppedFor(invoiceNumber: string): Promise<StopFacts[]> {
  const invoice = await db.invoice.findFirst({
    where: { number: invoiceNumber },
    select: { clientId: true, projectId: true, lines: { select: { lineItemId: true } } },
  });
  if (!invoice) return [];
  const feeIds = invoice.lines.flatMap((line) => (line.lineItemId ? [line.lineItemId] : []));
  const services = await db.managedService.findMany({
    where: {
      AND: [
        countedBy({ clientId: invoice.clientId, projectId: invoice.projectId, feeIds }),
        {
          OR: [
            { lineItemId: { in: feeIds }, hostingAccount: { status: 'suspended' } },
            { kind: { in: ['website', 'app'] }, hostedApps: { some: { status: 'stopped' } } },
          ],
        },
      ],
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  const facts = await Promise.all(services.map((service) => stopFacts(service.id)));
  return facts.filter((each): each is StopFacts => each !== null && each.stopped);
}
