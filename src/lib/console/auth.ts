import 'server-only';
import { cookies, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { db } from '@/lib/db';
import type { ActorType, StaffRole } from '@/generated/prisma/client';
import { isAdminHost, isStaffEmailAllowed } from './env';
import { CLIENT_COOKIE, cookieSession, readSession } from './session';
import { cache } from 'react';
import { portalHref } from '@/lib/portal-path';
import {
  permissionsForRole,
  readRolePermissions,
  type Permission,
} from './permissions';
import { safeConsolePath, safePortalPath } from './return-path';
import type { AuditAction } from './activity';

/**
 * Authorisation, enforced on the server where the database is reachable.
 *
 * Middleware cannot do this. It runs on the Edge runtime with no Postgres and
 * no Node crypto, so it can only route by host and check that a cookie exists.
 * Every actual access decision is made here, in a Node-runtime server
 * component or route handler. Treat middleware as routing, never as a gate.
 */

export type StaffActor = {
  id: string;
  email: string;
  name: string;
  role: StaffRole;
  title: string | null;
  /** What this person's role allows, read fresh on every request. */
  permissions: Permission[];
};

/** The team's permission settings, read once per request. */
const rolePermissions = cache(async () => {
  const settings = await db.orgSettings.findUnique({
    where: { id: 'default' },
    select: { rolePermissions: true },
  });
  return readRolePermissions(settings?.rolePermissions);
});

export function can(staff: Pick<StaffActor, 'permissions'>, permission: Permission): boolean {
  return staff.permissions.includes(permission);
}

/**
 * For pages: the signed-in staff member, if their role allows this. Anyone
 * else is shown a page that says so, rather than a 404 that looks broken.
 */
export async function requirePermission(permission: Permission): Promise<StaffActor> {
  const staff = await requireStaff();
  if (!can(staff, permission)) redirect(`/no-access?need=${permission}`);
  return staff;
}

export type ClientActor = {
  id: string;
  email: string;
  name: string;
  clientId: string;
  clientName: string;
  isActivated: boolean;
  /** The main contact: the one who signs for the client and gets billing. */
  isPrimary: boolean;
};

/**
 * Defence in depth. Admin pages are only reachable on the admin host because
 * middleware rewrites them there, but a misconfigured rewrite or a future route
 * added by hand should not become an exposure. 404 rather than 403: a wrong
 * host is told nothing about what exists.
 */
async function assertAdminHost(): Promise<void> {
  const headerList = await headers();
  if (!isAdminHost(headerList.get('host'))) {
    notFound();
  }
}

/**
 * The signed-in staff member, or null. Looked up once per request: the layout,
 * the page and anything they render all ask, and each lookup is two trips to
 * the database, the session and then the person with their role's permissions.
 */
export const getStaffActor = cache(async function getStaffActor(): Promise<StaffActor | null> {
  const session = await readSession('admin');
  if (!session || session.actorType !== 'staff') return null;

  // Together rather than one after the other: each is a trip to the database.
  const [staff, roles] = await Promise.all([
    db.staffUser.findUnique({
      where: { id: session.actorId },
      select: { id: true, email: true, name: true, role: true, title: true, isActive: true },
    }),
    rolePermissions(),
  ]);

  if (!staff || !staff.isActive) return null;

  // The allowlist is checked on every request, not only at sign-in, so removing
  // an address takes effect immediately rather than when a session expires.
  if (!isStaffEmailAllowed(staff.email)) {
    return null;
  }

  return {
    id: staff.id,
    email: staff.email,
    name: staff.name,
    role: staff.role,
    title: staff.title,
    permissions: permissionsForRole(staff.role, roles),
  };
});

/**
 * The signed-in staff member, or null, for an action whose form holds long
 * typing. requireStaff redirects to the sign-in page, and the typing goes
 * with it; with this the action answers STAFF_SIGNED_OUT and the page keeps
 * what is on screen.
 */
export async function staffForAction(): Promise<StaffActor | null> {
  await assertAdminHost();
  return getStaffActor();
}

/**
 * Why there is no staff member on this request, for the sign-in page:
 * 'ended' when the cookie's session, live or not, is someone removed from
 * the team or no longer allowed in; 'signed-out' when the session ended for
 * another reason; null when this browser never signed in here.
 */
async function whyNoStaff(): Promise<'ended' | 'signed-out' | null> {
  const held = await cookieSession('admin');
  if (!held) return null;
  if (held.actorType === 'staff') {
    const person = await db.staffUser.findUnique({
      where: { id: held.actorId },
      select: { email: true, isActive: true },
    });
    if (!person || !person.isActive || !isStaffEmailAllowed(person.email)) return 'ended';
  }
  return 'signed-out';
}

export async function requireStaff(): Promise<StaffActor> {
  await assertAdminHost();
  const staff = await getStaffActor();
  if (!staff) {
    const query = new URLSearchParams();
    const why = await whyNoStaff();
    if (why) query.set('error', why);
    // Back to the page they asked for once they are in.
    const next = safeConsolePath((await headers()).get('x-console-path'));
    if (next && next !== '/') query.set('next', next);
    redirect(query.size ? `/sign-in?${query}` : '/sign-in');
  }
  return staff;
}

const ROLE_RANK: Record<StaffRole, number> = {
  member: 1,
  admin: 2,
  owner: 3,
};

export async function requireStaffRole(minimum: StaffRole): Promise<StaffActor> {
  const staff = await requireStaff();
  if (ROLE_RANK[staff.role] < ROLE_RANK[minimum]) {
    notFound();
  }
  return staff;
}

/**
 * The person on a portal session who has not finished setting up: from an
 * invitation or a setup link shared by hand, possibly with no email address
 * yet. The setup page and its action use this, and the sign-in page and
 * requireClient use it to send such a person back to setup; everything else
 * needs a finished account and goes through getClientActor.
 */
export async function getPendingContact(): Promise<{
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  clientName: string;
  isActivated: boolean;
} | null> {
  const session = await readSession('portal');
  if (!session || session.actorType !== 'client_contact') return null;
  const contact = await db.clientContact.findUnique({
    where: { id: session.actorId },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      canSignIn: true,
      activatedAt: true,
      deletedAt: true,
      client: { select: { name: true, deletedAt: true } },
    },
  });
  if (!contact || !contact.canSignIn || contact.deletedAt || contact.client.deletedAt) return null;
  return {
    id: contact.id,
    name: contact.name,
    email: contact.email,
    phone: contact.phone,
    clientName: contact.client.name,
    isActivated: contact.activatedAt !== null,
  };
}

/** The signed-in client contact, or null, looked up once per request. */
export const getClientActor = cache(async function getClientActor(): Promise<ClientActor | null> {
  const session = await readSession('portal');
  if (!session || session.actorType !== 'client_contact') return null;

  const contact = await db.clientContact.findUnique({
    where: { id: session.actorId },
    select: {
      id: true,
      email: true,
      name: true,
      isPrimary: true,
      canSignIn: true,
      activatedAt: true,
      deletedAt: true,
      client: { select: { id: true, name: true, deletedAt: true } },
    },
  });

  if (!contact) return null;
  if (!contact.canSignIn) return null;
  if (contact.deletedAt) return null;
  if (contact.client.deletedAt) return null;
  // Somebody onboarding from a shared link has no address until they confirm
  // one: the link we email to it sets the address as it signs them in.
  if (!contact.email) return null;

  return {
    id: contact.id,
    email: contact.email,
    name: contact.name,
    clientId: contact.client.id,
    clientName: contact.client.name,
    isActivated: contact.activatedAt !== null,
    isPrimary: contact.isPrimary,
  };
});

/**
 * The signed-in client, or null, for an action whose form holds typing.
 * requireClient redirects to the sign-in page, and the typing goes with it;
 * with this the action answers CLIENT_SIGNED_OUT and the form keeps what is
 * in the box.
 */
export async function clientForAction(): Promise<ClientActor | null> {
  const client = await getClientActor();
  return client?.isActivated ? client : null;
}

/**
 * The signed-in client and the session they act through, for the portal's
 * services: some actions there need to know whether this session gave its
 * password again recently (Session.reauthAt). Null when signed out.
 */
export async function portalActorForAction(): Promise<{ contact: ClientActor; sessionId: string } | null> {
  const [contact, session] = await Promise.all([clientForAction(), readSession('portal')]);
  if (!contact || !session || session.actorType !== 'client_contact' || session.actorId !== contact.id) return null;
  return { contact, sessionId: session.sessionId };
}

/**
 * Said when a client's form is sent after their session ended, from an action
 * that uses clientForAction. The action also returns signedOut: true, and the
 * form shows a Sign in link that opens in a new tab (SignInAgain), so what
 * they typed stays on screen.
 */
export const CLIENT_SIGNED_OUT =
  'You were signed out, so this has not been sent. Sign in again in a new tab, then come back here and send it.';

export async function requireClient(): Promise<ClientActor> {
  const client = await getClientActor();
  if (!client) {
    // Part way through setting up, possibly with no email to sign in with:
    // back to setup, which their session can still finish.
    const pending = await getPendingContact();
    if (pending && !pending.isActivated) redirect(portalHref('/portal/activate'));
    const query = new URLSearchParams();
    // A cookie with no live session behind it: the session ended under them,
    // so the sign-in page says so. Someone who never signed in here sees no
    // notice. The reason is not given: revoked sessions have several causes.
    if ((await cookies()).has(CLIENT_COOKIE)) query.set('error', 'signed-out');
    // Back to the page they asked for once they are in.
    const next = safePortalPath((await headers()).get('x-portal-path'));
    if (next && next !== '/portal') query.set('next', next);
    redirect(portalHref(query.size ? `/portal/sign-in?${query}` : '/portal/sign-in'));
  }
  // An invited contact who has not finished setting a password can hold a
  // session but must finish before reaching anything else.
  if (!client.isActivated) {
    redirect(portalHref('/portal/activate'));
  }
  return client;
}

type AuditOptions = {
  actorType: ActorType;
  actorId?: string | null;
  action: AuditAction;
  entityType: string;
  entityId: string;
  summary?: string;
  metadata?: Record<string, unknown>;
};

/**
 * The row recordAudit writes, for a caller that must write it inside its own
 * transaction: the line saying what was meant, committed with the record it
 * is about or not at all.
 */
export async function auditData(options: AuditOptions) {
  const headerList = await headers();
  return {
    actorType: options.actorType,
    actorId: options.actorId ?? null,
    action: options.action,
    entityType: options.entityType,
    entityId: options.entityId,
    summary: options.summary,
    metadata: options.metadata as never,
    ip:
      headerList.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() ??
      headerList.get('x-forwarded-for')?.split(',')[0]?.trim() ??
      null,
    userAgent: headerList.get('user-agent'),
  };
}

export async function recordAudit(options: AuditOptions): Promise<void> {
  await db.auditEvent
    .create({ data: await auditData(options) })
    .catch((error) => {
      // An audit write must never take down the action it was recording, but a
      // silent failure would be worse than useless, so it is logged loudly.
      console.error('Audit write failed', options.action, error);
    });
}
