import 'server-only';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * A stand-in for the .tz registrar's API, for a laptop and for the checks.
 * Like fake-godaddy.ts it stands in for fetch, not for the client: it
 * answers each call integrations/resellercotz.ts makes, in the shapes
 * reseller.co.tz's public Python client reads
 * (github.com/pgiki/resellercotz-python, read on 24 December 2026), so the
 * code that reads a real answer is the code that runs. Those shapes have
 * not been checked against the real service. It knows only those calls:
 * list domains, one domain, its name servers, and a zone's DNS records
 * listed, added, replaced and removed.
 *
 * It starts with three domains and keeps what is done to it in a file
 * (FAKE_RESELLERCOTZ_STATE, by default .next/fake-resellercotz.json).
 * Delete the file to start again. A record is known by its line in the
 * zone, and removing one moves the lines after it up, as a zone file does.
 *
 * FAKE_RESELLERCOTZ_FAULT makes it misbehave: `unreachable` (no answer at
 * all), `refused` (the key is turned away with a 401), `not_allowed` (a 403
 * saying this server's address is not on the key's list), `busy` (429),
 * `slow` (every answer takes eight seconds). Several can be given,
 * separated by commas.
 *
 * Chosen by RESELLERCOTZ_API_KEY="fake". Never in production:
 * resellercotz.ts refuses it there, and so does this file.
 */

export const FAKE_RESELLERCOTZ_FAULTS = ['unreachable', 'refused', 'not_allowed', 'busy', 'slow'] as const;
export type FakeResellercotzFault = (typeof FAKE_RESELLERCOTZ_FAULTS)[number];
const SLOW_MS = 8_000;

/** The faults named in FAKE_RESELLERCOTZ_FAULT that this stand-in knows. */
export function readResellercotzFaults(value: string | undefined): FakeResellercotzFault[] {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part): part is FakeResellercotzFault => (FAKE_RESELLERCOTZ_FAULTS as readonly string[]).includes(part));
}

export function defaultResellercotzStateFile(): string {
  return process.env.FAKE_RESELLERCOTZ_STATE?.trim() || join(process.cwd(), '.next', 'fake-resellercotz.json');
}

type FakeRecord = { type: string; name: string; value: string; ttl: number; priority?: number };
type FakeDomain = {
  id: number;
  domain_name: string;
  status: string;
  registry_status: string;
  registration_date: string;
  expiry_date: string;
  lock_status: boolean;
  privacy_status: boolean;
  nameservers: string[];
  /** Whether DNS records are kept there for it: 'active' or 'inactive'. */
  dns: string;
  records: FakeRecord[];
};
type FakeState = { version: 1; domains: Record<string, FakeDomain> };

const OWN_SERVERS = ['ns1.reseller.co.tz', 'ns2.reseller.co.tz'];

function initialState(): FakeState {
  const own = (): FakeRecord[] => [
    { type: 'NS', name: '@', value: OWN_SERVERS[0]!, ttl: 86_400 },
    { type: 'NS', name: '@', value: OWN_SERVERS[1]!, ttl: 86_400 },
  ];
  const domains: FakeDomain[] = [
    {
      id: 101,
      domain_name: 'mwangabakery.co.tz',
      status: 'active',
      registry_status: 'ok',
      registration_date: '2025-03-14',
      expiry_date: '2027-03-14',
      lock_status: true,
      privacy_status: false,
      nameservers: OWN_SERVERS,
      dns: 'active',
      records: [
        ...own(),
        { type: 'A', name: '@', value: '76.76.21.21', ttl: 3600 },
        { type: 'CNAME', name: 'www', value: 'cname.vercel-dns.com', ttl: 3600 },
        { type: 'MX', name: '@', value: 'mx1.titan.email', ttl: 3600, priority: 10 },
        { type: 'TXT', name: '@', value: 'v=spf1 include:spf.titan.email ~all', ttl: 3600 },
      ],
    },
    {
      id: 102,
      domain_name: 'kilimanjarotours.co.tz',
      status: 'active',
      registry_status: 'ok',
      registration_date: '2026-08-02',
      expiry_date: '2027-08-02',
      lock_status: false,
      privacy_status: false,
      nameservers: OWN_SERVERS,
      dns: 'active',
      records: [...own(), { type: 'A', name: '@', value: '76.76.21.21', ttl: 3600 }],
    },
    {
      // Its DNS records are kept somewhere else, so there are none to read here.
      id: 103,
      domain_name: 'pwanilodge.or.tz',
      status: 'active',
      registry_status: 'ok',
      registration_date: '2024-11-20',
      expiry_date: '2027-11-20',
      lock_status: true,
      privacy_status: false,
      nameservers: ['ns1.vercel-dns.com', 'ns2.vercel-dns.com'],
      dns: 'inactive',
      records: [],
    },
  ];
  return { version: 1, domains: Object.fromEntries(domains.map((domain) => [domain.domain_name, domain])) };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
const done = (data: unknown, message = 'OK', status = 200) => json({ success: true, message, data }, status);
/** The error shape: a message, and the fields or parts it is about. */
const failed = (status: number, message: string, errors: Record<string, string[]> = {}) => json({ success: false, message, errors }, status);

const sleep = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

const TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SRV', 'CAA'];

export function createFakeResellercotz(options: { stateFile?: string; faults?: FakeResellercotzFault[]; slowMs?: number } = {}) {
  if (process.env.VERCEL_ENV === 'production') {
    throw new Error('The stand-in for the .tz registrar is never used in production.');
  }
  const stateFile = options.stateFile ?? defaultResellercotzStateFile();
  const faults = new Set(options.faults ?? []);

  function load(): FakeState {
    try {
      const state = JSON.parse(readFileSync(stateFile, 'utf8')) as FakeState;
      if (state.version === 1 && state.domains) return state;
    } catch {
      // No file yet, or one this version cannot read: start again.
    }
    const fresh = initialState();
    save(fresh);
    return fresh;
  }

  function save(state: FakeState) {
    mkdirSync(dirname(stateFile), { recursive: true });
    const temporary = `${stateFile}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(state, null, 2));
    renameSync(temporary, stateFile);
  }

  const domainBody = (domain: FakeDomain) => ({
    id: domain.id,
    domain_name: domain.domain_name,
    status: domain.status,
    registry_status: domain.registry_status,
    redemption_state: null,
    in_redemption: false,
    renewal_price: '20000.00',
    redemption_price: null,
    registration_date: domain.registration_date,
    expiry_date: domain.expiry_date,
    lock_status: domain.lock_status,
    privacy_status: domain.privacy_status,
    last_synced_at: '2026-12-24T06:00:00Z',
  });
  /** Lines start at 1 and are where the record is now. */
  const lines = (domain: FakeDomain) => domain.records.map((record, index) => ({ line: index + 1, ...record }));
  const zoneBody = (domain: FakeDomain) => ({
    dns_service: { id: domain.id, status: domain.dns, zone: domain.domain_name },
    records: domain.dns === 'active' ? lines(domain) : [],
  });

  /** What the registrar refuses in a record it was sent, or null. */
  function refusal(body: Record<string, unknown>): Response | null {
    const missing = ['type', 'name', 'value'].find((field) => typeof body[field] !== 'string' || body[field] === '');
    if (missing) return failed(422, `The ${missing} field is required.`, { [missing]: [`The ${missing} field is required.`] });
    if (!TYPES.includes(String(body.type))) return failed(422, 'The selected type is invalid.', { type: ['The selected type is invalid.'] });
    if (body.ttl !== undefined && (typeof body.ttl !== 'number' || body.ttl < 300 || body.ttl > 86_400)) {
      return failed(422, 'The ttl must be between 300 and 86400.', { ttl: ['The ttl must be between 300 and 86400.'] });
    }
    if (body.type === 'CNAME' && body.name === '@') {
      return failed(422, 'A CNAME record cannot be set on the domain itself.', { name: ['A CNAME record cannot be set on the domain itself.'] });
    }
    return null;
  }
  const record = (sent: Record<string, unknown>): FakeRecord => ({
    type: String(sent.type),
    name: String(sent.name),
    value: String(sent.value),
    ttl: typeof sent.ttl === 'number' ? sent.ttl : 3600,
    ...(typeof sent.priority === 'number' ? { priority: sent.priority } : {}),
  });
  const managed = (row: FakeRecord) => row.name === '@' && row.type === 'NS';

  return async function fakeFetch(input: string, init: RequestInit): Promise<Response> {
    if (faults.has('unreachable')) throw new TypeError('fetch failed');
    if (faults.has('slow')) await sleep(options.slowMs ?? SLOW_MS, init.signal);
    if (faults.has('busy')) return new Response(null, { status: 429 });

    const url = new URL(input);
    const key = new Headers(init.headers).get('x-api-key') ?? '';
    if (faults.has('refused') || !key.trim()) return failed(401, 'Invalid API key.');
    if (faults.has('not_allowed')) return failed(403, 'This IP address is not allowed to use this API key.');
    const method = init.method ?? 'GET';
    if (!url.pathname.startsWith('/api/v1/')) return failed(404, 'Not found.');
    const path = url.pathname.slice('/api/v1'.length);
    const state = load();
    const body = (): Record<string, unknown> => {
      try {
        const read = JSON.parse(typeof init.body === 'string' ? init.body : '');
        return read && typeof read === 'object' && !Array.isArray(read) ? (read as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    };

    // GET /domains: by name, a page at a time.
    if (method === 'GET' && path === '/domains') {
      const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
      const size = Math.min(100, Math.max(1, Number(url.searchParams.get('per_page') ?? 25) || 25));
      const sorted = Object.values(state.domains).sort((a, b) => a.domain_name.localeCompare(b.domain_name));
      return done({ domains: sorted.slice((page - 1) * size, page * size).map(domainBody), total: sorted.length, page, per_page: size });
    }

    const one = /^\/domains\/([^/]+)(\/.*)?$/.exec(path);
    if (one) {
      const domain = state.domains[decodeURIComponent(one[1]!).toLowerCase()];
      if (!domain) return failed(404, 'Domain not found.');
      const rest = one[2] ?? '';

      if (method === 'GET' && rest === '') return done({ domain: domainBody(domain) });
      if (method === 'GET' && rest === '/nameservers') return done({ nameservers: domain.nameservers });
      if (method === 'GET' && rest === '/dns') return done(zoneBody(domain));

      const line = /^\/dns\/records(?:\/([^/]+))?$/.exec(rest);
      if (line) {
        if (domain.dns !== 'active') return failed(409, 'DNS management is not active for this domain.', { dns_service: ['DNS management is not active for this domain.'] });
        if (method === 'POST' && !line[1]) {
          const sent = body();
          const refused = refusal(sent);
          if (refused) return refused;
          domain.records.push(record(sent));
          save(state);
          return done({ records: [lines(domain)[domain.records.length - 1]] }, 'Record created.', 201);
        }
        if (line[1]) {
          const index = /^\d+$/.test(line[1]) ? Number(line[1]) - 1 : -1;
          const found = domain.records[index];
          if (!found) return failed(404, 'Record not found.');
          if ((method === 'PUT' || method === 'DELETE') && managed(found)) {
            return failed(422, 'Name server records are changed under Nameservers.', { type: ['Name server records are changed under Nameservers.'] });
          }
          if (method === 'PUT') {
            const sent = body();
            const refused = refusal(sent);
            if (refused) return refused;
            domain.records[index] = record(sent);
            save(state);
            return done({ records: [lines(domain)[index]] }, 'Record updated.');
          }
          if (method === 'DELETE') {
            domain.records.splice(index, 1);
            save(state);
            return done(null, 'Record deleted.');
          }
        }
      }
    }

    return failed(404, 'The stand-in does not answer this call.');
  };
}
