import 'server-only';
import { db } from '@/lib/db';
import { consoleEnv } from '@/lib/console/env';
import { sendConsoleEmail } from '@/lib/console/mailer';
import { mailboxChangedEmail } from '@/lib/emails';
import { portalHref } from '@/lib/portal-path';

/**
 * Rule 15: when a mailbox's password is reset or a mailbox is removed, the
 * client's main contact is emailed who did it and when. A colleague quietly
 * taking over someone's mailbox is then not quiet, and neither is a stolen
 * session doing it. Staff resets and removals are told the same way as a
 * client's own.
 *
 * The email names the address and the person, never the password. It goes
 * even when the main contact did it themselves: if it was not them, that is
 * how they find out. A send that fails is logged by the mailer and does not
 * undo what was done.
 */
export async function tellMainContact(input: {
  clientId: string;
  serviceId: string;
  address: string;
  change: 'password_reset' | 'removed';
  by: { side: 'staff'; name: string } | { side: 'client'; name: string };
}): Promise<void> {
  try {
    const main = await db.clientContact.findFirst({
      where: { clientId: input.clientId, isPrimary: true, deletedAt: null, email: { not: null } },
      select: { id: true, name: true, email: true },
    });
    if (!main?.email) return;
    const when = new Date();
    await sendConsoleEmail({
      to: main.email,
      subject:
        input.change === 'password_reset'
          ? `The password for ${input.address} was reset`
          : `${input.address} was removed`,
      html: mailboxChangedEmail({
        name: main.name,
        address: input.address,
        change: input.change,
        who: input.by.side === 'staff' ? `${input.by.name} at Ubunifu` : input.by.name,
        when,
        url: `${consoleEnv.portalOrigin}${portalHref(`/portal/services/${input.serviceId}`)}`,
      }),
      template: input.change === 'password_reset' ? 'mailbox_password_reset' : 'mailbox_removed',
      entityType: 'ManagedService',
      entityId: input.serviceId,
    });
  } catch (error) {
    console.error('[mailbox-notice] the main contact could not be told', input.change, error);
  }
}
