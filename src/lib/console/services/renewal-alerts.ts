import 'server-only';
import { db } from '@/lib/db';
import { alertTeam } from '@/lib/console/alerts';
import { consoleEnv } from '@/lib/console/env';
import { teamAlertEmail, type TeamAlertSection } from '@/lib/emails';
import { businessDay, formatShortDate, isPastDay, numbers } from '@/lib/console/money';
import { renewsOn } from './managed-services';

/**
 * Telling the team what is about to renew, once a day, for
 * GET /api/cron/services. Reads only what is stored: nothing outside the
 * console is asked or changed.
 *
 * A service renewing within 30 days, or past its date, is told to the team
 * in one email. Each is told once, and again only if it is still true 30
 * days later: what was told is recorded in Activity (`service.team_alerted`,
 * with the thing's key), and the next run reads it back. The record is
 * written before the email goes, under a lock, so two runs at once tell the
 * team once. If the email then fails, the record is taken back, so Activity
 * never says the team was told when it was not and the next run tells them.
 *
 * The overdue reminders (overdue-reminders.ts) tell the team the same way,
 * through tellOnce, in an email of their own.
 *
 * The assistants cannot import this; a check fails if they try.
 */

/** A renewal this close, or past, is told about. */
export const RENEWAL_ALERT_DAYS = 30;
/** Something still true is told about again after this long, not before. */
export const ALERT_AGAIN_DAYS = 30;
export const ALERTED = 'service.team_alerted';

const DAY_MS = 86_400_000;

export type Told = { told: number; heldBack: number; skipped: boolean; email: 'sent' | 'failed' | 'none' };

export type RenewalReport = {
  /** One sentence on what happened, for the cron's log and a person. */
  said: string;
  /** How many services renew within 30 days or are past their date. */
  renewing: number;
  alerts: Told;
};

export type Alert = { key: string; section: keyof typeof SECTION_TITLES; text: string; url: string; entityType: string; entityId: string };

const SECTION_TITLES = {
  renewal: 'Renewing within 30 days',
  // From the overdue reminders (overdue-reminders.ts), in their own email.
  stoppable: 'Notice given, still unpaid: can be stopped now',
  unreminded: 'Overdue, with nobody to email',
} as const;

const serviceUrl = (id: string) => `${consoleEnv.adminOrigin}/services/${id}`;

/**
 * One run. `clientIds` narrows the services it reads to those clients; only
 * the check passes it, so its run cannot touch the rest of a database it
 * shares. `tellTeam` is alertTeam unless a check passes its own.
 */
export async function tellRenewals(
  options: { now?: Date; clientIds?: string[]; tellTeam?: typeof alertTeam } = {},
): Promise<RenewalReport> {
  const now = options.now ?? new Date();
  const tellTeam = options.tellTeam ?? alertTeam;
  const scope = options.clientIds ? { clientId: { in: options.clientIds } } : {};

  // Services renewing within 30 days, or past their date, from what is stored.
  const horizon = new Date(now.getTime() + RENEWAL_ALERT_DAYS * DAY_MS);
  const services = numbers(
    await db.managedService.findMany({
      where: { isActive: true, client: { deletedAt: null }, ...scope },
      select: {
        id: true,
        label: true,
        identifier: true,
        renewsAt: true,
        client: { select: { name: true } },
        lineItem: { select: { status: true, nextDueAt: true } },
      },
    }),
  );
  const alerts: Alert[] = [];
  for (const service of services) {
    const renews = renewsOn(service);
    if (!renews || renews > horizon) continue;
    const name = service.identifier ?? service.label;
    alerts.push({
      key: `renewal:${service.id}:${businessDay(renews)}`,
      section: 'renewal',
      text: isPastDay(renews, now)
        ? `${name} (${service.client.name}) was due to renew on ${formatShortDate(renews)}.`
        : `${name} (${service.client.name}) renews on ${formatShortDate(renews)}.`,
      url: serviceUrl(service.id),
      entityType: 'ManagedService',
      entityId: service.id,
    });
  }

  const told = await tellOnce(alerts, now, tellTeam);
  const count = `${alerts.length} ${alerts.length === 1 ? 'service renews' : 'services renew'} within ${RENEWAL_ALERT_DAYS} days or ${alerts.length === 1 ? 'is' : 'are'} past the date`;
  const said = told.skipped
    ? 'another run was telling the team, so this one did not'
    : told.email === 'failed'
      ? 'the email to the team did not send, so the next run tells them'
      : `${told.told} told to the team${told.heldBack ? `, ${told.heldBack} already told` : ''}`;
  return { said: `${count}; ${said}.`, renewing: alerts.length, alerts: told };
}

/**
 * Tells the team what has not been told in the last ALERT_AGAIN_DAYS, in one
 * email. The record of what is told is written first, inside a transaction
 * that holds a lock, so a second run at the same moment finds the lock taken
 * and tells nothing, and a later run finds the record. An email that does not
 * send takes its record back with it.
 */
export async function tellOnce(
  alerts: Alert[],
  now: Date,
  tellTeam: typeof alertTeam,
  /** The overdue reminders' email says its own subject and words, and links to its own page. */
  about?: {
    subject: (count: number) => string;
    url: string;
    template: string;
    need: Parameters<typeof alertTeam>[0]['need'];
    words: { heading: string; lead: string; button: string };
  },
): Promise<Told> {
  if (alerts.length === 0) return { told: 0, heldBack: 0, skipped: false, email: 'none' };
  const since = new Date(now.getTime() - ALERT_AGAIN_DAYS * DAY_MS);

  const claimed = await db.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext('ubunifu:services-cron')) AS locked`;
    if (!lock?.locked) return null;
    const recent = await tx.auditEvent.findMany({
      where: { action: ALERTED, createdAt: { gte: since } },
      select: { metadata: true },
    });
    const already = new Set(recent.map((row) => (row.metadata as { key?: string } | null)?.key).filter(Boolean));
    const fresh = alerts.filter((alert) => !already.has(alert.key));
    const written =
      fresh.length === 0
        ? []
        : await tx.auditEvent.createManyAndReturn({
            select: { id: true },
            data: fresh.map((alert) => ({
              actorType: 'system' as const,
              action: ALERTED,
              entityType: alert.entityType,
              entityId: alert.entityId,
              summary: alert.text,
              metadata: { key: alert.key },
              createdAt: now,
            })),
          });
    return { fresh, heldBack: alerts.length - fresh.length, recordIds: written.map((row) => row.id) };
  });

  if (!claimed) return { told: 0, heldBack: 0, skipped: true, email: 'none' };
  if (claimed.fresh.length === 0) return { told: 0, heldBack: claimed.heldBack, skipped: false, email: 'none' };

  const sections: TeamAlertSection[] = (Object.keys(SECTION_TITLES) as (keyof typeof SECTION_TITLES)[])
    .map((section) => ({
      title: SECTION_TITLES[section],
      lines: claimed.fresh.filter((alert) => alert.section === section).map(({ text, url }) => ({ text, url })),
    }))
    .filter((section) => section.lines.length > 0);
  const count = claimed.fresh.length;
  const sent = await tellTeam({
    subject: about ? about.subject(count) : `Services: ${count} ${count === 1 ? 'renewal needs' : 'renewals need'} looking at`,
    html: teamAlertEmail({
      sections,
      url: about?.url ?? `${consoleEnv.adminOrigin}/renewals`,
      ...(about ? { words: about.words } : {}),
    }),
    template: about?.template ?? 'service_renewal_alert',
    entityType: 'ManagedService',
    entityId: 'renewals',
    need: about ? about.need : 'services',
  }).catch(() => ({ ok: false as const }));
  if (!sent.ok) {
    // Nobody was told. The mail log keeps the failure; the record goes, so the next run tells them.
    await db.auditEvent.deleteMany({ where: { id: { in: claimed.recordIds }, action: ALERTED } });
    return { told: 0, heldBack: claimed.heldBack, skipped: false, email: 'failed' };
  }
  return { told: count, heldBack: claimed.heldBack, skipped: false, email: 'sent' };
}
