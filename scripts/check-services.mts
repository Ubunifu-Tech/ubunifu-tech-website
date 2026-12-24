/**
 * The services we record for clients: the rules, and what the console does
 * with them now that there is no hosting server of our own.
 *
 * The rules first: domain names, our own domains, the storefront's address,
 * the one state a service shows, the notice before a website is stopped and
 * the reminders spread across it, and the redaction applied to anything
 * logged. Then the console's services against the database, on clients made
 * for the check and removed after it, and skipped, saying so, when there is
 * no database: as staff with and without the permission, a domain tracked, a
 * service bought in the storefront recorded and corrected, a service removed
 * by an owner alone; the portal, as the client's own people and another
 * client's; the daily run, which tells the team what is renewing once and
 * emails overdue reminders for a website that would be stopped; and its
 * route. Then what the code may not do: nothing of a hosting server is left,
 * and no assistant code reaches the services.
 *
 * Run with: npm run check:services
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';


// `server-only` throws on import outside Next; an empty module stands in for
// it so the server code under test can be loaded here, as in the other checks.
const requireFromHere = createRequire(import.meta.url);
const serverOnly = requireFromHere.resolve('server-only');
requireFromHere.cache[serverOnly] = new (requireFromHere('node:module').Module)(serverOnly);
requireFromHere.cache[serverOnly]!.filename = serverOnly;
requireFromHere.cache[serverOnly]!.loaded = true;
requireFromHere.cache[serverOnly]!.exports = {};


const rules = await import('../src/lib/console/service-rules');
const { readRolePermissions, storedRolePermissions } = await import('../src/lib/console/permissions');


const failures: string[] = [];
let count = 0;
function expect(label: string, got: unknown, want: unknown) {
  count += 1;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures.push(`${label}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  }
}

// Everything logged while the check runs, so it can be searched for secrets.
const logged: string[] = [];
const realConsole = { warn: console.warn, error: console.error, log: console.log, info: console.info };
for (const level of ['warn', 'error', 'log', 'info'] as const) {
  console[level] = (...args: unknown[]) => {
    logged.push(args.map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack}` : typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  };
}

// ── The storefront's address ─────────────────────────────────────────────────
expect('storefront: empty clears it', rules.readStorefrontUrl('  '), { ok: true, url: null });
expect('storefront: kept whole, with what follows the ?', rules.readStorefrontUrl(' https://www.shop.example/?plid=123 '), { ok: true, url: 'https://www.shop.example/?plid=123' });
expect(
  'storefront: refused without https, with a sign-in in it, with no real host, or with a space',
  ['http://shop.example', 'https://me:pw@shop.example', 'https://localhost', 'shop.example', 'javascript:alert(1)', 'https://shop.example/a b'].map((typed) => rules.readStorefrontUrl(typed).ok),
  [false, false, false, false, false, false],
);
expect('storefront: told by where it was bought', [rules.isStorefront({ provider: 'storefront' }), rules.isStorefront({ provider: 'Some registrar' }), rules.isStorefront({ provider: null })], [true, false, false]);

// ── Domains and addresses ────────────────────────────────────────────────────
expect('domain: written as a link', rules.normaliseDomain(' HTTPS://Example.co.tz/contact '), 'example.co.tz');
expect('domain: a good one', rules.domainProblem('example.co.tz'), null);
expect('domain: www is fine, it is a name', rules.domainProblem('www.example.com'), null);
expect('domain: no dot is refused', rules.domainProblem('localhost') !== null, true);
expect('domain: spaces are refused', rules.domainProblem('my site.com') !== null, true);

expect('protected: empty means ours', rules.readProtectedDomains(''), ['ubunifutech.com']);
expect('protected: a list, tidied', rules.readProtectedDomains(' Ubunifutech.com, sifa.example ,'), ['ubunifutech.com', 'sifa.example']);
expect('protected: our domain', rules.isProtectedDomain('ubunifutech.com', ['ubunifutech.com']), true);
expect('protected: a name under it', rules.isProtectedDomain('mail.ubunifutech.com', ['ubunifutech.com']), true);
expect('protected: a lookalike is not', rules.isProtectedDomain('notubunifutech.com', ['ubunifutech.com']), false);

// ── States ───────────────────────────────────────────────────────────────────
{
  const now = new Date('2026-12-14T09:00:00Z');
  const inDays = (days: number) => new Date(now.getTime() + days * 86_400_000);
  const state = (over: Partial<Parameters<typeof rules.serviceState>[0]>) =>
    rules.serviceState({ status: null, renewsAt: inDays(200), now, ...over }).word;
  expect('state: active', state({}), 'Active');
  expect('state: being set up', state({ status: 'provisioning' }), 'Being set up');
  expect('state: could not be set up', state({ status: 'failed' }), 'Could not be set up');
  expect('state: stopped', state({ status: 'stopped' }), 'Stopped');
  expect('state: renewal overdue', state({ renewsAt: inDays(-2) }), 'Renewal overdue');
  expect('state: renews in N days', state({ renewsAt: inDays(21) }), 'Renews in 21 days');
  expect('state: renews in one day', state({ renewsAt: inDays(1) }), 'Renews in 1 day');
  expect('state: 31 days out is just active', state({ renewsAt: inDays(31) }), 'Active');
  expect('state: stopped beats overdue', state({ status: 'stopped', renewsAt: inDays(-5) }), 'Stopped');
  expect('state: no date is active', state({ renewsAt: null }), 'Active');
  expect('state: tones', [
    rules.serviceState({ status: 'provisioning', renewsAt: null, now }).tone,
    rules.serviceState({ status: 'active', renewsAt: null, now }).tone,
    rules.serviceState({ status: 'failed', renewsAt: null, now }).tone,
    rules.serviceState({ status: null, renewsAt: inDays(5), now }).tone,
    rules.serviceState({ status: 'removed', renewsAt: null, now }).tone,
  ], ['live', 'good', 'bad', 'warn', 'neutral']);
  expect('state: what needs someone, and what needs the client', [rules.NEEDS_ATTENTION, rules.NEEDS_CLIENT], [['failed', 'stopped', 'past_renewal'], ['stopped', 'past_renewal']]);
  expect('website: its parts make one status, the most urgent first', [
    rules.websiteStatus([{ status: 'active' }, { status: 'stopped' }]),
    rules.websiteStatus([{ status: 'active' }, { status: 'removed' }]),
    rules.websiteStatus([{ status: 'removed' }]),
    rules.websiteStatus([{ status: 'failed' }, { status: 'stopped' }]),
  ], ['stopped', 'active', 'removed', 'failed']);
  expect('typed: a removal is confirmed whatever the case or the spaces', [rules.typedMatches(' Example.CO.tz ', 'example.co.tz'), rules.typedMatches('', ''), rules.typedMatches('example', 'example.co.tz')], [true, false, false]);
}

// ── The notice before a website is stopped ───────────────────────────────────
// The pause cases are in check-hosting.mts and check-apps.mts. These are the
// owner's settings read through the same rule, and the automatic reminders.
{
  const hostingRules = await import('../src/lib/console/hosting-rules');
  const { SUSPEND_DEFAULTS, SUSPEND_BOUNDS, NOTICE_DAYS, pauseStanding, suspendNotice, suspendNoticeWords, standingNotices, pauseAllowedFrom, reminderOffsets, reminderStanding } = hostingRules;
  const day = (value: string) => new Date(`${value}T12:00:00Z`);
  const now = day('2026-11-23');
  const invoice = (over: Record<string, unknown> = {}) => ({
    number: 'INV-2026-007',
    status: 'sent',
    dueAt: day('2026-11-10'),
    totalMinor: 150_000,
    paidMinor: 0,
    notices: [] as { givenAt: Date }[],
    ...over,
  });
  const standing = (invoices: ReturnType<typeof invoice>[], notice: { days: number; notices: number } = SUSPEND_DEFAULTS) =>
    pauseStanding({ linked: true, pausedAt: null, invoices, now, noticeDays: notice.days, noticesNeeded: notice.notices });
  const given = (value: string) => ({ notices: [{ givenAt: day(value) }] });

  expect('settings: until the owner sets it, the pause wait and one notice', SUSPEND_DEFAULTS, { days: NOTICE_DAYS, notices: 1 });
  expect('settings: the first day allowed', pauseAllowedFrom(day('2026-11-17'), SUSPEND_DEFAULTS.days).toISOString(), day('2026-11-24').toISOString());
  const longer = { days: 14, notices: 1 };
  expect('settings: a longer wait refuses what seven days allowed', [standing([invoice(given('2026-11-15'))]).allowed, standing([invoice(given('2026-11-15'))], longer).allowed], [true, false]);
  const waiting14 = standing([invoice(given('2026-11-15'))], longer);
  expect('settings: and says the day that wait ends', !waiting14.allowed && waiting14.reason.includes('29 Nov 2026') && waiting14.reason.includes('14 days after the notice'), true);
  expect('settings: allowed once that wait is over', standing([invoice({ dueAt: day('2026-11-01'), ...given('2026-11-09') })], longer).allowed, true);
  expect('settings: a shorter wait allows it sooner', standing([invoice(given('2026-11-20'))], { days: 3, notices: 1 }).allowed, true);
  const twice = { days: 7, notices: 2 };
  const once = standing([invoice(given('2026-11-12'))], twice);
  expect('settings: two notices needed, one given, refused though the wait is over', once.allowed, false);
  expect('settings: the refusal says how many were given and what to do', !once.allowed && once.reason.includes('1 of 2 notices about INV-2026-007') && once.reason.includes('Give one more, on a different day'), true);
  const sameDay = standing([invoice({ notices: [{ givenAt: day('2026-11-12') }, { givenAt: new Date('2026-11-12T15:00:00Z') }] })], twice);
  expect('settings: two notices on the same day count once', sameDay.allowed, false);
  expect('settings: a notice before the due date is not one of them', standing([invoice({ notices: [{ givenAt: day('2026-11-05') }, { givenAt: day('2026-11-12') }] })], twice).allowed, false);
  const both = standing([invoice({ notices: [{ givenAt: day('2026-11-12') }, { givenAt: day('2026-11-20') }] })], twice);
  expect('settings: two notices on different days, the first old enough, allowed', [both.allowed, both.allowed && both.notice.givenAt.toISOString()], [true, day('2026-11-12').toISOString()]);
  const early = standing([invoice({ notices: [{ givenAt: day('2026-11-19') }, { givenAt: day('2026-11-20') }] })], twice);
  expect('settings: both given but the wait not over, refused with the day', !early.allowed && early.reason.includes('26 Nov 2026'), true);
  const noneOfTwo = standing([invoice()], twice);
  expect('settings: none given, the refusal says how many are needed', !noneOfTwo.allowed && noneOfTwo.reason.includes('once 2 notices have been given on different days'), true);
  expect('settings: the notices that count, one a day, after the due date', standingNotices(invoice({ notices: [{ givenAt: day('2026-11-20') }, { givenAt: day('2026-11-05') }, { givenAt: day('2026-11-12') }, { givenAt: new Date('2026-11-12T16:00:00Z') }] })).map((notice) => notice.givenAt.toISOString()), [day('2026-11-12').toISOString(), day('2026-11-20').toISOString()]);
  expect('settings: what is stored is kept inside the bounds', [suspendNotice(null), suspendNotice({ days: 0, notices: 99 }), suspendNotice({ days: 500, notices: 0 }), suspendNotice({ days: 21, notices: 3 })], [
    { days: 7, notices: 1 },
    { days: SUSPEND_BOUNDS.days.min, notices: SUSPEND_BOUNDS.notices.max },
    { days: SUSPEND_BOUNDS.days.max, notices: SUSPEND_BOUNDS.notices.min },
    { days: 21, notices: 3 },
  ]);
  expect('settings: said in words', [suspendNoticeWords({ days: 7, notices: 1 }), suspendNoticeWords({ days: 14, notices: 3 }), suspendNoticeWords({ days: 1, notices: 1 })], [
    '7 days after the client was given notice',
    '14 days after the first of 3 notices',
    '1 day after the client was given notice',
  ]);

  // The automatic reminders: when each goes, spread across the notice period.
  expect('reminders: spread across the period, the last a day before it ends', [[7, 1], [14, 3], [3, 3], [14, 2], [5, 5], [90, 5], [1, 1]].map(([days, notices]) => reminderOffsets({ days: days!, notices: notices! })), [
    [0],
    [0, 7, 13],
    [0, 1, 2],
    [0, 13],
    [0, 1, 2, 3, 4],
    [0, 22, 45, 67, 89],
    [0],
  ]);
  const three = { days: 14, notices: 3 };
  const remind = (over: Record<string, unknown>, notice = three) => reminderStanding({ invoice: invoice(over), notice, now });
  expect('reminders: none for an invoice that is not overdue', [remind({ dueAt: day('2026-11-30') }), remind({ status: 'paid', paidMinor: 150_000 }), remind({ status: 'draft' })].map((read) => !read.due && read.why), ['not_overdue', 'not_overdue', 'not_overdue']);
  const firstOne = remind({});
  expect('reminders: the first goes at once, and names the day the period ends', firstOne.due && [firstOne.index, firstOne.of, firstOne.final, firstOne.stopFrom.toISOString().slice(0, 10)], [1, 3, false, '2026-12-07']);
  const waitingOne = remind(given('2026-11-20'));
  expect('reminders: the second waits for its day', !waitingOne.due && [waitingOne.why, waitingOne.next?.toISOString().slice(0, 10)], ['not_yet', '2026-11-27']);
  const secondOne = remind(given('2026-11-16'));
  expect('reminders: and goes on it, counted from the first', secondOne.due && [secondOne.index, secondOne.final, secondOne.stopFrom.toISOString().slice(0, 10)], [2, false, '2026-11-30']);
  const lastOne = remind({ dueAt: day('2026-11-01'), notices: [{ givenAt: day('2026-10-30') }, { givenAt: day('2026-11-05') }, { givenAt: day('2026-11-17') }] });
  expect('reminders: a notice from before the due date does not count, so the third is the last', lastOne.due && [lastOne.index, lastOne.final], [3, true]);
  expect('reminders: never two on one day, whoever gave the first', (() => { const read = remind({ notices: [{ givenAt: day('2026-11-11') }, { givenAt: now }] }); return !read.due && read.why; })(), 'given_today');
  expect('reminders: none once all are given', (() => { const read = remind({ notices: [{ givenAt: day('2026-11-11') }, { givenAt: day('2026-11-18') }, { givenAt: day('2026-11-22') }] }); return !read.due && read.why; })(), 'all_given');
  const onlyOne = remind({}, { days: 7, notices: 1 });
  expect('reminders: with one notice to give, the first is the only one', onlyOne.due && [onlyOne.index, onlyOne.of, onlyOne.final], [1, 1, true]);
}

// ── Redaction ────────────────────────────────────────────────────────────────
{
  const token = 'TOKEN4Z7Q9W2E8R6T1Y3U5I0O';
  const cases = [
    `Authorization: Bearer ${token}`,
    `{"authorization":"Bearer ${token}"}`,
    `fetch to https://srv.example:2087/json-api/x failed with ${token}`,
    'https://example.com/login/?session=user:RFw6abcdef',
    'email=info&password=Secret123Secret&domain=x.example',
    '{"password":"Secret123Secret","user":"x"}',
    'api_token=abc123def456',
  ];
  const cleaned = cases.map((text) => rules.redact(text, [token]));
  expect('redact: the token, wherever it is', cleaned.some((text) => text.includes(token)), false);
  expect('redact: a session address', cleaned[3]!.includes('RFw6abcdef'), false);
  expect('redact: a password parameter', cleaned[4], 'email=info&password=[redacted]&domain=x.example');
  expect('redact: a password in JSON', cleaned[5]!.includes('Secret123Secret'), false);
  expect('redact: an api_token parameter', cleaned[6]!.includes('abc123def456'), false);
  expect('redact: an ordinary sentence is left alone', rules.redact('The account x@y.example already exists!'), 'The account x@y.example already exists!');
}

// ── The console's services, against the database ─────────────────────────────
// Every staff action, run as people with and without the permission, on
// clients made for the check and removed after it.
await (async () => {
  const savedForDb = { ...process.env };
  if (!process.env.DATABASE_URL && existsSync('.env')) {
    const { parseEnv } = await import('node:util');
    const url = parseEnv(readFileSync('.env', 'utf8')).DATABASE_URL;
    if (url) process.env.DATABASE_URL = url;
  }
  if (!process.env.DATABASE_URL) {
    realConsole.log('Services check: the console cases were SKIPPED, there is no DATABASE_URL. Set one to run them.');
    return;
  }
  process.env.CONSOLE_SESSION_SECRET ||= `check-services-${randomInt(1e9)}-${Date.now()}`;

  // auth.ts reaches next/headers and next/navigation, which only work inside a
  // request. There is no request here: no headers, and nothing redirects.
  for (const [name, exports] of [
    ['next/navigation', { redirect: () => undefined, notFound: () => undefined }],
    ['next/headers', { headers: async () => ({ get: () => null }), cookies: async () => ({ get: () => undefined }) }],
  ] as const) {
    const path = requireFromHere.resolve(name);
    requireFromHere.cache[path] = Object.assign(new (requireFromHere('node:module').Module)(path), { filename: path, loaded: true, exports });
  }

  const { db } = await import('../src/lib/db');
  try {
    await db.$queryRaw`select 1`;
  } catch {
    realConsole.log('Services check: the console cases were SKIPPED, the database did not answer.');
    process.env = savedForDb;
    return;
  }
  const managed = await import('../src/lib/console/services/managed-services');
  const domains = await import('../src/lib/console/services/domains');
  const storefront = await import('../src/lib/console/services/storefront');
  const removal = await import('../src/lib/console/services/removal');
  const clientSide = await import('../src/lib/console/services/client-services');
  const hostingServer = await import('../src/lib/console/services/hosting-server');
  const alerts = await import('../src/lib/console/services/renewal-alerts');
  const reminders = await import('../src/lib/console/services/overdue-reminders');
  const { formatShortDate, businessDay } = await import('../src/lib/console/money');
  const { PERMISSION_KEYS } = await import('../src/lib/console/permissions');

  const started = new Date();
  const tag = `chk${Date.now().toString(36)}`;
  const person = (role: 'owner' | 'admin' | 'member', permissions: readonly string[]) => ({
    id: `check-services-${role}-${tag}`,
    email: `${role}.${tag}@check.example`,
    name: `Check ${role}`,
    role,
    title: null,
    permissions: [...permissions] as (typeof PERMISSION_KEYS)[number][],
  });
  const owner = person('owner', PERMISSION_KEYS);
  const admin = person('admin', PERMISSION_KEYS);
  const member = person('member', PERMISSION_KEYS.filter((key) => key !== 'services'));

  const client = await db.client.create({ data: { name: `Check Services ${tag}`, slug: `check-services-${tag}` }, select: { id: true } });
  const other = await db.client.create({ data: { name: `Check Services Other ${tag}`, slug: `check-services-other-${tag}` }, select: { id: true } });
  const clientIds = [client.id, other.id];
  const serviceIds: string[] = [];
  const realFetch = globalThis.fetch;
  /** The owner's settings as this check found them, put back at the end. */
  const found = await db.orgSettings.findUnique({
    where: { id: 'default' },
    select: { suspendNoticeDays: true, suspendNoticesNeeded: true, overdueRemindersOn: true, storefrontUrl: true },
  });
  /** Set while a case needs the mail provider to refuse. */
  let mailFails = false;
  try {
    const domain = `${tag}.check.example`;
    const base = { clientId: client.id, lineItemId: '' };

    // Without the permission, nothing at all.
    expect('console: a member cannot list services', await managed.listServices(member, { view: 'all', query: '' }), null);
    expect('console: nor track a domain', (await domains.createDomainService({ ...base, staff: member, name: `no.${domain}`, registrar: '', registrant: '', expires: '', autoRenew: false })).ok, false);
    expect('console: nothing was written for them', await db.managedService.count({ where: { clientId: client.id } }), 0);

    // A domain we track.
    const guardedTry = await domains.createDomainService({ ...base, staff: admin, name: 'shop.ubunifutech.com', registrar: '', registrant: '', expires: '', autoRenew: false });
    expect('domain: never our own', [guardedTry.ok, guardedTry.ok ? '' : guardedTry.message], [false, rules.PROTECTED_DOMAIN]);
    expect('domain: not a name that is not one', (await domains.createDomainService({ ...base, staff: admin, name: 'no dots', registrar: '', registrant: '', expires: '', autoRenew: false })).ok, false);
    expect('domain: not with a date that is not one', (await domains.createDomainService({ ...base, staff: admin, name: `d.${domain}`, registrar: '', registrant: '', expires: '30/06/2027', autoRenew: false })).ok, false);
    const tracked = await domains.createDomainService({ ...base, staff: admin, name: ` HTTPS://D.${domain}/ `, registrar: 'A registrar', registrant: 'Check Ltd', expires: '2027-03-01', autoRenew: true });
    expect('domain: tracked by an admin', tracked.ok, true);
    if (!tracked.ok) throw new Error(tracked.message);
    serviceIds.push(tracked.serviceId);
    expect('domain: not twice', (await domains.createDomainService({ ...base, staff: admin, name: `d.${domain}`, registrar: '', registrant: '', expires: '', autoRenew: false })).ok, false);
    const trackedDetail = await managed.serviceDetail(admin, tracked.serviceId);
    expect('domain: kept tidied, and it says where it is registered', trackedDetail && [trackedDetail.row.identifier, trackedDetail.row.provider, trackedDetail.row.registrant, trackedDetail.state.key, managed.runsOn(trackedDetail.row)], [`d.${domain}`, 'A registrar', 'Check Ltd', 'active', 'A registrar']);
    expect('domain: a member is not shown it', await managed.serviceDetail(member, tracked.serviceId), null);

    // Bought in the storefront: a record and nothing else.
    await db.orgSettings.upsert({ where: { id: 'default' }, update: { storefrontUrl: null }, create: { id: 'default' } });
    const shopAddress = 'https://shop.check.example/?plid=1';
    expect('storefront: only an owner saves its address', [(await storefront.saveStorefrontUrl({ staff: admin, url: shopAddress })).ok, (await storefront.saveStorefrontUrl({ staff: member, url: shopAddress })).ok, await storefront.storefrontUrl()], [false, false, null]);
    expect('storefront: not an address that is not https', [(await storefront.saveStorefrontUrl({ staff: owner, url: 'http://shop.check.example' })).ok, await storefront.storefrontUrl()], [false, null]);
    expect('storefront: an owner saves it', [(await storefront.saveStorefrontUrl({ staff: owner, url: shopAddress })).ok, await storefront.storefrontUrl()], [true, shopAddress]);
    expect('storefront: saved again unchanged, nothing changed', (await storefront.saveStorefrontUrl({ staff: owner, url: shopAddress })).message, 'Nothing changed.');
    const shopBase = { ...base, kind: 'email', domain: `Shop.${domain}`, product: 'Professional <b>Email</b>, 3 mailboxes', renews: '2027-06-30', autoRenew: true };
    expect('storefront: not recorded by a member', (await storefront.createStorefrontService({ ...shopBase, staff: member })).ok, false);
    expect('storefront: not a kind it does not sell', (await storefront.createStorefrontService({ ...shopBase, staff: admin, kind: 'domain' })).ok, false);
    expect('storefront: not on a name that is not a domain', (await storefront.createStorefrontService({ ...shopBase, staff: admin, domain: 'no dots' })).ok, false);
    expect('storefront: not on our own domain', (await storefront.createStorefrontService({ ...shopBase, staff: admin, domain: 'mail.ubunifutech.com' })).ok, false);
    expect('storefront: not with a date that is not one', (await storefront.createStorefrontService({ ...shopBase, staff: admin, renews: '30/06/2027' })).ok, false);
    const bought = await storefront.createStorefrontService({ ...shopBase, staff: admin });
    expect('storefront: recorded by an admin', bought.ok, true);
    const boughtId = bought.ok ? bought.serviceId : '';
    if (bought.ok) serviceIds.push(boughtId);
    expect('storefront: not twice for the same domain', (await storefront.createStorefrontService({ ...shopBase, staff: admin })).ok, false);
    const shopRow = await db.managedService.findUnique({ where: { id: boughtId }, select: { kind: true, label: true, identifier: true, provider: true, notes: true, autoRenew: true, renewsAt: true } });
    expect(
      'storefront: kept as typed, tidied, with nothing that looks like markup',
      shopRow && { ...shopRow, renewsAt: shopRow.renewsAt?.toISOString().slice(0, 10) },
      { kind: 'email', label: `shop.${domain}`, identifier: `shop.${domain}`, provider: 'storefront', notes: 'Professional bEmail/b, 3 mailboxes', autoRenew: true, renewsAt: '2027-06-30' },
    );
    const shopDetail = await managed.serviceDetail(admin, boughtId);
    expect('storefront: it is active, and runs in the storefront', [shopDetail?.state.key, shopDetail && managed.runsOn(shopDetail.row)], ['active', 'Storefront']);
    expect('storefront: not corrected by a member', (await storefront.updateStorefrontService({ staff: member, serviceId: boughtId, product: 'x', renews: '', autoRenew: false })).ok, false);
    expect('storefront: a domain we track is not corrected as if it were one', (await storefront.updateStorefrontService({ staff: admin, serviceId: tracked.serviceId, product: 'x', renews: '', autoRenew: false })).ok, false);
    expect('storefront: saved unchanged, nothing changed', (await storefront.updateStorefrontService({ staff: admin, serviceId: boughtId, product: 'Professional bEmail/b, 3 mailboxes', renews: '2027-06-30', autoRenew: true })).message, 'Nothing changed.');
    expect('storefront: the renewal date is corrected by hand', (await storefront.updateStorefrontService({ staff: admin, serviceId: boughtId, product: 'Professional Email, 5 mailboxes', renews: '2028-06-30', autoRenew: false })).message, 'Saved.');
    expect(
      'storefront: and that is what is kept',
      await db.managedService.findUnique({ where: { id: boughtId }, select: { notes: true, autoRenew: true, renewsAt: true } }).then((row) => row && { ...row, renewsAt: row.renewsAt?.toISOString().slice(0, 10) }),
      { notes: 'Professional Email, 5 mailboxes', autoRenew: false, renewsAt: '2028-06-30' },
    );

    // ── The portal: read, never changed ─────────────────────────────────────
    const contact = async (clientId: string, name: string, isPrimary: boolean) => {
      const row = await db.clientContact.create({
        data: { clientId, name, email: `${name.toLowerCase().replace(/\W+/g, '.')}.${tag}@check.example`, activatedAt: new Date(), isPrimary },
        select: { id: true, email: true, name: true },
      });
      return { id: row.id, email: row.email!, name: row.name, clientId, clientName: 'Check', isActivated: true, isPrimary };
    };
    const main = await contact(client.id, 'Main Contact', true);
    const colleague = await contact(client.id, 'Plain Colleague', false);
    const stranger = await contact(other.id, 'Other Main', true);
    const shopSeen = await clientSide.clientServiceDetail(main, boughtId);
    expect(
      'portal: a storefront service says where it is managed, and gives the address',
      shopSeen && { inShop: shopSeen.row.inShop, word: shopSeen.row.kindWord, lookedAfter: shopSeen.row.lookedAfter, shop: shopSeen.shop },
      { inShop: true, word: 'Business email', lookedAfter: 'You, in the hosting shop', shop: { url: shopAddress } },
    );
    expect('portal: our note of what they bought is not in it', JSON.stringify(shopSeen).includes('5 mailboxes'), false);
    expect('portal: a colleague reads the same', (await clientSide.clientServiceDetail(colleague, boughtId))?.row.inShop, true);
    expect('portal: another client’s people are not shown it', await clientSide.clientServiceDetail(stranger, boughtId), null);
    expect('portal: nor is it in their list', (await clientSide.clientServiceList(stranger)).length, 0);
    await db.orgSettings.update({ where: { id: 'default' }, data: { storefrontUrl: null } });
    expect('portal: with no address set, none is given', (await clientSide.clientServiceDetail(main, boughtId))?.shop, { url: null });
    const domainSeen = await clientSide.clientServiceDetail(main, tracked.serviceId);
    expect('portal: a domain says who it is registered to and that we look after it', domainSeen && [domainSeen.row.lookedAfter, domainSeen.domain?.registrant, domainSeen.domain?.autoRenew, domainSeen.shop], ['Ubunifu', 'Check Ltd', true, null]);
    expect('portal: the list has both, from what is stored', (await clientSide.clientServiceList(main)).map((row) => row.name).sort(), [`d.${domain}`, `shop.${domain}`]);
    expect('portal: nothing in the client’s code changes a service', Object.keys(clientSide).filter((name) => /^(set|add|remove|reset|change|open|confirm)/.test(name)), []);

    // ── Removing a service from our record ──────────────────────────────────
    const project = await db.project.create({
      data: { clientId: client.id, name: `Check ${tag}`, slug: `check-services-${tag}`, reference: `CHK-${tag}`, serviceLine: 'web' },
      select: { id: true },
    });
    const fee = await db.lineItem.create({
      data: { projectId: project.id, label: 'Domain renewal', billingKind: 'recurring_annual', status: 'active', amountMinor: BigInt(12_000), position: 1, intervalMonths: 12, nextDueAt: new Date(Date.now() + 200 * 86_400_000) },
      select: { id: true },
    });
    expect('remove: only an owner is offered it', [await removal.removalFacts(admin, boughtId), (await removal.removalFacts(owner, boughtId))?.name], [null, `shop.${domain}`]);
    expect('remove: not by an admin', (await removal.removeService({ staff: admin, serviceId: boughtId, typed: `shop.${domain}` })).message, 'Only an owner can do this.');
    expect('remove: not without its name typed', (await removal.removeService({ staff: owner, serviceId: boughtId, typed: 'shop' })).ok, false);
    await db.managedService.update({ where: { id: boughtId }, data: { lineItemId: fee.id } });
    const whileBilled = await removal.removeService({ staff: owner, serviceId: boughtId, typed: `shop.${domain}` });
    expect('remove: not while a fee bills it, and the offer says why', [whileBilled.ok, whileBilled.message.includes('Domain renewal still bills this service'), Boolean((await removal.removalFacts(owner, boughtId))?.blocked)], [false, true, true]);
    await db.managedService.update({ where: { id: boughtId }, data: { lineItemId: null } });
    const removedPair = await Promise.all([
      removal.removeService({ staff: owner, serviceId: boughtId, typed: ` SHOP.${domain} ` }),
      removal.removeService({ staff: owner, serviceId: boughtId, typed: `shop.${domain}` }),
    ]);
    expect('remove: two presses remove once', removedPair.filter((result) => result.ok).length, 1);
    expect('remove: it is kept for its history, and recorded once', [
      (await db.managedService.findUnique({ where: { id: boughtId }, select: { isActive: true } }))?.isActive,
      await db.auditEvent.count({ where: { action: 'service.removed', entityId: boughtId } }),
      (await managed.serviceDetail(owner, boughtId))?.state.key,
    ], [false, 1, 'removed']);
    expect('remove: the client no longer sees it', await clientSide.clientServiceDetail(main, boughtId), null);
    const siteToKeep = await db.managedService.create({
      data: { clientId: client.id, projectId: project.id, kind: 'website', label: `Check site ${tag}`, hostedApps: { create: { clientId: client.id, platform: 'vercel', externalId: `prj_check${tag}`, name: 'check-site', status: 'active' } } },
      select: { id: true },
    });
    serviceIds.push(siteToKeep.id);
    expect('remove: a website is unlinked instead, never removed here', [await removal.removalFacts(owner, siteToKeep.id), (await removal.removeService({ staff: owner, serviceId: siteToKeep.id, typed: `Check site ${tag}` })).ok], [null, false]);

    // ── The notice settings ─────────────────────────────────────────────────
    await db.orgSettings.update({ where: { id: 'default' }, data: { suspendNoticeDays: 7, suspendNoticesNeeded: 1, overdueRemindersOn: false } });
    const saveNotice = (staff: typeof owner, days: string, notices: string) => hostingServer.saveSuspensionNotice({ staff, days, notices });
    expect('settings: only an owner saves them', [(await saveNotice(admin, '14', '2')).ok, (await saveNotice(member, '14', '2')).ok, await hostingServer.suspensionNotice()], [false, false, { days: 7, notices: 1 }]);
    expect('settings: refused outside the bounds, or not whole numbers', [(await saveNotice(owner, '0', '1')).ok, (await saveNotice(owner, '91', '1')).ok, (await saveNotice(owner, '7', '6')).ok, (await saveNotice(owner, '7.5', '1')).ok, (await saveNotice(owner, '', '1')).ok, (await saveNotice(owner, '2', '3')).ok], [false, false, false, false, false, false]);
    expect('settings: and nothing was saved by those', await hostingServer.suspensionNotice(), { days: 7, notices: 1 });
    expect('settings: an owner saves a longer wait and two notices', [(await saveNotice(owner, '14', '2')).message, await hostingServer.suspensionNotice()], ['Saved.', { days: 14, notices: 2 }]);
    expect('settings: saved again unchanged, nothing changed', (await saveNotice(owner, '14', '2')).message, 'Nothing changed.');
    const settingLines = await db.auditEvent.findMany({ where: { action: 'settings.hosting_saved', actorId: owner.id, createdAt: { gte: started } }, select: { summary: true } });
    expect('settings: recorded once, with what it was', settingLines.map((line) => line.summary), ['Before stopping a site, 14 days after the first of 2 notices (was 7 days after the client was given notice)']);

    // Every email sent from here on is captured.
    const emails: { to: string; subject: string; html: string }[] = [];
    process.env.RESEND_API_KEY = 're_check_stand_in';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('api.resend.com')) {
        if (mailFails) return new Response(JSON.stringify({ name: 'application_error', message: 'check' }), { status: 500, headers: { 'content-type': 'application/json' } });
        const body = JSON.parse(String(init?.body ?? '{}')) as { to: string | string[]; subject: string; html: string };
        emails.push({ to: [body.to].flat().join(','), subject: body.subject, html: body.html });
        return new Response(JSON.stringify({ id: `check-${emails.length}` }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input, init);
    }) as typeof fetch;

    // ── What is renewing (GET /api/cron/services) ───────────────────────────
    // Narrowed to this check's clients so it cannot touch the rest of the
    // database; the team is told through a stand-in that keeps what it was
    // given, except once, where the real alertTeam goes through the captured
    // fetch.
    const told: { subject: string; html: string }[] = [];
    const tellTeam = (async (input: { subject: string; html: string }) => {
      told.push({ subject: input.subject, html: input.html });
      return { ok: true };
    }) as unknown as NonNullable<Parameters<typeof alerts.tellRenewals>[0]>['tellTeam'];
    const scoped = (now = new Date()) => alerts.tellRenewals({ now, clientIds, tellTeam });
    const keysTold = async () =>
      (await db.auditEvent.findMany({ where: { action: alerts.ALERTED, createdAt: { gte: started }, entityId: { in: serviceIds } }, select: { metadata: true } }))
        .map((row) => (row.metadata as { key?: string } | null)?.key ?? '')
        .sort();
    const quiet = await scoped();
    expect('renewals: nothing within 30 days, nothing told', [quiet.renewing, quiet.alerts.told, told.length], [0, 0, 0]);
    await db.managedService.update({ where: { id: tracked.serviceId }, data: { renewsAt: new Date(Date.now() + 10 * 86_400_000) } });
    const theirs = await db.managedService.create({ data: { clientId: other.id, kind: 'domain', label: `o.${domain}`, identifier: `o.${domain}`, renewsAt: new Date(Date.now() - 2 * 86_400_000) }, select: { id: true } });
    serviceIds.push(theirs.id);
    const first = await scoped();
    const keys = await keysTold();
    expect('renewals: one coming up and one past its date, each told once', [first.renewing, first.alerts.told, keys.some((key) => key.startsWith(`renewal:${tracked.serviceId}:`)), keys.some((key) => key.startsWith(`renewal:${theirs.id}:`))], [2, 2, true, true]);
    expect('renewals: in one email, in plain words', [told.length, told[0]?.subject, /Renewing within 30 days/.test(told[0]?.html ?? ''), told[0]?.html.includes(`d.${domain}`), /was due to renew/.test(told[0]?.html ?? '')], [1, 'Services: 2 renewals need looking at', true, true, true]);
    expect('renewals: a removed service is not one of them', keys.some((key) => key.includes(boughtId)), false);
    const second = await scoped();
    expect('renewals: run twice, the second tells nothing new', [second.alerts.told, second.alerts.heldBack, told.length, (await keysTold()).length], [0, 2, 1, keys.length]);
    const month = await scoped(new Date(Date.now() + 31 * 86_400_000));
    expect('renewals: still true a month later, told again', [month.alerts.told > 0, told.length], [true, 2]);
    const later62 = new Date(Date.now() + 62 * 86_400_000);
    const pair = await Promise.all([scoped(later62), scoped(later62)]);
    expect('renewals: two runs at once tell the team once', [pair.filter((run) => run.alerts.told > 0).length, told.length], [1, 3]);
    const later93 = new Date(Date.now() + 93 * 86_400_000);
    const recordedBefore = (await keysTold()).length;
    const unsent = await alerts.tellRenewals({ now: later93, clientIds, tellTeam: (async () => ({ ok: false, error: 'check' })) as unknown as typeof tellTeam });
    expect('renewals: an email that does not send leaves no record that the team was told', [unsent.alerts.email, unsent.alerts.told, (await keysTold()).length, /the next run tells them/.test(unsent.said)], ['failed', 0, recordedBefore, true]);
    const resent = await scoped(later93);
    expect('renewals: and the next run tells them', [resent.alerts.told > 0, resent.alerts.email], [true, 'sent']);
    const realSent = emails.length;
    const viaEmail = await alerts.tellRenewals({ now: new Date(Date.now() + 124 * 86_400_000), clientIds });
    const teamEmail = emails.slice(realSent).find((email) => email.subject.startsWith('Services: '));
    expect('renewals: sent through alertTeam and logged', [viaEmail.alerts.email, Boolean(teamEmail), (await db.emailLog.count({ where: { template: 'service_renewal_alert', createdAt: { gte: started } } })) >= 1], ['sent', true, true]);
    await db.managedService.updateMany({ where: { id: { in: [tracked.serviceId, theirs.id] } }, data: { renewsAt: new Date(Date.now() + 300 * 86_400_000) } });

    // ── The overdue reminders the daily run emails ───────────────────────────
    // Narrowed to this check's client, with the day given, so the run is the
    // real one and the rest of the database is not touched. The emails go
    // through the captured fetch; the team is told through the stand-in.
    const dayAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    const siteName = `Check site ${tag}`;
    const stops = `the website for ${siteName}`;
    const late = await db.invoice.create({
      data: {
        number: `CHK-${tag}-2`, clientId: client.id, projectId: project.id, status: 'sent', totalMinor: BigInt(30_000), subtotalMinor: BigInt(30_000), paidMinor: BigInt(0),
        issuedAt: dayAgo(20), dueAt: dayAgo(3),
        lines: { create: { lineItemId: fee.id, label: 'Website care', amountMinor: BigInt(30_000), position: 1 } },
      },
      select: { id: true, number: true },
    });
    // An overdue invoice nothing would be stopped for: no project with a website.
    await db.invoice.create({
      data: { number: `CHK-${tag}-3`, clientId: client.id, status: 'sent', totalMinor: BigInt(5_000), subtotalMinor: BigInt(5_000), paidMinor: BigInt(0), issuedAt: dayAgo(20), dueAt: dayAgo(3), lines: { create: { label: 'Design work', amountMinor: BigInt(5_000), position: 1 } } },
    });
    const base0 = new Date();
    const at = (days: number) => new Date(base0.getTime() + days * 86_400_000);
    const toldBefore = told.length;
    const remindRun = (now: Date) => reminders.runOverdueReminders({ now, clientIds: [client.id], tellTeam });
    const lateNotices = () => db.overdueNotice.findMany({ where: { invoiceId: late.id }, orderBy: { givenAt: 'asc' }, select: { channel: true, automatic: true, note: true, recordedById: true } });
    const reminderEmails = () => emails.filter((email) => email.subject.includes(late.number));
    const partsOf = () => db.hostedApp.findMany({ where: { managedServiceId: siteToKeep.id }, select: { status: true } });

    await db.orgSettings.update({ where: { id: 'default' }, data: { suspendNoticeDays: 7, suspendNoticesNeeded: 1 } });
    const whileOff = await remindRun(at(0));
    expect('reminders: off until an owner turns them on, and then nothing at all happens', [whileOff.on, whileOff.said, whileOff.sent, (await lateNotices()).length, reminderEmails().length], [false, 'Overdue reminders are off, so none was sent.', 0, 0, 0]);
    expect('reminders: an invoice’s page says they are off', await reminders.reminderFacts(late.id, at(0)), { on: false });
    const turnOn = (staff: typeof owner) => hostingServer.saveSuspensionNotice({ staff, days: '14', notices: '3', reminders: true });
    expect('reminders: only an owner turns them on', [(await turnOn(admin)).ok, await hostingServer.remindersOn()], [false, false]);
    expect('reminders: an owner does, and it is recorded', [(await turnOn(owner)).message, await hostingServer.remindersOn(), (await db.auditEvent.findFirst({ where: { action: 'settings.hosting_saved', actorId: owner.id }, orderBy: { createdAt: 'desc' }, select: { summary: true } }))?.summary?.endsWith('; notices now emailed automatically (were recorded by hand)')], ['Saved.', true, true]);
    expect('reminders: saved again unchanged, nothing changed', (await turnOn(owner)).message, 'Nothing changed.');

    const running = await reminders.stopsFor({ clientId: client.id, lines: [{ lineItemId: fee.id }, { lineItemId: null }], projectId: project.id });
    await db.hostedApp.updateMany({ where: { managedServiceId: siteToKeep.id }, data: { status: 'stopped', stoppedAt: new Date() } });
    const alreadyStopped = await reminders.stopsFor({ clientId: client.id, lines: [{ lineItemId: fee.id }], projectId: project.id });
    await db.hostedApp.updateMany({ where: { managedServiceId: siteToKeep.id }, data: { status: 'active', stoppedAt: null } });
    expect('reminders: what would be stopped, in the client’s words', [
      running,
      alreadyStopped,
      await reminders.stopsFor({ clientId: other.id, lines: [{ lineItemId: fee.id }], projectId: project.id }),
      await reminders.stopsFor({ clientId: client.id, lines: [{ lineItemId: fee.id }], projectId: null }),
    ], [[stops], [], [], []]);

    const firstRun = await remindRun(at(0));
    const firstEmail = reminderEmails()[0];
    expect('reminders: the first run emails the main contact, once', [firstRun.on, firstRun.sent, reminderEmails().length, firstEmail?.to, firstEmail?.subject], [true, 1, 1, main.email, `Invoice ${late.number} is overdue`]);
    expect('reminders: with the amount, what stops, the day, and which notice it is', [firstEmail?.html.includes('US$300.00'), firstEmail?.html.includes(stops), firstEmail?.html.includes(formatShortDate(at(14))), firstEmail?.html.includes('This is notice 1 of 3.'), firstEmail?.html.includes('Nothing would be deleted')], [true, true, true, true, true]);
    expect('reminders: and nothing of where the website runs', /vercel|prj_check/i.test(firstEmail?.html ?? ''), false);
    expect('reminders: recorded as a notice, as sent automatically', await lateNotices(), [{ channel: 'email', automatic: true, note: 'Reminder 1 of 3, emailed to Main Contact', recordedById: null }]);
    expect('reminders: in Activity, by the system, and in the mail log', [
      (await db.auditEvent.findMany({ where: { entityId: late.id, action: 'invoice.overdue_notice_recorded' }, select: { actorType: true, summary: true } })),
      await db.emailLog.count({ where: { template: 'invoice_overdue_reminder', entityId: late.id, status: 'sent' } }),
    ], [[{ actorType: 'system', summary: `${late.number}: emailed to Main Contact, notice 1 of 3` }], 1]);
    expect('reminders: the invoice nothing would be stopped for is left alone', await db.overdueNotice.count({ where: { invoice: { number: `CHK-${tag}-3` } } }), 0);
    const again = await remindRun(at(0));
    expect('reminders: not twice in a day', [again.sent, reminderEmails().length, (await lateNotices()).length], [0, 1, 1]);
    const early3 = await remindRun(at(3));
    expect('reminders: nor before the next is due', [early3.sent, reminderEmails().length], [0, 1]);
    const facts = await reminders.reminderFacts(late.id, at(3));
    expect('reminders: the invoice’s page knows when the next one goes', facts.on && [facts.applies, facts.held, !facts.standing.due && facts.standing.why, !facts.standing.due && facts.standing.next && businessDay(facts.standing.next)], [true, false, 'not_yet', businessDay(at(7))]);

    // A notice a person recorded counts: the email due that day is not sent on top of it.
    await db.overdueNotice.create({ data: { invoiceId: late.id, givenAt: new Date(`${businessDay(at(7))}T12:00:00.000Z`), channel: 'whatsapp', note: 'Called the owner' } });
    const day7 = await remindRun(at(7));
    expect('reminders: a notice recorded by hand takes the place of that day’s email', [day7.sent, reminderEmails().length, (await lateNotices()).length], [0, 1, 2]);

    // Held on the invoice: by someone who may work with invoices, recorded, and nothing goes.
    const noInvoices = { ...member, permissions: [] as typeof member.permissions };
    expect('reminders: holding needs the invoices permission', (await reminders.setRemindersHeld({ staff: noInvoices, invoiceId: late.id, held: true })).ok, false);
    expect('reminders: held', [(await reminders.setRemindersHeld({ staff: admin, invoiceId: late.id, held: true })).ok, (await reminders.setRemindersHeld({ staff: admin, invoiceId: late.id, held: true })).message], [true, 'Reminders are already held.']);
    const heldRun = await remindRun(at(13));
    expect('reminders: nothing goes while held', [heldRun.sent, heldRun.held, reminderEmails().length], [0, 1, 1]);
    expect('reminders: let go again, both recorded', [(await reminders.setRemindersHeld({ staff: admin, invoiceId: late.id, held: false })).ok, (await db.auditEvent.findMany({ where: { entityId: late.id, action: { in: ['invoice.reminders_held', 'invoice.reminders_resumed'] } }, orderBy: { createdAt: 'asc' }, select: { action: true, actorId: true } }))], [true, [{ action: 'invoice.reminders_held', actorId: admin.id }, { action: 'invoice.reminders_resumed', actorId: admin.id }]]);

    // A payment recorded in the last two days waits.
    const partPayment = await db.payment.create({ data: { invoiceId: late.id, amountMinor: BigInt(1_000), receivedAt: at(12), createdAt: at(12) }, select: { id: true } });
    const afterPayment = await remindRun(at(13));
    expect('reminders: none just after a payment was recorded', [afterPayment.sent, afterPayment.justPaid, reminderEmails().length], [0, 1, 1]);
    await db.payment.delete({ where: { id: partPayment.id } });

    // The email does not send: no notice stands, and the next run sends it.
    mailFails = true;
    const unsentRun = await remindRun(at(13));
    mailFails = false;
    expect('reminders: an email that does not send leaves no notice', [unsentRun.sent, unsentRun.failed, (await lateNotices()).length, /did not send and will be tried again/.test(unsentRun.said)], [0, 1, 2, true]);
    const pairRuns = await Promise.all([remindRun(at(13)), remindRun(at(13))]);
    const finalEmail = reminderEmails()[1];
    expect('reminders: two runs at once send the last one once, as the final notice', [pairRuns.reduce((sum, run) => sum + run.sent, 0), reminderEmails().length, finalEmail?.subject, finalEmail?.html.includes('This is notice 3 of 3.'), finalEmail?.html.includes(formatShortDate(at(14)))], [1, 2, `Final notice: invoice ${late.number} is overdue`, true, true]);
    expect('reminders: three notices stand, two of them automatic', (await lateNotices()).map((notice) => [notice.channel, notice.automatic]), [['email', true], ['whatsapp', false], ['email', true]]);

    // The period over and still unpaid: the team is told once. Nothing is stopped.
    const over = await remindRun(at(15));
    const teamTold = told.slice(toldBefore);
    expect('reminders: when the period is over the team is told the service can be stopped', [over.sent, over.stoppable, teamTold.length, teamTold[0]?.subject, teamTold[0]?.html.includes(late.number), teamTold[0]?.html.includes('can be stopped now')], [0, 1, 1, 'Overdue invoices: 1 needs someone', true, true]);
    const overAgain = await remindRun(at(16));
    expect('reminders: told once, not every day', [overAgain.stoppable, told.slice(toldBefore).length], [1, 1]);
    expect('reminders: and nothing was stopped by any of it', [await partsOf(), reminderEmails().length], [[{ status: 'active' }], 2]);
    const pageNow = await reminders.reminderFacts(late.id, at(16));
    expect('reminders: the invoice’s page knows all were given', pageNow.on && !pageNow.standing.due && pageNow.standing.why, 'all_given');

    // Nobody to email: the team is told to reach the client another way.
    await db.overdueNotice.deleteMany({ where: { invoiceId: late.id } });
    await db.clientContact.update({ where: { id: main.id }, data: { isPrimary: false } });
    const nobody = await remindRun(at(20));
    await db.clientContact.update({ where: { id: main.id }, data: { isPrimary: true } });
    expect('reminders: with no main contact to email, the team is told and no notice is recorded', [nobody.sent, nobody.nobody, (await lateNotices()).length, told.slice(toldBefore).length, told[told.length - 1]?.html.includes('no main contact with an email')], [0, 1, 0, 2, true]);
    await db.orgSettings.update({ where: { id: 'default' }, data: { overdueRemindersOn: false, suspendNoticeDays: 7, suspendNoticesNeeded: 1 } });

    // The route: 401 without the secret, and nothing read.
    const route = await import('../src/app/api/cron/services/route');
    const call = (authorization?: string) =>
      route.GET(new Request('http://localhost/api/cron/services', { headers: authorization === undefined ? {} : { authorization } }));
    const statusOf = async (authorization?: string) => (await call(authorization)).status;
    delete process.env.CRON_SECRET;
    // A Request trims its headers; a bare object does not, so "Bearer " with nothing after it is tried too.
    const untrimmed = { headers: { get: (name: string) => (name.toLowerCase() === 'authorization' ? 'Bearer ' : null) } } as unknown as Request;
    expect('route: no CRON_SECRET set, 401 whatever is sent', [await statusOf(), await statusOf('Bearer '), await statusOf('Bearer undefined'), (await route.GET(untrimmed)).status], [401, 401, 401, 401]);
    process.env.CRON_SECRET = `check-${tag}-cron`;
    expect('route: a missing or wrong secret, 401', [await statusOf(), await statusOf('Bearer wrong'), await statusOf(`check-${tag}-cron`), await statusOf(`Bearer check-${tag}-cron-and-more`)], [401, 401, 401, 401]);
    expect('route: the secret is never logged', logged.some((line) => line.includes(`check-${tag}-cron`)), false);
    delete process.env.CRON_SECRET;

    const written = JSON.stringify(await db.auditEvent.findMany({ where: { OR: [{ entityId: { in: serviceIds } }, { actorId: { startsWith: 'check-services-' }, createdAt: { gte: started } }] } }));
    expect('activity: every change is under a name, and nothing of the mail stand-in is in it', [written.includes(owner.id), written.includes(admin.id), written.includes('re_check_stand_in')], [true, true, false]);
  } finally {
    globalThis.fetch = realFetch;
    const contactIds = (await db.clientContact.findMany({ where: { clientId: { in: clientIds } }, select: { id: true } })).map((row) => row.id);
    const invoiceIds = (await db.invoice.findMany({ where: { clientId: { in: clientIds } }, select: { id: true } })).map((row) => row.id);
    const all = (await db.managedService.findMany({ where: { clientId: { in: clientIds } }, select: { id: true } })).map((row) => row.id);
    await db.auditEvent.deleteMany({
      where: {
        OR: [
          { entityId: { in: [...all, ...serviceIds, ...contactIds, ...invoiceIds] } },
          { actorId: { in: contactIds } },
          { actorId: { startsWith: 'check-services-' }, createdAt: { gte: started } },
        ],
      },
    });
    if (found) await db.orgSettings.update({ where: { id: 'default' }, data: found }).catch(() => undefined);
    await db.emailLog.deleteMany({ where: { OR: [{ toAddress: { endsWith: `${tag}@check.example` } }, { entityId: { in: [...all, ...invoiceIds] } }, { template: 'service_renewal_alert', createdAt: { gte: started } }] } });
    await db.hostedApp.deleteMany({ where: { clientId: { in: clientIds } } });
    await db.managedService.deleteMany({ where: { clientId: { in: clientIds } } });
    await db.overdueNotice.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
    await db.payment.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
    await db.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
    await db.client.deleteMany({ where: { id: { in: clientIds } } });
    await db.$disconnect();
    process.env = savedForDb;
  }
})();

// ── What the code may not do ─────────────────────────────────────────────────
function walk(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    return entry.isDirectory() ? walk(path) : /\.(ts|tsx|mts)$/.test(entry.name) ? [path] : [];
  });
}
{
  const SERVICE_FILES = 'managed-services|domains|domain-orders|client-domain-orders|registrar-accounts|registrar-mailboxes|shop-orders|hosting-server|client-services|service-stop|apps|renewal-alerts|overdue-reminders|registrar|storefront|removal';
  const assistant = walk('src/lib/console/staff-agent');
  expect('assistant: its files were found', assistant.length >= 10, true);
  const banned = new RegExp(`from ['"](@/lib/console/|\\.\\.?/(\\.\\./)*)(integrations(/[\\w-]+)?|services/(${SERVICE_FILES})|service-rules)['"]`);
  expect(
    'assistant: no file imports a connection or the services that use one',
    assistant.filter((file) => banned.test(readFileSync(file, 'utf8'))).map((file) => file),
    [],
  );
  // And not by a longer road: everything the assistants import, and
  // everything that imports, followed to the end. The staff assistant, the
  // website's and the portal's Help chat, and the routes that run them.
  const entries = [
    ...assistant,
    'src/lib/console/assistant.ts',
    'src/lib/console/portal-assistant.ts',
    'src/lib/console/portal-brief.ts',
    'src/lib/console/agent.ts',
    'src/app/api/assistant/route.ts',
    'src/app/api/portal/assistant/route.ts',
  ];
  const forbiddenFile = new RegExp(`^src/lib/console/(integrations/|services/(${SERVICE_FILES})\\.ts$|service-rules\\.ts$)|^src/components/services/|^src/app/(admin|portal)/services/|^src/app/api/cron/`);
  const forbidden = (file: string) => forbiddenFile.test(file);
  const resolveImport = (from: string, spec: string): string | null => {
    const bare = spec.startsWith('@/') ? `src/${spec.slice(2)}` : spec.startsWith('.') ? join(from, '..', spec) : null;
    if (!bare) return null;
    for (const candidate of [bare, `${bare}.ts`, `${bare}.tsx`, `${bare}/index.ts`, `${bare}/index.tsx`]) {
      if (existsSync(candidate) && /\.(ts|tsx)$/.test(candidate)) return candidate;
    }
    return null;
  };
  const reached = new Map<string, string>();
  const queue = entries.map((file) => [file, file] as const);
  while (queue.length) {
    const [file, via] = queue.shift()!;
    if (reached.has(file)) continue;
    reached.set(file, via);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const next = resolveImport(file, match[1]!);
      if (next && !reached.has(next)) queue.push([next, file]);
    }
  }
  expect('assistant: its imports were followed', reached.size > entries.length, true);
  expect(
    'assistant: nothing it imports, however far down, reaches a connection or the services pages',
    [...reached].filter(([file]) => forbidden(file)).map(([file, via]) => `${file} (from ${via})`),
    [],
  );
  expect('assistant: every file that reads or changes a service is on the list it may not reach', readdirSync('src/lib/console/services').filter((file) => !forbidden(`src/lib/console/services/${file}`)).sort(), ['clients.ts', 'documents.ts', 'fees.ts', 'invoices.ts', 'notice-settings.ts', 'projects.ts']);
  const brief = readFileSync('src/lib/console/portal-brief.ts', 'utf8');
  expect('assistant: the portal brief knows the services, from its own reading', /SERVICES WE HOST OR MANAGE/.test(brief) && /db\.managedService\.findMany/.test(brief), true);
  expect('assistant: and is never given a username, a password or our note of what was bought', /username: true|passwordHash|notes: true/.test(brief), false);
  const names = assistant.flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/^\s{2}name: '([a-z_]+)',$/gm)].map((match) => match[1]!));
  expect('assistant: nothing it can call names a service, a domain record or a stop', names.filter((name) => /mailbox|cpanel|whm|hosting_account|service|suspend|dns|registrar|storefront/.test(name)), []);

  // Nothing of a hosting server of our own is left in the code that runs.
  const source = walk('src').filter((file) => !file.startsWith('src/generated/') && !file.startsWith('src/content/'));
  const leftover = /\bWHM_[A-Z_]+|\bwhm\b|cpsess|hostingAccount\b|hostingProvider|listMailboxes|canManageServices|selfService/;
  expect('server: no code reads a hosting server, an account on one or its mailboxes', source.filter((file) => leftover.test(readFileSync(file, 'utf8'))), []);
  expect('server: its files are gone', ['src/lib/console/integrations/whm.ts', 'src/lib/console/integrations/fake-whm.ts', 'src/lib/console/services/accounts.ts', 'src/lib/console/services/mailboxes.ts', 'src/lib/console/services/client-mailboxes.ts'].filter((file) => existsSync(file)), []);
  const schema = readFileSync('prisma/schema.prisma', 'utf8');
  expect('server: its tables stay, since migrations only add', /model HostingAccount \{/.test(schema), true);
  const clientFiles = source.filter((file) => /^['"]use client['"]/m.test(readFileSync(file, 'utf8')));
  expect('token: no client component imports a connection', clientFiles.filter((file) => /lib\/console\/integrations/.test(readFileSync(file, 'utf8'))), []);
}

// ── The daily run's secret is optional in a production build ────────────────
{
  const run = (extra: Record<string, string>) =>
    spawnSync(process.execPath, ['scripts/check-env.mjs'], {
      env: { PATH: process.env.PATH ?? '', VERCEL_ENV: 'production', DATABASE_URL: 'postgres://x', CONSOLE_SESSION_SECRET: 'x', RESEND_API_KEY: 'x', ...extra } as unknown as NodeJS.ProcessEnv,
      encoding: 'utf8',
    });
  const without = run({});
  expect('env: a production build without CRON_SECRET still passes, with a warning', [without.status, /CRON_SECRET is not set/.test(without.stderr)], [0, true]);
  const withIt = run({ CRON_SECRET: 'check-cron-secret-value' });
  expect('env: and with it, no warning and the value is never printed', [withIt.status, /CRON_SECRET/.test(withIt.stderr), (withIt.stdout + withIt.stderr).includes('check-cron-secret-value')], [0, false, false]);
  const cron = (JSON.parse(readFileSync('vercel.json', 'utf8')) as { crons?: { path: string; schedule: string }[] }).crons ?? [];
  expect('cron: the daily run is scheduled once a day', cron.filter((job) => job.path === '/api/cron/services').map((job) => /^\d+ \d+ \* \* \*$/.test(job.schedule)), [true]);
}

// ── Permissions ──────────────────────────────────────────────────────────────
{
  const old = { admin: ['clients', 'projects', 'invoices'], member: ['clients'] };
  const read = readRolePermissions(old);
  expect('permission: a list saved before services gives it to admins', read.admin.includes('services'), true);
  expect('permission: and not to members', read.member.includes('services'), false);
  const off = readRolePermissions(storedRolePermissions({ admin: ['clients'], member: [] }));
  expect('permission: an owner turning it off for admins is kept', off.admin.includes('services'), false);
  expect('permission: nothing saved, admins have it, members do not', [readRolePermissions(null).admin.includes('services'), readRolePermissions(null).member.includes('services')], [true, false]);
}

Object.assign(console, realConsole);
if (failures.length > 0) {
  console.error(`Services check failed, ${failures.length} of ${count}:`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(
  `Services check passed: ${count} cases. Domains and the storefront follow the rules; a service is removed by an owner alone; the portal’s service pages read and change nothing but a client’s own domain purchases (check:domain-orders); the team is told of each renewal once; reminders go only for a website that would be stopped; no hosting server is left in the code; the assistants cannot reach any of it.`,
);
