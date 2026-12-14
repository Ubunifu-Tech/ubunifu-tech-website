'use server';

import { revalidatePath } from 'next/cache';
import { db } from '@/lib/db';
import { StaffRole } from '@/generated/prisma/client';
import { requireStaff, requireStaffRole, recordAudit } from '@/lib/console/auth';
import { consoleEnv, isStaffEmailAllowed, staffDomains } from '@/lib/console/env';
import { issueMagicToken, revokeEveryMagicToken, revokeMagicTokens } from '@/lib/console/magic-link';
import { revokeSessionsFor } from '@/lib/console/session';
import { sendConsoleEmail } from '@/lib/console/mailer';
import { allow } from '@/lib/console/rate-limit';
import { formText } from '@/lib/console/form';
import { ROLE_LABEL } from '@/lib/console/people';
import {
  CONFIGURABLE_ROLES,
  PERMISSIONS,
  PERMISSION_KEYS,
  readRolePermissions,
  storedRolePermissions,
  type RolePermissions,
} from '@/lib/console/permissions';
import { staffInviteEmail } from '@/lib/emails';
import { isUniqueConflict } from '@/lib/console/conflict';

export type TeamState = { status: 'idle' | 'done' | 'error'; message?: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function refresh() {
  revalidatePath('/admin/settings/team');
  revalidatePath('/admin', 'layout');
}

/** Emails a staff member a link that signs them in for the first time. */
async function sendInvite(
  person: { id: string; name: string; email: string },
  invitedBy: { id: string; name: string },
) {
  const { token } = await issueMagicToken({
    purpose: 'invite',
    actorType: 'staff',
    actorId: person.id,
  });
  const url = `${consoleEnv.adminOrigin}/sign-in/verify?token=${encodeURIComponent(token)}`;

  const sent = await sendConsoleEmail({
    to: person.email,
    subject: `${invitedBy.name} added you to the Ubunifu console`,
    html: staffInviteEmail({ name: person.name, invitedBy: invitedBy.name, url }),
    template: 'staff_invite',
    entityType: 'StaffUser',
    entityId: person.id,
  });

  await recordAudit({
    actorType: 'staff',
    actorId: invitedBy.id,
    action: sent.ok ? 'staff.invited' : 'staff.invite.send_failed',
    entityType: 'StaffUser',
    entityId: person.id,
    summary: sent.ok ? `${person.name} (${person.email})` : `${person.email}: ${sent.error}`,
  });

  return sent;
}

/** Adds someone to the team and emails them a link to sign in. */
export async function inviteStaff(_previous: TeamState, formData: FormData): Promise<TeamState> {
  const staff = await requireStaffRole('owner');

  const name = formText(formData, 'name').slice(0, 120);
  const email = formText(formData, 'email').toLowerCase();
  const title = formText(formData, 'title').slice(0, 80) || null;
  const roleRaw = formText(formData, 'role');

  if (name.length < 2) return { status: 'error', message: 'Add their name.' };
  if (!EMAIL.test(email)) return { status: 'error', message: 'Add a valid email address.' };
  if (!(Object.values(StaffRole) as string[]).includes(roleRaw)) {
    return { status: 'error', message: 'Choose a role.' };
  }
  if (!isStaffEmailAllowed(email)) {
    const domains = staffDomains();
    return {
      status: 'error',
      message: domains.length
        ? `Team members need an address ending ${domains.join(' or ')}.`
        : 'That address cannot join yet. In Vercel, add it to CONSOLE_STAFF_EMAILS (or add @ubunifutech.com to allow everyone at the company), then try again.',
    };
  }
  if (!(await allow('staff-invite', staff.id, { limit: 20, windowMinutes: 24 * 60 }))) {
    return { status: 'error', message: 'That is a lot of invitations for one day. Try again tomorrow.' };
  }

  const existing = await db.staffUser.findUnique({
    where: { email },
    select: { id: true, name: true, isActive: true },
  });
  if (existing && !existing.isActive) {
    return {
      status: 'error',
      message: `${existing.name} was removed from the team. Use Restore to the team on their row to bring them back.`,
    };
  }
  if (existing) return { status: 'error', message: 'Someone with that email is already on the team.' };

  let person;
  try {
    person = await db.staffUser.create({
      data: { name, email, title, role: roleRaw as StaffRole },
      select: { id: true, name: true, email: true },
    });
  } catch (error) {
    if (isUniqueConflict(error)) {
      return { status: 'error', message: 'Someone with that email is already on the team.' };
    }
    throw error;
  }

  const sent = await sendInvite(person, staff);
  refresh();

  return sent.ok
    ? { status: 'done', message: `Invitation sent to ${email}.` }
    : {
        status: 'error',
        message: `${name} is on the team, but the email did not go: ${sent.error}. Use Resend invitation.`,
      };
}

export async function resendInvite(_previous: TeamState, formData: FormData): Promise<TeamState> {
  const staff = await requireStaffRole('owner');
  const person = await db.staffUser.findUnique({
    where: { id: formText(formData, 'staffId') },
    select: { id: true, name: true, email: true, isActive: true },
  });
  if (!person || !person.isActive) return { status: 'error', message: 'They are not on the team.' };
  if (!(await allow('staff-invite', staff.id, { limit: 20, windowMinutes: 24 * 60 }))) {
    return { status: 'error', message: 'That is a lot of invitations for one day. Try again tomorrow.' };
  }

  const sent = await sendInvite(person, staff);
  refresh();
  return sent.ok
    ? { status: 'done', message: 'Sent again.' }
    : { status: 'error', message: `It did not send: ${sent.error}` };
}

/** Owners left if this change went through. The team always keeps one. */
async function ownersAfter(changedId: string, stillOwner: boolean) {
  const owners = await db.staffUser.count({
    where: { role: 'owner', isActive: true, id: { not: changedId } },
  });
  return owners + (stillOwner ? 1 : 0);
}

export async function changeRole(_previous: TeamState, formData: FormData): Promise<TeamState> {
  const staff = await requireStaffRole('owner');
  const roleRaw = formText(formData, 'role');
  if (!(Object.values(StaffRole) as string[]).includes(roleRaw)) {
    return { status: 'error', message: 'Choose a role.' };
  }
  const role = roleRaw as StaffRole;

  const person = await db.staffUser.findUnique({
    where: { id: formText(formData, 'staffId') },
    select: { id: true, name: true, role: true, isActive: true },
  });
  if (!person) return { status: 'error', message: 'They are not on the team.' };
  if (person.id === staff.id) {
    return { status: 'error', message: 'Ask another owner to change your own role.' };
  }
  if (person.role === role) return { status: 'done' };
  if (person.role === 'owner' && (await ownersAfter(person.id, false)) === 0) {
    return { status: 'error', message: 'The team needs at least one owner.' };
  }

  await db.staffUser.update({ where: { id: person.id }, data: { role } });
  await recordAudit({
    actorType: 'staff',
    actorId: staff.id,
    action: 'staff.role_changed',
    entityType: 'StaffUser',
    entityId: person.id,
    summary: `${person.name}: ${ROLE_LABEL[person.role]} to ${ROLE_LABEL[role]}`,
  });

  refresh();
  return { status: 'done', message: `${person.name} is now ${ROLE_LABEL[role].toLowerCase()}.` };
}

/**
 * Removes someone, or brings them back. Removal is not deletion: everything
 * they did stays attributed to them, and their open tasks are left assigned
 * so nobody's work silently loses its owner. It does end their access for
 * good: every session they hold is signed out and every link still in their
 * inbox stops working, in the same commit. So Restore brings back the account
 * but not the old sign-in; they need a fresh sign-in link, or Resend the
 * invitation for someone who never signed in.
 */
export async function setActive(_previous: TeamState, formData: FormData): Promise<TeamState> {
  const staff = await requireStaffRole('owner');
  const active = formText(formData, 'active') === 'true';

  const person = await db.staffUser.findUnique({
    where: { id: formText(formData, 'staffId') },
    select: { id: true, name: true, role: true, isActive: true },
  });
  if (!person) return { status: 'error', message: 'They are not on the team.' };
  if (person.id === staff.id) return { status: 'error', message: 'You cannot remove yourself.' };
  if (!active && person.role === 'owner' && (await ownersAfter(person.id, false)) === 0) {
    return { status: 'error', message: 'The team needs at least one owner.' };
  }

  await db.$transaction(async (tx) => {
    await tx.staffUser.update({ where: { id: person.id }, data: { isActive: active } });
    if (!active) {
      await revokeSessionsFor(tx, 'staff', [person.id]);
      await revokeEveryMagicToken(tx, 'staff', [person.id]);
    }
  });
  await recordAudit({
    actorType: 'staff',
    actorId: staff.id,
    action: active ? 'staff.reactivated' : 'staff.deactivated',
    entityType: 'StaffUser',
    entityId: person.id,
    summary: person.name,
  });

  refresh();
  return { status: 'done', message: active ? `${person.name} is back.` : `${person.name} removed.` };
}

/**
 * Someone else's name and title, for the owner: a title can be set when
 * someone is invited, but people join before anyone has decided what to
 * call their job.
 */
export async function saveTeamMember(_previous: TeamState, formData: FormData): Promise<TeamState> {
  const staff = await requireStaffRole('owner');
  const name = formText(formData, 'name').slice(0, 120);
  const title = formText(formData, 'title').slice(0, 80) || null;
  const email = formText(formData, 'email').toLowerCase();
  if (name.length < 2) return { status: 'error', message: 'Add their name.' };
  if (!EMAIL.test(email)) return { status: 'error', message: 'Add a valid email address.' };

  const person = await db.staffUser.findUnique({
    where: { id: formText(formData, 'staffId') },
    select: { id: true, name: true, title: true, email: true, lastSeenAt: true, isActive: true },
  });
  if (!person) return { status: 'error', message: 'They are not on the team.' };
  const emailChanged = email !== person.email;
  if (name === person.name && title === person.title && !emailChanged) {
    return { status: 'done', message: 'Nothing changed.' };
  }
  if (emailChanged && !isStaffEmailAllowed(email)) {
    const domains = staffDomains();
    return {
      status: 'error',
      message: domains.length
        ? `Team members need an address ending ${domains.join(' or ')}.`
        : 'That address cannot sign in yet. In Vercel, add it to CONSOLE_STAFF_EMAILS, then try again.',
    };
  }

  try {
    await db.staffUser.update({ where: { id: person.id }, data: { name, title, email } });
  } catch (error) {
    if (isUniqueConflict(error)) {
      return { status: 'error', message: 'Someone on the team already uses that email.' };
    }
    throw error;
  }
  // Links already emailed went to the old address.
  if (emailChanged) await revokeMagicTokens('staff', person.id, ['invite', 'sign_in']);
  await recordAudit({
    actorType: 'staff',
    actorId: staff.id,
    action: 'staff.details_saved',
    entityType: 'StaffUser',
    entityId: person.id,
    summary: [
      name === person.name ? name : `${person.name} is now ${name}`,
      title ? title : null,
      emailChanged ? `email now ${email}` : null,
    ]
      .filter(Boolean)
      .join(', '),
  });

  // Someone who never signed in was waiting on an invitation to the old
  // address; this one goes to the right place.
  let note = '';
  if (emailChanged && person.isActive && !person.lastSeenAt) {
    const sent = await sendInvite({ id: person.id, name, email }, staff);
    note = sent.ok ? ` A new invitation went to ${email}.` : ` The new invitation did not send: ${sent.error}`;
  } else if (emailChanged) {
    note = ` They sign in with ${email} from now on.`;
  }

  refresh();
  return { status: 'done', message: `Saved.${note}` };
}

/** Anyone's own name and title. */
export async function saveProfile(_previous: TeamState, formData: FormData): Promise<TeamState> {
  const staff = await requireStaff();
  const name = formText(formData, 'name').slice(0, 120);
  const title = formText(formData, 'title').slice(0, 80) || null;
  if (name.length < 2) return { status: 'error', message: 'Add your name.' };

  if (name === staff.name && title === staff.title) return { status: 'done', message: 'Nothing changed.' };

  await db.staffUser.update({ where: { id: staff.id }, data: { name, title } });
  await recordAudit({
    actorType: 'staff',
    actorId: staff.id,
    action: 'staff.profile_saved',
    entityType: 'StaffUser',
    entityId: staff.id,
    summary: title ? `${name}, ${title}` : name,
  });

  refresh();
  return { status: 'done', message: 'Saved.' };
}

/**
 * What admins and members may do. Owners are not in the form: they can always
 * do everything, which is what keeps the team from locking itself out.
 */
export async function savePermissions(_previous: TeamState, formData: FormData): Promise<TeamState> {
  const staff = await requireStaffRole('owner');

  const next: RolePermissions = {
    admin: PERMISSION_KEYS.filter((key) => formData.get(`admin:${key}`) === 'on'),
    member: PERMISSION_KEYS.filter((key) => formData.get(`member:${key}`) === 'on'),
  };

  const current = await db.orgSettings.findUnique({
    where: { id: 'default' },
    select: { rolePermissions: true },
  });
  const before = readRolePermissions(current?.rolePermissions);

  const changes = CONFIGURABLE_ROLES.flatMap((role) =>
    PERMISSIONS.flatMap((permission) => {
      const had = before[role].includes(permission.key);
      const has = next[role].includes(permission.key);
      if (had === has) return [];
      return [`${ROLE_LABEL[role]} ${has ? 'can now' : 'can no longer'}: ${permission.label.toLowerCase()}`];
    }),
  );
  if (changes.length === 0) return { status: 'done', message: 'Nothing changed.' };

  await db.orgSettings.upsert({
    where: { id: 'default' },
    update: { rolePermissions: storedRolePermissions(next) },
    create: { id: 'default', rolePermissions: storedRolePermissions(next) },
  });
  await recordAudit({
    actorType: 'staff',
    actorId: staff.id,
    action: 'staff.permissions_changed',
    entityType: 'OrgSettings',
    entityId: 'default',
    summary: changes.join('; '),
    metadata: { before, after: next },
  });

  refresh();
  return { status: 'done', message: 'Saved. It applies straight away.' };
}
