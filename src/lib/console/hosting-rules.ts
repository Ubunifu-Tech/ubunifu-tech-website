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
 * suspendStanding: the same invoices, the same notice, its own words, and its
 * own wait (SUSPEND_NOTICE_DAYS), which is NOTICE_DAYS until the owner decides
 * email should have longer.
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

/** The first day a pause is allowed after a notice given on this day. */
export function pauseAllowedFrom(givenAt: Date, days: number = NOTICE_DAYS): Date {
  return new Date(givenAt.getTime() + days * 86_400_000);
}

export type PauseStanding =
  | { allowed: true; invoice: HostingInvoice; notice: { givenAt: Date } }
  | { allowed: false; reason: string };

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
 * How long after the notice a cPanel account may be suspended. Suspending
 * stops the website and every mailbox on the account together, so the owner
 * may want email to have longer than a site (open decision 4 in
 * docs/HOSTING_SERVICES_PLAN.md). Until then it is the same wait; change it
 * here and every page, action and check follows.
 */
export const SUSPEND_NOTICE_DAYS: number = NOTICE_DAYS;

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
 * it ends.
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
}): PauseStanding {
  const words = input.words ?? PAUSE_WORDS;
  const wait = input.noticeDays ?? NOTICE_DAYS;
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
    return notice ? [{ invoice, notice }] : [];
  });
  const ready = told.find(({ notice }) => daysBetween(notice.givenAt, input.now) >= wait);
  if (ready) return { allowed: true, ...ready };

  // Told, but not long enough ago: the one whose wait ends first.
  const soonest = [...told].sort((a, b) => a.notice.givenAt.getTime() - b.notice.givenAt.getTime())[0];
  if (soonest) {
    return {
      allowed: false,
      reason: `The client was given notice about ${soonest.invoice.number} on ${formatShortDate(soonest.notice.givenAt)}. ${words.canStop} from ${formatShortDate(pauseAllowedFrom(soonest.notice.givenAt, wait))}, ${wait} days after the notice, if it is still unpaid.`,
    };
  }

  const numbers = overdue.map((invoice) => invoice.number);
  const then = `Tell the client, then record the notice on the invoice's page. ${words.canStop} ${wait} days after that.`;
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
 * invoice: pauseStanding with an account's words and SUSPEND_NOTICE_DAYS.
 * The invoices are the ones that bill the service's own fee.
 */
export function suspendStanding(input: {
  hasAccount: boolean;
  suspendedAt: Date | null;
  invoices: HostingInvoice[];
  now: Date;
}): PauseStanding {
  return pauseStanding({
    linked: input.hasAccount,
    pausedAt: input.suspendedAt,
    invoices: input.invoices,
    now: input.now,
    words: SUSPEND_WORDS,
    noticeDays: SUSPEND_NOTICE_DAYS,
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
