import 'server-only';
import { db } from '@/lib/db';
import type { Prisma } from '@/generated/prisma/client';
import { can, type StaffActor } from './auth';
import { STAFF_LABEL } from './project-status';
import { ENQUIRY_STATUS_LABEL } from './enquiry-labels';

/**
 * One history, assembled from the two places it is actually recorded.
 *
 * AuditEvent answers "who changed this and when". EmailLog answers "did the
 * client ever get that link". Staff do not think of those as separate
 * questions, so the console does not show them as separate lists — they are
 * merged, newest first, and a failed send appears in the same stream as the
 * action that triggered it rather than in a table nobody opens.
 *
 * This is the reason the schema logs at all: if the email never arrived, the
 * record still knows it was meant to.
 */

export type ActivityTone = 'neutral' | 'good' | 'bad' | 'live';

export type ActivityItem = {
  id: string;
  at: Date;
  text: string;
  meta: string;
  note?: string | null;
  tone: ActivityTone;
};

/**
 * Every recorded action, said the way a person would say it. One list for the
 * activity feeds and the Activity page, so an action is named once and the
 * same everywhere.
 */
const ACTION_LABELS = {
  'client.created': 'Client added',
  'client.removed': 'Client removed',
  'project.removed': 'Project removed',
  'enquiry.removed': 'Enquiry removed',
  'enquiry.reopened': 'Enquiry opened again',
  'enquiry.restored': 'Enquiry brought back',
  'enquiry.service_line_set': 'Enquiry service line set',
  'client.invite.sent': 'Portal invitation sent',
  'client.invite.send_failed': 'Portal invitation failed to send',
  'client.invite.opened': 'Invitation opened',
  'client.invite.refused': 'Old setup link refused: the account was already set up',
  'client.account.activated': 'Client finished setting up their account',
  'client.setup_email.sent': 'Link to confirm their email sent',
  'client.setup_email.send_failed': 'Link to confirm their email failed to send',
  'client.setup_email.confirmed': 'Client confirmed their email',
  'client.setup_email.refused': 'Email from setup refused',
  'client.sign_in.success': 'Client signed in',
  'client.sign_in.failed': 'Client sign-in failed',
  'client.sign_in.locked': 'Client account locked after too many attempts',
  'client.sign_in.throttled': 'Too many sign-in links requested',
  'client.sign_in.link_sent': 'Sign-in link sent',
  'client.sign_in.link_send_failed': 'Sign-in link failed to send',
  'client.contact_restored': 'Contact brought back',
  'client.details_saved': 'Client details changed',
  'client.sign_in.rejected_at_use': 'Sign-in refused: access had been removed',
  'asset_request.list_sent': 'Emailed the client what we need',
  'asset_request.list_send_failed': 'List of what we need did not reach everyone',
  'review.asked': 'Review asked for',
  'review.send_failed': 'Review asked for, but not every email went out',
  'review.approved': 'Client approved a review',
  'review.changes_requested': 'Client asked for changes in a review',
  'client.password_reset.sent': 'Link to choose a new password sent',
  'client.password_reset.send_failed': 'Link to choose a new password failed to send',
  'client.password_reset.throttled': 'Too many password links requested',
  'client.password_reset.refused': 'New password refused: access had been removed',
  'client.password_reset': 'Client chose a new password',
  'client.email_change.noted': 'Old address told about the email change',
  'client.email_change.note_failed': 'Note about the email change failed to send',
  'client.sign_out': 'Client signed out',
  'client.session.replaced': 'Signed out when someone else opened their link on the same browser',
  'staff.sign_in.success': 'Signed in',
  'staff.sign_in.link_sent': 'Sign-in link sent',
  'staff.sign_in.send_failed': 'Sign-in link failed to send',
  'staff.sign_out': 'Signed out',
  'enquiry.status_changed': 'Enquiry updated',
  'enquiry.note_saved': 'Note added to an enquiry',
  'enquiry.followed_up': 'Enquiry added to from the chat',
  'project.status_changed': 'Project moved',
  'line_item.created': 'Fee added',
  'line_item.saved': 'Fee updated',
  'line_item.removed': 'Fee removed',
  'document.details_saved': 'Document details changed',
  'document.withdrawn': 'Document withdrawn',
  'document.signer_chosen': 'Signer chosen',
  'document.discarded': 'Draft document discarded',
  'document.send_failed': 'Document email failed to send',
  'document.copilot_turn': 'Assistant used',
  'document.copilot_failed': 'Assistant failed',
  'document.copilot_reset': 'Assistant thread started afresh',
  'staff.invited': 'Team member invited',
  'staff.invite.send_failed': 'Team invitation failed to send',
  'staff.role_changed': 'Team member role changed',
  'staff.deactivated': 'Team member removed',
  'staff.reactivated': 'Team member restored',
  'staff.profile_saved': 'Profile updated',
  'staff.permissions_changed': 'Permissions changed',
  'client.contact_made_main': 'Main contact changed',
  'client.password_changed': 'Client changed their password',
  'client.password_change.failed': 'Password change refused: the current password was wrong',
  'client.reauth_failed': 'Password asked for again was wrong',
  'ticket.client_replied': 'Client replied to a request',
  'client.contact_added': 'Contact added',
  'staff.details_saved': 'Team member details changed',
  'client.contact_access_on': 'Portal access turned on',
  'client.contact_access_off': 'Portal access turned off',
  'client.restored': 'Client brought back',
  'project.restored': 'Project brought back',
  'client.contact_removed': 'Contact removed',
  'client.contact_saved': 'Contact details changed',
  'client.profile_saved': 'Contact details updated',
  'deliverable.assigned': 'Task assigned',
  'asset_request.assigned': 'Client item assigned',
  'project.owner_changed': 'Project lead changed',
  'deliverable.completed': 'Task done',
  'deliverable.reopened': 'Task reopened',
  'asset_request.status_changed': 'Client item updated',
  'asset_request.answered': 'Client answered',
  'project.details_saved': 'Project details changed',
  'phase.added': 'Phase added',
  'phase.saved': 'Phase changed',
  'phase.removed': 'Phase removed',
  'deliverable.added': 'Task added',
  'deliverable.renamed': 'Task changed',
  'deliverable.removed': 'Task removed',
  'asset_request.added': 'Added to what we need from the client',
  'asset_request.saved': 'Request to the client changed',
  'asset_request.removed': 'Request to the client removed',
  'brand_kit.saved': 'Brand kit saved',
  'client.setup_link.created': 'Setup link made',
  'asset.uploaded': 'Client sent a file',
  'asset.removed': 'File taken off a client item',
  'invoice.created': 'Invoice created',
  'invoice.draft_saved': 'Draft invoice changed',
  'invoice.corrected': 'Invoice corrected',
  'invoice.sent': 'Invoice sent',
  'invoice.send_failed': 'Invoice email failed to send',
  'invoice.voided': 'Invoice voided',
  'payment.recorded': 'Payment recorded',
  'payment.reversed': 'Payment reversed',
  'refund.recorded': 'Refund recorded',
  'refund.cancelled': 'Refund cancelled',
  'cost.recorded': 'Cost added',
  'cost.changed': 'Cost changed',
  'cost.removed': 'Cost removed',
  'cost.bill_attached': 'Bill attached to a cost',
  'cost.bill_removed': 'Bill taken off a cost',
  'regular_cost.saved': 'Regular cost saved',
  'regular_cost.stopped': 'Regular cost stopped',
  'regular_cost.restarted': 'Regular cost started again',
  'exchange_rate.saved': 'Exchange rate saved',
  'income.recorded': 'Income added',
  'income.changed': 'Income changed',
  'income.removed': 'Income removed',
  'product.added': 'Product added',
  'product.renamed': 'Product renamed',
  'product.stopped': 'Product stopped',
  'product.restarted': 'Product offered again',
  'renewal.skipped': 'Renewal period skipped',
  'renewal.brought_back': 'Skipped renewal brought back',
  'refund.sent': 'Refund note sent',
  'refund.send_failed': 'Refund note email failed to send',
  'project_update.drafted': 'Update drafted',
  'project_update.edited': 'Draft update changed',
  'project_update.discarded': 'Draft update discarded',
  'project_update.sent': 'Update sent to the client',
  'project_update.send_failed': 'Update published, but not every email went out',
  'project_update.published': 'Update published to the portal',
  'project_update.taken_down': 'Update taken down from the portal',
  'project_update.put_back': 'Update put back in the portal',
  'document.created': 'Document started',
  'document.version_saved': 'Document edited',
  'document.sent': 'Sent for signature',
  'document.resent': 'Signing link emailed again',
  'document.link_shared': 'Link to sign made, to share by hand',
  'document_defaults.saved': 'Standard sections for documents changed',
  'review.link_shared': 'Link to answer a review made, to share by hand',
  'document.resend_failed': 'Signing link failed to send again',
  'document.signed': 'Document signed',
  'document.signed_copy.send_failed': 'Signed copy failed to send',
  'document.declined': 'Client declined a document',
  'document.changes_requested': 'Client asked for changes',
  'document.fresh_copy_asked': 'Client asked for a fresh copy to sign',
  'document.wording_suggested': 'Client suggested their own wording',
  'document.suggestion_used': 'Next version started from their wording',
  'document.suggestion_set_aside': 'Their suggested wording set aside',
  'document.hash_mismatch': 'Signature refused: the document had changed',
  'ticket.raised': 'New request from a client',
  'ticket.replied': 'Reply sent',
  'post.created': 'Post started',
  'post.saved': 'Post edited',
  'post.published': 'Post published',
  'post.scheduled': 'Post scheduled',
  'post.unpublished': 'Post taken down',
  'post.archived': 'Post archived',
  'post.restored': 'Post brought back',
  'media.uploaded': 'Image uploaded',
  'media.removed': 'Image removed',
  'settings.billing_saved': 'Billing details changed',
  'assistant.failed': 'Assistant could not answer',
  'assistant.declined': 'Assistant declined a question',
  'assistant.plan_confirmed': 'Copilot plan carried out',
  'assistant.site_cap_reached': 'Website chat paused for now',
  'acknowledgement.cap_reached': 'Confirmation emails paused for the day',
  'team_notice.cap_reached': 'Team email alerts paused for the day',
  'writer.created': 'Writer added',
  'writer.updated': 'Writer details changed',
  'writer.archived': 'Writer taken off the list',
  'writer.restored': 'Writer back on the list',
  'receipt.sent': 'Receipt sent',
  'receipt.send_failed': 'Receipt email failed to send',
  'invoice.issued': 'Invoice issued',
  'project.created': 'Project started',
  'staff.owner_created': 'Owner account created',
  'staff.sign_in.refused': 'Sign-in refused',
  'staff.sign_in.rejected_at_use': 'Sign-in refused: access had been removed',
  'staff.sign_in.throttled': 'Too many sign-in links requested',
  'ticket.triaged': 'Request sorted',
  'ticket.note_added': 'Internal note added',
  'copilot.instructions_saved': 'Copilot instructions changed',
  'copilot.note_saved': 'Copilot asked to keep something in mind',
  'copilot.note_removed': 'Copilot note removed',
  'assistant.plan_proposed': 'Copilot laid out a plan',
  'assistant.plan_discarded': 'Copilot plan discarded',
  'invoice.overdue_notice_recorded': 'Overdue notice recorded',
  'invoice.reminders_held': 'Overdue reminders held',
  'invoice.reminders_resumed': 'Overdue reminders let go again',
  'project.hosting_linked': 'Hosting linked',
  'project.hosting_unlinked': 'Hosting link removed',
  'project.hosting_paused': 'Hosting paused',
  'project.hosting_pause_failed': 'Hosting pause failed',
  'project.hosting_resumed': 'Hosting resumed',
  'project.hosting_resume_failed': 'Hosting resume failed',
  'settings.hosting_saved': 'Hosting limits changed',
  'settings.storefront_saved': 'Storefront address changed',
  'service.created': 'Service added',
  'service.updated': 'Service changed',
  'service.removed': 'Service removed',
  'service.storefront_updated': 'Storefront service updated',
  'service.dns_record_added': 'DNS record added',
  'service.dns_record_changed': 'DNS record changed',
  'service.dns_record_removed': 'DNS record removed',
  'service.registrar_facts_used': 'Domain updated from the registrar',
  'service.self_service_changed': 'Who looks after a service changed',
  'service.linked': 'Website linked',
  'service.unlinked': 'Website unlinked',
  'service.stopped': 'Service stopped',
  'service.stop_failed': 'Service stop failed',
  'service.resumed': 'Service resumed',
  'service.resume_failed': 'Service resume failed',
  'hosting_account.created': 'Hosting account created',
  'hosting_account.linked': 'Hosting account linked',
  'hosting_account.failed': 'Hosting account could not be set up',
  'hosting_account.suspended': 'Hosting account suspended',
  'hosting_account.suspend_failed': 'Hosting account suspension failed',
  'hosting_account.resumed': 'Hosting account resumed',
  'hosting_account.resume_failed': 'Hosting account resume failed',
  'hosting_account.plan_changed': 'Hosting plan changed',
  'hosting_account.removed': 'Hosting account removed',
  'hosting_account.session_opened': 'cPanel opened',
  'service.team_alerted': 'Team told',
  'mailbox.created': 'Mailbox added',
  'mailbox.password_reset': 'Mailbox password reset',
  'mailbox.quota_changed': 'Mailbox storage changed',
  'mailbox.sign_in_changed': 'Mailbox sign-in changed',
  'mailbox.removed': 'Mailbox removed',
  'contact.services_access_changed': 'Permission to manage services changed',
} satisfies Record<string, string>;

/** Every action recordAudit accepts: an action without a label fails to compile. */
export type AuditAction = keyof typeof ACTION_LABELS;

/** An action's label, or its code made readable for lines written before it had one. */
export function actionLabel(action: string): string {
  return (ACTION_LABELS as Record<string, string>)[action] ?? action.replace(/[._]/g, ' ');
}

/**
 * Stage and state names as they are stored, read out as the pages name them.
 * Summaries keep the stored names, which never change; the words can.
 */
const STATE_WORDS: Record<string, Record<string, string>> = {
  'project.status_changed': STAFF_LABEL,
  'enquiry.status_changed': ENQUIRY_STATUS_LABEL,
};

/** A line's summary with stored names read out, as a page shows it. */
export function readableSummary(action: string, summary: string): string {
  const words = STATE_WORDS[action];
  const said = words
    ? summary.replace(/\b[a-z]+(?:_[a-z]+)*\b/g, (word) => words[word] ?? word)
    : summary;
  // Older lines were written with dashes; they read the same with a colon.
  return said.replace(/\s+[—–]\s+/g, ': ');
}

/** Enum-ish action strings turned into something a person would say. */
function describeAudit(action: string, summary: string | null): string {
  const base = actionLabel(action);
  return summary ? `${base}: ${readableSummary(action, summary)}` : base;
}

function auditTone(action: string): ActivityTone {
  if (action.includes('failed') || action.includes('locked') || action.includes('rejected')) {
    return 'bad';
  }
  if (action.includes('voided') || action.includes('reversed') || action.includes('declined')) {
    return 'bad';
  }
  if (action.includes('hash_mismatch')) return 'bad';
  if (action.endsWith('hosting_paused')) return 'bad';
  if (action.endsWith('hosting_resumed')) return 'good';
  if (action === 'hosting_account.suspended') return 'bad';
  if (action === 'hosting_account.resumed') return 'good';
  if (action === 'service.stopped') return 'bad';
  if (action === 'service.resumed') return 'good';
  if (action === 'hosting_account.removed' || action === 'mailbox.removed') return 'bad';
  if (action.endsWith('.signed') || action.endsWith('.published') || action.endsWith('.uploaded')) {
    return 'good';
  }
  if (action.includes('send_failed')) return 'bad';
  if (
    action.includes('activated') ||
    action.includes('completed') ||
    action.startsWith('payment.recorded')
  ) {
    return 'good';
  }
  if (action.includes('sent') || action.includes('created')) return 'live';
  return 'neutral';
}

/**
 * Entity ids that belong to one client, so the client's page can show the
 * history of its projects and people as well as of the client row itself.
 */
export async function activityForClient(
  staff: StaffActor,
  clientId: string,
  limit = 40,
): Promise<ActivityItem[]> {
  const [contacts, projects, invoices, services] = await Promise.all([
    db.clientContact.findMany({ where: { clientId }, select: { id: true } }),
    db.project.findMany({ where: { clientId }, select: { id: true } }),
    can(staff, 'invoices')
      ? db.invoice.findMany({ where: { clientId }, select: { id: true } })
      : [],
    // Opening a client's cPanel is recorded on the service, and shows here.
    can(staff, 'services')
      ? db.managedService.findMany({ where: { clientId }, select: { id: true } })
      : [],
  ]);

  const ids = [
    clientId,
    ...contacts.map((c) => c.id),
    ...projects.map((p) => p.id),
    ...invoices.map((i) => i.id),
    ...services.map((s) => s.id),
  ];

  return activityFor(staff, ids, limit);
}

/** Lines about invoices and payments, about prices, and about costs. */
const BILLING_ACTIONS = ['invoice.', 'payment.', 'receipt.', 'refund.'];
const FEE_ACTIONS = ['line_item.'];
const FINANCE_ACTIONS = ['cost.', 'regular_cost.', 'exchange_rate.', 'income.', 'product.'];

/**
 * The kinds of line that carry amounts this person is not allowed to see,
 * as action prefixes. Left out wherever the record is shown to them.
 */
function moneyActionsHiddenFrom(staff: StaffActor): string[] {
  const billing = can(staff, 'invoices');
  const fees = billing || can(staff, 'fees');
  return [
    ...(billing ? [] : BILLING_ACTIONS),
    ...(fees ? [] : FEE_ACTIONS),
    ...(can(staff, 'finance') ? [] : FINANCE_ACTIONS),
  ];
}

export const actionStartsWith = (prefixes: string[]): Prisma.AuditEventWhereInput => ({
  OR: prefixes.map((prefix) => ({ action: { startsWith: prefix } })),
});

/** Lines about documents, for those who do not handle them. */
const DOCUMENT_ACTIONS = ['document.', 'document_defaults.'];
/** Lines about clients' hosting, email and domains, for those who may not see them. */
const SERVICE_ACTIONS = ['service.', 'hosting_account.', 'mailbox.'];
/** Emails that carry amounts, and emails about documents, by template. */
const MONEY_EMAILS = ['invoice_', 'receipt_', 'refund_', 'overdue_reminder_'];
const DOCUMENT_EMAILS = ['document_'];
/** The emails to a main contact about a mailbox, their hosting or their website: the address, domain or site is in the subject. */
const SERVICE_EMAILS = ['mailbox_', 'hosting_account_', 'website_'];

/**
 * What this person may not see of the record: lines by action prefix, and
 * emails by template prefix. Amounts need the money permissions, documents
 * the documents one. Every screen that shows the record uses this.
 */
export function hiddenFrom(staff: StaffActor): { actions: string[]; emails: string[] } {
  const mayDocs = can(staff, 'documents');
  return {
    actions: [
      ...moneyActionsHiddenFrom(staff),
      ...(mayDocs ? [] : DOCUMENT_ACTIONS),
      ...(can(staff, 'services') ? [] : SERVICE_ACTIONS),
      // The server connection is an owner's page, and so are its lines.
      ...(staff.role === 'owner' ? [] : ['settings.hosting_saved', 'settings.storefront_saved']),
    ],
    emails: [
      ...(can(staff, 'invoices') ? [] : MONEY_EMAILS),
      ...(mayDocs ? [] : DOCUMENT_EMAILS),
      ...(can(staff, 'services') ? [] : SERVICE_EMAILS),
    ],
  };
}

export const templateStartsWith = (prefixes: string[]): Prisma.EmailLogWhereInput => ({
  OR: prefixes.map((prefix) => ({ template: { startsWith: prefix } })),
});

/** Who did each thing, by name: there is more than one of us, and of them. */
export async function whoDid(
  audits: { actorType: string; actorId: string | null }[],
): Promise<(audit: { actorType: string; actorId: string | null }) => string> {
  const idsOf = (type: string) => [
    ...new Set(audits.flatMap((a) => (a.actorType === type && a.actorId ? [a.actorId] : []))),
  ];
  const [staffIds, contactIds] = [idsOf('staff'), idsOf('client_contact')];
  const [staff, contacts] = await Promise.all([
    staffIds.length
      ? db.staffUser.findMany({ where: { id: { in: staffIds } }, select: { id: true, name: true } })
      : [],
    contactIds.length
      ? db.clientContact.findMany({
          where: { id: { in: contactIds } },
          select: { id: true, name: true, client: { select: { name: true } } },
        })
      : [],
  ]);
  const names = new Map([
    ...staff.map((person) => [person.id, person.name] as const),
    ...contacts.map((person) => [person.id, `${person.name}, ${person.client.name}`] as const),
  ]);
  return (audit) =>
    audit.actorType === 'staff'
      ? ((audit.actorId && names.get(audit.actorId)) ?? 'Someone on the team')
      : audit.actorType === 'client_contact'
        ? ((audit.actorId && names.get(audit.actorId)) ?? 'The client')
        : 'System';
}

/**
 * What happened to these records, and the emails sent about them. Lines this
 * person may not see are left out: amounts without the money permissions,
 * documents without the documents one.
 */
export async function activityFor(
  staff: StaffActor,
  entityIds: string[],
  limit = 40,
): Promise<ActivityItem[]> {
  if (entityIds.length === 0) return [];
  const hidden = hiddenFrom(staff);

  const [audits, emails] = await Promise.all([
    db.auditEvent.findMany({
      where: {
        entityId: { in: entityIds },
        ...(hidden.actions.length ? { NOT: actionStartsWith(hidden.actions) } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        action: true,
        summary: true,
        actorType: true,
        actorId: true,
        createdAt: true,
      },
    }),
    db.emailLog.findMany({
      where: {
        entityId: { in: entityIds },
        ...(hidden.emails.length ? { NOT: templateStartsWith(hidden.emails) } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        toAddress: true,
        subject: true,
        status: true,
        error: true,
        createdAt: true,
        sentAt: true,
      },
    }),
  ]);

  const who = await whoDid(audits);
  const items: ActivityItem[] = [
    ...audits.map((audit) => ({
      id: `audit-${audit.id}`,
      at: audit.createdAt,
      text: describeAudit(audit.action, audit.summary),
      meta: who(audit),
      tone: auditTone(audit.action),
    })),
    ...emails.map((email) => ({
      id: `email-${email.id}`,
      at: email.createdAt,
      // "sent" means the email service accepted it, which is all we can know —
      // not that it reached an inbox.
      text:
        email.status === 'sent'
          ? `Email sent to ${email.toAddress}`
          : `Email to ${email.toAddress} failed`,
      meta: email.subject,
      note: email.status === 'sent' ? null : email.error,
      tone: (email.status === 'sent' ? 'good' : 'bad') as ActivityTone,
    })),
  ];

  return items.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
}
