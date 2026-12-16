/**
 * Websites and apps on Vercel (plan, section 12): what the console says to
 * Vercel through AppPlatformClient, the stand-in for it, and what the code
 * may not do. Nothing here contacts Vercel: every call goes to a stand-in
 * for fetch or to fake-vercel.ts.
 *
 * Run with: npm run check:apps
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * `server-only` throws on import outside Next; an empty module stands in for
 * it so the server code under test can be loaded here, as in the other checks.
 */
const requireFromHere = createRequire(import.meta.url);
const serverOnly = requireFromHere.resolve('server-only');
requireFromHere.cache[serverOnly] = new (requireFromHere('node:module').Module)(serverOnly);
requireFromHere.cache[serverOnly]!.filename = serverOnly;
requireFromHere.cache[serverOnly]!.loaded = true;
requireFromHere.cache[serverOnly]!.exports = {};

const vercel = await import('../src/lib/console/integrations/vercel');
const { createFakeVercel, readVercelFaults } = await import('../src/lib/console/integrations/fake-vercel');
const { appPlatform } = await import('../src/lib/console/integrations');

/** A row with its keys in order, so two rows compare by what they hold. */
const keyed = (rows: Record<string, unknown>[]) => rows.map((row) => Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))));

const failures: string[] = [];
let count = 0;
function expect(label: string, got: unknown, want: unknown) {
  count += 1;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures.push(`${label}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  }
}

/** Sets environment variables for the cases that follow; undefined removes one. */
function env(values: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
const savedEnv = { ...process.env };

// ── What is said to Vercel, through the interface ────────────────────────────
type Call = { method: string; url: string; auth: string | null };
const realFetch = globalThis.fetch;

/** Replaces fetch for one case. Each answer is used once, in order. */
function stub(answers: (Response | Error)[]): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input), auth: new Headers(init?.headers).get('authorization') });
    const answer = answers.shift() ?? new Error('unexpected call');
    if (answer instanceof Error) throw answer;
    return answer;
  }) as typeof fetch;
  return calls;
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

try {
  env({ VERCEL_ACCESS_TOKEN: undefined, VERCEL_TEAM_ID: undefined, VERCEL_ENV: undefined });
  let calls = stub([]);
  const client = appPlatform('vercel');
  expect('no token: not connected', vercel.vercelConnection(), { kind: 'none' });
  expect('no token: get says so', await client.getProject('prj_client0001'), { ok: false, problem: 'not_configured' });
  expect('no token: stop says so', await client.setStopped('prj_client0001', true), { ok: false, problem: 'not_configured' });
  expect('no token: list says so', await client.listProjects(), { ok: false, problem: 'not_configured' });
  expect('no token: nothing is sent', calls.length, 0);

  env({ VERCEL_ACCESS_TOKEN: 'token-for-check', VERCEL_TEAM_ID: 'team_check' });
  expect('token: connected, with the team, never the token', vercel.vercelConnection(), { kind: 'vercel', team: 'team_check' });

  calls = stub([json(200, { id: 'prj_client0001', name: 'client-website', paused: false, accountId: 'team_check' })]);
  expect('get: read as a project', await client.getProject('prj_client0001'), { ok: true, value: { id: 'prj_client0001', name: 'client-website', stopped: false } });
  expect('get: one GET, with the team and the token as a bearer', calls.map((call) => [call.method, call.url, call.auth]), [
    ['GET', 'https://api.vercel.com/v9/projects/prj_client0001?teamId=team_check', 'Bearer token-for-check'],
  ]);

  calls = stub([json(200, {})]);
  expect('stop: done', await client.setStopped('prj_client0001', true), { ok: true, value: { stopped: true } });
  expect('stop: one POST to the pause address', calls.map((call) => `${call.method} ${call.url}`), ['POST https://api.vercel.com/v1/projects/prj_client0001/pause?teamId=team_check']);
  calls = stub([json(200, {})]);
  expect('resume: done', await client.setStopped('prj_client0001', false), { ok: true, value: { stopped: false } });
  expect('resume: one POST to the unpause address', calls.map((call) => `${call.method} ${call.url}`), ['POST https://api.vercel.com/v1/projects/prj_client0001/unpause?teamId=team_check']);
  calls = stub([json(403, {})]);
  expect('stop: refused, and not read back', [await client.setStopped('prj_client0001', true), calls.length], [{ ok: false, problem: 'refused' }, 1]);
  calls = stub([new TypeError('fetch failed'), new TypeError('fetch failed')]);
  expect('stop: no answer, read back once, still no answer', [await client.setStopped('prj_client0001', true), calls.length], [{ ok: false, problem: 'unreachable' }, 2]);

  const page = (ids: string[], next: number | null) =>
    json(200, { projects: ids.map((id) => ({ id, name: `${id}-name`, paused: false })), pagination: { count: ids.length, next, prev: null } });
  calls = stub([page(['prj_a00001', 'prj_b00001'], 1_700_000_000_000), page(['prj_c00001'], null)]);
  const listed = await client.listProjects();
  expect('list: every page is read', listed.ok && listed.value.map((project) => project.id), ['prj_a00001', 'prj_b00001', 'prj_c00001']);
  expect('list: 20 a page, `until` for the next', calls.map((call) => call.url), [
    'https://api.vercel.com/v10/projects?limit=20&teamId=team_check',
    'https://api.vercel.com/v10/projects?limit=20&until=1700000000000&teamId=team_check',
  ]);
  calls = stub([json(200, { nothing: 'useful' })]);
  expect('list: an answer with no list in it', await client.listProjects(), { ok: false, problem: 'unreachable' });

  calls = stub([json(200, { projects: [], pagination: { next: null } })]);
  expect('whoAmI: the team the token is for', await client.whoAmI(), { ok: true, value: { account: 'team_check', name: 'team_check' } });
  expect('whoAmI: one project asked for, no more', calls.map((call) => call.url), ['https://api.vercel.com/v10/projects?limit=1&teamId=team_check']);

  // What phase 7 adds is declared but sends nothing yet.
  calls = stub([]);
  const later = [
    await client.createProject({ name: 'x', repository: null }),
    await client.listDeployments('prj_client0001', 5),
    await client.redeploy('prj_client0001'),
    await client.rollBack('prj_client0001', 'dpl_1'),
    await client.listDomains('prj_client0001'),
    await client.addDomain('prj_client0001', 'example.co.tz'),
    await client.checkDomain('prj_client0001', 'example.co.tz'),
    await client.usage('prj_client0001', new Date()),
  ];
  expect('later: every call phase 7 adds answers not_allowed', later.map((result) => !result.ok && result.problem), Array(8).fill('not_allowed'));
  expect('later: and sends nothing', calls.length, 0);
  expect('railway: not connected until phase 8', await appPlatform('railway').getProject('x'), { ok: false, problem: 'not_configured' });
  expect('account: a second team is not connected', await appPlatform('vercel', 'second').getProject('x'), { ok: false, problem: 'not_configured' });
  expect('problem: every problem has a sentence for staff', Object.keys(vercel.VERCEL_PROBLEM).sort(), ['conflict', 'invalid', 'not_allowed', 'not_configured', 'not_found', 'refused', 'unreachable']);
} finally {
  globalThis.fetch = realFetch;
  process.env = { ...savedEnv };
}

// ── The stand-in ─────────────────────────────────────────────────────────────
{
  const scratch = mkdtempSync(join(tmpdir(), 'check-apps-'));
  try {
    const stateFile = join(scratch, 'fake-vercel.json');
    env({ VERCEL_ACCESS_TOKEN: 'fake', VERCEL_TEAM_ID: undefined, FAKE_VERCEL_STATE: stateFile, FAKE_VERCEL_FAULT: undefined, VERCEL_ENV: undefined });
    expect('fake: chosen by the token "fake"', vercel.vercelConnection(), { kind: 'fake', faults: [], stateFile });
    const client = appPlatform('vercel');
    const listed = await client.listProjects();
    expect('fake: starts with three projects', listed.ok && listed.value.length, 3);
    expect('fake: found by id', (await client.getProject('prj_fakeMwangaSite0001')).ok, true);
    expect('fake: and by name', (await client.getProject('pwani-lodge')) as unknown, { ok: true, value: { id: 'prj_fakePwaniLodge0001', name: 'pwani-lodge', stopped: false } });
    expect('fake: an unknown project', await client.getProject('prj_nope0000001'), { ok: false, problem: 'not_found' });
    expect('fake: stopped', await client.setStopped('prj_fakeMwangaSite0001', true), { ok: true, value: { stopped: true } });
    expect('fake: and kept in its file', JSON.parse(readFileSync(stateFile, 'utf8')).projects.prj_fakeMwangaSite0001.paused, true);
    expect('fake: read back stopped', ((await client.getProject('prj_fakeMwangaSite0001')) as { value?: { stopped: boolean } }).value?.stopped, true);
    expect('fake: resumed', await client.setStopped('prj_fakeMwangaSite0001', false), { ok: true, value: { stopped: false } });
    expect('fake: stopping one it does not have', await client.setStopped('prj_nope0000001', true), { ok: false, problem: 'not_found' });
    expect('fake: whoAmI', await client.whoAmI(), { ok: true, value: { account: 'stand-in', name: 'stand-in' } });

    expect('fault: the names it knows', readVercelFaults('refused, Slow ,nonsense'), ['refused', 'slow']);
    env({ FAKE_VERCEL_FAULT: 'refused' });
    expect('fault: refused', await appPlatform('vercel').setStopped('prj_fakeMwangaSite0001', true), { ok: false, problem: 'refused' });
    env({ FAKE_VERCEL_FAULT: 'unreachable' });
    expect('fault: unreachable', await appPlatform('vercel').getProject('prj_fakeMwangaSite0001'), { ok: false, problem: 'unreachable' });
    env({ FAKE_VERCEL_FAULT: undefined });
    expect('fault: nothing changed while refused', ((await appPlatform('vercel').getProject('prj_fakeMwangaSite0001')) as { value?: { stopped: boolean } }).value?.stopped, false);
    const slow = createFakeVercel({ stateFile, faults: ['slow'], slowMs: 100 });
    const started = Date.now();
    await slow('https://stand-in.invalid/v9/projects/pwani-lodge', { method: 'GET', headers: { Authorization: 'Bearer x' } });
    expect('fault: slow is slow', Date.now() - started >= 100, true);
    const bare = await createFakeVercel({ stateFile })('https://stand-in.invalid/v9/projects/pwani-lodge', { method: 'GET' });
    expect('fake: no token, turned away', bare.status, 403);

    env({ VERCEL_ENV: 'production' });
    expect('production: the stand-in is refused', [vercel.vercelConnection().kind, vercel.vercelConfigured()], ['fake_refused', false]);
    expect('production: and nothing is sent', await appPlatform('vercel').getProject('prj_fakeMwangaSite0001'), { ok: false, problem: 'not_configured' });
    let threw = false;
    try {
      createFakeVercel({ stateFile });
    } catch {
      threw = true;
    }
    expect('production: the stand-in will not even start', threw, true);
    const build = spawnSync(process.execPath, ['scripts/check-env.mjs'], {
      env: { PATH: process.env.PATH ?? '', VERCEL_ENV: 'production', DATABASE_URL: 'postgres://x', CONSOLE_SESSION_SECRET: 'x', RESEND_API_KEY: 'x', VERCEL_ACCESS_TOKEN: 'fake' } as unknown as NodeJS.ProcessEnv,
      encoding: 'utf8',
    });
    expect('production: a build with the stand-in stops, and says why', [build.status, /VERCEL_ACCESS_TOKEN is "fake"/.test(build.stderr)], [1, true]);
  } finally {
    process.env = { ...savedEnv };
    rmSync(scratch, { recursive: true, force: true });
  }
}

// ── The move, on a throwaway database ────────────────────────────────────────
// A database of its own, made for this check and dropped after it: every
// migration before phase 6 is applied, projects are written in the old shape
// (linked, paused, a name or none, deleted, two naming the same Vercel
// project), then the phase 6 migrations run and what they wrote is read. The
// cases that follow run against the same database, so nothing they do
// reaches the one in .env.
// ── One way to stop and resume, on the throwaway database ────────────────────
// Run once the move has been checked, against what it wrote: the code reads
// this database alone (DATABASE_URL is pointed at it before the first
// import of db.ts), Vercel is the stand-in with its state in a temporary
// file, and every email is caught before it leaves.
async function serviceCases(url: string) {
  const home = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  for (const [name, exports] of [
    ['next/navigation', { redirect: () => undefined, notFound: () => undefined }],
    ['next/headers', { headers: async () => ({ get: () => null }), cookies: async () => ({ get: () => undefined }) }],
  ] as const) {
    const path = requireFromHere.resolve(name);
    requireFromHere.cache[path] = Object.assign(new (requireFromHere('node:module').Module)(path), { filename: path, loaded: true, exports });
  }
  const work = mkdtempSync(join(tmpdir(), 'check-apps-services-'));
  const stateFile = join(work, 'fake-vercel.json');
  const at = Date.parse('2026-12-01T09:00:00Z');
  const fakeProject = (id: string, name: string, paused: boolean) => ({ id, name, paused, createdAt: at, updatedAt: at });
  // The stand-in knows the projects the move linked, as Vercel would, paused where the console paused them.
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      projects: Object.fromEntries(
        [
          fakeProject('prj_moveLive0001', 'bakery-live', false),
          fakeProject('prj_movePaused01', 'cakes', true),
          fakeProject('prj_moveNoName01', 'old-shop', true),
          fakeProject('prj_moveDup00001', 'dup-b', false),
          fakeProject('prj_fakeMwangaSite0001', 'mwanga-bakery-site', false),
          fakeProject('prj_fakeNjiaShop00001', 'njia-shop', false),
        ].map((project) => [project.id, project]),
      ),
    }),
  );
  const fakeState = () => (JSON.parse(readFileSync(stateFile, 'utf8')) as { projects: Record<string, { paused: boolean }> }).projects;
  env({
    VERCEL_ACCESS_TOKEN: 'fake',
    VERCEL_TEAM_ID: undefined,
    VERCEL_ENV: undefined,
    FAKE_VERCEL_STATE: stateFile,
    FAKE_VERCEL_FAULT: undefined,
    // The console's own project, never to be linked or stopped.
    VERCEL_PROJECT_ID: 'prj_fakeNjiaShop00001',
    RESEND_API_KEY: 're_check_stand_in',
  });
  const emails: { to: string; subject: string; html: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (address.includes('api.resend.com')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { to: string | string[]; subject: string; html: string };
      emails.push({ to: [body.to].flat().join(','), subject: body.subject, html: body.html });
      return new Response(JSON.stringify({ id: `check-${emails.length}` }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`check-apps: nothing may leave this machine, and ${address} was asked for`);
  }) as typeof fetch;

  const { db, closeDb } = await import('../src/lib/db');
  try {
    const stop = await import('../src/lib/console/services/service-stop');
    const apps = await import('../src/lib/console/services/apps');
    const managed = await import('../src/lib/console/services/managed-services');
    const clientSide = await import('../src/lib/console/services/client-services');
    const { pauseStanding } = await import('../src/lib/console/hosting-rules');
    const { formatShortDate } = await import('../src/lib/console/money');
    const { PERMISSION_KEYS, NO_PERMISSION } = await import('../src/lib/console/permissions');
    const { VERCEL_PROBLEM } = vercel;

    const person = (role: 'owner' | 'admin' | 'member', permissions: readonly string[]) => ({
      id: `check-apps-${role}`,
      email: `${role}@check-apps.example`,
      name: `Check ${role}`,
      role,
      title: null,
      permissions: [...permissions] as (typeof PERMISSION_KEYS)[number][],
    });
    const owner = person('owner', PERMISSION_KEYS);
    const admin = person('admin', PERMISSION_KEYS);
    const member = person('member', PERMISSION_KEYS.filter((key) => key !== 'services'));
    const said = async (result: Promise<{ ok: boolean; message: string }>) => {
      const read = await result;
      return read.ok ? 'done' : read.message;
    };
    const serviceOf = async (projectId: string) =>
      (await db.managedService.findFirstOrThrow({ where: { projectId, kind: 'website' }, select: { id: true } })).id;
    const part = async (serviceId: string) =>
      db.hostedApp.findFirstOrThrow({ where: { managedServiceId: serviceId }, select: { status: true, stoppedAt: true, stoppedReason: true } });
    const lines = (serviceId: string, action: string) => db.auditEvent.count({ where: { entityId: serviceId, action } });
    const dayAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    let invoiceCount = 0;
    const overdue = async (projectId: string, over: { dueAt?: Date | null; status?: 'sent' | 'part_paid' | 'paid' | 'void'; number?: string; notices?: Date[]; paidMinor?: number } = {}) =>
      db.invoice.create({
        data: {
          number: over.number ?? `CHK-APPS-${(invoiceCount += 1)}`,
          clientId: 'mv_client',
          projectId,
          status: over.status ?? 'sent',
          totalMinor: BigInt(150_000),
          subtotalMinor: BigInt(150_000),
          paidMinor: BigInt(over.paidMinor ?? 0),
          issuedAt: dayAgo(60),
          dueAt: over.dueAt === undefined ? dayAgo(25) : over.dueAt,
          overdueNotices: { create: (over.notices ?? []).map((givenAt) => ({ givenAt, channel: 'email' as const })) },
        },
        select: { id: true, number: true },
      });
    const main = await db.clientContact.create({
      data: { clientId: 'mv_client', name: 'Neema Main', email: 'main@check-apps.example', isPrimary: true, activatedAt: new Date() },
      select: { id: true, email: true, name: true },
    });

    // ── The move, the other way: a paused project is a stopped service, and resumes.
    const pausedId = await serviceOf('mv_paused');
    const pausedFacts = await stop.stopFacts(pausedId);
    expect('move: a paused project is a stopped website', [pausedFacts?.behind, pausedFacts?.stopped, pausedFacts?.stoppedAt?.toISOString(), pausedFacts?.stoppedReason], ['app', true, new Date('2026-12-03T09:00:00Z').toISOString(), 'Unpaid invoice INV-2026-014']);
    expect('move: its state is Stopped', (await managed.listServices(owner, { view: 'all' }))?.rows.find((row) => row.id === pausedId)?.state, { key: 'stopped', word: 'Stopped', tone: 'bad' });
    expect('move: a stopped website cannot be stopped again, in the old words', [pausedFacts?.standing.allowed, pausedFacts && !pausedFacts.standing.allowed && pausedFacts.standing.reason], [false, 'Hosting has been paused since 3 Dec 2026.']);
    expect('move: an admin cannot resume it', await said(stop.resumeService({ staff: admin, serviceId: pausedId })), 'Only an owner can do this.');
    expect('move: an owner resumes it', await said(stop.resumeService({ staff: owner, serviceId: pausedId })), 'done');
    expect('move: running again, here and on Vercel', [(await part(pausedId)).status, fakeState().prj_movePaused01?.paused], ['active', false]);
    expect('move: recorded once, as a service line', await lines(pausedId, 'service.resumed'), 1);
    expect('move: the main contact is told it is back, once', emails.filter((email) => email.subject === 'Your website Cakes site is working again').map((email) => email.to), [main.email]);

    // ── The rule, as check-hosting.mts has it, read through the service.
    // Each case of check-hosting's pause rule is written into this database
    // and read back by stopFacts at the same day: the answer, and its words,
    // must be the rule's own.
    {
      const day = (value: string) => new Date(`${value}T12:00:00Z`);
      const now = day('2026-11-23');
      const ruleService = await serviceOf('mv_live');
      type Case = { label: string; invoices: { number?: string; status?: 'sent' | 'part_paid' | 'paid' | 'void'; dueAt?: Date | null; notices?: Date[]; paidMinor?: number }[]; linked?: boolean; pausedAt?: Date };
      const cases: Case[] = [
        { label: 'no link', invoices: [{ notices: [day('2026-11-15')] }], linked: false },
        { label: 'already paused', invoices: [{ notices: [day('2026-11-15')] }], pausedAt: day('2026-11-20') },
        { label: 'nothing overdue', invoices: [{ dueAt: day('2026-12-01') }] },
        { label: 'no invoices at all', invoices: [] },
        { label: 'overdue with no notice', invoices: [{}] },
        { label: 'overdue with a notice', invoices: [{ notices: [day('2026-11-15')] }] },
        { label: 'a notice from before the due date', invoices: [{ notices: [day('2026-11-05')] }] },
        { label: 'a notice on the due date itself', invoices: [{ notices: [day('2026-11-10')] }] },
        { label: 'the due date moved later after a notice', invoices: [{ dueAt: day('2026-11-18'), notices: [day('2026-11-15')] }] },
        { label: 'a paid invoice with a notice', invoices: [{ status: 'paid', paidMinor: 150_000, notices: [day('2026-11-15')] }] },
        { label: 'a void invoice with a notice', invoices: [{ status: 'void', notices: [day('2026-11-15')] }] },
        { label: 'part paid still counts', invoices: [{ status: 'part_paid', paidMinor: 50_000, notices: [day('2026-11-15')] }] },
        { label: 'a notice seven days ago', invoices: [{ notices: [day('2026-11-16')] }] },
        { label: 'a notice six days ago', invoices: [{ notices: [day('2026-11-17')] }] },
        { label: 'a notice given today', invoices: [{ notices: [now] }] },
        { label: 'a later reminder does not restart the wait', invoices: [{ notices: [day('2026-11-12'), day('2026-11-22')] }] },
        { label: 'counted from the first notice after the due date', invoices: [{ notices: [day('2026-11-01'), day('2026-11-20')] }] },
        { label: 'two overdue, the one whose wait is over is named', invoices: [{ number: 'INV-2026-003', dueAt: day('2026-10-01'), notices: [day('2026-11-21')] }, { notices: [day('2026-11-15')] }] },
        { label: 'two waits running, the one that ends first is named', invoices: [{ number: 'INV-2026-003', dueAt: day('2026-10-01'), notices: [day('2026-11-21')] }, { notices: [day('2026-11-19')] }] },
      ];
      for (const each of cases) {
        await db.invoice.deleteMany({ where: { projectId: 'mv_live' } });
        await db.hostedApp.updateMany({
          where: { managedServiceId: ruleService },
          data: each.linked === false ? { status: 'removed', removedAt: now } : { status: each.pausedAt ? 'stopped' : 'active', stoppedAt: each.pausedAt ?? null, removedAt: null },
        });
        const written = [];
        for (const invoice of each.invoices) {
          written.push(await overdue('mv_live', { number: 'INV-2026-007', dueAt: day('2026-11-10'), ...invoice }));
        }
        const rule = pauseStanding({
          linked: each.linked !== false,
          pausedAt: each.pausedAt ?? null,
          now,
          invoices: each.invoices
            .filter((invoice) => invoice.status !== 'paid' && invoice.status !== 'void')
            .map((invoice) => ({
              number: invoice.number ?? 'INV-2026-007',
              status: invoice.status ?? 'sent',
              dueAt: invoice.dueAt === undefined ? day('2026-11-10') : invoice.dueAt,
              totalMinor: 150_000,
              paidMinor: invoice.paidMinor ?? 0,
              currency: 'USD',
              notices: (invoice.notices ?? []).map((givenAt) => ({ givenAt })),
            })),
        });
        // The paid and void ones are left out above as the service leaves them out: the rule's answer must not change for it.
        const ruleWithAll = pauseStanding({
          linked: each.linked !== false,
          pausedAt: each.pausedAt ?? null,
          now,
          invoices: each.invoices.map((invoice) => ({
            number: invoice.number ?? 'INV-2026-007',
            status: invoice.status ?? 'sent',
            dueAt: invoice.dueAt === undefined ? day('2026-11-10') : invoice.dueAt,
            totalMinor: 150_000,
            paidMinor: invoice.paidMinor ?? 0,
            currency: 'USD',
            notices: (invoice.notices ?? []).map((givenAt) => ({ givenAt })),
          })),
        });
        const read = (await stop.stopFacts(ruleService, now))?.standing;
        expect(`rule through the service: ${each.label}`, read, rule);
        expect(`rule through the service: ${each.label}, as check-hosting reads it`, read, ruleWithAll);
        void written;
      }
      await db.invoice.deleteMany({ where: { projectId: 'mv_live' } });
      await db.hostedApp.updateMany({ where: { managedServiceId: ruleService }, data: { status: 'active', stoppedAt: null, stoppedReason: null, removedAt: null } });
    }

    // ── Stopping: owners only, claimed first, recorded, told once.
    const liveId = await serviceOf('mv_live');
    const unpaid = await overdue('mv_live', { notices: [dayAgo(10)] });
    expect('stop: not by an admin', await said(stop.stopService({ staff: admin, serviceId: liveId })), 'Only an owner can do this.');
    expect('stop: not by a member', await said(stop.stopService({ staff: member, serviceId: liveId })), 'Only an owner can do this.');
    expect('stop: nothing was changed while refused', [(await part(liveId)).status, fakeState().prj_moveLive0001?.paused], ['active', false]);
    const both = await Promise.all([stop.stopService({ staff: owner, serviceId: liveId }), stop.stopService({ staff: owner, serviceId: liveId })]);
    expect('stop: two presses stop once', both.filter((result) => result.ok).length, 1);
    expect('stop: the other press is refused, in words that say it already happened', both.filter((result) => !result.ok).map((result) => ['It was stopped a moment ago. Reload to see it.', `Hosting has been paused since ${formatShortDate(new Date())}.`].includes(result.message)), [true]);
    expect('stop: recorded once', await lines(liveId, 'service.stopped'), 1);
    expect('stop: stored with the invoice, and paused on Vercel', [(await part(liveId)).status, (await part(liveId)).stoppedReason, fakeState().prj_moveLive0001?.paused], ['stopped', `Unpaid invoice ${unpaid.number}`, true]);
    const toldStopped = emails.filter((email) => email.subject === 'Your website Bakery site is stopped');
    expect('stop: the main contact is told, once, with the invoice', [toldStopped.length, toldStopped[0]?.to, toldStopped[0]?.html.includes(unpaid.number), /Nothing has been deleted/.test(toldStopped[0]?.html ?? '')], [1, main.email, true, true]);
    const said_ = JSON.stringify([toldStopped, await db.auditEvent.findMany({ where: { entityId: liveId }, select: { summary: true, metadata: true } })]);
    expect('stop: the email and the Activity line name no platform and no id', [/vercel/i.test(JSON.stringify(toldStopped)), /prj_|team_|bakery-live/.test(said_)], [false, false]);
    expect('stop: the invoice knows what it stopped', (await stop.stoppedFor(unpaid.number)).map((facts) => facts.service.id), [liveId]);
    expect('stop: and what it would still stop, none of it this', await stop.stopsFor({ clientId: 'mv_client', projectId: 'mv_live', lines: [] }), []);
    expect('stop: an invoice on a running website’s project would stop it', await stop.stopsFor({ clientId: 'mv_client', projectId: 'mv_dup_new', lines: [] }), ['the website for Newer link']);

    // ── A failed answer puts the rows back and is recorded.
    for (const fault of ['refused', 'unreachable'] as const) {
      env({ FAKE_VERCEL_FAULT: fault });
      const before = await part(liveId);
      expect(`resume: Vercel ${fault}, refused in Vercel's words`, await said(stop.resumeService({ staff: owner, serviceId: liveId })), VERCEL_PROBLEM[fault]);
      expect(`resume: Vercel ${fault}, the part is put back as it was`, await part(liveId), before);
    }
    env({ FAKE_VERCEL_FAULT: undefined });
    expect('resume: each failure is recorded', await lines(liveId, 'service.resume_failed'), 2);
    const dupId = await serviceOf('mv_dup_new');
    await overdue('mv_dup_new', { notices: [dayAgo(10)] });
    for (const fault of ['refused', 'unreachable'] as const) {
      env({ FAKE_VERCEL_FAULT: fault });
      expect(`stop: Vercel ${fault}, refused in Vercel's words`, await said(stop.stopService({ staff: owner, serviceId: dupId })), VERCEL_PROBLEM[fault]);
      expect(`stop: Vercel ${fault}, the part is put back`, await part(dupId), { status: 'active', stoppedAt: null, stoppedReason: null });
    }
    env({ FAKE_VERCEL_FAULT: undefined });
    expect('stop: each failure is recorded as service.stop_failed', await lines(dupId, 'service.stop_failed'), 2);
    expect('stop: and nothing was stopped, nor anyone told', [fakeState().prj_moveDup00001?.paused, emails.some((email) => email.subject.includes('Newer link'))], [false, false]);

    // ── Resuming: two presses once, after a payment.
    await db.payment.create({ data: { invoiceId: unpaid.id, amountMinor: BigInt(150_000), receivedAt: new Date() } });
    expect('pay: a payment resumes nothing by itself', (await part(liveId)).status, 'stopped');
    expect('pay: the receipt can say it was paid since', (await stop.stoppedFor(unpaid.number))[0]?.paidSince?.invoiceNumber, unpaid.number);
    const resumed = await Promise.all([stop.resumeService({ staff: owner, serviceId: liveId }), stop.resumeService({ staff: owner, serviceId: liveId })]);
    expect('resume: two presses resume once', resumed.filter((result) => result.ok).length, 1);
    expect('resume: running again, here and on Vercel', [(await part(liveId)).status, fakeState().prj_moveLive0001?.paused], ['active', false]);
    const resumedLine = await db.auditEvent.findMany({ where: { entityId: liveId, action: 'service.resumed' }, select: { summary: true } });
    expect('resume: recorded once, saying it followed a payment', [resumedLine.length, resumedLine[0]?.summary?.includes(`after a payment on ${unpaid.number}`)], [1, true]);
    expect('resume: not when it is not stopped', await said(stop.resumeService({ staff: owner, serviceId: liveId })), 'The website is not stopped.');

    // ── Our own project is never stopped or linked.
    const ownService = await db.managedService.create({
      data: { clientId: 'mv_client', kind: 'website', label: 'Our console', hostedApps: { create: { clientId: 'mv_client', platform: 'vercel', externalId: 'prj_fakeNjiaShop00001', name: 'njia-shop', status: 'active' } } },
      select: { id: true },
    });
    expect('own: never stopped', await said(stop.stopService({ staff: owner, serviceId: ownService.id })), stop.OWN_PROJECT);
    expect('own: and Vercel was not asked', fakeState().prj_fakeNjiaShop00001?.paused, false);
    await db.hostedApp.deleteMany({ where: { managedServiceId: ownService.id } });
    await db.managedService.delete({ where: { id: ownService.id } });

    // ── Linking and unlinking: the services permission, not the owner.
    const link = (staff: typeof owner, vercelProject: string, projectId = '') =>
      apps.linkWebsite({ staff, clientId: 'mv_client', lineItemId: '', projectId, vercelProject });
    expect('link: not by a member without the services permission', await said(link(member, 'prj_fakeMwangaSite0001')), NO_PERMISSION);
    expect('link: the list for linking is not theirs either', (await apps.unlinkedProjects(member)).ok, false);
    const offered = await apps.unlinkedProjects(admin);
    expect('link: the list leaves out our own and what is linked', offered.ok ? offered.projects.map((project) => project.id) : offered.message, ['prj_fakeMwangaSite0001']);
    expect('link: never our own project', await said(link(admin, 'prj_fakeNjiaShop00001')), stop.OWN_PROJECT);
    expect('link: never one already linked', await said(link(admin, 'prj_moveLive0001')), 'That Vercel project is already linked to Bakery site for Move Client.');
    expect('link: never a project of another client', await said(link(admin, 'prj_fakeMwangaSite0001', 'no-such-project')), 'That project is not one of this client’s.');
    expect('link: not what Vercel does not have', await said(link(admin, 'prj_noSuchThing01')), VERCEL_PROBLEM.not_found);
    expect('link: not something that is not an id', await said(link(admin, '../prj_x')), 'Enter the project id from Vercel. It starts with prj_.');
    const linked = await link(admin, 'mwanga-bakery-site', 'mv_none');
    expect('link: an admin with the permission links by name', [linked.ok, linked.message], [true, 'Linked to mwanga-bakery-site.']);
    const linkedId = linked.ok ? linked.serviceId : '';
    expect('link: a website service, with the project and its name, and one part', [
      await db.managedService.findUnique({ where: { id: linkedId }, select: { kind: true, label: true, projectId: true, isActive: true } }),
      await db.hostedApp.findMany({ where: { managedServiceId: linkedId }, select: { platform: true, externalId: true, name: true, status: true, role: true } }),
    ], [{ kind: 'website', label: 'No site', projectId: 'mv_none', isActive: true }, [{ platform: 'vercel', externalId: 'prj_fakeMwangaSite0001', name: 'mwanga-bakery-site', status: 'active', role: 'site' }]]);
    expect('link: recorded as service.linked', await lines(linkedId, 'service.linked'), 1);
    env({ VERCEL_ACCESS_TOKEN: undefined });
    const unchecked = await link(admin, 'prj_notCheckedYet01');
    expect('link: without the token a well-formed id is kept, unchecked', [unchecked.ok, unchecked.message], [true, 'Saved. It will be checked with Vercel once the access token is set.']);
    expect('link: with no project the website takes the client’s name', (await db.managedService.findUnique({ where: { id: unchecked.ok ? unchecked.serviceId : '' }, select: { label: true } }))?.label, 'Move Client');
    expect('link: without the token a name is not enough', await said(link(admin, 'some-site')), 'Enter the project id from Vercel. It starts with prj_.');
    env({ VERCEL_ACCESS_TOKEN: 'fake' });
    expect('unlink: not by a member without the permission', await said(apps.unlinkWebsite({ staff: member, serviceId: linkedId })), NO_PERMISSION);
    await db.hostedApp.updateMany({ where: { managedServiceId: linkedId }, data: { status: 'stopped', stoppedAt: new Date() } });
    expect('unlink: not while it is stopped', await said(apps.unlinkWebsite({ staff: admin, serviceId: linkedId })), 'It is stopped. Resume it before unlinking it.');
    await db.hostedApp.updateMany({ where: { managedServiceId: linkedId }, data: { status: 'active', stoppedAt: null } });
    expect('unlink: by an admin, nothing changed on Vercel', [await said(apps.unlinkWebsite({ staff: admin, serviceId: linkedId })), fakeState().prj_fakeMwangaSite0001?.paused], ['done', false]);
    expect('unlink: the service is gone from use and the part kept, removed', [
      (await db.managedService.findUnique({ where: { id: linkedId }, select: { isActive: true } }))?.isActive,
      (await db.hostedApp.findFirst({ where: { externalId: 'prj_fakeMwangaSite0001' }, select: { status: true } }))?.status,
    ], [false, 'removed']);
    const twice = await Promise.all([link(admin, 'prj_fakeMwangaSite0001'), link(admin, 'prj_fakeMwangaSite0001')]);
    expect('link: once unlinked it can be linked again, keeping its row, and two presses link it once', [
      twice.filter((each) => each.ok).length,
      await db.hostedApp.count({ where: { externalId: 'prj_fakeMwangaSite0001' } }),
      await db.managedService.count({ where: { clientId: 'mv_client', kind: 'website', isActive: true, hostedApps: { none: {} } } }),
    ], [1, 1, 0]);

    // ── The portal: another client's website is not found, and nothing of the platform shows.
    const session = async (clientId: string, isPrimary: boolean, email: string) => {
      const contact = isPrimary && clientId === 'mv_client'
        ? main
        : await db.clientContact.create({ data: { clientId, name: 'Other Person', email, isPrimary, activatedAt: new Date() }, select: { id: true, email: true, name: true } });
      const row = await db.session.create({
        data: { tokenHash: `check-apps-${contact.id}`, actorType: 'client_contact', actorId: contact.id, audience: 'portal', expiresAt: new Date(Date.now() + 3_600_000) },
        select: { id: true },
      });
      return { contact: { id: contact.id, email: contact.email!, name: contact.name, clientId, clientName: 'Check', isActivated: true, isPrimary }, sessionId: row.id };
    };
    await db.client.create({ data: { id: 'mv_other', name: 'Other Client', slug: 'mv-other' } });
    const ours = await session('mv_client', true, main.email!);
    const theirs = await session('mv_other', true, 'other@check-apps.example');
    expect('portal: another client’s website is not found', await clientSide.clientServiceDetail(theirs.contact, liveId), null);
    expect('portal: nor in their list', (await clientSide.clientServiceList(theirs.contact)).length, 0);
    const nonameId = await serviceOf('mv_noname');
    await overdue('mv_noname', { number: 'INV-2026-014', notices: [dayAgo(10)] });
    const stoppedView = await clientSide.clientServiceDetail(ours.contact, nonameId);
    expect('portal: a stopped website says when, why, and what brings it back', [stoppedView?.state.word, stoppedView?.website?.stopped, stoppedView?.invoice?.number], [
      'Stopped',
      'Stopped on 5 Dec 2026 because invoice INV-2026-014 is unpaid. Nothing has been deleted. It comes back once the payment is recorded.',
      'INV-2026-014',
    ]);
    expect('portal: Home tells the client, with the invoice', (await clientSide.clientServiceNeeds(ours.contact, await clientSide.clientServiceList(ours.contact))).filter((need) => need.key === `service-${nonameId}`).map((need) => [need.title, need.href]), [['Old shop is stopped', '/invoices/INV-2026-014']]);
    await db.hostedApp.updateMany({ where: { managedServiceId: liveId }, data: { address: 'https://bakery-live.vercel.app', lastDeployAt: new Date('2026-12-10T09:00:00Z') } });
    expect('portal: an address on the platform’s own domain is not shown; the day of the last update is', [(await clientSide.clientServiceDetail(ours.contact, liveId))?.website], [{ address: null, lastUpdated: '2026-12-10T09:00:00.000Z', stopped: null }].map((website) => ({ ...website, lastUpdated: new Date(website.lastUpdated) })));
    const portalAnswers = JSON.stringify([
      await clientSide.clientServiceList(ours.contact),
      await clientSide.clientServiceDetail(ours.contact, liveId),
      await clientSide.clientServiceDetail(ours.contact, pausedId),
      stoppedView,
    ]);
    expect('portal: the website is in the client’s list', (await clientSide.clientServiceList(ours.contact)).some((row) => row.id === liveId), true);
    expect('portal: its answers hold no platform, project id or team', [/vercel/i.test(portalAnswers), /prj_|team_/.test(portalAnswers), /bakery-live|cakes"/.test(portalAnswers)], [false, false, false]);
  } finally {
    await closeDb().catch(() => undefined);
    globalThis.fetch = realFetch;
    rmSync(work, { recursive: true, force: true });
    for (const name of ['VERCEL_ACCESS_TOKEN', 'VERCEL_TEAM_ID', 'VERCEL_ENV', 'FAKE_VERCEL_STATE', 'FAKE_VERCEL_FAULT', 'VERCEL_PROJECT_ID', 'RESEND_API_KEY']) {
      env({ [name]: savedEnv[name] });
    }
    process.env.DATABASE_URL = home;
  }
}

const PHASE_6 = '20261215090000_website_app_kinds';
let dbSkipped: string | null = null;
await (async () => {
  if (!process.env.DATABASE_URL && existsSync('.env')) {
    const { parseEnv } = await import('node:util');
    const url = parseEnv(readFileSync('.env', 'utf8')).DATABASE_URL;
    if (url) process.env.DATABASE_URL = url;
  }
  if (!process.env.DATABASE_URL) {
    dbSkipped = 'there is no DATABASE_URL';
    return;
  }
  const { default: pg } = await import('pg');
  const home = new URL(process.env.DATABASE_URL);
  home.searchParams.delete('schema');
  const admin = new pg.Client({ connectionString: home.toString() });
  try {
    await admin.connect();
  } catch {
    dbSkipped = 'the database did not answer';
    return;
  }
  const name = `check_apps_${Date.now().toString(36)}_${process.pid}`;
  const scratchUrl = new URL(home.toString());
  scratchUrl.pathname = `/${name}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  const scratch = new pg.Client({ connectionString: scratchUrl.toString() });
  let columnsBefore: unknown[] = [];
  try {
    await scratch.connect();
    // Deployed by Prisma itself, as a build does, through a config of its
    // own that names only this database: first every migration before phase
    // 6, from a copy of the folder, then the whole folder.
    const folders = readdirSync('prisma/migrations', { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    const before = folders.filter((folder) => folder < PHASE_6);
    const after = folders.filter((folder) => folder >= PHASE_6);
    expect('move: the phase 6 migrations were found', after.length >= 2, true);
    const work = mkdtempSync(join(tmpdir(), 'check-apps-migrations-'));
    const deploy = (migrations: string) => {
      const config = join(work, 'prisma.config.ts');
      writeFileSync(
        config,
        `export default ${JSON.stringify({ schema: join(process.cwd(), 'prisma/schema.prisma'), migrations: { path: migrations }, datasource: { url: scratchUrl.toString() } })};\n`,
      );
      const run = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', config], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: scratchUrl.toString(), DIRECT_DATABASE_URL: '' } });
      return run.status === 0 ? 'applied' : `${run.stdout}\n${run.stderr}`.trim().slice(-600);
    };
    try {
      mkdirSync(join(work, 'migrations'));
      cpSync('prisma/migrations/migration_lock.toml', join(work, 'migrations', 'migration_lock.toml'));
      for (const folder of before) cpSync(`prisma/migrations/${folder}`, join(work, 'migrations', folder), { recursive: true });
      expect('move: the migrations before phase 6 apply', deploy(join(work, 'migrations')), 'applied');
      await scratch.query(`
      INSERT INTO "Client" (id, name, slug, "updatedAt") VALUES ('mv_client', 'Move Client', 'move-client', now());
      INSERT INTO "Project" (id, "clientId", name, slug, reference, "serviceLine", "updatedAt", "vercelProjectId", "vercelProjectName", "hostingPausedAt", "deletedAt") VALUES
        ('mv_live', 'mv_client', 'Bakery site', 'mv-live', 'MV-1', 'web', now(), 'prj_moveLive0001', 'bakery-live', NULL, NULL),
        ('mv_paused', 'mv_client', 'Cakes site', 'mv-paused', 'MV-2', 'web', now(), 'prj_movePaused01', 'cakes', '2026-12-03 09:00:00', NULL),
        ('mv_noname', 'mv_client', 'Old shop', 'mv-noname', 'MV-3', 'web', now(), 'prj_moveNoName01', NULL, '2026-12-05 09:00:00', NULL),
        ('mv_none', 'mv_client', 'No site', 'mv-none', 'MV-4', 'web', now(), NULL, NULL, NULL, NULL),
        ('mv_deleted', 'mv_client', 'Deleted', 'mv-deleted', 'MV-5', 'web', now(), 'prj_moveGone0001', 'gone', NULL, now()),
        ('mv_dup_old', 'mv_client', 'Older link', 'mv-dup-old', 'MV-6', 'web', now() - interval '2 days', 'prj_moveDup00001', 'dup-a', NULL, NULL),
        ('mv_dup_new', 'mv_client', 'Newer link', 'mv-dup-new', 'MV-7', 'web', now(), 'prj_moveDup00001', 'dup-b', NULL, NULL);
      INSERT INTO "AuditEvent" (id, "actorType", action, "entityType", "entityId", metadata, "createdAt") VALUES
        ('mv_audit', 'staff', 'project.hosting_paused', 'Project', 'mv_paused', '{"vercelProjectId":"prj_movePaused01","invoice":"INV-2026-014"}', '2026-12-03 09:00:00');
    `);
      columnsBefore = (await scratch.query(`SELECT id, "vercelProjectId", "vercelProjectName", "hostingPausedAt" FROM "Project" ORDER BY id`)).rows;
      expect('move: then the phase 6 migrations, and every one after', deploy(join(process.cwd(), 'prisma/migrations')), 'applied');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }

    const moved = (
      await scratch.query(`
        SELECT s."projectId", s.kind, s.label, s."clientId", s."isActive", h."clientId" AS "partClient", h.platform, h.account, h."externalId", h.name, h.role, h.status,
               to_char(h."stoppedAt", 'YYYY-MM-DD HH24:MI') AS "stoppedAt", h."stoppedReason"
        FROM "HostedApp" h JOIN "ManagedService" s ON s.id = h."managedServiceId"
        ORDER BY s."projectId"`)
    ).rows;
    const common = { kind: 'website', clientId: 'mv_client', isActive: true, partClient: 'mv_client', platform: 'vercel', account: 'primary', role: 'site' };
    expect('move: each linked project became one website service with one part', keyed(moved), keyed([
      { projectId: 'mv_dup_new', ...common, label: 'Newer link', externalId: 'prj_moveDup00001', name: 'dup-b', status: 'active', stoppedAt: null, stoppedReason: null },
      { projectId: 'mv_live', ...common, label: 'Bakery site', externalId: 'prj_moveLive0001', name: 'bakery-live', status: 'active', stoppedAt: null, stoppedReason: null },
      { projectId: 'mv_noname', ...common, label: 'Old shop', externalId: 'prj_moveNoName01', name: 'prj_moveNoName01', status: 'stopped', stoppedAt: '2026-12-05 09:00', stoppedReason: 'Paused from the console before websites became services' },
      { projectId: 'mv_paused', ...common, label: 'Cakes site', externalId: 'prj_movePaused01', name: 'cakes', status: 'stopped', stoppedAt: '2026-12-03 09:00', stoppedReason: 'Unpaid invoice INV-2026-014' },
    ]));
    expect('move: no service for a project with no link or a deleted one', (await scratch.query(`SELECT count(*)::int AS n FROM "ManagedService" WHERE "projectId" IN ('mv_none', 'mv_deleted', 'mv_dup_old')`)).rows[0].n, 0);
    expect('move: the old columns are left as they were', (await scratch.query(`SELECT id, "vercelProjectId", "vercelProjectName", "hostingPausedAt" FROM "Project" ORDER BY id`)).rows, columnsBefore);
    await scratch.query(readFileSync(`prisma/migrations/${after[1]}/migration.sql`, 'utf8').replace(/^[\s\S]*?-- Move every existing Vercel link/m, '-- Move every existing Vercel link'));
    expect('move: run again, it moves nothing twice', (await scratch.query(`SELECT count(*)::int AS n FROM "HostedApp"`)).rows[0].n, 4);
    await serviceCases(scratchUrl.toString());
  } finally {
    await scratch.end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
})();
if (dbSkipped) console.log(`Apps check: the database cases were SKIPPED, ${dbSkipped}. Set DATABASE_URL to run them.`);

// ── What the code may not do ─────────────────────────────────────────────────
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
    'token: VERCEL_ACCESS_TOKEN is read only in integrations/vercel.ts',
    files.filter(({ text }) => /process\.env(\.VERCEL_ACCESS_TOKEN|\[['"]VERCEL_ACCESS_TOKEN)/.test(text)).map(({ file }) => file),
    ['src/lib/console/integrations/vercel.ts'],
  );
  expect(
    'address: only integrations/vercel.ts calls api.vercel.com',
    files.filter(({ text }) => /api\.vercel\.com/.test(text)).map(({ file }) => file),
    ['src/lib/console/integrations/vercel.ts'],
  );
  const transport = readFileSync('src/lib/console/integrations/vercel.ts', 'utf8');
  const code = transport.replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const addresses = [...new Set([...code.matchAll(/['`](\/v\d+\/[a-z]+)/g)].map((match) => match[1]))].sort();
  expect('transport: these addresses and no others', addresses, ['/v1/projects', '/v10/projects', '/v9/projects']);
  expect('transport: GET and POST only', [...new Set([...code.matchAll(/'(GET|POST|PUT|PATCH|DELETE)'/g)].map((match) => match[1]))].sort(), ['GET', 'POST']);
  expect('transport: a POST only to pause or unpause', [...code.matchAll(/await call\(([^;]+?)'POST'/g)].map((match) => /pause' : 'unpause/.test(match[1]!)), [true]);
  expect('transport: never a delete, an environment variable or a log', /DELETE|\/env\b|\/events\b|\/logs?\b|PATCH|decrypt/.test(code), false);
  expect('transport: the one other address it reads is for whoAmI', /'\/v10\/projects\?limit=1'/.test(transport), true);
  const clientFiles = files.filter(({ text }) => /^['"]use client['"]/m.test(text));
  expect('token: no client component imports the platforms', clientFiles.filter(({ text }) => /integrations/.test(text)).map(({ file }) => file), []);
  expect('stand-in: the old transport is gone', existsSync('src/lib/console/hosting.ts'), false);
  // The three old columns on Project stay in the schema, read by nothing.
  expect(
    'columns: nothing in src reads vercelProjectId, vercelProjectName or hostingPausedAt',
    files.filter(({ text }) => /\b(vercelProjectId|vercelProjectName|hostingPausedAt)\b/.test(text)).map(({ file }) => file),
    [],
  );
  expect('columns: the old services are gone', ['src/lib/console/services/hosting.ts', 'src/lib/console/services/hosting-suspension.ts'].filter(existsSync), []);
  // The assistants cannot import the new files, by any road check-services follows; here, directly.
  const assistant = walk('src/lib/console/staff-agent').map((file) => ({ file, text: readFileSync(file, 'utf8') }));
  expect('assistant: its files were found', assistant.length >= 10, true);
  expect(
    'assistant: no file imports service-stop, apps or the platforms',
    assistant.filter(({ text }) => /from ['"][^'"]*(services\/(service-stop|apps)|integrations(\/[\w-]+)?)['"]/.test(text)).map(({ file }) => file),
    [],
  );
}

if (failures.length > 0) {
  console.error(`Apps check failed, ${failures.length} of ${count}:`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(
  `Apps check passed: ${count} cases. Vercel is asked only to find, list, stop and resume, through one file that alone holds the token, and the stand-in is refused in production.`,
);
