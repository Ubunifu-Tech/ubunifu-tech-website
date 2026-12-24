/**
 * What a mailbox's address and owner may be, and what the registrar's
 * codes mean in words. No database and no registrar: a check script runs
 * these as they are.
 */

export const MAILBOX_STATUS: Record<string, { word: string; tone: 'good' | 'neutral' | 'bad' }> = {
  EXECUTING: { word: 'Being made', tone: 'neutral' },
  COMPLETED: { word: 'Ready', tone: 'good' },
  FAILED: { word: 'Failed', tone: 'bad' },
};
export const mailboxStatus = (status: string) => MAILBOX_STATUS[status] ?? { word: 'Unknown', tone: 'neutral' as const };

/**
 * What the registrar may want agreed to before a plan or trial is used.
 * One it names that is not here is never agreed to on anyone's behalf: the
 * mailbox is refused instead.
 */
export const MAILBOX_CONSENT: Record<string, string> = {
  FREETRIAL_AUTORENEW: 'This starts a free trial. When it ends the plan renews by itself and the card on the account is charged, unless it is cancelled first.',
};

export type MailboxField = 'local' | 'firstName' | 'lastName' | 'agreed';
export type MailboxInput = { ok: true; address: string; firstName: string; lastName: string } | { ok: false; message: string; field: MailboxField };

const clean = (value: string) => value.replace(/\s+/g, ' ').trim();

/** Reads what was typed for a new mailbox on `domain`. The part before the @ only: the domain is never typed. */
export function readMailbox(typed: { local: string; firstName: string; lastName: string }, domain: string): MailboxInput {
  const local = typed.local.trim().toLowerCase();
  if (!local) return { ok: false, message: 'Type the address.', field: 'local' };
  if (local.includes('@')) return { ok: false, message: 'Type only the part before the @.', field: 'local' };
  if (local.length > 64 || !/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(local) || /[._-]{2}/.test(local)) {
    return { ok: false, message: 'Use letters, numbers, dots and hyphens only.', field: 'local' };
  }
  const firstName = clean(typed.firstName);
  const lastName = clean(typed.lastName);
  if (!firstName || firstName.length > 60) return { ok: false, message: 'Type a first name.', field: 'firstName' };
  if (!lastName || lastName.length > 60) return { ok: false, message: 'Type a last name.', field: 'lastName' };
  return { ok: true, address: `${local}@${domain}`, firstName, lastName };
}
