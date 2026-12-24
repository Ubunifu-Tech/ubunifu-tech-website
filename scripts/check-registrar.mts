/**
 * The domain registrar: the rules for a DNS record, what the console says to
 * the registrar and how it reads each answer, the stand-in for it, and what
 * the code may not send. Nothing here contacts a registrar: every call goes
 * to a stand-in for fetch or to fake-godaddy.ts.
 *
 * Run with: npm run check:registrar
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

const rules = await import('../src/lib/console/dns-rules');
const godaddy = await import('../src/lib/console/integrations/godaddy');
const { createFakeGodaddy, readGodaddyFaults } = await import('../src/lib/console/integrations/fake-godaddy');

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

// ── The rules for a record ──────────────────────────────────────────────────
{
  const zone = 'example.co.tz';
  const read = (type: string, name: string, data: string, ttl: string | number = '3600', priority: string | null = null) =>
    rules.readDnsRecord({ type, name, data, ttl, priority }, zone);
  const field = (result: ReturnType<typeof read>) => (result.ok ? 'ok' : result.field);

  expect('name: empty is the domain itself', rules.readDnsName('', zone), '@');
  expect('name: @ is the domain itself', rules.readDnsName('@', zone), '@');
  expect('name: the domain typed in full is the domain itself', rules.readDnsName('Example.co.tz.', zone), '@');
  expect('name: the whole name loses the domain', rules.readDnsName('WWW.example.co.tz', zone), 'www');
  expect('name: an underscore label is kept', rules.readDnsName('_dmarc', zone), '_dmarc');
  expect('name: two labels', rules.readDnsName('_acme-challenge.shop', zone), '_acme-challenge.shop');
  expect('name: a star alone', rules.readDnsName('*', zone), '*');
  expect('name: a space is refused', rules.readDnsName('my site', zone), null);
  expect('name: a leading hyphen is refused', rules.readDnsName('-www', zone), null);
  expect('name: an address is refused', rules.readDnsName('https://www', zone), null);

  expect('A: read', read('A', 'www', ' 76.76.21.21 '), { ok: true, record: { name: 'www', type: 'A', data: '76.76.21.21', ttl: 3600, priority: null } });
  expect('A: a name is not an address', field(read('A', 'www', 'vercel.com')), 'data');
  expect('A: 256 is not an address', field(read('A', 'www', '256.1.1.1')), 'data');
  expect('AAAA: read, in lower case', read('AAAA', '@', '2606:4700::1111'), { ok: true, record: { name: '@', type: 'AAAA', data: '2606:4700::1111', ttl: 3600, priority: null } });
  expect('AAAA: an IPv4 address is refused', field(read('AAAA', '@', '76.76.21.21')), 'data');
  expect('AAAA: two gaps are refused', field(read('AAAA', '@', '2606::4700::1')), 'data');
  expect('CNAME: read, without the last dot', read('CNAME', 'www', 'CNAME.vercel-dns.com.'), { ok: true, record: { name: 'www', type: 'CNAME', data: 'cname.vercel-dns.com', ttl: 3600, priority: null } });
  expect('CNAME: never on the domain itself', field(read('CNAME', '@', 'cname.vercel-dns.com')), 'name');
  expect('CNAME: one word is not a name', field(read('CNAME', 'www', 'vercel')), 'data');
  expect('MX: read, priority 10 when none is given', read('MX', '', 'mx1.titan.email'), { ok: true, record: { name: '@', type: 'MX', data: 'mx1.titan.email', ttl: 3600, priority: 10 } });
  expect('MX: its priority is kept', read('MX', '@', 'mx2.titan.email', '3600', '20').ok && (read('MX', '@', 'mx2.titan.email', '3600', '20') as { record: { priority: number } }).record.priority, 20);
  expect('MX: a priority that is not a number', field(read('MX', '@', 'mx1.titan.email', '3600', 'first')), 'priority');
  expect('MX: no star', field(read('MX', '*', 'mx1.titan.email')), 'name');
  expect('TXT: read, without the quotes a person typed', read('TXT', '_dmarc', '"v=DMARC1; p=none"'), { ok: true, record: { name: '_dmarc', type: 'TXT', data: 'v=DMARC1; p=none', ttl: 3600, priority: null } });
  expect('TXT: empty is refused', field(read('TXT', '@', '  ')), 'data');
  expect('TXT: a line break is refused', field(read('TXT', '@', 'one\ntwo')), 'data');
  expect('TXT: too long is refused', field(read('TXT', '@', 'x'.repeat(1001))), 'data');
  expect('kind: NS is not written from here', field(read('NS', '@', 'ns1.example.com')), 'type');
  expect('kind: SRV is not written from here', field(read('SRV', '_sip', 'sip.example.com')), 'type');
  expect('ttl: under ten minutes is refused', field(read('A', 'www', '76.76.21.21', '300')), 'ttl');
  expect('ttl: over a day is refused', field(read('A', 'www', '76.76.21.21', '90000')), 'ttl');
  expect('ttl: empty is an hour', (read('A', 'www', '76.76.21.21', '') as { record: { ttl: number } }).record.ttl, 3600);
  expect('ttl: not a number is refused', field(read('A', 'www', '76.76.21.21', 'soon')), 'ttl');

  expect('words: the whole name', [rules.dnsFullName('@', zone), rules.dnsFullName('www', zone)], [zone, `www.${zone}`]);
  expect('words: how long', [600, 3600, 14400, 86400, 90].map(rules.formatTtl), ['10 minutes', '1 hour', '4 hours', '1 day', '90 seconds']);
  expect('words: one line for Activity', rules.describeDnsRecord({ name: '@', type: 'MX', data: 'mx1.titan.email', priority: 10 }, zone), 'MX example.co.tz to mx1.titan.email, priority 10');
  expect('words: long text is cut', rules.describeDnsRecord({ name: '@', type: 'TXT', data: 'x'.repeat(80) }, zone).length, 'TXT example.co.tz to '.length + 60);
  const record = (type: string, id: string | null = 'rec_1') => ({ id, name: '@', type: type as never, data: 'x', ttl: 3600, priority: null });
  expect('may change: A, AAAA, CNAME, MX and TXT, with an id', ['A', 'AAAA', 'CNAME', 'MX', 'TXT'].map((type) => rules.dnsRecordEditable(record(type))), [true, true, true, true, true]);
  expect('may change: never NS, SOA, SRV or CAA', ['NS', 'SOA', 'SRV', 'CAA'].map((type) => rules.dnsRecordEditable(record(type))), [false, false, false, false]);
  expect('may change: never one with no id', rules.dnsRecordEditable(record('A', null)), false);
  expect(
    'order: the domain first, then by name, then by kind',
    rules
      .sortDnsRecords([
        { ...record('TXT'), name: 'www' },
        { ...record('MX'), name: '@' },
        { ...record('A'), name: '_dmarc' },
        { ...record('A'), name: '@' },
      ])
      .map((row) => `${row.name} ${row.type}`),
    ['@ A', '@ MX', '_dmarc A', 'www TXT'],
  );
}

// ── What is said to the registrar ───────────────────────────────────────────
type Call = { method: string; url: string; auth: string | null; body: string | null; type: string | null };
const realFetch = globalThis.fetch;
/** Replaces fetch for one case. Each answer is used once, in order. */
function stub(answers: (Response | Error)[]): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      method: init?.method ?? 'GET',
      url: String(input),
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
const TOKEN = 'pat-for-the-check-0123456789';
const BASE = 'https://api.godaddy.com/v3/domains';
const domainRow = (domain: string) => ({
  domain,
  status: 'ACTIVE',
  expiresAt: '2027-06-12T10:02:10Z',
  createdAt: '2026-06-12T10:02:10Z',
  autoRenew: true,
  privacy: false,
  transferLock: true,
  nameServers: ['ns01.domaincontrol.com', 'ns02.domaincontrol.com'],
});
const A = { name: 'www', type: 'A' as const, data: '76.76.21.21', ttl: 600, priority: null };

try {
  env({ GODADDY_ACCESS_TOKEN: undefined, GODADDY_ENV: undefined, VERCEL_ENV: undefined, FAKE_GODADDY_FAULT: undefined });
  let calls = stub([]);
  expect('no token: not connected', [godaddy.godaddyConnection(), godaddy.registrarConfigured()], [{ kind: 'none' }, false]);
  expect('no token: a read says so', await godaddy.getRegistrarDomain('example.com'), { ok: false, problem: 'not_configured' });
  expect('no token: a change says so', await godaddy.createDnsRecord('example.com', A), { ok: false, problem: 'not_configured' });
  expect('no token: nothing is sent', calls.length, 0);

  env({ GODADDY_ACCESS_TOKEN: TOKEN });
  expect('token: connected, never the token', godaddy.godaddyConnection(), { kind: 'godaddy', test: false });

  calls = stub([json(200, domainRow('Example.com'))]);
  const got = await godaddy.getRegistrarDomain('example.com');
  expect('domain: read', got.ok && [got.value.domain, got.value.status, got.value.expiresAt?.toISOString(), got.value.autoRenew, got.value.nameServers.length], ['example.com', 'ACTIVE', '2027-06-12T10:02:10.000Z', true, 2]);
  expect('domain: one GET, the token as a bearer, no body', calls, [{ method: 'GET', url: `${BASE}/domain-names/example.com`, auth: `Bearer ${TOKEN}`, body: null, type: null }]);
  calls = stub([json(200, { domain: 'example.com' })]);
  expect('domain: an answer with no status is not believed', await godaddy.getRegistrarDomain('example.com'), { ok: false, problem: 'unreachable' });

  calls = stub([
    json(200, { items: [domainRow('a.com'), domainRow('b.com')], links: [{ rel: 'self', href: '/v3/domains/domain-names?pageSize=100' }, { rel: 'next', href: '/v3/domains/domain-names?pageSize=100&pageToken=abc' }] }),
    json(200, { items: [domainRow('c.com')], links: [{ rel: 'self', href: '/v3/domains/domain-names?pageSize=100&pageToken=abc' }] }),
  ]);
  const listed = await godaddy.listRegistrarDomains();
  expect('list: both pages', listed.ok && listed.value.map((domain) => domain.domain), ['a.com', 'b.com', 'c.com']);
  expect('list: the next link is followed, on the registrar’s own address', calls.map((call) => call.url), [`${BASE}/domain-names?pageSize=100`, `${BASE}/domain-names?pageSize=100&pageToken=abc`]);
  calls = stub([json(200, { items: [domainRow('a.com')], links: [{ rel: 'next', href: 'https://elsewhere.example/v3/domains/domain-names?pageToken=x' }] })]);
  expect('list: a next link to somewhere else is not followed', [(await godaddy.listRegistrarDomains()).ok, calls.length], [true, 1]);

  calls = stub([json(200, { items: [{ recordId: 'rec_1', name: '@', type: 'MX', data: 'mx1.titan.email', ttl: 3600, priority: 10 }, { name: '@', type: 'NS', data: 'ns01.domaincontrol.com', ttl: 3600 }, { name: 'x', type: 'WEIRD', data: 'y', ttl: 1 }], links: [] })]);
  expect('records: read, an unknown kind left out, a missing id as null', await godaddy.listDnsRecords('example.com'), {
    ok: true,
    value: [
      { id: 'rec_1', name: '@', type: 'MX', data: 'mx1.titan.email', ttl: 3600, priority: 10 },
      { id: null, name: '@', type: 'NS', data: 'ns01.domaincontrol.com', ttl: 3600, priority: null },
    ],
  });
  expect('records: one GET for the zone', calls.map((call) => `${call.method} ${call.url}`), [`GET ${BASE}/zones/example.com/dns-records?page=1&pageSize=100`]);

  calls = stub([json(201, { recordId: 'rec_9', ...A })]);
  expect('add: read back with its id', await godaddy.createDnsRecord('example.com', A), { ok: true, value: { id: 'rec_9', name: 'www', type: 'A', data: '76.76.21.21', ttl: 600, priority: null } });
  expect('add: one POST with the four fields as JSON', calls, [{ method: 'POST', url: `${BASE}/zones/example.com/dns-records`, auth: `Bearer ${TOKEN}`, body: '{"name":"www","type":"A","data":"76.76.21.21","ttl":600}', type: 'application/json' }]);
  calls = stub([new TypeError('fetch failed')]);
  expect('add: no answer is reported and never sent twice', [await godaddy.createDnsRecord('example.com', A), calls.length], [{ ok: false, problem: 'unreachable' }, 1]);

  calls = stub([json(200, { recordId: 'rec/1', name: '@', type: 'MX', data: 'mx1.titan.email', ttl: 3600, priority: 5 })]);
  await godaddy.replaceDnsRecord('example.com', 'rec/1', { name: '@', type: 'MX', data: 'mx1.titan.email', ttl: 3600, priority: 5 });
  expect('change: one PUT to the record, its id escaped, the priority sent for MX', calls.map((call) => [call.method, call.url, call.body]), [['PUT', `${BASE}/zones/example.com/dns-records/rec%2F1`, '{"name":"@","type":"MX","data":"mx1.titan.email","ttl":3600,"priority":5}']]);
  calls = stub([new Response(null, { status: 204 })]);
  expect('remove: done on 204', await godaddy.deleteDnsRecord('example.com', 'rec_1'), { ok: true, value: null });
  expect('remove: one DELETE to the record', calls.map((call) => `${call.method} ${call.url}`), [`DELETE ${BASE}/zones/example.com/dns-records/rec_1`]);

  const problem = async (answer: Response | Error) => {
    stub([answer]);
    return godaddy.replaceDnsRecord('example.com', 'rec_1', A);
  };
  expect('401: the token was turned away', await problem(json(401, { name: 'UNAUTHENTICATED', message: 'no' })), { ok: false, problem: 'refused' });
  expect('403: the token may not, with what was said', await problem(json(403, { name: 'FORBIDDEN', message: 'Missing scope domains.dns:update' })), { ok: false, problem: 'not_allowed', detail: 'Missing scope domains.dns:update' });
  expect('404: not ours', await problem(json(404, { name: 'NOT_FOUND', message: 'x' })), { ok: false, problem: 'not_found' });
  expect('409: the registrar’s own record', (await problem(json(409, { name: 'dns_record_not_mutable', message: 'Managed record' }))).ok === false && (await problem(json(409, { message: 'Managed record' }))), { ok: false, problem: 'conflict', detail: 'Managed record' });
  expect('422: not accepted, with the detail, in the v3 shape', await problem(json(422, { name: 'X', message: 'Invalid.', details: [{ issue: 'Y', description: 'CNAME at apex.' }] })), { ok: false, problem: 'invalid', detail: 'Invalid. CNAME at apex.' });
  expect('400: not accepted, in the older shape', await problem(json(400, { code: 'X', message: 'Bad.', fields: [{ path: 'ttl', message: 'Too small.' }] })), { ok: false, problem: 'invalid', detail: 'Bad. Too small.' });
  expect('429 with no body: try later', await problem(new Response(null, { status: 429 })), { ok: false, problem: 'unreachable' });
  expect('500: try later', await problem(json(500, {})), { ok: false, problem: 'unreachable' });
  expect('no answer: try later', await problem(new TypeError('fetch failed')), { ok: false, problem: 'unreachable' });
  const leak = await problem(json(403, { message: `Token ${TOKEN} lacks scope` }));
  expect('the token is taken out of anything the registrar said', JSON.stringify(leak).includes(TOKEN), false);
  expect('sentence: what it means, then what was said', godaddy.registrarProblemSentence({ problem: 'invalid', detail: 'CNAME at apex' }), `${godaddy.REGISTRAR_PROBLEM.invalid} It said: CNAME at apex.`);
  expect('sentence: no answer says nothing more', godaddy.registrarProblemSentence({ problem: 'unreachable', detail: 'x' }), godaddy.REGISTRAR_PROBLEM.unreachable);

  env({ GODADDY_ENV: 'OTE' });
  calls = stub([json(200, domainRow('example.com'))]);
  await godaddy.getRegistrarDomain('example.com');
  expect('test environment: the test address, and the page is told', [godaddy.godaddyConnection(), calls[0]?.url], [{ kind: 'godaddy', test: true }, 'https://api.ote-godaddy.com/v3/domains/domain-names/example.com']);
  env({ GODADDY_ENV: undefined });

  expect('name servers: the registrar’s own', godaddy.usesRegistrarDns(['ns01.domaincontrol.com', 'NS02.domaincontrol.com.']), true);
  expect('name servers: somewhere else', godaddy.usesRegistrarDns(['ns1.vercel-dns.com', 'ns2.vercel-dns.com']), false);
  expect('name servers: none given', godaddy.usesRegistrarDns([]), false);
} finally {
  globalThis.fetch = realFetch;
}

// ── The stand-in, through the same code ─────────────────────────────────────
{
  const scratch = mkdtempSync(join(tmpdir(), 'check-registrar-'));
  const stateFile = join(scratch, 'fake-godaddy.json');
  try {
    env({ GODADDY_ACCESS_TOKEN: 'fake', FAKE_GODADDY_STATE: stateFile, FAKE_GODADDY_FAULT: undefined, VERCEL_ENV: undefined });
    expect('stand-in: chosen by the word fake', godaddy.godaddyConnection().kind, 'fake');
    const listed = await godaddy.listRegistrarDomains();
    expect('stand-in: three domains', listed.ok && listed.value.map((domain) => domain.domain), ['mwangabakery.com', 'nifuatetanzania.com', 'pwanilodge.com']);
    expect('stand-in: a domain not ours is not found', await godaddy.getRegistrarDomain('someone-else.com'), { ok: false, problem: 'not_found' });
    const zone = 'mwangabakery.com';
    const before = await godaddy.listDnsRecords(zone);
    expect('stand-in: its records are read', before.ok && before.value.map((row) => row.type), ['NS', 'NS', 'SOA', 'A']);
    const made = await godaddy.createDnsRecord(zone, { name: 'www', type: 'CNAME', data: 'cname.vercel-dns.com', ttl: 3600, priority: null });
    expect('stand-in: a record is added', made.ok && [made.value.name, made.value.type, !!made.value.id], ['www', 'CNAME', true]);
    const id = made.ok ? made.value.id! : '';
    const changed = await godaddy.replaceDnsRecord(zone, id, { name: 'www', type: 'CNAME', data: 'other.vercel-dns.com', ttl: 600, priority: null });
    expect('stand-in: and replaced', changed.ok && [changed.value.data, changed.value.ttl, changed.value.id === id], ['other.vercel-dns.com', 600, true]);
    // A second process sees it: the state is in the file.
    const again = createFakeGodaddy({ stateFile });
    const seen = (await (await again(`https://api.godaddy.com/v3/domains/zones/${zone}/dns-records`, { headers: { Authorization: 'Bearer x' } })).json()) as { items: { data: string }[] };
    expect('stand-in: what was done is kept in its file', seen.items.some((row) => row.data === 'other.vercel-dns.com'), true);
    expect('stand-in: removed', await godaddy.deleteDnsRecord(zone, id), { ok: true, value: null });
    expect('stand-in: removing it twice is not found', await godaddy.deleteDnsRecord(zone, id), { ok: false, problem: 'not_found' });
    const ns = before.ok ? before.value.find((row) => row.type === 'NS')!.id! : '';
    expect('stand-in: its own NS record is not removed', (await godaddy.deleteDnsRecord(zone, ns)).ok === false && (await godaddy.deleteDnsRecord(zone, ns)), { ok: false, problem: 'conflict', detail: 'Registrar-managed NS and SOA records cannot be changed.' });
    const apex = await godaddy.createDnsRecord(zone, { name: '@', type: 'CNAME', data: 'x.example.com', ttl: 3600, priority: null });
    expect('stand-in: a CNAME on the domain itself is not accepted', apex.ok === false && apex.problem, 'invalid');
    const no = await again(`https://api.godaddy.com/v3/domains/domain-names`, { headers: {} });
    expect('stand-in: no bearer token, no answer', no.status, 401);
    const other = await again(`https://api.godaddy.com/v3/domains/registrations`, { method: 'POST', headers: { Authorization: 'Bearer x' }, body: '{}' });
    expect('stand-in: it does not answer a registration', other.status, 404);

    expect('faults: only the ones it knows', readGodaddyFaults(' Refused, nonsense ,busy'), ['refused', 'busy']);
    env({ FAKE_GODADDY_FAULT: 'refused' });
    expect('fault refused: the token is turned away', await godaddy.listRegistrarDomains(), { ok: false, problem: 'refused' });
    env({ FAKE_GODADDY_FAULT: 'unreachable' });
    expect('fault unreachable: no answer', await godaddy.getRegistrarDomain(zone), { ok: false, problem: 'unreachable' });
    env({ FAKE_GODADDY_FAULT: 'busy' });
    expect('fault busy: try later', await godaddy.listDnsRecords(zone), { ok: false, problem: 'unreachable' });
    env({ FAKE_GODADDY_FAULT: 'no_scope' });
    expect('fault no_scope: reads still work', (await godaddy.getRegistrarDomain(zone)).ok, true);
    const refused = await godaddy.createDnsRecord(zone, A);
    expect('fault no_scope: a change is not allowed', refused.ok === false && refused.problem, 'not_allowed');
    env({ FAKE_GODADDY_FAULT: undefined });

    env({ VERCEL_ENV: 'production' });
    expect('production: the stand-in is refused', [godaddy.godaddyConnection().kind, godaddy.registrarConfigured()], ['fake_refused', false]);
    expect('production: and nothing is asked', await godaddy.getRegistrarDomain(zone), { ok: false, problem: 'not_configured' });
    let threw = false;
    try {
      createFakeGodaddy({ stateFile });
    } catch {
      threw = true;
    }
    expect('production: the stand-in will not even start', threw, true);
    const build = spawnSync(process.execPath, ['scripts/check-env.mjs'], {
      env: { PATH: process.env.PATH ?? '', VERCEL_ENV: 'production', DATABASE_URL: 'postgres://x', CONSOLE_SESSION_SECRET: 'x', RESEND_API_KEY: 'x', GODADDY_ACCESS_TOKEN: 'fake' } as unknown as NodeJS.ProcessEnv,
      encoding: 'utf8',
    });
    expect('production: a build with the stand-in stops, and says why', [build.status, /GODADDY_ACCESS_TOKEN is "fake"/.test(build.stderr)], [1, true]);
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
    'token: GODADDY_ACCESS_TOKEN is read only in integrations/godaddy.ts',
    files.filter(({ text }) => /process\.env(\.GODADDY_ACCESS_TOKEN|\[['"]GODADDY_ACCESS_TOKEN)/.test(text)).map(({ file }) => file),
    ['src/lib/console/integrations/godaddy.ts'],
  );
  expect(
    'address: the registrar’s address is written only in integrations/godaddy.ts',
    files.filter(({ text }) => /api\.(ote-)?godaddy\.com/.test(text)).map(({ file }) => file).sort(),
    ['src/lib/console/integrations/godaddy.ts'],
  );
  const client = readFileSync('src/lib/console/integrations/godaddy.ts', 'utf8');
  // Comments say what is not sent; the code is what is checked.
  const code = client.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  expect(
    'never sent: nothing that spends money or moves a domain',
    ['registrations', 'registration-quotes', 'renewals', 'renewal-quotes', 'nameservers', 'transfer-lock', 'auto-renew', 'transfers', 'contacts', '/v1/', '/v2/', 'shopping', 'checkout'].filter((word) => code.includes(word)),
    [],
  );
  expect("never sent: one DELETE, a DNS record by its id", [...code.matchAll(/call\('DELETE',\s*`([^`]+)`/g)].map((match) => match[1]), ['/zones/${encodeURIComponent(zone)}/dns-records/${encodeURIComponent(recordId)}']);
  expect('never logged: the client writes nothing to the console', /console\.(log|info|warn|error)/.test(code), false);
  expect(
    'outside the integrations folder, only the registrar service and the settings page import the client',
    files.filter(({ text }) => /from ['"][^'"]*integrations\/godaddy['"]/.test(text)).map(({ file }) => file).sort(),
    ['src/app/admin/settings/hosting/page.tsx', 'src/lib/console/services/registrar.ts'],
  );
  const pages = files.filter(({ file }) => /^src\/app\/admin\//.test(file) && /integrations\/(godaddy|registrars|resellercotz)/.test(readFileSync(file, 'utf8')));
  expect('the two pages that show a registrar were found', pages.map(({ file }) => file).sort(), ['src/app/admin/services/[id]/page.tsx', 'src/app/admin/settings/hosting/page.tsx']);
  expect(
    'the service takes only a type from it; every call goes through integrations/registrars.ts',
    [...readFileSync('src/lib/console/services/registrar.ts', 'utf8').matchAll(/import ([^;]*?) from ['"][^'"]*integrations\/(godaddy|resellercotz)['"]/g)].map((match) => match[1]),
    ['type { RegistrarDomain }'],
  );
  expect(
    'the pages take words from it and never a call',
    pages.filter(({ text }) => /\b(create\w*DnsRecord|replace\w*DnsRecord|delete\w*DnsRecord|list\w*DnsRecords|get\w+Domain|list\w+Domains|registrarFor|REGISTRARS)\b/.test(text)).map(({ file }) => file),
    [],
  );
  const service = readFileSync('src/lib/console/services/registrar.ts', 'utf8');
  expect('service: every change asks the permission and refuses our own domains first', (service.match(/await forChange\(input\.staff, input\.serviceId\)/g) ?? []).length, 4);
  expect('service: forChange checks permission, then the domain, then that it is not ours', /if \(!mayManage\(staff\)\)[\s\S]*?if \(!domain\)[\s\S]*?if \(guarded\(domain\)\)/.test(service), true);
  expect('service: each change to a record is written to Activity', ['service.dns_record_added', 'service.dns_record_changed', 'service.dns_record_removed', 'service.registrar_facts_used'].filter((action) => !service.includes(`action: '${action}'`)), []);
  expect('portal: no page for clients reaches the registrar', files.filter(({ file, text }) => /^src\/app\/portal\//.test(file) && /services\/registrar|integrations\/(godaddy|registrars|resellercotz)|DnsRecords/.test(text)).map(({ file }) => file), []);
  const assistant = walk('src/lib/console/staff-agent').map((file) => ({ file, text: readFileSync(file, 'utf8') }));
  expect('assistant: its files were found', assistant.length >= 10, true);
  expect(
    'assistant: no file imports the registrar',
    assistant.filter(({ text }) => /from ['"][^'"]*(services\/registrar|integrations(\/[\w-]+)?|dns-rules)['"]/.test(text)).map(({ file }) => file),
    [],
  );
}

if (failures.length > 0) {
  console.error(`Registrar check failed, ${failures.length} of ${count}:`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(
  `Registrar check passed: ${count} cases. The registrar is asked only to list domains and to read, add, replace and remove DNS records, through one file that alone holds the token; nothing that spends money or moves a domain is sent; the stand-in is refused in production.`,
);
