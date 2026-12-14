import { createHash, timingSafeEqual } from 'node:crypto';
import { syncHostingServices } from '@/lib/console/services/hosting-sync';
import { runOverdueReminders } from '@/lib/console/services/overdue-reminders';

/**
 * The daily run, called by Vercel's cron (vercel.json) with
 * `Authorization: Bearer <CRON_SECRET>`. Without CRON_SECRET set, or with
 * any other value, it answers 401 and does nothing.
 *
 * Two things, each on its own: the overdue reminders, when an owner has
 * turned them on (src/lib/console/services/overdue-reminders.ts), and the
 * read of the hosting server (hosting-sync.ts), which reads and records and
 * changes nothing on the server. Neither stops a service: a person does.
 *
 * The proxy answers 404 for /api on the console's and the portal's hosts, so
 * this is reachable only on the public host, which is where Vercel calls it.
 * It is not a page: it answers GET with JSON and nothing else.
 */
export const dynamic = 'force-dynamic';
/** The reads stop starting at 40 seconds (BUDGET_MS); this leaves room for the rest. */
export const maxDuration = 60;

const HEADERS = { 'Cache-Control': 'no-store' };

/**
 * Compared in constant time. Both sides are hashed first, so the comparison
 * is of equal lengths and says nothing about how long the secret is.
 */
function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function GET(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET?.trim() ?? '';
  const given = request.headers.get('authorization') ?? '';
  // Hashed and compared even when no secret is set, so the answer takes as
  // long either way.
  const matches = sameSecret(given, `Bearer ${secret}`);
  if (!secret || !matches) {
    return Response.json({ error: 'Not allowed.' }, { status: 401, headers: HEADERS });
  }

  // The reminders first, on their own: the server being down is no reason a
  // client is not told, and a reminder failing is no reason the read is skipped.
  let reminders: Awaited<ReturnType<typeof runOverdueReminders>> | { on: null; said: string };
  try {
    reminders = await runOverdueReminders();
  } catch (error) {
    console.error('[cron/services] the reminders stopped:', error instanceof Error ? error.name : 'unknown error');
    reminders = { on: null, said: 'The overdue reminders stopped before they finished. The next run tries again.' };
  }
  // Counts and one sentence only: never a header, a secret, a password or an address.
  console.info(`[cron/services] ${reminders.said}`);

  try {
    const report = await syncHostingServices();
    console.info(`[cron/services] ${report.said}`);
    // A server that could not be read, or reminders that stopped, is a failed
    // run in Vercel's cron log (502); no server connected is not a failure.
    return Response.json(
      { ...report, reminders },
      { status: report.failed || reminders.on === null ? 502 : 200, headers: HEADERS },
    );
  } catch (error) {
    console.error('[cron/services] the run stopped:', error instanceof Error ? error.name : 'unknown error');
    return Response.json({ error: 'The run stopped. Nothing on the server was changed.' }, { status: 500, headers: HEADERS });
  }
}
