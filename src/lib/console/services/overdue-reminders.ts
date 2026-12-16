import 'server-only';
import { db } from '@/lib/db';
import { can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { alertTeam } from '@/lib/console/alerts';
import { consoleEnv } from '@/lib/console/env';
import {
  NOTICE_CHANNELS,
  noticeChannelLabel,
  noticeDayProblem,
  pauseStanding,
  reminderStanding,
  type HostingInvoice,
  type NoticeChannel,
  type ReminderStanding,
} from '@/lib/console/hosting-rules';
import { liveInvoice } from '@/lib/console/live';
import { sendConsoleEmail } from '@/lib/console/mailer';
import { businessDay, formatMoney, formatShortDate, numbers, parseDateInput } from '@/lib/console/money';
import { overdueReminderEmail } from '@/lib/emails';
import { portalHref } from '@/lib/portal-path';
import { tellOnce, type Alert } from './renewal-alerts';
import { stopsFor } from './service-stop';
import { remindersOn, suspensionNotice } from './notice-settings';

/**
 * The overdue notices, emailed by the daily run (GET /api/cron/services)
 * when an owner has turned that on in Settings, Hosting. With it off this
 * does nothing at all.
 *
 * Only for an invoice that something can be stopped for, as service-stop.ts
 * says: one that bills the fee of a client's active hosting or email
 * account, or one a running website or app counts (its own fee, or any
 * invoice on its project). The client's main contact is
 * emailed as many times as the owner set, spread across the notice period
 * (reminderOffsets), and each email is recorded as an overdue notice exactly
 * as if a person had recorded it, so the rule for stopping reads them the
 * same way. A notice a person recorded (a call, WhatsApp) counts too: the
 * email due that day is not sent on top of it.
 *
 * Not sent: while reminders are held on the invoice, when a payment was
 * recorded on it in the last two days, when the main contact has no email
 * (the team is told instead), and never twice on one day. The notice is
 * written first, under a lock, so two runs at once send one email, and taken
 * back if the email does not send.
 *
 * Nothing is ever stopped from here. When the notices are given and the
 * period is over, the team is told once that the service can be stopped, and
 * an owner decides.
 *
 * The assistants cannot import this; a check fails if they try.
 */

/** A payment recorded this recently holds the reminder: it may not be the whole amount yet, or the rest is on its way. */
export const RECENT_PAYMENT_DAYS = 2;
/** The most reminders one run sends. What is left goes the next day. */
export const MAX_REMINDERS = 100;

const DAY_MS = 86_400_000;

export type ReminderReport = {
  /** Whether an owner has turned automatic reminders on. */
  on: boolean;
  said: string;
  sent: number;
  held: number;
  /** Held back because a payment was recorded in the last two days. */
  justPaid: number;
  /** The main contact has no email address. */
  nobody: number;
  failed: number;
  /** The notice period is over and the invoice is still unpaid. */
  stoppable: number;
};

const off: ReminderReport = {
  on: false,
  said: 'Overdue reminders are off, so none was sent.',
  sent: 0,
  held: 0,
  justPaid: 0,
  nobody: 0,
  failed: 0,
  stoppable: 0,
};

/** What would be stopped for an invoice: service-stop.ts answers, for every reader alike. */
export { stopsFor };

/**
 * For an invoice's page: whether reminders are on, whether this invoice gets
 * them, whether they are held, and when the next one goes.
 */
export async function reminderFacts(invoiceId: string, now = new Date()): Promise<
  { on: false } | { on: true; applies: boolean; held: boolean; standing: ReminderStanding; of: number }
> {
  if (!(await remindersOn())) return { on: false };
  const [notice, invoice] = await Promise.all([
    suspensionNotice(),
    db.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        number: true,
        status: true,
        dueAt: true,
        totalMinor: true,
        paidMinor: true,
        clientId: true,
        remindersHeld: true,
        overdueNotices: { select: { givenAt: true } },
        lines: { select: { lineItemId: true } },
        projectId: true,
      },
    }),
  ]);
  if (!invoice) return { on: true, applies: false, held: false, standing: { due: false, why: 'not_overdue', next: null }, of: notice.notices };
  const read = numbers({ ...invoice, notices: invoice.overdueNotices });
  return {
    on: true,
    applies: (await stopsFor(invoice)).length > 0,
    held: invoice.remindersHeld,
    standing: reminderStanding({ invoice: read, notice, now }),
    of: notice.notices,
  };
}

/**
 * Holds the automatic reminders on one invoice, or lets them go again: for a
 * client who has agreed a day to pay. Anyone who may work with invoices. A
 * notice can still be recorded by hand while held, and what is already on
 * record still counts.
 */
export async function setRemindersHeld(input: {
  staff: StaffActor;
  invoiceId: string;
  held: boolean;
}): Promise<{ ok: boolean; message: string }> {
  if (!can(input.staff, 'invoices')) return { ok: false, message: NO_PERMISSION };
  const invoice = await db.invoice.findFirst({
    where: { id: input.invoiceId, ...liveInvoice },
    select: { id: true, number: true, remindersHeld: true },
  });
  if (!invoice) return { ok: false, message: 'That invoice no longer exists.' };
  if (invoice.remindersHeld === input.held) return { ok: true, message: input.held ? 'Reminders are already held.' : 'Reminders are already going.' };
  await db.invoice.update({ where: { id: invoice.id }, data: { remindersHeld: input.held } });
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: input.held ? 'invoice.reminders_held' : 'invoice.reminders_resumed',
    entityType: 'Invoice',
    entityId: invoice.id,
    summary: invoice.number,
  });
  return { ok: true, message: input.held ? 'Held. No reminder is emailed about this invoice until you let them go again.' : 'Reminders will be emailed again.' };
}

/**
 * One run. `clientIds` narrows it to those clients; only the check passes it,
 * so its run cannot email or record anything for the rest of a database it
 * shares. `tellTeam` is alertTeam unless a check passes its own.
 */
export async function runOverdueReminders(
  options: { now?: Date; clientIds?: string[]; tellTeam?: typeof alertTeam } = {},
): Promise<ReminderReport> {
  if (!(await remindersOn())) return off;
  const now = options.now ?? new Date();
  const tellTeam = options.tellTeam ?? alertTeam;
  const notice = await suspensionNotice();

  const invoices = numbers(
    await db.invoice.findMany({
      where: {
        ...liveInvoice,
        status: { in: ['sent', 'part_paid', 'overdue'] },
        dueAt: { lt: now },
        ...(options.clientIds ? { clientId: { in: options.clientIds } } : {}),
      },
      orderBy: { dueAt: 'asc' },
      select: {
        id: true,
        number: true,
        status: true,
        dueAt: true,
        totalMinor: true,
        paidMinor: true,
        currency: true,
        clientId: true,
        remindersHeld: true,
        client: { select: { name: true } },
        overdueNotices: { select: { givenAt: true } },
        lines: { select: { lineItemId: true } },
        projectId: true,
        payments: {
          where: { reversedAt: null, createdAt: { gt: new Date(now.getTime() - RECENT_PAYMENT_DAYS * DAY_MS) } },
          select: { id: true },
          take: 1,
        },
      },
    }),
  );

  const report: ReminderReport = { ...off, on: true, said: '' };
  const alerts: Alert[] = [];
  const invoiceUrl = (number: string) => `${consoleEnv.adminOrigin}/invoices/${encodeURIComponent(number)}`;

  for (const invoice of invoices) {
    const stops = await stopsFor(invoice);
    // Nothing would be stopped for this invoice, so no notice about stopping is sent.
    if (stops.length === 0) continue;

    const read: HostingInvoice = {
      number: invoice.number,
      status: invoice.status,
      dueAt: invoice.dueAt,
      totalMinor: invoice.totalMinor,
      paidMinor: invoice.paidMinor,
      notices: invoice.overdueNotices,
    };
    const standing = reminderStanding({ invoice: read, notice, now });
    if (!standing.due && standing.why === 'not_overdue') continue;

    // Told as often as asked, the period over, still unpaid: a person decides.
    const stoppable = pauseStanding({
      linked: true,
      pausedAt: null,
      invoices: [read],
      now,
      noticeDays: notice.days,
      noticesNeeded: notice.notices,
    });
    if (stoppable.allowed) {
      report.stoppable += 1;
      alerts.push({
        key: `stoppable:${invoice.id}`,
        section: 'stoppable',
        text: `${invoice.number} (${invoice.client.name}) is still unpaid.`,
        url: invoiceUrl(invoice.number),
        entityType: 'Invoice',
        entityId: invoice.id,
      });
    }
    if (!standing.due) continue;

    if (invoice.remindersHeld) {
      report.held += 1;
      continue;
    }
    if (invoice.payments.length > 0) {
      report.justPaid += 1;
      continue;
    }
    if (report.sent >= MAX_REMINDERS) continue;

    const main = await db.clientContact.findFirst({
      where: { clientId: invoice.clientId, isPrimary: true, deletedAt: null, email: { not: null } },
      select: { name: true, email: true },
    });
    if (!main?.email) {
      report.nobody += 1;
      alerts.push({
        key: `unreminded:${invoice.id}`,
        section: 'unreminded',
        text: `${invoice.number} (${invoice.client.name}) has no main contact with an email. Tell them another way and record it on the invoice.`,
        url: invoiceUrl(invoice.number),
        entityType: 'Invoice',
        entityId: invoice.id,
      });
      continue;
    }

    // The notice is written first, under a lock and read again, so two runs at once send one email.
    const today = businessDay(now);
    const claimed = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ubunifu:overdue-reminder:${invoice.id}`}))`;
      const fresh = await tx.overdueNotice.findMany({ where: { invoiceId: invoice.id }, select: { givenAt: true } });
      const again = reminderStanding({ invoice: { ...read, notices: fresh }, notice, now });
      if (!again.due) return null;
      const row = await tx.overdueNotice.create({
        data: {
          invoiceId: invoice.id,
          givenAt: new Date(`${today}T12:00:00.000Z`),
          channel: 'email',
          automatic: true,
          note: `Reminder ${again.index} of ${again.of}, emailed to ${main.name}`.slice(0, 500),
        },
        select: { id: true },
      });
      return { id: row.id, standing: again };
    });
    if (!claimed) continue;

    const stopDay = businessDay(claimed.standing.stopFrom) > today ? formatShortDate(claimed.standing.stopFrom) : null;
    const sent = await sendConsoleEmail({
      to: main.email,
      subject: claimed.standing.final && claimed.standing.of > 1 ? `Final notice: invoice ${invoice.number} is overdue` : `Invoice ${invoice.number} is overdue`,
      html: overdueReminderEmail({
        name: main.name,
        number: invoice.number,
        outstanding: formatMoney(invoice.totalMinor - invoice.paidMinor, invoice.currency),
        dueOn: formatShortDate(invoice.dueAt!),
        stops,
        stopFrom: stopDay,
        index: claimed.standing.index,
        of: claimed.standing.of,
        url: `${consoleEnv.portalOrigin}${portalHref(`/portal/invoices/${encodeURIComponent(invoice.number)}`)}`,
      }),
      template: 'invoice_overdue_reminder',
      entityType: 'Invoice',
      entityId: invoice.id,
      idempotencyKey: `overdue-reminder:${invoice.id}:${today}`,
    }).catch(() => ({ ok: false as const }));
    if (!sent.ok) {
      // Nobody was told, so no notice stands. The mail log keeps the failure; tomorrow's run tries again.
      await db.overdueNotice.delete({ where: { id: claimed.id } }).catch(() => undefined);
      report.failed += 1;
      continue;
    }
    report.sent += 1;
    await recordAudit({
      actorType: 'system',
      action: 'invoice.overdue_notice_recorded',
      entityType: 'Invoice',
      entityId: invoice.id,
      summary: `${invoice.number}: emailed to ${main.name}, notice ${claimed.standing.index} of ${claimed.standing.of}`,
    });
  }

  const told = await tellOnce(alerts, now, tellTeam, {
    subject: (count) => `Overdue invoices: ${count} ${count === 1 ? 'needs' : 'need'} someone`,
    url: `${consoleEnv.adminOrigin}/invoices?show=owing`,
    template: 'overdue_reminder_alert',
    need: 'invoices',
    words: {
      heading: 'Overdue invoices: what needs someone',
      lead: 'From today’s overdue reminders. Each is told once, and again in 30 days if it is still true.',
      button: 'Open invoices',
    },
  });

  const count = (many: number, one: string, more: string) => `${many} ${many === 1 ? one : more}`;
  const parts = [
    `${count(report.sent, 'overdue reminder', 'overdue reminders')} sent`,
    report.held ? `${report.held} held` : null,
    report.justPaid ? `${report.justPaid} waiting after a payment` : null,
    report.nobody ? `${report.nobody} with nobody to email` : null,
    report.failed ? `${report.failed} did not send and will be tried again` : null,
    report.stoppable ? `${count(report.stoppable, 'invoice', 'invoices')} past the notice period` : null,
    told.told ? `${count(told.told, 'thing', 'things')} told to the team` : null,
  ].filter(Boolean);
  report.said = `${parts.join('; ')}.`;
  return report;
}

/**
 * Writes down that the client was told an invoice is overdue. The console
 * sends nothing here: a person gave the notice and records when and how.
 */
export async function recordOverdueNotice(input: {
  staffId: string;
  invoiceId: string;
  givenAt: string;
  channel: string;
  note: string;
}): Promise<{ ok: boolean; message: string }> {
  const invoice = numbers(
    await db.invoice.findFirst({
      where: { id: input.invoiceId, ...liveInvoice },
      select: { id: true, number: true, status: true, dueAt: true, totalMinor: true, paidMinor: true },
    }),
  );
  if (!invoice) return { ok: false, message: 'That invoice no longer exists.' };
  if (invoice.status === 'draft' || invoice.status === 'void') {
    return { ok: false, message: 'Only an issued invoice can be overdue.' };
  }
  if (invoice.paidMinor >= invoice.totalMinor) {
    return { ok: false, message: 'This invoice is paid, so there is no overdue notice to record.' };
  }

  const givenAt = parseDateInput(input.givenAt.trim());
  if (!givenAt) return { ok: false, message: 'Choose the day the client was told.' };
  const problem = noticeDayProblem(invoice, givenAt, new Date());
  if (problem) return { ok: false, message: problem };

  const channel = NOTICE_CHANNELS.find((known) => known.value === input.channel)?.value as NoticeChannel | undefined;
  if (!channel) return { ok: false, message: 'Choose how the client was told.' };
  const note = input.note.trim().slice(0, 500);

  await db.overdueNotice.create({
    data: { invoiceId: invoice.id, givenAt, channel, note: note || null, recordedById: input.staffId },
  });
  await recordAudit({
    actorType: 'staff',
    actorId: input.staffId,
    action: 'invoice.overdue_notice_recorded',
    entityType: 'Invoice',
    entityId: invoice.id,
    summary: `${invoice.number}: given ${formatShortDate(givenAt)} by ${noticeChannelLabel(channel).toLowerCase()}`,
  });
  return { ok: true, message: 'Notice recorded.' };
}
