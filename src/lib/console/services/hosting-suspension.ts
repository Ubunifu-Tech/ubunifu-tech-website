import 'server-only';
import { db } from '@/lib/db';
import { recordAudit, type StaffActor } from '@/lib/console/auth';
import { consoleEnv } from '@/lib/console/env';
import { suspendStanding, type HostingInvoice, type PauseStanding } from '@/lib/console/hosting-rules';
import { hostingProvider, problemSentence, protectedDomains } from '@/lib/console/integrations';
import type { ProviderProblem } from '@/lib/console/integrations/types';
import { liveInvoice } from '@/lib/console/live';
import { sendConsoleEmail } from '@/lib/console/mailer';
import { formatMoney, formatShortDate, numbers } from '@/lib/console/money';
import { isProtectedDomain, PROTECTED_DOMAIN } from '@/lib/console/service-rules';
import { suspensionNotice } from './notice-settings';
import { hostingSuspensionEmail } from '@/lib/emails';
import { portalHref } from '@/lib/portal-path';

/**
 * Suspending a client's cPanel account for an unpaid invoice, and resuming
 * it. Suspending stops the website and every mailbox on the account
 * together; nothing on it is deleted.
 *
 * It is the rule for pausing a project's hosting (hosting-rules.ts), read for
 * an account: an invoice that bills the service's own fee is overdue today,
 * the client was given notice about it after it fell due, as many times and
 * as long ago as the owner set on Settings, Hosting, and an owner presses the
 * button. Every part is checked here each time, whatever a page showed. Never on a protected
 * domain, and never on an account that is not linked to a client here: the
 * account is always found through its service, never by a username from a
 * request.
 *
 * The row is claimed first, in one statement, so two presses act once, and
 * put back if the server says no. Each is recorded in Activity, and the
 * client's main contact is told by email in plain words. A payment never
 * resumes anything by itself: a person does.
 *
 * The console assistant can reach none of this; a check fails if it tries.
 */

export type SuspensionResult = { ok: true; message: string } | { ok: false; message: string };

const OWNERS_ONLY = 'Only an owner can do this.';
const GONE = 'That service no longer exists.';
const NO_FEE = 'No fee bills this service, so there is no invoice to suspend it for.';
const NOT_ACTIVE = 'Only an account that is active can be suspended.';

const isOwner = (staff: StaffActor) => staff.role === 'owner';
const guarded = (domain: string) => isProtectedDomain(domain, protectedDomains());

/** What the rule reads about a service, and what its page and the invoice pages say. */
export async function suspensionFacts(serviceId: string, now = new Date()) {
  const row = await db.managedService.findFirst({
    where: { id: serviceId, isActive: true, client: { deletedAt: null } },
    select: {
      id: true,
      label: true,
      clientId: true,
      lineItemId: true,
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
    },
  });
  if (!row) return null;
  const account = row.hostingAccount;

  const unpaid = row.lineItemId
    ? numbers(
        await db.invoice.findMany({
          where: {
            ...liveInvoice,
            clientId: row.clientId,
            status: { in: ['sent', 'part_paid', 'overdue'] },
            lines: { some: { lineItemId: row.lineItemId } },
          },
          orderBy: { dueAt: 'asc' },
          select: {
            number: true,
            status: true,
            dueAt: true,
            totalMinor: true,
            paidMinor: true,
            currency: true,
            overdueNotices: { select: { givenAt: true } },
          },
        }),
      )
    : [];
  const invoices: (HostingInvoice & { currency: string })[] = unpaid.map(({ overdueNotices, ...invoice }) => ({
    ...invoice,
    notices: overdueNotices,
  }));

  const notice = await suspensionNotice();
  let standing: PauseStanding;
  if (account?.status === 'suspended') {
    standing = suspendStanding({ hasAccount: true, suspendedAt: account.suspendedAt ?? now, invoices, now, notice });
    if (!account.suspendedAt) standing = { allowed: false, reason: 'The account is suspended.' };
  } else if (account && account.status !== 'active') {
    standing = { allowed: false, reason: NOT_ACTIVE };
  } else if (account && !row.lineItemId) {
    standing = { allowed: false, reason: NO_FEE };
  } else {
    standing = suspendStanding({ hasAccount: Boolean(account), suspendedAt: null, invoices, now, notice });
  }

  // A payment on an invoice for this service since the suspension is the
  // usual reason to resume.
  const paidSince =
    account?.status === 'suspended' && account.suspendedAt && row.lineItemId
      ? await db.payment.findFirst({
          where: {
            reversedAt: null,
            createdAt: { gt: account.suspendedAt },
            invoice: { clientId: row.clientId, lines: { some: { lineItemId: row.lineItemId } } },
          },
          orderBy: { createdAt: 'desc' },
          select: { receivedAt: true, invoice: { select: { number: true } } },
        })
      : null;

  return {
    service: { id: row.id, label: row.label, clientId: row.clientId },
    account,
    standing,
    notice,
    invoices,
    paidSince: paidSince ? { receivedAt: paidSince.receivedAt, invoiceNumber: paidSince.invoice.number } : null,
  };
}

/**
 * Asks the server to suspend or resume. When no answer comes, the account is
 * read once to see whether it changed after all, as pausing on Vercel does.
 */
async function askServer(
  account: { server: string; username: string },
  suspended: boolean,
  reason?: string,
): Promise<{ ok: true } | { ok: false; problem: ProviderProblem; detail?: string }> {
  const provider = hostingProvider(account.server);
  const asked = await provider.setSuspended(account.username, suspended, reason);
  if (asked.ok) return { ok: true };
  if (asked.problem === 'unreachable') {
    const there = await provider.getAccount(account.username);
    if (there.ok && there.value.suspended === suspended) return { ok: true };
  }
  return asked;
}

/**
 * Suspends a client's hosting account. Refused unless an owner asks, an
 * invoice that bills the service is overdue today, and the client was given
 * the notices the owner's settings ask for, the first long enough ago.
 */
export async function suspendHostingAccount(input: { staff: StaffActor; serviceId: string }): Promise<SuspensionResult> {
  if (!isOwner(input.staff)) return { ok: false, message: OWNERS_ONLY };
  const facts = await suspensionFacts(input.serviceId);
  if (!facts) return { ok: false, message: GONE };
  const { account, standing, service } = facts;
  if (!account) return { ok: false, message: 'This service has no hosting account.' };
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
    await recordAudit({
      actorType: 'staff',
      actorId: input.staff.id,
      action: 'hosting_account.suspend_failed',
      entityType: 'ManagedService',
      entityId: service.id,
      summary: `${account.domain}, account ${account.username}. ${sentence}`.slice(0, 600),
    });
    return { ok: false, message: sentence };
  }

  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'hosting_account.suspended',
    entityType: 'ManagedService',
    entityId: service.id,
    summary: `${account.domain}, account ${account.username}, for ${standing.invoice.number}, overdue since ${formatShortDate(standing.invoice.dueAt)}, notice given ${formatShortDate(standing.notice.givenAt)}`,
    metadata: { invoice: standing.invoice.number },
  });
  const named = facts.invoices.find((invoice) => invoice.number === standing.invoice.number);
  await tellMainContact({
    clientId: service.clientId,
    serviceId: service.id,
    domain: account.domain,
    change: 'suspended',
    invoice: named
      ? {
          number: named.number,
          outstanding: named.totalMinor > named.paidMinor ? formatMoney(named.totalMinor - named.paidMinor, named.currency) : null,
        }
      : null,
  });
  return { ok: true, message: 'Suspended. The website and its mail are stopped, and the main contact has been told.' };
}

/**
 * Resumes a suspended account. An owner can do this at any time: a payment
 * is the usual reason, but a suspension made by mistake must be undoable
 * without one. Claimed first, and put back if the server says no.
 */
export async function resumeHostingAccount(input: { staff: StaffActor; serviceId: string }): Promise<SuspensionResult> {
  if (!isOwner(input.staff)) return { ok: false, message: OWNERS_ONLY };
  const facts = await suspensionFacts(input.serviceId);
  if (!facts) return { ok: false, message: GONE };
  const { account, service, paidSince } = facts;
  if (!account) return { ok: false, message: 'This service has no hosting account.' };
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
    await recordAudit({
      actorType: 'staff',
      actorId: input.staff.id,
      action: 'hosting_account.resume_failed',
      entityType: 'ManagedService',
      entityId: service.id,
      summary: `${account.domain}, account ${account.username}. ${sentence}`.slice(0, 600),
    });
    return { ok: false, message: sentence };
  }

  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'hosting_account.resumed',
    entityType: 'ManagedService',
    entityId: service.id,
    summary: `${account.domain}, account ${account.username}${
      paidSince ? `, after a payment on ${paidSince.invoiceNumber}` : ', with no payment recorded since the suspension'
    }`,
  });
  await tellMainContact({ clientId: service.clientId, serviceId: service.id, domain: account.domain, change: 'resumed', invoice: null });
  return { ok: true, message: 'Resumed. The website and its mail are working again, and the main contact has been told.' };
}

/**
 * The main contact hears when their account is suspended and when it is
 * resumed. A send that fails is logged by the mailer and does not undo what
 * was done on the server.
 */
async function tellMainContact(input: {
  clientId: string;
  serviceId: string;
  domain: string;
  change: 'suspended' | 'resumed';
  invoice: { number: string; outstanding: string | null } | null;
}): Promise<void> {
  try {
    const main = await db.clientContact.findFirst({
      where: { clientId: input.clientId, isPrimary: true, deletedAt: null, email: { not: null } },
      select: { name: true, email: true },
    });
    if (!main?.email) return;
    const path = input.invoice ? `/portal/invoices/${encodeURIComponent(input.invoice.number)}` : `/portal/services/${input.serviceId}`;
    await sendConsoleEmail({
      to: main.email,
      subject:
        input.change === 'suspended'
          ? `The hosting for ${input.domain} is suspended`
          : `The hosting for ${input.domain} is working again`,
      html: hostingSuspensionEmail({
        name: main.name,
        domain: input.domain,
        change: input.change,
        invoice: input.invoice,
        url: `${consoleEnv.portalOrigin}${portalHref(path)}`,
      }),
      template: input.change === 'suspended' ? 'hosting_account_suspended' : 'hosting_account_resumed',
      entityType: 'ManagedService',
      entityId: input.serviceId,
    });
  } catch (error) {
    console.error('[hosting-suspension] the main contact could not be told', input.change, error);
  }
}

/**
 * The service an invoice bills, when its hosting account is suspended: for
 * the callout on the invoice and on its receipts. Null otherwise.
 */
export async function suspendedServiceFor(invoiceNumber: string) {
  const lines = await db.invoiceLine.findMany({
    where: { invoice: { number: invoiceNumber }, lineItemId: { not: null } },
    select: { lineItemId: true },
  });
  const ids = lines.flatMap((line) => (line.lineItemId ? [line.lineItemId] : []));
  if (ids.length === 0) return null;
  const service = await db.managedService.findFirst({
    where: {
      lineItemId: { in: ids },
      isActive: true,
      client: { deletedAt: null },
      hostingAccount: { status: 'suspended' },
    },
    select: { id: true },
  });
  return service ? suspensionFacts(service.id) : null;
}
