import 'server-only';
import { db } from '@/lib/db';
import type { Prisma, TicketKind } from '@/generated/prisma/client';
import { recordAudit, type ClientActor } from './auth';
import { consoleEnv } from './env';
import { ticketRaisedEmail } from '@/lib/emails';
import { retryOnConflict } from './conflict';
import { alertTeam } from './alerts';
import { TICKET_KIND_LABEL } from './tickets';
import { businessYear, nextInSequence } from './sequence';

/**
 * A client asking us for something, from the requests form or from the
 * portal assistant. Both land in the same queue by the same path.
 *
 * The request is written before anyone is emailed. A mail outage delays the
 * alert; it never loses a request somebody took the trouble to write.
 */

/** TCK-2026-014, on the same rule as every other reference here. */
async function nextTicketReference(tx: Prisma.TransactionClient, now = new Date()) {
  const prefix = `TCK-${businessYear(now)}-`;
  const taken = await tx.ticket.findMany({
    where: { reference: { startsWith: prefix } },
    select: { reference: true },
  });
  return nextInSequence(prefix, taken.map((row) => row.reference));
}

export async function createTicket(input: {
  actor: ClientActor;
  kind: TicketKind;
  subject: string;
  body: string;
  project: { id: string; name: string } | null;
  /** The service it is about, already checked to be this client's. */
  service?: { id: string; label: string } | null;
  /** Said in the audit line and the alert, e.g. "the portal assistant". */
  via?: string;
}) {
  const { actor, kind, subject, body, project } = input;
  const service = input.service ?? null;

  const ticket = await retryOnConflict(() => db.$transaction(async (tx) => {
    const reference = await nextTicketReference(tx);
    return tx.ticket.create({
      data: {
        reference,
        clientId: actor.clientId,
        projectId: project?.id ?? null,
        managedServiceId: service?.id ?? null,
        openedById: actor.id,
        kind,
        subject,
        messages: {
          create: { actorType: 'client_contact', actorId: actor.id, body },
        },
      },
      select: { id: true, reference: true },
    });
  }));

  await recordAudit({
    actorType: 'client_contact',
    actorId: actor.id,
    action: 'ticket.raised',
    entityType: 'Ticket',
    entityId: ticket.id,
    summary: `${ticket.reference}: ${subject}${input.via ? ` (from ${input.via})` : ''}`,
  });

  // Our own alert, like the other client alerts: the project's owner is
  // copied when their role can open requests, and a reply reaches the client.
  // The request is already safe; this failing is our problem.
  const owner = project
    ? ((
        await db.project.findUnique({
          where: { id: project.id },
          select: { owner: { select: { email: true, isActive: true, role: true } } },
        })
      )?.owner ?? null)
    : null;
  await alertTeam({
    owner,
    need: 'requests',
    subject: `[${ticket.reference}] ${subject}`,
    html: ticketRaisedEmail({
      reference: ticket.reference,
      clientName: actor.clientName,
      from: actor.name,
      fromEmail: actor.email,
      label: TICKET_KIND_LABEL[kind] ?? kind,
      subject,
      body,
      projectName: [project?.name, service?.label].filter(Boolean).join(' · ') || null,
      url: `${consoleEnv.adminOrigin}/requests/${ticket.reference}`,
    }),
    template: 'ticket_raised',
    entityType: 'Ticket',
    entityId: ticket.id,
    replyTo: actor.email,
  });

  return ticket;
}
