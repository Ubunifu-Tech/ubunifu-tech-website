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
}

if (failures.length > 0) {
  console.error(`Apps check failed, ${failures.length} of ${count}:`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(
  `Apps check passed: ${count} cases. Vercel is asked only to find, list, stop and resume, through one file that alone holds the token, and the stand-in is refused in production.`,
);
