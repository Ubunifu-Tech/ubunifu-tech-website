import 'server-only';
import { randomUUID } from 'node:crypto';
import { DNS_TYPES, type DnsRecord, type DnsRecordInput, type DnsType } from '@/lib/console/dns-rules';
import { redact } from '@/lib/console/service-rules';
import { createFakeGodaddy, defaultGodaddyStateFile, readGodaddyFaults, type FakeGodaddyFault } from './fake-godaddy';
import type { ProviderProblem, ProviderResult } from './types';

/**
 * The domain registrar, GoDaddy, through its Domains API (version 3) with a
 * personal access token: what to send for each call and how to read what
 * comes back. Nothing here decides whether a call is allowed;
 * services/registrar.ts does that.
 *
 * The contract is GoDaddy's own, read on 16 December 2026:
 * developer.godaddy.com/openapi/domains-v3.json and the guides beside it.
 *
 * GODADDY_ACCESS_TOKEN is read here and nowhere else. It is made at
 * developer.godaddy.com (Personal access token) on the one GoDaddy account
 * of ours that holds clients' domains, and goes in one header. Give it
 * these scopes and no more: domains.domain:read and domains.dns:update.
 * GODADDY_ACCESS_TOKEN="fake" uses the stand-in in fake-godaddy.ts, which is
 * refused in production. GODADDY_ENV="ote" points at GoDaddy's test
 * environment, where nothing is real and nothing is charged.
 *
 * What this file does not send, and a check fails if it starts to: nothing
 * that spends money, nothing that moves a domain away (nameservers,
 * transfer lock, contacts), and no DELETE except one DNS record by its id.
 * What spends money is in godaddy-purchases.ts, which sends through
 * registrarCall below and is reached only by services/domain-orders.ts.
 */

export const GODADDY_API = 'https://api.godaddy.com';
export const GODADDY_TEST_API = 'https://api.ote-godaddy.com';
const BASE_PATH = '/v3/domains';
const TIMEOUT_MS = 12_000;
/** How many pages are followed when listing, at 100 a page. */
const MAX_PAGES = 10;
const PAGE_SIZE = 100;

/** fetch, or the stand-in for it. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type GodaddyConnection =
  | { kind: 'none' }
  | { kind: 'fake'; faults: FakeGodaddyFault[]; stateFile: string }
  | { kind: 'fake_refused' }
  | { kind: 'godaddy'; test: boolean };

/** What is set, for the settings page. Never the token: only whether there is one. */
export function godaddyConnection(): GodaddyConnection {
  const token = process.env.GODADDY_ACCESS_TOKEN?.trim() ?? '';
  if (!token) return { kind: 'none' };
  if (token === 'fake') {
    if (process.env.VERCEL_ENV === 'production') return { kind: 'fake_refused' };
    return { kind: 'fake', faults: readGodaddyFaults(process.env.FAKE_GODADDY_FAULT), stateFile: defaultGodaddyStateFile() };
  }
  return { kind: 'godaddy', test: process.env.GODADDY_ENV?.trim().toLowerCase() === 'ote' };
}

export function registrarConfigured(): boolean {
  const connection = godaddyConnection();
  return connection.kind === 'godaddy' || connection.kind === 'fake';
}

/** What each problem means, said to staff. Never names a client's data. */
export const REGISTRAR_PROBLEM: Record<ProviderProblem, string> = {
  not_configured:
    'The console has no registrar token yet. An owner adds GODADDY_ACCESS_TOKEN to the environment settings.',
  refused: 'The registrar turned the console away. The access token may have expired or been revoked.',
  not_allowed:
    'The access token is not allowed to do this. An owner makes a new one with the scopes listed under Settings, Hosting.',
  not_found: 'The registrar has no such domain or record in our account.',
  conflict: 'The registrar will not change that record. Its own NS and SOA records stay as they are.',
  invalid: 'The registrar did not accept that.',
  unreachable:
    'The registrar did not answer, so this may not have gone through. Look at the records again before trying it a second time.',
};

/** One sentence for staff: what the problem means, then what the registrar said. */
export function registrarProblemSentence(result: { problem: ProviderProblem; detail?: string }): string {
  const said = result.detail?.trim();
  if (!said || result.problem === 'not_configured' || result.problem === 'unreachable') return REGISTRAR_PROBLEM[result.problem];
  return `${REGISTRAR_PROBLEM[result.problem]} It said: ${/[.!?]$/.test(said) ? said : `${said}.`}`;
}

/** A domain as the registrar holds it: the fields the console reads. */
export type RegistrarDomain = {
  domain: string;
  /** ACTIVE, EXPIRED, CANCELLED, CANCELLED_REDEEMABLE, PENDING_TRANSFER, TRANSFERRED_OUT or LOCKED. */
  status: string;
  expiresAt: Date | null;
  createdAt: Date | null;
  autoRenew: boolean;
  privacy: boolean;
  transferLock: boolean | null;
  nameServers: string[];
};

export const REGISTRAR_STATUS_LABEL: Record<string, string> = {
  ACTIVE: 'Active',
  EXPIRED: 'Expired',
  CANCELLED: 'Cancelled',
  CANCELLED_REDEEMABLE: 'Cancelled, can still be redeemed',
  PENDING_TRANSFER: 'Being transferred',
  TRANSFERRED_OUT: 'Transferred away',
  LOCKED: 'Locked',
};

/** Whether the registrar's own name servers answer for the domain, so its records here are the ones in use. */
export function usesRegistrarDns(nameServers: readonly string[]): boolean {
  return nameServers.length > 0 && nameServers.every((server) => server.toLowerCase().replace(/\.$/, '').endsWith('.domaincontrol.com'));
}

let fake: { key: string; fetch: FetchLike } | null = null;

/** The token, the address and the fetch to use, read now; null when there is no token or the stand-in is refused. */
function transport(): { token: string; api: string; fetchImpl: FetchLike } | null {
  const connection = godaddyConnection();
  if (connection.kind === 'fake') {
    // Made once per process and per fault setting; its state is in a file.
    const key = `${connection.stateFile}|${connection.faults.join(',')}`;
    if (fake?.key !== key) fake = { key, fetch: createFakeGodaddy({ stateFile: connection.stateFile, faults: connection.faults }) };
    return { token: 'stand-in', api: GODADDY_API, fetchImpl: fake.fetch };
  }
  if (connection.kind !== 'godaddy') return null;
  const token = process.env.GODADDY_ACCESS_TOKEN?.trim();
  if (!token) return null;
  // fetch is looked up when the call is made, so a check can stand in for it.
  return { token, api: connection.test ? GODADDY_TEST_API : GODADDY_API, fetchImpl: (input, init) => fetch(input, init) };
}

/** The registrar's own sentence from an error body, in either of the two shapes it documents, with the token taken out. */
function saidBy(body: unknown, token: string): string | undefined {
  const error = body as { message?: unknown; details?: unknown; fields?: unknown; messages?: unknown } | null;
  const parts: string[] = [];
  if (typeof error?.message === 'string') parts.push(error.message);
  // The Shopping API's envelope keeps its sentences in messages[].content.
  const rows = Array.isArray(error?.details) ? error.details : Array.isArray(error?.fields) ? error.fields : Array.isArray(error?.messages) ? error.messages : [];
  for (const row of rows.slice(0, 3) as { description?: unknown; message?: unknown; content?: unknown }[]) {
    const text = typeof row?.description === 'string' ? row.description : typeof row?.message === 'string' ? row.message : typeof row?.content === 'string' ? row.content : null;
    if (text && !parts.includes(text)) parts.push(text);
  }
  const said = redact(parts.join(' ').replace(/\s+/g, ' ').trim(), [token]).slice(0, 300);
  return said || undefined;
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** The registrar's own name for an error (QUOTE_EXPIRED, DOMAIN_UNAVAILABLE), when it gave one. */
function namedBy(body: unknown): string | undefined {
  const named = body as { name?: unknown; messages?: unknown } | null;
  // The Shopping API names its errors in messages[].code.
  const first = Array.isArray(named?.messages) ? (named.messages as { type?: unknown; code?: unknown }[]).find((row) => row?.type === 'error') : undefined;
  const name = named?.name ?? first?.code;
  return typeof name === 'string' && /^[A-Za-z_]{3,60}$/.test(name) ? name.toUpperCase() : undefined;
}

/** A customer account's number at the registrar: digits only, ten at most. */
export const SHOPPER_ID = /^\d{1,10}$/;

/**
 * What a call may carry besides its body. `once` is sent as the
 * Idempotency-Key, so the same call sent twice is done once. `as` is a
 * customer account of ours to act in (X-Shopper-Id); without it the call
 * acts in our own account. `whole` means the path is given in full, for the
 * one API outside /v3/domains that godaddy-accounts.ts uses.
 */
export type CallOptions = { once?: string; as?: string | null; whole?: boolean; /** Sends an id of its own with the call, for the one API that wants every call traced. */ trace?: boolean };

/** One call. `path` starts after /v3/domains, or is a whole path the registrar gave as a link to the next page. */
async function call(method: Method, path: string, body?: unknown, options: CallOptions = {}): Promise<ProviderResult<unknown>> {
  const using = transport();
  if (!using) return { ok: false, problem: 'not_configured' };
  // Never sent as it was typed: an account number that is not one stops here.
  if (options.as && !SHOPPER_ID.test(options.as)) return { ok: false, problem: 'invalid' };
  const url = new URL(options.whole || path.startsWith(`${BASE_PATH}/`) ? path : `${BASE_PATH}${path}`, using.api);
  // A link to the next page is followed only on the registrar's own address.
  if (url.origin !== new URL(using.api).origin) return { ok: false, problem: 'unreachable' };

  let response: Response;
  try {
    response = await using.fetchImpl(url.toString(), {
      method,
      headers: {
        Authorization: `Bearer ${using.token}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.once ? { 'Idempotency-Key': options.once } : {}),
        ...(options.as ? { 'X-Shopper-Id': options.as } : {}),
        ...(options.trace ? { 'Request-Id': randomUUID() } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, problem: 'unreachable' };
  }
  if (response.status === 204) return { ok: true, value: null };
  const read = await response.json().catch(() => null);
  // The Shopping API can answer 200 with an error inside.
  const inside = (read as { ucp?: { status?: unknown } } | null)?.ucp?.status === 'error';
  if (response.ok && !inside) return { ok: true, value: read };
  if (response.ok) return { ok: false, problem: 'invalid', detail: saidBy(read, using.token), code: namedBy(read) };
  const detail = saidBy(read, using.token);
  const code = namedBy(read);
  switch (response.status) {
    case 401:
      return { ok: false, problem: 'refused' };
    case 403:
      return { ok: false, problem: 'not_allowed', detail, code };
    case 404:
      return { ok: false, problem: 'not_found' };
    case 409:
      return { ok: false, problem: 'conflict', detail, code };
    case 400:
    case 422:
      return { ok: false, problem: 'invalid', detail, code };
    default:
      // 429 and every 5xx: nothing a person typed, and worth another try later.
      return { ok: false, problem: 'unreachable' };
  }
}

/** The same call, for godaddy-purchases.ts and godaddy-accounts.ts alone: the token never leaves this file. */
export const registrarCall = call;

const date = (value: unknown): Date | null => {
  if (typeof value !== 'string') return null;
  const read = new Date(value);
  return Number.isNaN(read.getTime()) ? null : read;
};

function readDomain(value: unknown): RegistrarDomain | null {
  const row = value as Record<string, unknown> | null;
  if (typeof row?.domain !== 'string' || typeof row.status !== 'string') return null;
  return {
    domain: row.domain.toLowerCase(),
    status: row.status,
    expiresAt: date(row.expiresAt),
    createdAt: date(row.createdAt),
    autoRenew: row.autoRenew === true,
    privacy: row.privacy === true,
    transferLock: typeof row.transferLock === 'boolean' ? row.transferLock : null,
    nameServers: Array.isArray(row.nameServers) ? row.nameServers.filter((name): name is string => typeof name === 'string') : [],
  };
}

function readRecord(value: unknown): DnsRecord | null {
  const row = value as Record<string, unknown> | null;
  if (typeof row?.name !== 'string' || typeof row.type !== 'string' || typeof row.data !== 'string') return null;
  if (!(DNS_TYPES as readonly string[]).includes(row.type)) return null;
  return {
    id: typeof row.recordId === 'string' && row.recordId ? row.recordId : null,
    name: row.name,
    type: row.type as DnsType,
    data: row.data,
    ttl: typeof row.ttl === 'number' ? row.ttl : 0,
    priority: typeof row.priority === 'number' ? row.priority : null,
  };
}

/** The link to the next page, when the registrar gave one. */
function nextLink(body: unknown): string | null {
  const links = (body as { links?: unknown } | null)?.links;
  if (!Array.isArray(links)) return null;
  const next = links.find((link) => (link as { rel?: unknown })?.rel === 'next') as { href?: unknown } | undefined;
  return typeof next?.href === 'string' && next.href.startsWith(`${BASE_PATH}/`) ? next.href : null;
}

/** Every domain in our account at the registrar, following its pages. Stops after MAX_PAGES. */
export async function listRegistrarDomains(): Promise<ProviderResult<RegistrarDomain[]>> {
  const domains: RegistrarDomain[] = [];
  let path: string | null = `/domain-names?pageSize=${PAGE_SIZE}`;
  for (let page = 0; page < MAX_PAGES && path; page += 1) {
    const read = await call('GET', path);
    if (!read.ok) return read;
    const items = (read.value as { items?: unknown } | null)?.items;
    if (!Array.isArray(items)) return { ok: false, problem: 'unreachable' };
    for (const row of items) {
      const domain = readDomain(row);
      if (domain) domains.push(domain);
    }
    path = nextLink(read.value);
  }
  return { ok: true, value: domains };
}

/** One domain, as the registrar holds it now. not_found when it is not in our account. */
export async function getRegistrarDomain(domain: string, as?: string | null): Promise<ProviderResult<RegistrarDomain>> {
  const read = await call('GET', `/domain-names/${encodeURIComponent(domain)}`, undefined, { as });
  if (!read.ok) return read;
  const found = readDomain(read.value);
  return found ? { ok: true, value: found } : { ok: false, problem: 'unreachable' };
}

/** Every DNS record in a zone, following its pages. */
export async function listDnsRecords(zone: string, as?: string | null): Promise<ProviderResult<DnsRecord[]>> {
  const records: DnsRecord[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const read = await call('GET', `/zones/${encodeURIComponent(zone)}/dns-records?page=${page}&pageSize=${PAGE_SIZE}`, undefined, { as });
    if (!read.ok) return read;
    const items = (read.value as { items?: unknown } | null)?.items;
    if (!Array.isArray(items)) return { ok: false, problem: 'unreachable' };
    for (const row of items) {
      const record = readRecord(row);
      if (record) records.push(record);
    }
    if (items.length < PAGE_SIZE) break;
  }
  return { ok: true, value: records };
}

/** A record as the registrar wants it written: every field, since a replace keeps nothing that is left out. */
const written = (record: DnsRecordInput) => ({
  name: record.name,
  type: record.type,
  data: record.data,
  ttl: record.ttl,
  ...(record.type === 'MX' ? { priority: record.priority ?? 10 } : {}),
});

/**
 * Adds one record. Not sent twice: the registrar says a repeat after a
 * failure can leave two, so an answer that never came is reported and the
 * person looks before trying again.
 */
export async function createDnsRecord(zone: string, record: DnsRecordInput, as?: string | null): Promise<ProviderResult<DnsRecord>> {
  const made = await call('POST', `/zones/${encodeURIComponent(zone)}/dns-records`, written(record), { as });
  if (!made.ok) return made;
  const read = readRecord(made.value);
  return read ? { ok: true, value: read } : { ok: false, problem: 'unreachable' };
}

/** Replaces one record, by its id, with every field given. */
export async function replaceDnsRecord(zone: string, recordId: string, record: DnsRecordInput, as?: string | null): Promise<ProviderResult<DnsRecord>> {
  const made = await call('PUT', `/zones/${encodeURIComponent(zone)}/dns-records/${encodeURIComponent(recordId)}`, written(record), { as });
  if (!made.ok) return made;
  const read = readRecord(made.value);
  return read ? { ok: true, value: read } : { ok: false, problem: 'unreachable' };
}

/** Removes one record, by its id. The only DELETE this file sends. */
export async function deleteDnsRecord(zone: string, recordId: string, as?: string | null): Promise<ProviderResult<null>> {
  const removed = await call('DELETE', `/zones/${encodeURIComponent(zone)}/dns-records/${encodeURIComponent(recordId)}`, undefined, { as });
  return removed.ok ? { ok: true, value: null } : removed;
}
