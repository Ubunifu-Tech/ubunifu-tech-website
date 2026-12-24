import 'server-only';
import { createHash } from 'node:crypto';
import { DNS_TYPES, type DnsRecord, type DnsRecordInput, type DnsType } from '@/lib/console/dns-rules';
import { redact } from '@/lib/console/service-rules';
import {
  createFakeResellercotz,
  defaultResellercotzStateFile,
  readResellercotzFaults,
  type FakeResellercotzFault,
} from './fake-resellercotz';
import type { RegistrarDomain } from './godaddy';
import type { ProviderProblem, ProviderResult } from './types';

/**
 * The registrar for names ending .tz, reseller.co.tz (Webline Africa
 * Limited, Dar es Salaam), through its reseller API: what to send for each
 * call and how to read what comes back. GoDaddy sells no .tz name, so these
 * are held in a second account, paid from a wallet there. Nothing here
 * decides whether a call is allowed; services/registrar.ts does that.
 *
 * The contract has NOT been read from reseller.co.tz itself: its pages
 * could not be reached when this was written (24 December 2026). It is the
 * one its public Python client sends and reads,
 * github.com/pgiki/resellercotz-python, read in full that day, and the
 * stand-in answers in those shapes. Read reseller.co.tz/api-docs and try
 * one read with a real key before trusting any of it with a client's
 * domain.
 *
 * RESELLERCOTZ_API_KEY is read here and nowhere else. It is made in the
 * reseller portal under Developer, API, and goes in one header.
 * RESELLERCOTZ_API_KEY="fake" uses the stand-in in fake-resellercotz.ts,
 * which is refused in production.
 *
 * What this file does not send, and a check fails if it starts to: nothing
 * that spends the wallet (a registration, a renewal, a transfer, switching
 * DNS on for a domain), nothing that moves a domain away (name servers, the
 * lock, the transfer code, contacts), and no DELETE except one DNS record.
 *
 * A DNS record there has no id of its own, only its line in the zone, and
 * lines move when a record above is removed. So the id the console holds is
 * the line and a print of what the record said, and a change or removal
 * first reads the zone again and goes ahead only if that line still says
 * the same.
 */

export const RESELLERCOTZ_API = 'https://reseller.co.tz';
export const RESELLERCOTZ_NAME = 'reseller.co.tz';
const BASE_PATH = '/api/v1';
const TIMEOUT_MS = 12_000;
/** How many pages are followed when listing, at 100 a page. */
const MAX_PAGES = 10;
const PAGE_SIZE = 100;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type ResellercotzConnection =
  | { kind: 'none' }
  | { kind: 'fake'; faults: FakeResellercotzFault[]; stateFile: string }
  | { kind: 'fake_refused' }
  | { kind: 'live' };

/** What is set, for the settings page. Never the key: only whether there is one. */
export function resellercotzConnection(): ResellercotzConnection {
  const key = process.env.RESELLERCOTZ_API_KEY?.trim() ?? '';
  if (!key) return { kind: 'none' };
  if (key === 'fake') {
    if (process.env.VERCEL_ENV === 'production') return { kind: 'fake_refused' };
    return { kind: 'fake', faults: readResellercotzFaults(process.env.FAKE_RESELLERCOTZ_FAULT), stateFile: defaultResellercotzStateFile() };
  }
  return { kind: 'live' };
}

export function resellercotzConfigured(): boolean {
  const connection = resellercotzConnection();
  return connection.kind === 'live' || connection.kind === 'fake';
}

/** Given as the detail when a domain's DNS records are not kept at this registrar. Ours, not something it said. */
export const DNS_NOT_KEPT = 'dns_not_kept';

/** What each problem means, said to staff. Never names a client's data. */
export const RESELLERCOTZ_PROBLEM: Record<ProviderProblem, string> = {
  not_configured: 'The console has no key for the .tz registrar yet. An owner adds RESELLERCOTZ_API_KEY to the environment settings.',
  refused: 'The .tz registrar turned the console away. The key may have been replaced or removed.',
  not_allowed: 'The .tz registrar does not allow this from here. The key may be limited to other server addresses.',
  not_found: 'The .tz registrar has no such domain or record in our account.',
  conflict: 'The .tz registrar will not change that as the domain stands.',
  invalid: 'The .tz registrar did not accept that.',
  unreachable:
    'The .tz registrar did not answer, so this may not have gone through. Look at the records again before trying it a second time.',
};

/** One sentence for staff: what the problem means, then what the registrar said. */
export function resellercotzProblemSentence(result: { problem: ProviderProblem; detail?: string }): string {
  if (result.detail === DNS_NOT_KEPT) return 'Its DNS records are not kept at the .tz registrar. That is switched on in the registrar’s own portal.';
  const said = result.detail?.trim();
  if (!said || result.problem === 'not_configured' || result.problem === 'unreachable') return RESELLERCOTZ_PROBLEM[result.problem];
  return `${RESELLERCOTZ_PROBLEM[result.problem]} It said: ${/[.!?]$/.test(said) ? said : `${said}.`}`;
}

let fake: { key: string; fetch: FetchLike } | null = null;

/** The key and the fetch to use, read now; null when there is no key or the stand-in is refused. */
function transport(): { key: string; fetchImpl: FetchLike } | null {
  const connection = resellercotzConnection();
  if (connection.kind === 'fake') {
    // Made once per process and per fault setting; its state is in a file.
    const made = `${connection.stateFile}|${connection.faults.join(',')}`;
    if (fake?.key !== made) fake = { key: made, fetch: createFakeResellercotz({ stateFile: connection.stateFile, faults: connection.faults }) };
    return { key: 'stand-in', fetchImpl: fake.fetch };
  }
  if (connection.kind !== 'live') return null;
  const key = process.env.RESELLERCOTZ_API_KEY?.trim();
  if (!key) return null;
  // fetch is looked up when the call is made, so a check can stand in for it.
  return { key, fetchImpl: (input, init) => fetch(input, init) };
}

/** The registrar's own sentence from an answer that failed, with the key taken out. */
function saidBy(body: unknown, key: string): string | undefined {
  const answer = body as { message?: unknown; errors?: unknown } | null;
  const parts: string[] = [];
  if (typeof answer?.message === 'string') parts.push(answer.message);
  if (answer?.errors && typeof answer.errors === 'object') {
    for (const value of Object.values(answer.errors as Record<string, unknown>).slice(0, 3)) {
      for (const text of Array.isArray(value) ? value : [value]) {
        if (typeof text === 'string' && !parts.includes(text)) parts.push(text);
      }
    }
  }
  const said = redact(parts.join(' ').replace(/\s+/g, ' ').trim(), [key]).slice(0, 300);
  return said || undefined;
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/**
 * One call. `path` starts after /api/v1. An answer is believed only when it
 * says `success: true`; what is handed back is its `data`.
 */
async function call(method: Method, path: string, body?: unknown): Promise<ProviderResult<unknown>> {
  const using = transport();
  if (!using) return { ok: false, problem: 'not_configured' };

  let response: Response;
  try {
    response = await using.fetchImpl(`${RESELLERCOTZ_API}${BASE_PATH}${path}`, {
      method,
      headers: {
        'X-API-KEY': using.key,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, problem: 'unreachable' };
  }
  if (response.status === 204) return { ok: true, value: null };
  const read = (await response.json().catch(() => null)) as { success?: unknown; data?: unknown } | null;
  if (response.ok && read?.success === true) return { ok: true, value: read.data ?? null };
  const detail = saidBy(read, using.key);
  switch (response.status) {
    case 401:
      return { ok: false, problem: 'refused' };
    case 403:
      return { ok: false, problem: 'not_allowed', detail };
    case 404:
      return { ok: false, problem: 'not_found' };
    case 409:
      return { ok: false, problem: 'conflict', detail };
    case 400:
    case 422:
      return { ok: false, problem: 'invalid', detail };
    default:
      // A 2xx that says it failed was understood and turned down; anything else is worth another try later.
      return response.ok && read?.success === false ? { ok: false, problem: 'invalid', detail } : { ok: false, problem: 'unreachable' };
  }
}

/**
 * A day the registrar gave. Year first is read as it stands. With slashes,
 * only a date that can be read one way is believed: 03/04/2027 could be
 * March or April, and a wrong expiry is worse than none.
 */
export function readRegistryDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  let year: number, month: number, day: number;
  if (iso) {
    [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  } else {
    const other = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
    if (!other) return null;
    const [first, second] = [Number(other[1]), Number(other[2])];
    if (first > 12 === second > 12 && first !== second) return null;
    year = Number(other[3]);
    [month, day] = first > 12 ? [second, first] : [first, second];
  }
  const read = new Date(Date.UTC(year, month - 1, day));
  return read.getUTCFullYear() === year && read.getUTCMonth() === month - 1 && read.getUTCDate() === day ? read : null;
}

/**
 * A domain as this registrar gives it, in the fields the console reads. Its
 * word for how the domain stands is put in capitals, so "active" reads as
 * GoDaddy's ACTIVE does. It has no way to renew a name by itself.
 */
function readDomain(value: unknown, nameServers: string[] = []): RegistrarDomain | null {
  const row = value as Record<string, unknown> | null;
  if (typeof row?.domain_name !== 'string' || !row.domain_name) return null;
  const status = typeof row.status === 'string' && row.status.trim() ? row.status.trim() : typeof row.registry_status === 'string' ? row.registry_status.trim() : '';
  return {
    domain: row.domain_name.toLowerCase(),
    status: row.in_redemption === true ? 'REDEMPTION' : status.toUpperCase().replace(/[\s-]+/g, '_') || 'UNKNOWN',
    expiresAt: readRegistryDate(row.expiry_date),
    createdAt: readRegistryDate(row.registration_date),
    autoRenew: false,
    privacy: row.privacy_status === true,
    transferLock: typeof row.lock_status === 'boolean' ? row.lock_status : null,
    nameServers,
  };
}

const unwrap = (value: unknown, key: string): unknown => {
  const inner = (value as Record<string, unknown> | null)?.[key];
  return inner && typeof inner === 'object' ? inner : value;
};

/** Every domain in our account there, a page at a time. Stops after MAX_PAGES. Their name servers are not asked for. */
export async function listResellercotzDomains(): Promise<ProviderResult<RegistrarDomain[]>> {
  const domains: RegistrarDomain[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const read = await call('GET', `/domains?page=${page}&per_page=${PAGE_SIZE}`);
    if (!read.ok) return read;
    const rows = (read.value as { domains?: unknown } | null)?.domains;
    if (!Array.isArray(rows)) return { ok: false, problem: 'unreachable' };
    for (const row of rows) {
      const domain = readDomain(row);
      if (domain) domains.push(domain);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return { ok: true, value: domains };
}

/** One domain, as the registrar holds it now, and its name servers. not_found when it is not in our account. */
export async function getResellercotzDomain(domain: string): Promise<ProviderResult<RegistrarDomain>> {
  const name = encodeURIComponent(domain);
  const [read, servers] = await Promise.all([call('GET', `/domains/${name}`), call('GET', `/domains/${name}/nameservers`)]);
  if (!read.ok) return read;
  const hosts = servers.ok ? (servers.value as { nameservers?: unknown } | null)?.nameservers : null;
  const found = readDomain(
    unwrap(read.value, 'domain'),
    Array.isArray(hosts) ? hosts.filter((host): host is string => typeof host === 'string' && host.trim() !== '') : [],
  );
  return found ? { ok: true, value: found } : { ok: false, problem: 'unreachable' };
}

type Line = { line: number; type: string; name: string; value: string; ttl: number; priority: number | null };

function readLine(value: unknown): Line | null {
  const row = value as Record<string, unknown> | null;
  if (typeof row?.type !== 'string' || typeof row.name !== 'string' || typeof row.value !== 'string') return null;
  const line = typeof row.line === 'number' ? row.line : typeof row.line === 'string' && /^\d+$/.test(row.line) ? Number(row.line) : NaN;
  const priority = row.priority === null || row.priority === undefined || row.priority === '' ? null : Number(row.priority);
  return {
    line,
    type: row.type.toUpperCase(),
    name: row.name || '@',
    value: row.value,
    ttl: typeof row.ttl === 'number' ? row.ttl : Number(row.ttl) || 0,
    priority: priority !== null && Number.isFinite(priority) ? priority : null,
  };
}

/** The id the console holds for a record: its line, and a print of what it said when it was read. */
const idOf = (row: Line) =>
  `${row.line}.${createHash('sha256').update([row.type, row.name, row.value, row.ttl, row.priority ?? ''].join('\n')).digest('hex').slice(0, 12)}`;

function toRecord(row: Line): DnsRecord | null {
  if (!(DNS_TYPES as readonly string[]).includes(row.type)) return null;
  return {
    id: Number.isInteger(row.line) ? idOf(row) : null,
    name: row.name,
    type: row.type as DnsType,
    data: row.value,
    ttl: row.ttl,
    priority: row.priority,
  };
}

/** A zone's lines, or why not. A domain whose DNS is not kept there answers `conflict` with DNS_NOT_KEPT. */
async function readZone(zone: string): Promise<ProviderResult<Line[]>> {
  const read = await call('GET', `/domains/${encodeURIComponent(zone)}/dns`);
  if (!read.ok) return read;
  const body = read.value as { dns_service?: { status?: unknown } | null; records?: unknown } | null;
  const service = typeof body?.dns_service?.status === 'string' ? body.dns_service.status.trim().toLowerCase() : null;
  if (service !== null && service !== 'active') return { ok: false, problem: 'conflict', detail: DNS_NOT_KEPT };
  if (!Array.isArray(body?.records)) return service === null ? { ok: false, problem: 'unreachable' } : { ok: true, value: [] };
  return { ok: true, value: body.records.map(readLine).filter((row): row is Line => row !== null) };
}

/** Every DNS record in a zone. */
export async function listResellercotzDnsRecords(zone: string): Promise<ProviderResult<DnsRecord[]>> {
  const read = await readZone(zone);
  if (!read.ok) return read;
  return { ok: true, value: read.value.map(toRecord).filter((record): record is DnsRecord => record !== null) };
}

/** A record as this registrar wants it written. */
const written = (record: DnsRecordInput) => ({
  type: record.type,
  name: record.name,
  value: record.data,
  ttl: record.ttl,
  ...(record.type === 'MX' ? { priority: record.priority ?? 10 } : {}),
});

/** The record a write answered with when it gave one back, or what was sent, on the line it was sent to. */
function answered(value: unknown, record: DnsRecordInput, line: number | null): DnsRecord {
  const rows = (value as { records?: unknown } | null)?.records;
  const given = Array.isArray(rows) && rows.length === 1 ? readLine(rows[0]) : null;
  const read = given ? toRecord(given) : null;
  if (read) return read;
  const sent: Line = { line: line ?? NaN, type: record.type, name: record.name, value: record.data, ttl: record.ttl, priority: record.type === 'MX' ? (record.priority ?? 10) : null };
  return { id: line === null ? null : idOf(sent), name: sent.name, type: record.type, data: sent.value, ttl: sent.ttl, priority: sent.priority };
}

/** Adds one record. Not sent twice: an answer that never came is reported and the person looks before trying again. */
export async function createResellercotzDnsRecord(zone: string, record: DnsRecordInput): Promise<ProviderResult<DnsRecord>> {
  const made = await call('POST', `/domains/${encodeURIComponent(zone)}/dns/records`, written(record));
  if (!made.ok) return made;
  return { ok: true, value: answered(made.value, record, null) };
}

/** The line an id means, if the zone still says there what it said when the id was made. */
async function stillThere(zone: string, recordId: string): Promise<ProviderResult<number>> {
  const line = /^(\d+)\.[0-9a-f]{12}$/.exec(recordId)?.[1];
  if (!line) return { ok: false, problem: 'not_found' };
  const read = await readZone(zone);
  if (!read.ok) return read;
  const row = read.value.find((candidate) => candidate.line === Number(line));
  return row && idOf(row) === recordId ? { ok: true, value: row.line } : { ok: false, problem: 'not_found' };
}

/** Replaces one record, by its id, with every field given. not_found when the zone has changed under it. */
export async function replaceResellercotzDnsRecord(zone: string, recordId: string, record: DnsRecordInput): Promise<ProviderResult<DnsRecord>> {
  const line = await stillThere(zone, recordId);
  if (!line.ok) return line;
  const made = await call('PUT', `/domains/${encodeURIComponent(zone)}/dns/records/${line.value}`, written(record));
  if (!made.ok) return made;
  return { ok: true, value: answered(made.value, record, line.value) };
}

/** Removes one record, by its id. The only DELETE this file sends. not_found when the zone has changed under it. */
export async function deleteResellercotzDnsRecord(zone: string, recordId: string): Promise<ProviderResult<null>> {
  const line = await stillThere(zone, recordId);
  if (!line.ok) return line;
  const removed = await call('DELETE', `/domains/${encodeURIComponent(zone)}/dns/records/${line.value}`);
  return removed.ok ? { ok: true, value: null } : removed;
}
