import { NextResponse, type NextRequest } from 'next/server';
import { getClientActor } from '@/lib/console/auth';
import { consoleEnv, hostnameOf } from '@/lib/console/env';
import { readSession } from '@/lib/console/session';
import { openClientControlPanel } from '@/lib/console/services/client-services';

/**
 * Open cPanel, for a client. The same as the console's: a form POST, never a
 * link, since a browser may prefetch a link and the address this makes signs
 * whoever follows it in once. Every rule is checked by the service: the
 * service is theirs, self-service is on, they may manage it, the account is
 * active, and the portal password was given in the last 15 minutes, or comes
 * with this request. The address is asked for when the button is pressed,
 * recorded under their name, and handed straight to the browser as a
 * redirect that is not cached and carries no referrer. It is never stored,
 * logged or put in an address of ours.
 *
 * Reached as /services/<id>/cpanel on the portal host.
 */
const HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

function notFound() {
  return new NextResponse(null, { status: 404, headers: HEADERS });
}

/** The portal's own host, and in development portal.localhost. */
function onPortalHost(host: string | null): boolean {
  const name = hostnameOf(host);
  if (name === hostnameOf(consoleEnv.portalHost)) return true;
  return process.env.NODE_ENV !== 'production' && name === 'portal.localhost';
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
  if (!onPortalHost(request.headers.get('host'))) return notFound();
  // Only from a page of ours: a form on another site cannot open a session.
  if (!fromHere(request)) return new NextResponse(null, { status: 403, headers: HEADERS });
  const [contact, session] = await Promise.all([getClientActor(), readSession('portal')]);
  if (!contact?.isActivated || !session || session.actorId !== contact.id) return notFound();

  const { id } = await params;
  const form = await request.formData().catch(() => null);
  const given = form?.get('portalPassword');
  const opened = await openClientControlPanel({
    actor: { contact, sessionId: session.sessionId },
    serviceId: id,
    password: typeof given === 'string' && given ? given : null,
  });
  if (!opened.ok) {
    if (opened.code === 'not_found') return notFound();
    // Back to the service's page, which says what went wrong and where to sign in by hand.
    const back = new URL(`/services/${encodeURIComponent(id)}`, consoleEnv.portalOrigin);
    back.searchParams.set('cpanel', opened.code);
    return NextResponse.redirect(back, { status: 303, headers: HEADERS });
  }
  return NextResponse.redirect(opened.url, { status: 303, headers: HEADERS });
}
