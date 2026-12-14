import 'server-only';
import { db } from '@/lib/db';
import { recordAudit, type StaffActor } from '@/lib/console/auth';
import { hostingProvider, problemSentence } from '@/lib/console/integrations';
import type { Plan } from '@/lib/console/integrations/types';
import { describePrivileges, formatMegabytes, type CapabilityReport } from '@/lib/console/service-rules';
import { SUSPEND_BOUNDS, suspendNoticeWords } from '@/lib/console/hosting-rules';
import { remindersOn, suspensionNotice } from './notice-settings';

/**
 * The connection to the hosting server, as an owner sees it on Settings,
 * Hosting: what the token may do, the plans on the server, how much of our
 * own plan with the host is used, and the two limits of that plan, which the
 * server does not tell a reseller and an owner types in. Also the notice a
 * client is given before their account may be suspended, or their site on
 * Vercel paused, for an unpaid invoice.
 *
 * Owners only. Nothing here changes anything on the server.
 */

const OWNERS_ONLY = 'Only an owner can do this.';

export type ConnectionTest =
  | {
      ok: true;
      checkedAt: Date;
      report: CapabilityReport;
      /** One line about how full the server is, or why it could not be read. */
      capacity: string;
    }
  | { ok: false; checkedAt: Date; message: string };

export type HostingLimits = { accountLimit: number | null; diskLimitMb: number | null };

export async function hostingLimits(): Promise<HostingLimits> {
  const settings = await db.orgSettings.findUnique({
    where: { id: 'default' },
    select: { hostingAccountLimit: true, hostingDiskLimitMb: true },
  });
  return { accountLimit: settings?.hostingAccountLimit ?? null, diskLimitMb: settings?.hostingDiskLimitMb ?? null };
}

/**
 * Asks the server what the token may do, then, if it may list accounts, how
 * many there are and how much disk they use. Two calls at most.
 */
export async function testHostingConnection(staff: StaffActor): Promise<ConnectionTest> {
  const checkedAt = new Date();
  if (staff.role !== 'owner') return { ok: false, checkedAt, message: OWNERS_ONLY };
  const provider = hostingProvider();

  const capabilities = await provider.capabilities();
  if (!capabilities.ok) return { ok: false, checkedAt, message: problemSentence(capabilities) };
  const report = describePrivileges(capabilities.value.privileges);

  let capacity: string;
  if (!report.granted.includes('list-accts') && !report.granted.includes('all')) {
    capacity = 'How full the server is cannot be read without list-accts.';
  } else {
    const [accounts, limits, linked] = await Promise.all([
      provider.listAccounts(),
      hostingLimits(),
      db.hostingAccount.count({ where: { status: { not: 'removed' } } }),
    ]);
    if (!accounts.ok) {
      capacity = `The accounts could not be read. ${problemSentence(accounts)}`;
    } else {
      const count = accounts.value.length;
      const used = accounts.value.reduce((sum, account) => sum + (account.diskUsedMb ?? 0), 0);
      const accountsPart = limits.accountLimit
        ? `${count} of ${limits.accountLimit} accounts`
        : `${count} ${count === 1 ? 'account' : 'accounts'}`;
      const diskPart = limits.diskLimitMb
        ? `${formatMegabytes(used)} of ${formatMegabytes(limits.diskLimitMb)}`
        : `${formatMegabytes(used)} used`;
      const linkedPart =
        linked === 0
          ? 'None of them is linked to a service here yet.'
          : linked >= count
            ? count === 1
              ? 'It is linked to a service here.'
              : 'Each is linked to a service here.'
            : `${linked} of them ${linked === 1 ? 'is' : 'are'} linked to a service here.`;
      capacity =
        count === 0
          ? `No accounts on the server yet${limits.accountLimit ? `; our plan allows ${limits.accountLimit}` : ''}.`
          : `${accountsPart}, ${diskPart}. ${linkedPart}`;
    }
  }
  return { ok: true, checkedAt, report, capacity };
}

/** The plans the server offers, for the settings page. One call. */
export async function serverPlans(): Promise<{ ok: true; plans: Plan[] } | { ok: false; message: string }> {
  const plans = await hostingProvider().listPlans();
  return plans.ok ? { ok: true, plans: plans.value } : { ok: false, message: problemSentence(plans) };
}

export { remindersOn, suspensionNotice };

/**
 * Saves how long a client has after the first overdue notice, and how many
 * notices they must be given, before their hosting account may be suspended
 * or their site on Vercel paused. Owners only. It applies from the next time
 * Suspend or Pause is pressed; nothing already stopped changes.
 */
export async function saveSuspensionNotice(input: {
  staff: StaffActor;
  days: string;
  notices: string;
  /** Whether the daily run emails the notices itself. Left as it is when not given. */
  reminders?: boolean;
}): Promise<{ ok: boolean; message: string }> {
  if (input.staff.role !== 'owner') return { ok: false, message: OWNERS_ONLY };
  const whole = (text: string, bounds: { min: number; max: number }) => {
    const cleaned = text.trim();
    if (!/^\d{1,3}$/.test(cleaned)) return undefined;
    const value = Number(cleaned);
    return value >= bounds.min && value <= bounds.max ? value : undefined;
  };
  const days = whole(input.days, SUSPEND_BOUNDS.days);
  if (days === undefined) {
    return { ok: false, message: `The notice period should be a whole number of days, from ${SUSPEND_BOUNDS.days.min} to ${SUSPEND_BOUNDS.days.max}.` };
  }
  const notices = whole(input.notices, SUSPEND_BOUNDS.notices);
  if (notices === undefined) {
    return { ok: false, message: `The number of notices should be from ${SUSPEND_BOUNDS.notices.min} to ${SUSPEND_BOUNDS.notices.max}.` };
  }
  if (notices > days) {
    return { ok: false, message: `${notices} notices on different days need a notice period of at least ${notices} days.` };
  }

  const [before, wasOn] = await Promise.all([suspensionNotice(), remindersOn()]);
  const on = input.reminders ?? wasOn;
  if (before.days === days && before.notices === notices && on === wasOn) return { ok: true, message: 'Nothing changed.' };
  await db.orgSettings.upsert({
    where: { id: 'default' },
    update: { suspendNoticeDays: days, suspendNoticesNeeded: notices, overdueRemindersOn: on },
    create: { id: 'default', suspendNoticeDays: days, suspendNoticesNeeded: notices, overdueRemindersOn: on },
  });
  const sending = (value: boolean) => (value ? 'emailed automatically' : 'recorded by hand');
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'settings.hosting_saved',
    entityType: 'HostingSettings',
    entityId: 'default',
    summary:
      `Before suspending an account or pausing a site, ${suspendNoticeWords({ days, notices })} (was ${suspendNoticeWords(before)})` +
      (on === wasOn ? '' : `; notices now ${sending(on)} (were ${sending(wasOn)})`),
  });
  return { ok: true, message: 'Saved.' };
}

/**
 * Reads a whole number typed into a form, or null when it was left empty.
 * Undefined when what was typed is not a usable number.
 */
function wholeNumber(text: string, scale = 1): number | null | undefined {
  const cleaned = text.replace(/[\s,]/g, '');
  if (cleaned === '') return null;
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return undefined;
  const value = Math.round(Number(cleaned) * scale);
  return value > 0 && value < 2_000_000_000 ? value : undefined;
}

/** Saves what our plan with the host allows: a number of accounts and disk space in GB. */
export async function saveHostingLimits(input: {
  staff: StaffActor;
  accounts: string;
  diskGb: string;
}): Promise<{ ok: boolean; message: string }> {
  if (input.staff.role !== 'owner') return { ok: false, message: OWNERS_ONLY };
  const accountLimit = /\./.test(input.accounts) ? undefined : wholeNumber(input.accounts);
  if (accountLimit === undefined) {
    return { ok: false, message: 'The number of accounts should be a whole number, or empty.' };
  }
  const diskLimitMb = wholeNumber(input.diskGb, 1024);
  if (diskLimitMb === undefined) return { ok: false, message: 'Disk space should be a number of GB, such as 80, or empty.' };

  const before = await hostingLimits();
  if (before.accountLimit === accountLimit && before.diskLimitMb === diskLimitMb) {
    return { ok: true, message: 'Nothing changed.' };
  }
  await db.orgSettings.upsert({
    where: { id: 'default' },
    update: { hostingAccountLimit: accountLimit, hostingDiskLimitMb: diskLimitMb },
    create: { id: 'default', hostingAccountLimit: accountLimit, hostingDiskLimitMb: diskLimitMb },
  });
  const said = (accounts: number | null, disk: number | null) =>
    `${accounts ?? 'no'} accounts, ${disk ? formatMegabytes(disk) : 'no disk limit'}`;
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'settings.hosting_saved',
    entityType: 'HostingSettings',
    entityId: 'default',
    summary: `Our plan with the host: ${said(accountLimit, diskLimitMb)} (was ${said(before.accountLimit, before.diskLimitMb)})`,
  });
  return { ok: true, message: 'Saved.' };
}
