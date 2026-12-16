import 'server-only';
import { db } from '@/lib/db';
import { recordAudit, type StaffActor } from '@/lib/console/auth';
import { SUSPEND_BOUNDS, suspendNoticeWords } from '@/lib/console/hosting-rules';
import { remindersOn, suspensionNotice } from './notice-settings';

/**
 * The notice a client is given before their site on Vercel may be stopped
 * for an unpaid invoice, as an owner sets it on Settings, Hosting.
 */

const OWNERS_ONLY = 'Only an owner can do this.';

export { remindersOn, suspensionNotice };

/**
 * Saves how long a client has after the first overdue notice, and how many
 * notices they must be given, before their site on Vercel may be stopped. Owners only. It applies from
 * the next time Stop is pressed; nothing already stopped changes.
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
      `Before stopping a site, ${suspendNoticeWords({ days, notices })} (was ${suspendNoticeWords(before)})` +
      (on === wasOn ? '' : `; notices now ${sending(on)} (were ${sending(wasOn)})`),
  });
  return { ok: true, message: 'Saved.' };
}
