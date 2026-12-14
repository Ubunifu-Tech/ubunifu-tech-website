import { NextResponse, type NextRequest } from 'next/server';
import { getStaffActor } from '@/lib/console/auth';
import { consoleEnv, isAdminHost } from '@/lib/console/env';
import { openStaffControlPanel } from '@/lib/console/services/managed-services';

/**
 * Open cPanel, for staff. A form POST, never a link: a browser may prefetch a
 * link, and the address this makes signs whoever follows it in to the
 * client's cPanel once. It is asked for when the button is pressed, recorded
 * under the person's name on the client's record, and handed straight to the
 * browser as a redirect that is not cached and carries no referrer. It is
 * never stored, logged or put in an address of ours.
 *
 * Reached as /services/<id>/cpanel on the console host.
 */
const HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

function notFound() {
  return new NextResponse(null, { status: 404, headers: HEADERS });
}

/** Stricter than sameOrigin: a POST with no Origin at all is refused too. */
function fromHere(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isAdminHost(request.headers.get('host'))) return notFound();
  // Only from a page of ours: a form on another site cannot open a session.
  if (!fromHere(request)) return new NextResponse(null, { status: 403, headers: HEADERS });
  const staff = await getStaffActor();
  if (!staff) return notFound();

  const { id } = await params;
  const opened = await openStaffControlPanel({ staff, serviceId: id });
  if (!opened.ok) {
    if (opened.code === 'not_found') return notFound();
    // Back to the service's page, which says what went wrong and where to sign in by hand.
    const back = new URL(`/services/${encodeURIComponent(id)}`, consoleEnv.adminOrigin);
    back.searchParams.set('cpanel', opened.code);
    return NextResponse.redirect(back, { status: 303, headers: HEADERS });
  }
  return NextResponse.redirect(opened.url, { status: 303, headers: HEADERS });
}
