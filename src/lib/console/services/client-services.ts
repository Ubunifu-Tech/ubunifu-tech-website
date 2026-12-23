import 'server-only';
import { db } from '@/lib/db';
import type { ClientActor } from '@/lib/console/auth';
import { liveInvoice } from '@/lib/console/live';
import { formatShortDate, numbers } from '@/lib/console/money';
import {
  isStorefront,
  NEEDS_CLIENT,
  SERVICE_KIND_LABEL,
  stoppedSentence,
  type ServiceState,
} from '@/lib/console/service-rules';
import { storefrontUrl } from './storefront';
import { renewsOn, ROW, storedState } from './managed-services';

/**
 * A client's own services, as the portal shows them. Kept apart from the
 * console's functions, which are for staff; both use the same pure rules
 * (service-rules.ts).
 *
 * A service is found by its id AND the signed-in contact's own client, in
 * one query, never by a domain or an address from the request. Anything else
 * is "not found", so a guessed id learns nothing.
 *
 * The portal changes nothing about a service. What a client bought in the
 * hosting shop is theirs to manage there; everything else Ubunifu looks
 * after, and a client asks for a change with a request.
 *
 * Neither assistant imports this; scripts/check-services.mts fails if one does.
 */

// ── Reading ─────────────────────────────────────────────────────────────────

/** A service as a client is shown it in a list: nothing about the fee or what runs it. */
export type ClientServiceRow = {
  id: string;
  kind: string;
  kindWord: string;
  name: string;
  state: ServiceState;
  renews: Date | null;
  lookedAfter: string;
  /** Bought in the hosting shop, and managed there by the client. */
  inShop: boolean;
};

type StoredRow = Awaited<ReturnType<typeof storedRows>>[number];

/** This client's services in use, from what is stored. */
async function storedRows(clientId: string) {
  return numbers(
    await db.managedService.findMany({
      where: { clientId, isActive: true, client: { deletedAt: null } },
      orderBy: [{ kind: 'asc' }, { label: 'asc' }],
      select: ROW,
    }),
  );
}

function toClientRow(row: StoredRow, now: Date): ClientServiceRow {
  const inShop = isStorefront(row);
  return {
    id: row.id,
    kind: row.kind,
    kindWord: inShop ? (row.kind === 'email' ? 'Business email' : 'Hosting and email') : (SERVICE_KIND_LABEL[row.kind] ?? row.kind),
    name: row.identifier ?? row.label,
    state: storedState(row, now),
    renews: renewsOn(row),
    lookedAfter: inShop ? 'You, in the hosting shop' : 'Ubunifu',
    inShop,
  };
}

/** The Services list and Home's table: this client's services, from what is stored. */
export async function clientServiceList(contact: ClientActor, now = new Date()): Promise<ClientServiceRow[]> {
  const rows = await storedRows(contact.clientId);
  return rows.map((row) => toClientRow(row, now));
}

/** How many of this client's services need them, for the number beside Services. */
export function needingClient(rows: readonly ClientServiceRow[]): number {
  return rows.filter((row) => NEEDS_CLIENT.includes(row.state.key)).length;
}

/** A line for Home's Needs you: a service that needs the client to act. */
export type ServiceNeed = { key: string; href: string; title: string; detail: string; urgent: boolean };

/**
 * What the client's services need of them, from what is stored: a website
 * that is stopped, with the invoice it waits on, and a renewal that has
 * passed.
 */
export async function clientServiceNeeds(contact: ClientActor, rows: readonly ClientServiceRow[]): Promise<ServiceNeed[]> {
  const needs: ServiceNeed[] = [];
  for (const row of rows) {
    const href = `/services/${row.id}`;
    if (row.state.key === 'stopped') {
      const billed = await db.managedService.findFirst({
        where: { id: row.id, clientId: contact.clientId },
        select: { lineItemId: true, project: { select: { id: true, deletedAt: true } } },
      });
      const project = billed?.project && !billed.project.deletedAt ? billed.project.id : null;
      const invoice = await invoiceToPay(contact.clientId, billed?.lineItemId ?? null, project);
      needs.push({
        key: `service-${row.id}`,
        href: invoice ? `/invoices/${invoice.number}` : href,
        title: `${row.name} is stopped`,
        detail: invoice ? `Paying ${invoice.number} brings it back` : 'Nothing has been deleted',
        urgent: true,
      });
    } else if (row.state.key === 'past_renewal') {
      needs.push({
        key: `service-${row.id}`,
        href,
        title: row.kind === 'domain' ? `${row.name} is past its renewal date` : `${row.kindWord} for ${row.name} is past its renewal date`,
        detail: row.renews ? `It was due ${formatShortDate(row.renews)}` : 'Its renewal has passed',
        urgent: true,
      });
    }
  }
  return needs;
}

export type ClientServiceDetail = {
  row: ClientServiceRow;
  kind: string;
  /** For a domain: who it is registered to, where, and whether it renews by itself. One in the client's own account names no registrar. */
  domain: { registrant: string | null; registrar: string | null; autoRenew: boolean; expires: Date | null } | null;
  state: ServiceState;
  /** The invoice to pay when a website is stopped, if one is unpaid. */
  invoice: { number: string } | null;
  /**
   * For a website or app: what the client may read of it. Never the
   * platform, its ids or an address on the platform's own domain.
   */
  website: { address: string | null; lastUpdated: Date | null; stopped: string | null } | null;
  /**
   * For one bought in the hosting shop: its address, null when none is set.
   * What they bought is theirs to read there; the console's note of it is not shown.
   */
  shop: { url: string | null } | null;
};

/**
 * One of this client's services, for its page, from what is stored. Null
 * when it is not this client's, which the page shows as not found.
 */
export async function clientServiceDetail(contact: ClientActor, serviceId: string, now = new Date()): Promise<ClientServiceDetail | null> {
  const found = await db.managedService.findFirst({
    where: { id: serviceId, clientId: contact.clientId, isActive: true, client: { deletedAt: null } },
    select: ROW,
  });
  if (!found) return null;
  const row = numbers(found);
  const listed = toClientRow(row, now);
  const state = listed.state;
  const isApp = row.kind === 'website' || row.kind === 'app';
  const [shopUrl, invoice] = await Promise.all([
    listed.inShop ? storefrontUrl() : null,
    isApp && state.key === 'stopped'
      ? invoiceToPay(contact.clientId, row.lineItem?.id ?? null, row.project && !row.project.deletedAt ? row.project.id : null)
      : null,
  ]);
  const parts = row.hostedApps.filter((part) => part.role !== 'database');
  const stoppedAt = parts
    .filter((part) => part.status === 'stopped' && part.stoppedAt)
    .reduce<Date | null>((first, part) => (!first || part.stoppedAt! < first ? part.stoppedAt : first), null);
  const lastUpdated = parts.reduce<Date | null>((last, part) => (part.lastDeployAt && (!last || part.lastDeployAt > last) ? part.lastDeployAt : last), null);
  return {
    row: { ...listed, state },
    kind: row.kind,
    domain:
      row.kind === 'domain'
        ? { registrant: row.registrant, registrar: row.registrarShopperId ? null : row.provider, autoRenew: row.autoRenew, expires: row.renewsAt }
        : null,
    state,
    invoice,
    website: isApp
      ? {
          address: clientAddress(parts.find((part) => part.role === 'site')?.address ?? null),
          lastUpdated,
          stopped: state.key === 'stopped' ? stoppedSentence(stoppedAt, invoice?.number ?? null) : null,
        }
      : null,
    shop: listed.inShop ? { url: shopUrl } : null,
  };
}

/** An address the client may see: none on a platform's own domain, which would name it. */
function clientAddress(address: string | null): string | null {
  if (!address) return null;
  return /(\.|^)(vercel\.app|vercel\.com|railway\.app|up\.railway\.app)(\/|$)/i.test(address.replace(/^https?:\/\//, '')) ? null : address;
}

/**
 * The unpaid invoice a stopped service is waiting on: the oldest
 * that bills its own fee, or for a website any on its project, as the rule
 * for stopping reads it. Never another invoice of the client's: paying that
 * one would not be what brings this back. Null when none is unpaid, and the
 * page then says to ask us.
 */
async function invoiceToPay(clientId: string, lineItemId: string | null, projectId: string | null = null) {
  const either = [
    ...(lineItemId ? [{ lines: { some: { lineItemId } } }] : []),
    // A website or app counts any invoice on its project too (decision 5).
    ...(projectId ? [{ projectId }] : []),
  ];
  if (either.length === 0) return null;
  return db.invoice.findFirst({
    where: {
      clientId,
      ...liveInvoice,
      status: { in: ['sent', 'overdue', 'part_paid'] },
      OR: either,
    },
    orderBy: { dueAt: 'asc' },
    select: { number: true },
  });
}
