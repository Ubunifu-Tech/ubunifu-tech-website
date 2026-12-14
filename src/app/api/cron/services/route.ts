import { createHash, timingSafeEqual } from 'node:crypto';
import { syncHostingServices } from '@/lib/console/services/hosting-sync';

/**
 * The daily read of the hosting server, called by Vercel's cron (vercel.json)
 * with `Authorization: Bearer <CRON_SECRET>`. Without CRON_SECRET set, or
 * with any other value, it answers 401 and does nothing.
 *
 * It reads and records; it changes nothing on the server. See
 * src/lib/console/services/hosting-sync.ts for what it does and its bounds.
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

  try {
    const report = await syncHostingServices();
    // Counts and one sentence only: never a header, a secret or a password.
    console.info(`[cron/services] ${report.said}`);
    // A server that could not be read is a failed run in Vercel's cron log (502);
    // no server connected is not a failure.
    return Response.json(report, { status: report.failed ? 502 : 200, headers: HEADERS });
  } catch (error) {
    console.error('[cron/services] the run stopped:', error instanceof Error ? error.name : 'unknown error');
    return Response.json({ error: 'The run stopped. Nothing on the server was changed.' }, { status: 500, headers: HEADERS });
  }
}
