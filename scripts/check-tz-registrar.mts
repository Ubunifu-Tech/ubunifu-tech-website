/**
 * The registrar for .tz names: which registrar answers for a name, what the
 * console says to reseller.co.tz and how it reads each answer, the stand-in
 * for it, and what the code may not send. Nothing here contacts a
 * registrar: every call goes to a stand-in for fetch or to
 * fake-resellercotz.ts.
 *
 * Run with: npm run check:tz-registrar
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

/** `server-only` throws on import outside Next; an empty module stands in for it, as in the other checks. */
const requireFromHere = createRequire(import.meta.url);
const serverOnly = requireFromHere.resolve('server-only');
requireFromHere.cache[serverOnly] = new (requireFromHere('node:module').Module)(serverOnly);
requireFromHere.cache[serverOnly]!.filename = serverOnly;
requireFromHere.cache[serverOnly]!.loaded = true;
requireFromHere.cache[serverOnly]!.exports = {};

const tz = await import('../src/lib/console/integrations/resellercotz');
const registrars = await import('../src/lib/console/integrations/registrars');
const { createFakeResellercotz, readResellercotzFaults } = await import('../src/lib/console/integrations/fake-resellercotz');

const failures: string[] = [];
let count = 0;
function expect(label: string, got: unknown, want: unknown) {
  count += 1;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures.push(`${label}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  }
}
function env(values: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
const savedEnv = { ...process.env };

// ── Which registrar answers for a name ──────────────────────────────────────
{
  const which = (domain: string) => registrars.registrarFor(domain).id;
  expect('a .co.tz name goes to the .tz registrar', which('example.co.tz'), 'tz');
  expect('so does .tz itself, and every ending under it', ['example.tz', 'school.ac.tz', 'ngo.or.tz', 'EXAMPLE.CO.TZ', 'example.co.tz.'].map(which), ['tz', 'tz', 'tz', 'tz', 'tz']);
  expect('every other ending goes to GoDaddy', ['example.com', 'example.africa', 'example.co.ke', 'tz.com', 'example.tz.com', 'footz'].map(which), ['godaddy', 'godaddy', 'godaddy', 'godaddy', 'godaddy', 'godaddy']);
  expect('the name a service carries', [registrars.REGISTRARS.godaddy.name, registrars.REGISTRARS.tz.name], ['GoDaddy', 'reseller.co.tz']);
  expect('status: a word both use', [registrars.registrarStatusLabel('ACTIVE'), registrars.registrarStatusLabel('EXPIRED')], ['Active', 'Expired']);
  expect('status: a word neither is known to use is shown as it came', registrars.registrarStatusLabel('GRACE_PERIOD'), 'GRACE_PERIOD');

  const day = (value: unknown) => tz.readRegistryDate(value)?.toISOString().slice(0, 10) ?? null;
  expect('date: year first', day('2027-03-14'), '2027-03-14');
  expect('date: year first, with a time after it', day('2027-03-14T10:00:00Z'), '2027-03-14');
  expect('date: slashes, day first because 14 is no month', day('14/03/2027'), '2027-03-14');
  expect('date: slashes, month first because 14 is no month', day('03/14/2027'), '2027-03-14');
  expect('date: slashes that read two ways are not believed', day('03/04/2027'), null);
  expect('date: the same number twice reads one way', day('05/05/2027'), '2027-05-05');
  expect('date: no such day', [day('2027-02-30'), day('31/31/2027'), day('soon'), day(null)], [null, null, null, null]);
}

// ── What is said to the registrar ───────────────────────────────────────────
type Call = { method: string; url: string; key: string | null; auth: string | null; body: string | null; type: string | null };
const realFetch = globalThis.fetch;
/** Replaces fetch for one case. Each answer is used once, in order. */
function stub(answers: (Response | Error)[]): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      method: init?.method ?? 'GET',
      url: String(input),
      key: headers.get('x-api-key'),
      auth: headers.get('authorization'),
      body: typeof init?.body === 'string' ? init.body : null,
      type: headers.get('content-type'),
    });
    const answer = answers.shift() ?? new Error('unexpected call');
    if (answer instanceof Error) throw answer;
    return answer;
  }) as typeof fetch;
  return calls;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (data: unknown) => json(200, { success: true, message: 'OK', data });
const KEY = 'key-for-the-check-0123456789';
const BASE = 'https://reseller.co.tz/api/v1';
const domainRow = (domain_name: string, more: Record<string, unknown> = {}) => ({
  id: 7,
  domain_name,
  status: 'active',
  registry_status: 'ok',
  in_redemption: false,
  registration_date: '2026-03-14',
  expiry_date: '2027-03-14',
  lock_status: true,
  privacy_status: null,
  ...more,
});
const zoneRows = [
  { line: 1, type: 'NS', name: '@', value: 'ns1.reseller.co.tz', ttl: 86400, priority: null },
  { line: 2, type: 'A', name: '@', value: '76.76.21.21', ttl: 3600, priority: null },
  { line: 3, type: 'MX', name: '@', value: 'mx1.titan.email', ttl: 3600, priority: '10' },
];
const zone = (records: unknown[] = zoneRows, status = 'active') => ok({ dns_service: { id: 1, status, zone: 'example.co.tz' }, records });
const A = { name: 'www', type: 'A' as const, data: '76.76.21.21', ttl: 600, priority: null };

try {
  env({ RESELLERCOTZ_API_KEY: undefined, VERCEL_ENV: undefined, FAKE_RESELLERCOTZ_FAULT: undefined });
  let calls = stub([]);
  expect('no key: not connected', [tz.resellercotzConnection(), tz.resellercotzConfigured()], [{ kind: 'none' }, false]);
  expect('no key: a read says so', await tz.getResellercotzDomain('example.co.tz'), { ok: false, problem: 'not_configured' });
  expect('no key: a change says so', await tz.createResellercotzDnsRecord('example.co.tz', A), { ok: false, problem: 'not_configured' });
  expect('no key: nothing is sent', calls.length, 0);

  env({ RESELLERCOTZ_API_KEY: KEY });
  expect('key: connected, never the key', tz.resellercotzConnection(), { kind: 'live' });

  calls = stub([ok({ domain: domainRow('Example.co.tz') }), ok({ nameservers: ['ns1.reseller.co.tz', 'ns2.reseller.co.tz', ''] })]);
  const got = await tz.getResellercotzDomain('example.co.tz');
  expect(
    'domain: read into the same fields as GoDaddy’s, never renewing by itself',
    got.ok && [got.value.domain, got.value.status, got.value.expiresAt?.toISOString(), got.value.createdAt?.toISOString(), got.value.autoRenew, got.value.privacy, got.value.transferLock, got.value.nameServers],
    ['example.co.tz', 'ACTIVE', '2027-03-14T00:00:00.000Z', '2026-03-14T00:00:00.000Z', false, false, true, ['ns1.reseller.co.tz', 'ns2.reseller.co.tz']],
  );
  expect(
    'domain: two GETs, the key in its own header and never as a bearer, no body',
    calls.map((call) => [call.method, call.url, call.key, call.auth, call.body]).sort(),
    [
      ['GET', `${BASE}/domains/example.co.tz`, KEY, null, null],
      ['GET', `${BASE}/domains/example.co.tz/nameservers`, KEY, null, null],
    ],
  );
  calls = stub([ok(domainRow('example.co.tz', { status: null, registry_status: 'pending delete', in_redemption: false })), json(500, {})]);
  const bare = await tz.getResellercotzDomain('example.co.tz');
  expect('domain: read without the wrapper, the registry’s word when it has none of its own, no name servers when they fail', bare.ok && [bare.value.status, bare.value.nameServers], ['PENDING_DELETE', []]);
  calls = stub([ok({ domain: domainRow('example.co.tz', { in_redemption: true }) }), ok({ nameservers: [] })]);
  const redeem = await tz.getResellercotzDomain('example.co.tz');
  expect('domain: in redemption is said so', redeem.ok && registrars.registrarStatusLabel(redeem.value.status), 'Expired, can still be redeemed');
  calls = stub([ok({ domain: { status: 'active' } }), ok({ nameservers: [] })]);
  expect('domain: an answer with no name is not believed', await tz.getResellercotzDomain('example.co.tz'), { ok: false, problem: 'unreachable' });
  calls = stub([json(200, { success: false, message: 'Something went wrong.' }), ok({ nameservers: [] })]);
  expect('domain: a 200 that says it failed is not believed', await tz.getResellercotzDomain('example.co.tz'), { ok: false, problem: 'invalid', detail: 'Something went wrong.' });

  const hundred = Array.from({ length: 100 }, (_, index) => domainRow(`d${String(index).padStart(3, '0')}.co.tz`));
  calls = stub([ok({ domains: hundred }), ok({ domains: [domainRow('last.co.tz'), { status: 'active' }] })]);
  const listed = await tz.listResellercotzDomains();
  expect('list: both pages, a row with no name left out', listed.ok && [listed.value.length, listed.value[100]?.domain], [101, 'last.co.tz']);
  expect('list: a page at a time until one is short', calls.map((call) => call.url), [`${BASE}/domains?page=1&per_page=100`, `${BASE}/domains?page=2&per_page=100`]);
  calls = stub([ok({ something: 'else' })]);
  expect('list: an answer with no list is not believed', await tz.listResellercotzDomains(), { ok: false, problem: 'unreachable' });

  calls = stub([zone([...zoneRows, { line: 4, type: 'WEIRD', name: 'x', value: 'y', ttl: 1 }, { type: 'TXT', name: '@', value: 'no line', ttl: 3600 }])]);
  const records = await tz.listResellercotzDnsRecords('example.co.tz');
  expect(
    'records: read, value as data, an unknown kind left out, a missing line as no id',
    records.ok && records.value.map((row) => [row.type, row.name, row.data, row.ttl, row.priority, row.id === null ? null : /^\d+\.[0-9a-f]{12}$/.test(row.id)]),
    [
      ['NS', '@', 'ns1.reseller.co.tz', 86400, null, true],
      ['A', '@', '76.76.21.21', 3600, null, true],
      ['MX', '@', 'mx1.titan.email', 3600, 10, true],
      ['TXT', '@', 'no line', 3600, null, null],
    ],
  );
  expect('records: one GET for the zone', calls.map((call) => `${call.method} ${call.url}`), [`GET ${BASE}/domains/example.co.tz/dns`]);
  const ids = records.ok ? records.value.map((row) => row.id) : [];
  expect('records: an id starts with the line', ids.slice(0, 3).map((id) => id?.split('.')[0]), ['1', '2', '3']);
  calls = stub([zone([], 'inactive')]);
  const off = await tz.listResellercotzDnsRecords('example.co.tz');
  expect('records: DNS not kept there is said as that, not as an empty zone', off, { ok: false, problem: 'conflict', detail: tz.DNS_NOT_KEPT });
  expect('records: and in words that are ours', off.ok === false && /not kept at the \.tz registrar/.test(tz.resellercotzProblemSentence(off)) && !/It said/.test(tz.resellercotzProblemSentence(off)), true);

  calls = stub([json(201, { success: true, message: 'Record created.', data: { records: [{ line: 4, type: 'A', name: 'www', value: '76.76.21.21', ttl: 600 }] } })]);
  const made = await tz.createResellercotzDnsRecord('example.co.tz', A);
  expect('add: read back on its line', made.ok && [made.value.name, made.value.type, made.value.data, made.value.ttl, made.value.id?.split('.')[0]], ['www', 'A', '76.76.21.21', 600, '4']);
  expect('add: one POST with the four fields as JSON, value not data', calls.map((call) => [call.method, call.url, call.key, call.body, call.type]), [['POST', `${BASE}/domains/example.co.tz/dns/records`, KEY, '{"type":"A","name":"www","value":"76.76.21.21","ttl":600}', 'application/json']]);
  calls = stub([ok(null)]);
  const quiet = await tz.createResellercotzDnsRecord('example.co.tz', A);
  expect('add: an answer with no record is still done, with no id to change it by', quiet.ok && [quiet.value.data, quiet.value.id], ['76.76.21.21', null]);
  calls = stub([new TypeError('fetch failed')]);
  expect('add: no answer is reported and never sent twice', [await tz.createResellercotzDnsRecord('example.co.tz', A), calls.length], [{ ok: false, problem: 'unreachable' }, 1]);

  const mx = { name: '@', type: 'MX' as const, data: 'mx2.titan.email', ttl: 3600, priority: 20 };
  calls = stub([zone(), ok({ records: [{ line: 3, type: 'MX', name: '@', value: 'mx2.titan.email', ttl: 3600, priority: 20 }] })]);
  const changed = await tz.replaceResellercotzDnsRecord('example.co.tz', ids[2]!, mx);
  expect('change: done', changed.ok && [changed.value.data, changed.value.priority], ['mx2.titan.email', 20]);
  expect('change: the zone is read again, then one PUT to that line, the priority sent for MX', calls.map((call) => [call.method, call.url, call.body]), [
    ['GET', `${BASE}/domains/example.co.tz/dns`, null],
    ['PUT', `${BASE}/domains/example.co.tz/dns/records/3`, '{"type":"MX","name":"@","value":"mx2.titan.email","ttl":3600,"priority":20}'],
  ]);
  // A record above was removed somewhere else, so line 2 is now what line 3 was.
  calls = stub([zone([zoneRows[0], { ...zoneRows[2], line: 2 }])]);
  expect('change: a line that no longer says the same is not touched', [await tz.replaceResellercotzDnsRecord('example.co.tz', ids[1]!, A), calls.map((call) => call.method)], [{ ok: false, problem: 'not_found' }, ['GET']]);
  calls = stub([zone([zoneRows[0], { ...zoneRows[2], line: 2 }])]);
  expect('remove: nor is it removed', [await tz.deleteResellercotzDnsRecord('example.co.tz', ids[1]!), calls.map((call) => call.method)], [{ ok: false, problem: 'not_found' }, ['GET']]);
  calls = stub([]);
  expect('remove: an id that is not ours sends nothing', [await tz.deleteResellercotzDnsRecord('example.co.tz', '2'), await tz.deleteResellercotzDnsRecord('example.co.tz', '../2.abcdefabcdef'), calls.length], [{ ok: false, problem: 'not_found' }, { ok: false, problem: 'not_found' }, 0]);
  calls = stub([zone(), ok(null)]);
  expect('remove: done', await tz.deleteResellercotzDnsRecord('example.co.tz', ids[1]!), { ok: true, value: null });
  expect('remove: the zone is read again, then one DELETE to that line', calls.map((call) => `${call.method} ${call.url}`), [`GET ${BASE}/domains/example.co.tz/dns`, `DELETE ${BASE}/domains/example.co.tz/dns/records/2`]);
  calls = stub([zone(), new Response(null, { status: 204 })]);
  expect('remove: done on 204 too', await tz.deleteResellercotzDnsRecord('example.co.tz', ids[1]!), { ok: true, value: null });

  const problem = async (answer: Response | Error) => {
    stub([answer]);
    return tz.createResellercotzDnsRecord('example.co.tz', A);
  };
  expect('401: the key was turned away', await problem(json(401, { success: false, message: 'Invalid API key.' })), { ok: false, problem: 'refused' });
  expect('403: not from here, with what was said', await problem(json(403, { success: false, message: 'This IP address is not allowed.' })), { ok: false, problem: 'not_allowed', detail: 'This IP address is not allowed.' });
  expect('404: not ours', await problem(json(404, { success: false, message: 'Domain not found.' })), { ok: false, problem: 'not_found' });
  expect('422: not accepted, with the message and what it names, said once', await problem(json(422, { success: false, message: 'Registry failed.', errors: { registry: ['Registry failed.'], ttl: ['The ttl is too small.'] } })), { ok: false, problem: 'invalid', detail: 'Registry failed. The ttl is too small.' });
  expect('429 with no body: try later', await problem(new Response(null, { status: 429 })), { ok: false, problem: 'unreachable' });
  expect('500: try later', await problem(json(500, {})), { ok: false, problem: 'unreachable' });
  expect('a page that is not JSON: try later', await problem(new Response('<html>', { status: 200 })), { ok: false, problem: 'unreachable' });
  expect('no answer: try later', await problem(new TypeError('fetch failed')), { ok: false, problem: 'unreachable' });
  const leak = await problem(json(403, { success: false, message: `Key ${KEY} is not allowed from this address` }));
  expect('the key is taken out of anything the registrar said', JSON.stringify(leak).includes(KEY), false);
  expect('sentence: what it means, then what was said', tz.resellercotzProblemSentence({ problem: 'invalid', detail: 'CNAME on the domain itself' }), `${tz.RESELLERCOTZ_PROBLEM.invalid} It said: CNAME on the domain itself.`);
  expect('sentence: no answer says nothing more', tz.resellercotzProblemSentence({ problem: 'unreachable', detail: 'x' }), tz.RESELLERCOTZ_PROBLEM.unreachable);
  expect('sentence: no key names the setting', /RESELLERCOTZ_API_KEY/.test(tz.resellercotzProblemSentence({ problem: 'not_configured' })), true);
} finally {
  globalThis.fetch = realFetch;
}

// ── The stand-in, through the same code ─────────────────────────────────────
{
  const scratch = mkdtempSync(join(tmpdir(), 'check-tz-registrar-'));
  const stateFile = join(scratch, 'fake-resellercotz.json');
  try {
    env({ RESELLERCOTZ_API_KEY: 'fake', FAKE_RESELLERCOTZ_STATE: stateFile, FAKE_RESELLERCOTZ_FAULT: undefined, VERCEL_ENV: undefined, GODADDY_ACCESS_TOKEN: undefined });
    const client = registrars.registrarFor('mwangabakery.co.tz');
    expect('stand-in: chosen by the word fake', [tz.resellercotzConnection().kind, client.configured(), registrars.REGISTRARS.godaddy.configured()], ['fake', true, false]);
    const listed = await client.listDomains();
    expect('stand-in: three domains', listed.ok && listed.value.map((domain) => domain.domain), ['kilimanjarotours.co.tz', 'mwangabakery.co.tz', 'pwanilodge.or.tz']);
    expect('stand-in: a domain not ours is not found', await client.getDomain('someone-else.co.tz'), { ok: false, problem: 'not_found' });
    const name = 'mwangabakery.co.tz';
    const held = await client.getDomain(name);
    expect('stand-in: one domain, with its name servers', held.ok && [held.value.status, held.value.expiresAt?.toISOString().slice(0, 10), held.value.nameServers.length, client.dnsInUse(held.value)], ['ACTIVE', '2027-03-14', 2, true]);
    const before = await client.listDnsRecords(name);
    expect('stand-in: its records are read', before.ok && before.value.map((row) => row.type), ['NS', 'NS', 'A', 'CNAME', 'MX', 'TXT']);
    const other = await client.listDnsRecords('pwanilodge.or.tz');
    expect('stand-in: a domain whose DNS is elsewhere says so', other.ok === false && other.detail, tz.DNS_NOT_KEPT);
    const refusedAdd = await client.createDnsRecord('pwanilodge.or.tz', A);
    expect('stand-in: and takes no record', refusedAdd.ok === false && refusedAdd.problem, 'conflict');

    const made = await client.createDnsRecord(name, { name: 'shop', type: 'CNAME', data: 'cname.vercel-dns.com', ttl: 3600, priority: null });
    expect('stand-in: a record is added, on the last line', made.ok && [made.value.name, made.value.type, made.value.id?.split('.')[0]], ['shop', 'CNAME', '7']);
    const id = made.ok ? made.value.id! : '';
    const changed = await client.replaceDnsRecord(name, id, { name: 'shop', type: 'CNAME', data: 'other.vercel-dns.com', ttl: 600, priority: null });
    expect('stand-in: and replaced', changed.ok && [changed.value.data, changed.value.ttl], ['other.vercel-dns.com', 600]);
    expect('stand-in: the id from before the change no longer works', await client.deleteDnsRecord(name, id), { ok: false, problem: 'not_found' });
    // A second process sees it: the state is in the file.
    const again = createFakeResellercotz({ stateFile });
    const seen = (await (await again(`https://reseller.co.tz/api/v1/domains/${name}/dns`, { headers: { 'X-API-KEY': 'x' } })).json()) as { data: { records: { value: string }[] } };
    expect('stand-in: what was done is kept in its file', seen.data.records.some((row) => row.value === 'other.vercel-dns.com'), true);

    // Lines move: remove the A record on line 3, and the id held for the old line 4 must not remove what is on line 4 now.
    const rows = before.ok ? before.value : [];
    const [a, cname] = [rows.find((row) => row.type === 'A')!, rows.find((row) => row.type === 'CNAME')!];
    expect('stand-in: removed', await client.deleteDnsRecord(name, a.id!), { ok: true, value: null });
    expect('stand-in: after a removal above it, an old id is refused, not aimed at the next record', await client.deleteDnsRecord(name, cname.id!), { ok: false, problem: 'not_found' });
    const after = await client.listDnsRecords(name);
    expect('stand-in: and every other record is still there', after.ok && after.value.map((row) => `${row.type} ${row.name}`), ['NS @', 'NS @', 'CNAME www', 'MX @', 'TXT @', 'CNAME shop']);
    const fresh = after.ok ? after.value.find((row) => row.name === 'www')! : null;
    expect('stand-in: read again, it is removed by its new id', fresh && (await client.deleteDnsRecord(name, fresh.id!)), { ok: true, value: null });

    const ns = after.ok ? after.value.find((row) => row.type === 'NS')!.id! : '';
    const kept = await client.deleteDnsRecord(name, ns);
    expect('stand-in: its own NS record is not removed', kept.ok === false && kept.problem, 'invalid');
    const apex = await client.createDnsRecord(name, { name: '@', type: 'CNAME', data: 'x.example.com', ttl: 3600, priority: null });
    expect('stand-in: a CNAME on the domain itself is not accepted, and it says why', apex.ok === false && [apex.problem, apex.detail], ['invalid', 'A CNAME record cannot be set on the domain itself.']);
    const no = await again(`https://reseller.co.tz/api/v1/domains`, { headers: {} });
    expect('stand-in: no key, no answer', no.status, 401);
    for (const [method, path] of [['POST', '/domains/register'], ['POST', `/domains/${name}/renew`], ['POST', `/domains/${name}/dns/provision`], ['POST', `/domains/${name}/nameservers`], ['POST', '/domains/check']] as const) {
      const answer = await again(`https://reseller.co.tz/api/v1${path}`, { method, headers: { 'X-API-KEY': 'x' }, body: '{}' });
      expect(`stand-in: it does not answer ${method} ${path}`, answer.status, 404);
    }

    expect('faults: only the ones it knows', readResellercotzFaults(' Refused, nonsense ,busy'), ['refused', 'busy']);
    env({ FAKE_RESELLERCOTZ_FAULT: 'refused' });
    expect('fault refused: the key is turned away', await client.listDomains(), { ok: false, problem: 'refused' });
    env({ FAKE_RESELLERCOTZ_FAULT: 'unreachable' });
    expect('fault unreachable: no answer', await client.getDomain(name), { ok: false, problem: 'unreachable' });
    env({ FAKE_RESELLERCOTZ_FAULT: 'busy' });
    expect('fault busy: try later', await client.listDnsRecords(name), { ok: false, problem: 'unreachable' });
    env({ FAKE_RESELLERCOTZ_FAULT: 'not_allowed' });
    const away = await client.listDomains();
    expect('fault not_allowed: this server’s address is not on the key’s list', away.ok === false && [away.problem, /server addresses/.test(client.problemSentence(away))], ['not_allowed', true]);
    env({ FAKE_RESELLERCOTZ_FAULT: undefined });

    env({ VERCEL_ENV: 'production' });
    expect('production: the stand-in is refused', [tz.resellercotzConnection().kind, client.configured()], ['fake_refused', false]);
    expect('production: and nothing is asked', await client.getDomain(name), { ok: false, problem: 'not_configured' });
    let threw = false;
    try {
      createFakeResellercotz({ stateFile });
    } catch {
      threw = true;
    }
    expect('production: the stand-in will not even start', threw, true);
    const build = spawnSync(process.execPath, ['scripts/check-env.mjs'], {
      env: { PATH: process.env.PATH ?? '', VERCEL_ENV: 'production', DATABASE_URL: 'postgres://x', CONSOLE_SESSION_SECRET: 'x', RESEND_API_KEY: 'x', RESELLERCOTZ_API_KEY: 'fake' } as unknown as NodeJS.ProcessEnv,
      encoding: 'utf8',
    });
    expect('production: a build with the stand-in stops, and says why', [build.status, /RESELLERCOTZ_API_KEY is "fake"/.test(build.stderr)], [1, true]);
  } finally {
    process.env = { ...savedEnv };
    rmSync(scratch, { recursive: true, force: true });
  }
}

// ── What the code may not do ────────────────────────────────────────────────
function walk(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return path === 'src/generated' ? [] : walk(path);
    return /\.(ts|tsx|mts|mjs|js)$/.test(entry.name) ? [path] : [];
  });
}
{
  const files = walk('src').map((file) => ({ file, text: readFileSync(file, 'utf8') }));
  expect(
    'key: RESELLERCOTZ_API_KEY is read only in integrations/resellercotz.ts',
    files.filter(({ text }) => /process\.env(\.RESELLERCOTZ_API_KEY|\[['"]RESELLERCOTZ_API_KEY)/.test(text)).map(({ file }) => file),
    ['src/lib/console/integrations/resellercotz.ts'],
  );
  expect(
    'address: the registrar’s address is written as code only in integrations/resellercotz.ts',
    files.filter(({ text }) => /https:\/\/reseller\.co\.tz/.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''))).map(({ file }) => file),
    ['src/lib/console/integrations/resellercotz.ts'],
  );
  const client = readFileSync('src/lib/console/integrations/resellercotz.ts', 'utf8');
  // Comments say what is not sent; the code is what is checked.
  const code = client.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  expect(
    'never sent: nothing that spends the wallet or moves a domain',
    ['/register', '/renew', '/transfer', 'provision', '/check', 'whois', 'epp', '/lock', '/privacy', '/sync', 'sms'].filter((word) => code.toLowerCase().includes(word)),
    [],
  );
  expect('never sent: name servers are only read', [...code.matchAll(/call\('(\w+)',\s*`[^`]*nameservers/g)].map((match) => match[1]), ['GET']);
  expect('never sent: every call is one of five', [...code.matchAll(/call\('(\w+)',\s*`([^`]+)`/g)].map((match) => `${match[1]} ${match[2]}`).sort(), [
    'DELETE /domains/${encodeURIComponent(zone)}/dns/records/${line.value}',
    'GET /domains/${encodeURIComponent(zone)}/dns',
    'GET /domains/${name}',
    'GET /domains/${name}/nameservers',
    'GET /domains?page=${page}&per_page=${PAGE_SIZE}',
    'POST /domains/${encodeURIComponent(zone)}/dns/records',
    'PUT /domains/${encodeURIComponent(zone)}/dns/records/${line.value}',
  ]);
  expect('never logged: the client writes nothing to the console', /console\.(log|info|warn|error)/.test(code), false);
  expect(
    'outside the integrations folder, only the settings page imports the client, for the state of the connection',
    files.filter(({ text }) => /from ['"][^'"]*integrations\/resellercotz['"]/.test(text)).map(({ file, text }) => [file, /resellercotzConnection/.test(text)]),
    [['src/app/admin/settings/hosting/page.tsx', true]],
  );
  expect(
    'only the registrar service and the two pages that show a registrar import the list of registrars',
    files.filter(({ text }) => /from ['"][^'"]*integrations\/registrars['"]/.test(text)).map(({ file }) => file).sort(),
    ['src/app/admin/services/[id]/page.tsx', 'src/app/admin/settings/hosting/page.tsx', 'src/lib/console/services/registrar.ts'],
  );
  expect('portal: no page for clients reaches a registrar', files.filter(({ file, text }) => /^src\/app\/portal\//.test(file) && /integrations\/(registrars|resellercotz|fake-resellercotz)/.test(text)).map(({ file }) => file), []);
  const service = readFileSync('src/lib/console/services/registrar.ts', 'utf8');
  expect('service: the registrar for a change is the one the name’s ending gives', /return \{ ok: true, row, domain, registrar: registrarFor\(domain\) \}/.test(service), true);
  expect('service: a name is asked about at one registrar', (service.match(/registrarFor\(/g) ?? []).length, 2);
}

if (failures.length > 0) {
  console.error(`.tz registrar check failed, ${failures.length} of ${count}:`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(
  `.tz registrar check passed: ${count} cases. Names ending .tz are asked about at reseller.co.tz and every other name at GoDaddy; it is asked only to list domains and to read, add, replace and remove DNS records, through one file that alone holds the key; a record is changed only while its line still says what was read; nothing that spends the wallet or moves a domain is sent; the stand-in is refused in production.`,
);
