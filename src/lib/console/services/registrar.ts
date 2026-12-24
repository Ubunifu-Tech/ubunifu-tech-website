import 'server-only';
import { db } from '@/lib/db';
import { can, recordAudit, type StaffActor } from '@/lib/console/auth';
import { protectedDomains } from '@/lib/console/integrations';
import type { RegistrarDomain } from '@/lib/console/integrations/godaddy';
import { REGISTRARS, registrarFor, type Registrar, type RegistrarId } from '@/lib/console/integrations/registrars';
import { NO_PERMISSION } from '@/lib/console/permissions';
import { formatShortDate, toDateInputValue } from '@/lib/console/money';
import {
  describeDnsRecord,
  dnsRecordEditable,
  readDnsRecord,
  sortDnsRecords,
  type DnsField,
  type DnsRecord,
} from '@/lib/console/dns-rules';
import { domainProblem, isProtectedDomain, normaliseDomain } from '@/lib/console/service-rules';
import { forAction } from './managed-services';

/**
 * A client's domain at the registrar: how it stands there, and its DNS
 * records, read as the page opens and changed one record at a time. The
 * registrar is the truth; nothing about a record is stored here.
 *
 * There are two registrars, and a name's ending says which is asked: the one
 * for .tz names, GoDaddy for the rest (integrations/registrars.ts). Which
 * domain a service means is its own `identifier`, and a registrar answers
 * only for domains in our one account there, so a service for a name we do
 * not hold there shows nothing and can change nothing. Our own domains
 * (PROTECTED_DOMAINS, ours by default) are refused before the registrar
 * is asked: a slip there takes this console and our mail down.
 *
 * Staff who manage services may read and change records; each change is one
 * line in Activity. Nothing here spends money or moves a domain. The console
 * assistant can reach none of it; a check fails if it tries.
 */

/** Said when a change is asked for on one of our own domains. */
export const OWN_DOMAIN = 'That domain is ours. Its records are changed at the registrar itself, never from here.';
const GONE = 'That service no longer exists.';
const NOT_A_DOMAIN = 'That service is not a domain name.';
const mayManage = (staff: StaffActor) => can(staff, 'services');
const guarded = (domain: string) => isProtectedDomain(domain, protectedDomains());

export type RegistrarView =
  /** No token: the page says nothing about a registrar. */
  | { kind: 'off' }
  /** Ours: never read or changed from here. */
  | { kind: 'protected' }
  /** The registrar has no such domain in our account. */
  | { kind: 'elsewhere'; domain: string }
  | { kind: 'problem'; domain: string; message: string }
  | {
      kind: 'held';
      /** Which registrar answered, by the name a service carries for it. */
      registrar: string;
      domain: RegistrarDomain;
      /** Whether its records here are the ones in use. */
      ownDns: boolean;
      records: (DnsRecord & { editable: boolean })[] | null;
      /** Why the records could not be read, when they could not. */
      recordsProblem: string | null;
      /** What the service's own record says differently, if anything. */
      differs: { expires: boolean; autoRenew: boolean };
    };

type Row = NonNullable<Awaited<ReturnType<typeof forAction>>>;

/** The domain a domain service means, or null when it names none. */
function domainOf(row: Pick<Row, 'kind' | 'identifier'>): string | null {
  if (row.kind !== 'domain' || !row.identifier) return null;
  const domain = normaliseDomain(row.identifier);
  return domainProblem(domain) ? null : domain;
}

const sameDay = (a: Date | null, b: Date | null) => (a ? toDateInputValue(a) : null) === (b ? toDateInputValue(b) : null);

/** How a domain service stands at the registrar, for its page. Asks the registrar twice at most. */
export async function registrarView(
  staff: StaffActor,
  row: Pick<Row, 'kind' | 'identifier' | 'renewsAt' | 'autoRenew' | 'isActive'>,
): Promise<RegistrarView> {
  if (!mayManage(staff) || !row.isActive) return { kind: 'off' };
  const domain = domainOf(row);
  if (!domain) return { kind: 'off' };
  const registrar = registrarFor(domain);
  if (!registrar.configured()) return { kind: 'off' };
  if (guarded(domain)) return { kind: 'protected' };

  const [held, read] = await Promise.all([registrar.getDomain(domain), registrar.listDnsRecords(domain)]);
  if (!held.ok) {
    if (held.problem === 'not_found') return { kind: 'elsewhere', domain };
    return { kind: 'problem', domain, message: registrar.problemSentence(held) };
  }
  return {
    kind: 'held',
    registrar: registrar.name,
    domain: held.value,
    ownDns: registrar.dnsInUse(held.value),
    records: read.ok ? sortDnsRecords(read.value).map((record) => ({ ...record, editable: dnsRecordEditable(record) })) : null,
    recordsProblem: read.ok ? null : registrar.problemSentence(read),
    differs: {
      expires: !!held.value.expiresAt && !sameDay(row.renewsAt, held.value.expiresAt),
      autoRenew: row.autoRenew !== held.value.autoRenew,
    },
  };
}

export type RegistrarResult = { ok: true; message: string } | { ok: false; message: string; field?: DnsField };

/** The service and its domain for a change, with every refusal that needs no registrar. */
async function forChange(
  staff: StaffActor,
  serviceId: string,
): Promise<{ ok: true; row: Row; domain: string; registrar: Registrar } | { ok: false; message: string }> {
  if (!mayManage(staff)) return { ok: false, message: NO_PERMISSION };
  const row = await forAction(serviceId);
  if (!row) return { ok: false, message: GONE };
  const domain = domainOf(row);
  if (!domain) return { ok: false, message: NOT_A_DOMAIN };
  if (guarded(domain)) return { ok: false, message: OWN_DOMAIN };
  return { ok: true, row, domain, registrar: registrarFor(domain) };
}

type Typed = { type: string; name: string; data: string; ttl: string; priority: string };

/** Adds one DNS record on the service's domain. */
export async function addDnsRecord(input: { staff: StaffActor; serviceId: string } & Typed): Promise<RegistrarResult> {
  const on = await forChange(input.staff, input.serviceId);
  if (!on.ok) return on;
  const read = readDnsRecord(input, on.domain);
  if (!read.ok) return read;

  const made = await on.registrar.createDnsRecord(on.domain, read.record);
  if (!made.ok) return { ok: false, message: on.registrar.problemSentence(made) };
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'service.dns_record_added',
    entityType: 'ManagedService',
    entityId: on.row.id,
    summary: describeDnsRecord(read.record, on.domain),
  });
  return { ok: true, message: 'Added. It can take up to an hour to be seen everywhere.' };
}

/** The record with this id as the registrar holds it now, when it is one the console may change. */
async function current(
  registrar: Registrar,
  domain: string,
  recordId: string,
): Promise<{ ok: true; record: DnsRecord } | { ok: false; message: string }> {
  const listed = await registrar.listDnsRecords(domain);
  if (!listed.ok) return { ok: false, message: registrar.problemSentence(listed) };
  const record = listed.value.find((candidate) => candidate.id === recordId);
  if (!record) return { ok: false, message: 'That record is no longer there. Someone may have changed it at the registrar.' };
  if (!dnsRecordEditable(record)) return { ok: false, message: 'That record is changed at the registrar itself, not from here.' };
  return { ok: true, record };
}

/** Replaces one DNS record. Its kind stays what it was: a different kind is a new record. */
export async function changeDnsRecord(
  input: { staff: StaffActor; serviceId: string; recordId: string } & Omit<Typed, 'type'>,
): Promise<RegistrarResult> {
  const on = await forChange(input.staff, input.serviceId);
  if (!on.ok) return on;
  const before = await current(on.registrar, on.domain, input.recordId);
  if (!before.ok) return before;
  const read = readDnsRecord({ ...input, type: before.record.type }, on.domain);
  if (!read.ok) return read;
  const next = read.record;
  if (
    next.name === before.record.name &&
    next.data === before.record.data &&
    next.ttl === before.record.ttl &&
    (next.type !== 'MX' || next.priority === before.record.priority)
  ) {
    return { ok: true, message: 'Nothing changed.' };
  }

  const made = await on.registrar.replaceDnsRecord(on.domain, input.recordId, next);
  if (!made.ok) return { ok: false, message: on.registrar.problemSentence(made) };
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'service.dns_record_changed',
    entityType: 'ManagedService',
    entityId: on.row.id,
    summary: `${describeDnsRecord(next, on.domain)}; it was ${describeDnsRecord(before.record, on.domain)}`,
  });
  return { ok: true, message: 'Changed. It can take up to an hour to be seen everywhere.' };
}

/** Removes one DNS record. */
export async function removeDnsRecord(input: { staff: StaffActor; serviceId: string; recordId: string }): Promise<RegistrarResult> {
  const on = await forChange(input.staff, input.serviceId);
  if (!on.ok) return on;
  const before = await current(on.registrar, on.domain, input.recordId);
  if (!before.ok) return before;

  const removed = await on.registrar.deleteDnsRecord(on.domain, input.recordId);
  if (!removed.ok) return { ok: false, message: on.registrar.problemSentence(removed) };
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'service.dns_record_removed',
    entityType: 'ManagedService',
    entityId: on.row.id,
    summary: describeDnsRecord(before.record, on.domain),
  });
  return { ok: true, message: 'Removed.' };
}

/**
 * Copies what the registrar says onto the service's own record: the day it
 * expires, whether it renews by itself, and the registrar's name. Changes
 * nothing at the registrar.
 */
export async function copyRegistrarFacts(input: { staff: StaffActor; serviceId: string }): Promise<RegistrarResult> {
  const on = await forChange(input.staff, input.serviceId);
  if (!on.ok) return on;
  const held = await on.registrar.getDomain(on.domain);
  if (!held.ok) return { ok: false, message: on.registrar.problemSentence(held) };
  const { expiresAt, autoRenew } = held.value;
  if (!expiresAt) return { ok: false, message: 'The registrar gave no expiry date for it.' };
  if (sameDay(on.row.renewsAt, expiresAt) && on.row.autoRenew === autoRenew && on.row.provider === on.registrar.name) {
    return { ok: true, message: 'Nothing changed.' };
  }
  await db.managedService.update({ where: { id: on.row.id }, data: { renewsAt: expiresAt, autoRenew, provider: on.registrar.name } });
  await recordAudit({
    actorType: 'staff',
    actorId: input.staff.id,
    action: 'service.registrar_facts_used',
    entityType: 'ManagedService',
    entityId: on.row.id,
    summary: `${on.row.label}, expires ${formatShortDate(expiresAt)}, ${autoRenew ? 'renews by itself at the registrar' : 'does not renew by itself'}`,
  });
  return { ok: true, message: 'Updated from the registrar.' };
}

export type RegistrarAccount =
  | { ok: false; message: string }
  | {
      ok: true;
      /** Every domain in our account, with the service that records it, if one does. */
      domains: (RegistrarDomain & { serviceId: string | null; client: string | null })[];
    };

/** Our account at one registrar, for Settings: owners only. One call, plus one read of our own services. */
export async function registrarAccount(staff: StaffActor, which: RegistrarId = 'godaddy'): Promise<RegistrarAccount> {
  if (staff.role !== 'owner') return { ok: false, message: 'Only an owner can do this.' };
  const registrar = REGISTRARS[which];
  const listed = await registrar.listDomains();
  if (!listed.ok) return { ok: false, message: registrar.problemSentence(listed) };
  const names = listed.value.map((domain) => domain.domain);
  const services = names.length
    ? await db.managedService.findMany({
        where: { kind: 'domain', isActive: true, client: { deletedAt: null }, identifier: { in: names, mode: 'insensitive' } },
        select: { id: true, identifier: true, client: { select: { name: true } } },
      })
    : [];
  const byName = new Map(services.map((service) => [service.identifier!.toLowerCase(), service]));
  return {
    ok: true,
    domains: [...listed.value]
      .sort((a, b) => a.domain.localeCompare(b.domain))
      .map((domain) => {
        const service = byName.get(domain.domain);
        return { ...domain, serviceId: service?.id ?? null, client: service?.client.name ?? null };
      }),
  };
}
