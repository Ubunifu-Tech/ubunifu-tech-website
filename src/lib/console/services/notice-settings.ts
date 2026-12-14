import 'server-only';
import { db } from '@/lib/db';
import { suspendNotice, type SuspendNotice } from '@/lib/console/hosting-rules';

/**
 * The notice a client is given before anything of theirs is stopped for an
 * unpaid invoice, as the owner set it on Settings, Hosting: how many days
 * after the first overdue notice, and how many notices. One setting for
 * everything services/service-stop.ts stops: a cPanel account, and a
 * website or app's parts. Seven days and one notice until an owner changes
 * it.
 */
export async function suspensionNotice(): Promise<SuspendNotice> {
  const settings = await db.orgSettings.findUnique({
    where: { id: 'default' },
    select: { suspendNoticeDays: true, suspendNoticesNeeded: true },
  });
  return suspendNotice({ days: settings?.suspendNoticeDays, notices: settings?.suspendNoticesNeeded });
}

/** Whether the daily run emails the overdue notices itself. Off until an owner turns it on. */
export async function remindersOn(): Promise<boolean> {
  const settings = await db.orgSettings.findUnique({ where: { id: 'default' }, select: { overdueRemindersOn: true } });
  return settings?.overdueRemindersOn ?? false;
}
