import { businessDay, daysBetween, formatShortDate, isPastDay } from './money';

/**
 * When a client's hosting may be paused, as plain rules with no database and
 * no network, so the page, the action and the check script all read the same
 * answer.
 *
 * Pausing takes a client's site off the internet. It is allowed only for an
 * invoice that is overdue today and that the client was told about at least
 * NOTICE_DAYS ago: a recorded overdue notice, dated after the invoice fell
 * due. A person presses the button, and only an owner can.
 *
 * Suspending a cPanel account for non-payment is the same rule, read through
 * suspendStanding: the same invoices, the same notice, its own words. How
 * long after the first notice, and how many notices, are the owner's to set
 * on Settings, Hosting, for both (NOTICE_DAYS and one notice until they do).
 */

/**
 * How long the client has to pay or answer after being told, before their
 * hosting can be paused. Counted in days on Tanzania's calendar from the day
 * the notice was given: a notice given on the 1st allows a pause on the 8th.
 */
export const NOTICE_DAYS = 7;

/** A Vercel project id as Vercel writes it: prj_ and letters or digits. */
export const VERCEL_PROJECT_ID = /^prj_[A-Za-z0-9]{6,60}$/;

export const NOTICE_CHANNELS = [
  { value: 'email', label: 'Email' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'phone', label: 'Phone call' },
  { value: 'in_person', label: 'In person' },
  { value: 'letter', label: 'Letter' },
] as const;

export type NoticeChannel = (typeof NOTICE_CHANNELS)[number]['value'];

export function noticeChannelLabel(value: string): string {
  return NOTICE_CHANNELS.find((channel) => channel.value === value)?.label ?? value;
}

export type HostingInvoice = {
  number: string;
  status: string;
  dueAt: Date | null;
  totalMinor: number;
  paidMinor: number;
  notices: { givenAt: Date }[];
};

/** Issued, still owed, and past its due date today. */
export function isOverdue(invoice: Omit<HostingInvoice, 'number' | 'notices'>, now: Date): boolean {
  const issued = invoice.status === 'sent' || invoice.status === 'part_paid' || invoice.status === 'overdue';
  return issued && invoice.paidMinor < invoice.totalMinor && isPastDay(invoice.dueAt, now);
}

/**
 * The notice that counts for an invoice: the first one given after it fell
 * due. A notice from before the due date, or from before the date was moved
 * later, told the client about a debt that was not yet late. The first counts
 * and not the latest, so a reminder sent later does not start the wait again.
 */
export function standingNotice(invoice: HostingInvoice): { givenAt: Date } | null {
  if (!invoice.dueAt) return null;
  const due = businessDay(invoice.dueAt);
  return (
    invoice.notices
      .filter((notice) => businessDay(notice.givenAt) > due)
      .sort((a, b) => a.givenAt.getTime() - b.givenAt.getTime())[0] ?? null
  );
}

/**
 * Every notice that counts for an invoice, earliest first: given after it
 * fell due, one a day. Two recorded on the same day told the client once.
 */
export function standingNotices(invoice: HostingInvoice): { givenAt: Date }[] {
  if (!invoice.dueAt) return [];
  const due = businessDay(invoice.dueAt);
  const days = new Set<string>();
  return [...invoice.notices]
    .sort((a, b) => a.givenAt.getTime() - b.givenAt.getTime())
    .filter((notice) => {
      const day = businessDay(notice.givenAt);
      if (day <= due || days.has(day)) return false;
      days.add(day);
      return true;
    });
}

/** The first day a pause is allowed after a notice given on this day. */
export function pauseAllowedFrom(givenAt: Date, days: number = NOTICE_DAYS): Date {
  return new Date(givenAt.getTime() + days * 86_400_000);
}

export type PauseStanding =
  | { allowed: true; invoice: HostingInvoice; notice: { givenAt: Date } }
  | { allowed: false; reason: string };

/**
 * The days, counted from the first notice, on which each notice falls when
 * the daily run sends them itself: spread evenly across the notice period,
 * the last one the day before it ends. 14 days and 3 notices is days 0, 7
 * and 13.
 */
export function reminderOffsets(notice: SuspendNotice): number[] {
  if (notice.notices <= 1) return [0];
  const last = Math.max(notice.notices - 1, notice.days - 1);
  return Array.from({ length: notice.notices }, (_, index) => Math.round((index * last) / (notice.notices - 1)));
}

export type ReminderStanding =
  | {
      due: true;
      /** Which notice this one is, counting from 1, and of how many. */
      index: number;
      of: number;
      final: boolean;
      /** The first day the service may be stopped if the invoice stays unpaid. */
      stopFrom: Date;
    }
  | { due: false; why: 'not_overdue' | 'all_given' | 'given_today' | 'not_yet'; next: Date | null };

/**
 * Whether an automatic reminder about this invoice is due today. A notice a
 * person recorded counts like one that was emailed, so a call on Monday means
 * the email due that day is not sent on top of it, and the count carries on
 * from there. Never two on one day.
 */
export function reminderStanding(input: { invoice: HostingInvoice; notice: SuspendNotice; now: Date }): ReminderStanding {
  const { invoice, notice, now } = input;
  if (!isOverdue(invoice, now)) return { due: false, why: 'not_overdue', next: null };
  const given = standingNotices(invoice);
  if (given.length >= notice.notices) return { due: false, why: 'all_given', next: null };
  const today = businessDay(now);
  if (given.some((one) => businessDay(one.givenAt) === today)) return { due: false, why: 'given_today', next: null };
  const first = given[0]?.givenAt ?? new Date(`${today}T12:00:00.000Z`);
  const offset = reminderOffsets(notice)[given.length] ?? 0;
  if (given.length > 0 && daysBetween(first, now) < offset) {
    return { due: false, why: 'not_yet', next: new Date(first.getTime() + offset * 86_400_000) };
  }
  const index = given.length + 1;
  return { due: true, index, of: notice.notices, final: index === notice.notices, stopFrom: pauseAllowedFrom(first, notice.days) };
}

/** What the rule calls the thing it stops, in its refusals. */
export type StandingWords = {
  /** When there is nothing to stop. */
  unlinked: string;
  /** Followed by " since <day>." */
  stopped: string;
  /** When no invoice is overdue. */
  nothingOverdue: string;
  /** Followed by " from <day>" or " <n> days after that". */
  canStop: string;
};

/** A Vercel project's hosting: the words pauseStanding has always used. */
export const PAUSE_WORDS: StandingWords = {
  unlinked: 'No Vercel project is linked.',
  stopped: 'Hosting has been paused',
  nothingOverdue: 'No invoice on this project is overdue, so there is nothing to pause for.',
  canStop: 'Hosting can be paused',
};

/**
 * Before a cPanel account may be suspended or a site on Vercel paused: how
 * many days after the first notice, and how many notices the client must
 * have been given, each on a different day. The owner sets both on Settings,
 * Hosting; these are what applies until they do, and the bounds what they
 * may set.
 */
export const SUSPEND_DEFAULTS = { days: NOTICE_DAYS, notices: 1 } as const;
export const SUSPEND_BOUNDS = { days: { min: 1, max: 90 }, notices: { min: 1, max: 5 } } as const;

export type SuspendNotice = { days: number; notices: number };

/** What was stored, kept inside the bounds whatever a row holds. */
export function suspendNotice(stored: { days?: number | null; notices?: number | null } | null | undefined): SuspendNotice {
  const within = (value: number | null | undefined, bounds: { min: number; max: number }, otherwise: number) =>
    typeof value === 'number' && Number.isInteger(value) ? Math.min(bounds.max, Math.max(bounds.min, value)) : otherwise;
  return {
    days: within(stored?.days, SUSPEND_BOUNDS.days, SUSPEND_DEFAULTS.days),
    notices: within(stored?.notices, SUSPEND_BOUNDS.notices, SUSPEND_DEFAULTS.notices),
  };
}

/** "7 days after the client was told" or "14 days after the first of 3 notices". */
export function suspendNoticeWords(notice: SuspendNotice): string {
  const days = `${notice.days} ${notice.days === 1 ? 'day' : 'days'}`;
  return notice.notices === 1 ? `${days} after the client was given notice` : `${days} after the first of ${notice.notices} notices`;
}

export const SUSPEND_WORDS: StandingWords = {
  unlinked: 'This service has no hosting account.',
  stopped: 'The account has been suspended',
  nothingOverdue: 'No invoice for this service is overdue, so there is nothing to suspend it for.',
  canStop: 'The account can be suspended',
};

/**
 * Whether hosting can be paused now, and for which invoice. Among overdue
 * invoices whose notice is old enough, the one overdue longest is named. When
 * a notice is on record but the wait is not over, the refusal says which day
 * it ends. Where more than one notice is needed, the wait is still counted
 * from the first, and the refusal says how many have been given.
 */
export function pauseStanding(input: {
  linked: boolean;
  pausedAt: Date | null;
  invoices: HostingInvoice[];
  now: Date;
  /** For anything but a Vercel project: what to call it. */
  words?: StandingWords;
  /** For anything but a Vercel project: how long after the notice. */
  noticeDays?: number;
  /** For anything but a Vercel project: how many notices, each on a different day. */
  noticesNeeded?: number;
}): PauseStanding {
  const words = input.words ?? PAUSE_WORDS;
  const wait = input.noticeDays ?? NOTICE_DAYS;
  const needed = input.noticesNeeded ?? 1;
  if (!input.linked) return { allowed: false, reason: words.unlinked };
  if (input.pausedAt) {
    return { allowed: false, reason: `${words.stopped} since ${formatShortDate(input.pausedAt)}.` };
  }
  const overdue = input.invoices
    .filter((invoice) => isOverdue(invoice, input.now))
    .sort((a, b) => (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0));
  if (overdue.length === 0) {
    return { allowed: false, reason: words.nothingOverdue };
  }

  const told = overdue.flatMap((invoice) => {
    const notice = standingNotice(invoice);
    return notice ? [{ invoice, notice, given: standingNotices(invoice).length }] : [];
  });
  const ready = told.find(({ notice, given }) => daysBetween(notice.givenAt, input.now) >= wait && given >= needed);
  if (ready) return { allowed: true, invoice: ready.invoice, notice: ready.notice };

  // Told, but not long enough ago or not often enough: the one whose wait ends first.
  const soonest = [...told].sort((a, b) => a.notice.givenAt.getTime() - b.notice.givenAt.getTime())[0];
  if (soonest && soonest.given < needed) {
    const from = pauseAllowedFrom(soonest.notice.givenAt, wait);
    const waited = daysBetween(soonest.notice.givenAt, input.now) >= wait;
    const left = needed - soonest.given;
    return {
      allowed: false,
      reason: `The client has been given ${soonest.given} of ${needed} notices about ${soonest.invoice.number}, the first on ${formatShortDate(soonest.notice.givenAt)}. ${left === 1 ? 'Give one more, on a different day, and record it' : `Give ${left} more, each on a different day, and record them`} on the invoice's page. ${words.canStop} ${waited ? 'after that' : `from ${formatShortDate(from)} once that is done`}, if it is still unpaid.`,
    };
  }
  if (soonest) {
    return {
      allowed: false,
      reason: `The client was given notice about ${soonest.invoice.number} on ${formatShortDate(soonest.notice.givenAt)}. ${words.canStop} from ${formatShortDate(pauseAllowedFrom(soonest.notice.givenAt, wait))}, ${wait} days after the notice, if it is still unpaid.`,
    };
  }

  const numbers = overdue.map((invoice) => invoice.number);
  const then =
    needed === 1
      ? `Tell the client, then record the notice on the invoice's page. ${words.canStop} ${wait} days after that.`
      : `Tell the client, then record the notice on the invoice's page. ${words.canStop} ${wait} days after that, once ${needed} notices have been given on different days.`;
  return {
    allowed: false,
    reason:
      numbers.length === 1
        ? `${numbers[0]} is overdue, but no overdue notice is recorded for it. ${then}`
        : `${numbers.join(', ')} are overdue, but no overdue notice is recorded for any of them. ${then}`,
  };
}

/**
 * Whether a client's cPanel account can be suspended now, and for which
 * invoice: pauseStanding with an account's words, and the wait and number of
 * notices the owner set (SUSPEND_DEFAULTS when none is passed). The invoices
 * are the ones that bill the service's own fee.
 */
export function suspendStanding(input: {
  hasAccount: boolean;
  suspendedAt: Date | null;
  invoices: HostingInvoice[];
  now: Date;
  notice?: SuspendNotice;
}): PauseStanding {
  const notice = input.notice ?? SUSPEND_DEFAULTS;
  return pauseStanding({
    linked: input.hasAccount,
    pausedAt: input.suspendedAt,
    invoices: input.invoices,
    now: input.now,
    words: SUSPEND_WORDS,
    noticeDays: notice.days,
    noticesNeeded: notice.notices,
  });
}

/** Why a notice cannot be recorded as given on this day, or null when it can. */
export function noticeDayProblem(
  invoice: { dueAt: Date | null },
  givenAt: Date,
  now: Date,
): string | null {
  if (businessDay(givenAt) > businessDay(now)) return 'That day has not come yet. Record a notice once it has been given.';
  if (!invoice.dueAt || businessDay(givenAt) <= businessDay(invoice.dueAt)) {
    return `An overdue notice is one given after the due date${invoice.dueAt ? `, ${formatShortDate(invoice.dueAt)}` : ''}.`;
  }
  return null;
}
