/**
 * Hosting, email and domains: the rules, and what the console says to the
 * hosting server.
 *
 * The rules first: mailbox addresses, cPanel usernames, passwords, the
 * server's numbers, the one state a service shows, what a token may do, and
 * the redaction applied to anything logged. Then every provider call against
 * a stand-in for fetch: the address, the header, the body, and how each kind
 * of failure is read. Then the same calls through the stand-in server in
 * integrations/fake-whm.ts, which answers in the real server's shapes, so the
 * reading code is what is exercised end to end. Then what the code may not
 * do: no token read outside whm.ts, no assistant code reaching any of it.
 * Then the console's own services, as staff with and without the
 * permission, against the stand-in and the database: on a client made for
 * the check and removed after it, and skipped, saying so, when there is no
 * database. Then the portal's: two clients, so every refusal is proved with
 * an id that is real but someone else's, as the main contact, a colleague
 * with and without the switch, and another client's people; the password
 * asked again; the limits; both answers to whether clients may remove a
 * mailbox; and every email sent, captured and searched. What they write to Activity and to the log is searched for every
 * password and session address they handed out.
 *
 * Nothing here touches a real server.
 *
 * Run with: npm run check:services
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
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
const { classifyReason, createWhm, whmFromEnv, whmSettings } = await import('../src/lib/console/integrations/whm');
const { createFakeWhm, readFaults } = await import('../src/lib/console/integrations/fake-whm');
const { hostingConnection, hostingProvider, problemSentence } = await import('../src/lib/console/integrations');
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
expect('storefront: a row with an account behind it is not one', [rules.isStorefront({ provider: 'storefront' }), rules.isStorefront({ provider: 'storefront', hostingAccount: {} }), rules.isStorefront({ provider: 'Some registrar' })], [true, false, false]);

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

const domains = ['mwangabakery.example', 'mwangacakes.example'];
const ours = ['ubunifutech.com'];
const address = (input: string, on = domains) => rules.parseMailboxAddress(input, on, ours);
expect('address: a plain one', address('info@mwangabakery.example'), {
  ok: true,
  address: 'info@mwangabakery.example',
  local: 'info',
  domain: 'mwangabakery.example',
});
expect('address: capitals and spaces are tidied', address('  Info@MwangaBakery.example ').ok && (address('  Info@MwangaBakery.example ') as { address: string }).address, 'info@mwangabakery.example');
expect('address: the second domain', address('hello@mwangacakes.example').ok, true);
expect('address: dots, dashes and underscores', address('j.doe-sales_2@mwangabakery.example').ok, true);
expect('address: no @', address('info').ok, false);
expect('address: nothing after the @', address('info@').ok, false);
expect('address: a domain the account does not have', address('info@elsewhere.example').ok, false);
expect('address: our own domain, even if listed', rules.parseMailboxAddress('ceo@ubunifutech.com', ['ubunifutech.com'], ours), {
  ok: false,
  reason: rules.PROTECTED_DOMAIN,
});
expect('address: cpanel is kept by the server', address('cpanel@mwangabakery.example').ok, false);
expect('address: starts with a dot', address('.info@mwangabakery.example').ok, false);
expect('address: a plus sign', address('a+b@mwangabakery.example').ok, false);
expect('address: a quote', address(`o'neil@mwangabakery.example`).ok, false);
expect('address: 63 characters before the @', address(`${'a'.repeat(63)}@mwangabakery.example`).ok, true);
expect('address: 64 characters before the @', address(`${'a'.repeat(64)}@mwangabakery.example`).ok, false);
expect('address: two @', address('a@b@mwangabakery.example').ok, false);

// ── Usernames ────────────────────────────────────────────────────────────────
expect('username: a good one', rules.usernameProblem('mwangaba'), null);
expect('username: sixteen is the most', rules.usernameProblem('a'.repeat(16)), null);
expect('username: seventeen is too long', rules.usernameProblem('a'.repeat(17)) !== null, true);
expect('username: starts with a digit', rules.usernameProblem('1bakery') !== null, true);
expect('username: starts with test', rules.usernameProblem('testshop') !== null, true);
expect('username: capitals', rules.usernameProblem('Bakery') !== null, true);
expect('username: a dash', rules.usernameProblem('mwanga-b') !== null, true);
expect('username: kept by the server', rules.usernameProblem('root') !== null, true);
expect('username: first eight clash', rules.usernameProblem('mwangabakery', ['mwangaba']) !== null, true);
expect('username: first eight differ', rules.usernameProblem('mwangab2', ['mwangaba']), null);
expect('suggest: from a domain', rules.suggestUsername('mwangabakery.example'), 'mwangaba');
expect('suggest: when taken', rules.suggestUsername('mwangabakery.example', ['mwangaba']), 'mwangab1');
expect('suggest: a domain starting with a digit', rules.suggestUsername('123print.co.tz'), 'c123prin');
expect('suggest: a domain starting with test', rules.suggestUsername('testlab.com'), 'sitelab');
expect('suggest: dashes dropped', rules.suggestUsername('pwani-lodge.co.tz'), 'pwanilod');
expect('suggest: always valid', ['a.com', '9.tz', 'test.com', 'x-y.org', 'root.com'].every((domain) => rules.usernameProblem(rules.suggestUsername(domain)) === null), true);

// ── Passwords ────────────────────────────────────────────────────────────────
{
  const made = Array.from({ length: 300 }, () => rules.generatePassword(randomInt));
  expect('password: twenty characters', made.every((password) => password.length === 20), true);
  expect('password: only from the alphabet', made.every((password) => [...password].every((char) => rules.PASSWORD_ALPHABET.includes(char))), true);
  expect('password: no lookalikes in the alphabet', /[0O1lIo]/.test(rules.PASSWORD_ALPHABET), false);
  expect('password: capital, small letter and digit in each', made.every((p) => /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p)), true);
  expect('password: never the same twice', new Set(made).size, made.length);
  const asked: number[] = [];
  let turn = 0;
  rules.generatePassword((max) => {
    asked.push(max);
    return turn++ % max;
  });
  expect('password: draws across the whole alphabet', asked.every((max) => max === rules.PASSWORD_ALPHABET.length), true);
}

// ── The server's numbers ─────────────────────────────────────────────────────
expect('megabytes: 14M', rules.parseMegabytes('14M'), 14);
expect('megabytes: 1000M', rules.parseMegabytes('1000M'), 1000);
expect('megabytes: unlimited', rules.parseMegabytes('unlimited'), null);
expect('megabytes: 1.75', rules.parseMegabytes('1.75'), 1.75);
expect('megabytes: a number', rules.parseMegabytes(14), 14);
expect('megabytes: 2G', rules.parseMegabytes('2G'), 2048);
expect('megabytes: 512K', rules.parseMegabytes('512K'), 0.5);
expect('megabytes: nothing', rules.parseMegabytes(''), null);
expect('megabytes: words', rules.parseMegabytes('lots'), null);
expect('megabytes: negative', rules.parseMegabytes(-1), null);
expect('count: 20', rules.parseCount('20'), 20);
expect('count: unlimited', rules.parseCount('unlimited'), null);
expect('count: a fraction is not a count', rules.parseCount('2.5'), null);
expect('limit: 0 is none', rules.parseLimit(0), null);
expect('bytes: text', rules.parseBytes('483'), 483);
expect('flag: 1 and "1"', [rules.serverFlag(1), rules.serverFlag('1'), rules.serverFlag(0), rules.serverFlag('0')], [true, true, false, false]);
expect('format: GB', rules.formatMegabytes(1258), '1.2 GB');
expect('format: MB', rules.formatMegabytes(310), '310 MB');
expect('format: unlimited', rules.formatMegabytes(null), 'Unlimited');

// ── States ───────────────────────────────────────────────────────────────────
{
  const now = new Date('2026-12-14T09:00:00Z');
  const inDays = (days: number) => new Date(now.getTime() + days * 86_400_000);
  const state = (over: Partial<Parameters<typeof rules.serviceState>[0]>) =>
    rules.serviceState({ status: 'active', renewsAt: inDays(200), now, ...over }).word;
  expect('state: active', state({}), 'Active');
  expect('state: being set up', state({ status: 'provisioning' }), 'Being set up');
  expect('state: could not be set up', state({ status: 'failed' }), 'Could not be set up');
  expect('state: suspended', state({ status: 'suspended' }), 'Suspended');
  expect('state: renewal overdue', state({ renewsAt: inDays(-2) }), 'Renewal overdue');
  expect('state: renews in N days', state({ renewsAt: inDays(21) }), 'Renews in 21 days');
  expect('state: renews in one day', state({ renewsAt: inDays(1) }), 'Renews in 1 day');
  expect('state: 31 days out is just active', state({ renewsAt: inDays(31) }), 'Active');
  expect('state: storage full', state({ storage: [{ usedMb: 1024, limitMb: 1024 }] }), 'Storage full');
  expect('state: nearly full at 85%', state({ storage: [{ usedMb: 871, limitMb: 1024 }] }), 'Nearly full');
  expect('state: 80% is fine', state({ storage: [{ usedMb: 820, limitMb: 1024 }] }), 'Active');
  expect('state: no limit is never full', state({ storage: [{ usedMb: 99_999, limitMb: null }] }), 'Active');
  expect('state: not answering', state({ unansweredSince: new Date('2026-12-10T09:00:00Z') }), 'Not checked since 10 Dec 2026');
  expect('state: suspended beats overdue', state({ status: 'suspended', renewsAt: inDays(-5) }), 'Suspended');
  expect('state: overdue beats storage', state({ renewsAt: inDays(-1), storage: [{ usedMb: 2, limitMb: 1 }] }), 'Renewal overdue');
  expect('state: storage beats renewing soon', state({ renewsAt: inDays(3), storage: [{ usedMb: 2, limitMb: 1 }] }), 'Storage full');
  expect('state: tones', [
    rules.serviceState({ status: 'provisioning', renewsAt: null, now }).tone,
    rules.serviceState({ status: 'active', renewsAt: null, now }).tone,
    rules.serviceState({ status: 'failed', renewsAt: null, now }).tone,
    rules.serviceState({ status: 'active', renewsAt: inDays(5), now }).tone,
    rules.serviceState({ status: 'active', renewsAt: null, now, unansweredSince: null }).tone,
  ], ['live', 'good', 'bad', 'warn', 'neutral']);
}

// ── Suspending for non-payment ───────────────────────────────────────────────
// The pause cases in check-hosting.mts, repeated for a cPanel account. The
// rule is the one pauseStanding reads (hosting-rules.ts); only its words and
// its wait are the account's own, so these prove the account gets the same
// answers and says them as an account.
{
  const hostingRules = await import('../src/lib/console/hosting-rules');
  const { SUSPEND_DEFAULTS, SUSPEND_BOUNDS, NOTICE_DAYS, suspendStanding, suspendNotice, suspendNoticeWords, standingNotices, pauseAllowedFrom, isOverdue, reminderOffsets, reminderStanding } = hostingRules;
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
  const standing = (invoices: ReturnType<typeof invoice>[], over: Record<string, unknown> = {}) =>
    suspendStanding({ hasAccount: true, suspendedAt: null, invoices, now, ...over });
  const given = (value: string) => ({ notices: [{ givenAt: day(value) }] });

  expect('suspend: until the owner sets it, the pause wait and one notice', SUSPEND_DEFAULTS, { days: NOTICE_DAYS, notices: 1 });
  expect('suspend: overdue is read the same way', isOverdue(invoice({ status: 'part_paid', paidMinor: 50_000 }), now), true);
  const none = standing([invoice(given('2026-11-15'))], { hasAccount: false });
  expect('suspend: no account', [none.allowed, !none.allowed && none.reason], [false, 'This service has no hosting account.']);
  const already = standing([invoice(given('2026-11-15'))], { suspendedAt: day('2026-11-20') });
  expect('suspend: already suspended, and since when', [already.allowed, !already.allowed && already.reason], [false, 'The account has been suspended since 20 Nov 2026.']);
  const nothing = standing([invoice({ dueAt: day('2026-12-01') })]);
  expect('suspend: nothing overdue', [nothing.allowed, !nothing.allowed && nothing.reason], [false, 'No invoice for this service is overdue, so there is nothing to suspend it for.']);
  expect('suspend: no invoices at all', standing([]).allowed, false);
  const noNotice = standing([invoice()]);
  expect('suspend: overdue with no notice', noNotice.allowed, false);
  expect(
    'suspend: the refusal names the invoice, where to record the notice, and says account',
    !noNotice.allowed && noNotice.reason.includes('INV-2026-007') && noNotice.reason.includes("invoice's page") && noNotice.reason.includes('The account can be suspended 7 days after that'),
    true,
  );
  expect('suspend: overdue with a notice', standing([invoice(given('2026-11-15'))]).allowed, true);
  expect('suspend: a notice from before the due date does not count', standing([invoice(given('2026-11-05'))]).allowed, false);
  expect('suspend: a notice on the due date itself does not count', standing([invoice(given('2026-11-10'))]).allowed, false);
  expect('suspend: the due date moved later after a notice', standing([invoice({ dueAt: day('2026-11-18'), ...given('2026-11-15') })]).allowed, false);
  expect('suspend: a paid invoice with a notice', standing([invoice({ status: 'paid', paidMinor: 150_000, ...given('2026-11-15') })]).allowed, false);
  expect('suspend: a void invoice with a notice', standing([invoice({ status: 'void', ...given('2026-11-15') })]).allowed, false);
  expect('suspend: a notice seven days ago allows it', standing([invoice(given('2026-11-16'))]).allowed, true);
  const sixDays = standing([invoice(given('2026-11-17'))]);
  expect('suspend: a notice six days ago does not', sixDays.allowed, false);
  expect(
    'suspend: the refusal says which day the wait ends, as an account',
    !sixDays.allowed && sixDays.reason.includes('17 Nov 2026') && sixDays.reason.includes('The account can be suspended from 24 Nov 2026'),
    true,
  );
  expect('suspend: a notice given today does not', standing([invoice({ notices: [{ givenAt: now }] })]).allowed, false);
  expect('suspend: the first day allowed', pauseAllowedFrom(day('2026-11-17'), SUSPEND_DEFAULTS.days).toISOString(), day('2026-11-24').toISOString());
  const reminded = standing([invoice({ notices: [{ givenAt: day('2026-11-12') }, { givenAt: day('2026-11-22') }] })]);
  expect('suspend: a later reminder does not restart the wait', [reminded.allowed, reminded.allowed && reminded.notice.givenAt.toISOString()], [true, day('2026-11-12').toISOString()]);
  expect('suspend: counted from the first notice after the due date', standing([invoice({ notices: [{ givenAt: day('2026-11-01') }, { givenAt: day('2026-11-20') }] })]).allowed, false);
  const two = standing([
    invoice({ number: 'INV-2026-003', dueAt: day('2026-10-01'), ...given('2026-11-21') }),
    invoice({ number: 'INV-2026-007', ...given('2026-11-15') }),
  ]);
  expect('suspend: names the invoice whose wait is over', two.allowed && two.invoice.number, 'INV-2026-007');
  const neither = standing([
    invoice({ number: 'INV-2026-003', dueAt: day('2026-10-01'), ...given('2026-11-21') }),
    invoice({ number: 'INV-2026-007', ...given('2026-11-19') }),
  ]);
  expect('suspend: with two waits running, names the one that ends first', !neither.allowed && neither.reason.includes('INV-2026-007') && neither.reason.includes('26 Nov 2026'), true);
  // What the owner set: a longer wait, and more than one notice.
  const longer = { notice: { days: 14, notices: 1 } };
  expect('settings: a longer wait refuses what seven days allowed', [standing([invoice(given('2026-11-15'))]).allowed, standing([invoice(given('2026-11-15'))], longer).allowed], [true, false]);
  const waiting14 = standing([invoice(given('2026-11-15'))], longer);
  expect('settings: and says the day that wait ends', !waiting14.allowed && waiting14.reason.includes('The account can be suspended from 29 Nov 2026, 14 days after the notice'), true);
  expect('settings: allowed once that wait is over', standing([invoice({ dueAt: day('2026-11-01'), ...given('2026-11-09') })], longer).allowed, true);
  expect('settings: a shorter wait allows it sooner', standing([invoice(given('2026-11-20'))], { notice: { days: 3, notices: 1 } }).allowed, true);
  const twice = { notice: { days: 7, notices: 2 } };
  const once = standing([invoice(given('2026-11-12'))], twice);
  expect('settings: two notices needed, one given, refused though the wait is over', once.allowed, false);
  expect('settings: the refusal says how many were given and what to do', !once.allowed && once.reason.includes('1 of 2 notices about INV-2026-007') && once.reason.includes('Give one more, on a different day') && once.reason.includes('The account can be suspended after that'), true);
  const sameDay = standing([invoice({ notices: [{ givenAt: day('2026-11-12') }, { givenAt: new Date('2026-11-12T15:00:00Z') }] })], twice);
  expect('settings: two notices on the same day count once', sameDay.allowed, false);
  expect('settings: a notice before the due date is not one of them', standing([invoice({ notices: [{ givenAt: day('2026-11-05') }, { givenAt: day('2026-11-12') }] })], twice).allowed, false);
  const both = standing([invoice({ notices: [{ givenAt: day('2026-11-12') }, { givenAt: day('2026-11-20') }] })], twice);
  expect('settings: two notices on different days, the first old enough, allowed', [both.allowed, both.allowed && both.notice.givenAt.toISOString()], [true, day('2026-11-12').toISOString()]);
  const early = standing([invoice({ notices: [{ givenAt: day('2026-11-19') }, { givenAt: day('2026-11-20') }] })], twice);
  expect('settings: both given but the wait not over, refused with the day', !early.allowed && early.reason.includes('The account can be suspended from 26 Nov 2026'), true);
  const oneEarly = standing([invoice(given('2026-11-19'))], twice);
  expect('settings: one of two given and the wait not over, both are said', !oneEarly.allowed && oneEarly.reason.includes('1 of 2 notices') && oneEarly.reason.includes('from 26 Nov 2026 once that is done'), true);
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

  // The same invoices give the same answer to a project's pause and to an account's suspension.
  const sets = [[invoice()], [invoice(given('2026-11-15'))], [invoice(given('2026-11-17'))], [invoice({ status: 'paid', paidMinor: 150_000, ...given('2026-11-15') })]];
  expect(
    'suspend: allowed exactly when a pause would be',
    sets.map((set) => standing(set).allowed),
    sets.map((set) => hostingRules.pauseStanding({ linked: true, pausedAt: null, invoices: set, now }).allowed),
  );
}

// ── What a token may do ──────────────────────────────────────────────────────
{
  const every = rules.NEEDED_PRIVILEGES.map((privilege) => privilege.key);
  const full = rules.describePrivileges(every);
  expect('privileges: all granted', [full.cannot.length, full.sessions, full.mailboxes, full.tooBroad.length], [0, true, true, 0]);
  expect('privileges: all granted, said', full.summary, 'It can do everything the console uses.');
  const noSessions = rules.describePrivileges(every.filter((key) => key !== 'create-user-session'));
  expect('privileges: no sessions', [noSessions.sessions, noSessions.cannot], [false, ['Open cPanel for staff and clients without a second sign-in']]);
  expect('privileges: no sessions, said', noSessions.summary.includes('Without create-user-session'), true);
  const mailOnly = rules.describePrivileges(['cpanel-api']);
  expect('privileges: cpanel-api alone does not manage mailboxes', mailOnly.mailboxes, false);
  const all = rules.describePrivileges(['all']);
  expect('privileges: "all" grants everything', all.cannot.length, 0);
  expect('privileges: "all" is too broad', all.tooBroad.length, 1);
  expect('privileges: passwd is too broad', rules.describePrivileges([...every, 'passwd']).tooBroad.length, 1);
  expect('privileges: manage-api-tokens is too broad', rules.describePrivileges([...every, 'manage-api-tokens']).tooBroad.length, 1);
}

// ── Redaction ────────────────────────────────────────────────────────────────
{
  const token = 'TOKEN4Z7Q9W2E8R6T1Y3U5I0O';
  const cases = [
    `Authorization: whm ubunifu:${token}`,
    `{"authorization":"whm ubunifu:${token}"}`,
    `fetch to https://srv.example:2087/json-api/x failed with token ${token}`,
    'https://example.com:2083/cpsess1234567890/login/?session=user:RFw6abcdef',
    'email=info&password=Secret123Secret&domain=x.example',
    '{"password":"Secret123Secret","user":"x"}',
    'api_token=abc123def456',
  ];
  const cleaned = cases.map((text) => rules.redact(text, [token]));
  expect('redact: the token, wherever it is', cleaned.some((text) => text.includes(token)), false);
  expect('redact: a session address', cleaned[3]!.includes('cpsess1234567890') || cleaned[3]!.includes('RFw6abcdef'), false);
  expect('redact: a password parameter', cleaned[4], 'email=info&password=[redacted]&domain=x.example');
  expect('redact: a password in JSON', cleaned[5]!.includes('Secret123Secret'), false);
  expect('redact: an api_token parameter', cleaned[6]!.includes('abc123def456'), false);
  expect('redact: an ordinary sentence is left alone', rules.redact('The account x@y.example already exists!'), 'The account x@y.example already exists!');
}

// ── Reading the server's refusals ────────────────────────────────────────────
expect('reason: missing privilege', classifyReason('Permission denied: You do not have the required privileges to run “myprivs”.'), 'not_allowed');
expect('reason: no such account', classifyReason('The “user1” account does not exist.'), 'not_found');
expect('reason: a session for an account not ours', classifyReason('You do not have permission to create sessions for the user “x”.'), 'not_found');
expect('reason: no such mailbox', classifyReason('You do not have an email account named “a@b.example”.'), 'not_found');
expect('reason: already exists', classifyReason('The account a@b.example already exists!'), 'conflict');
expect('reason: a username clash', classifyReason('The username “mwangab” conflicts with the existing account “mwangaba”.'), 'conflict');
expect('reason: the wrong port', classifyReason('Unknown app (“listaccts”) requested for this version (1) of the API.'), 'refused');
expect('reason: anything else', classifyReason('Sorry, the password you selected cannot be used because it is too weak.'), 'invalid');

// ── What is said to the server ───────────────────────────────────────────────
type Call = { method: string; url: string; auth: string | null; type: string | null; body: URLSearchParams; redirect?: string };
const config = { host: 'srv.example.net', port: 2087, username: 'ubunifu', token: 'TOKENCHECK1234567890ABCDEF' };

/** Replaces fetch for one case. Each answer is used once, in order. */
function server(answers: (Response | Error)[]) {
  const calls: Call[] = [];
  const fetchImpl = async (input: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    calls.push({
      method: init.method ?? 'GET',
      url: input,
      auth: headers.get('authorization'),
      type: headers.get('content-type'),
      body: new URLSearchParams(String(init.body ?? '')),
      redirect: init.redirect,
    });
    const answer = answers.shift() ?? new Error('unexpected call');
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { calls, provider: createWhm(config, fetchImpl) };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (command: string, data?: unknown, raw?: string) =>
  json({ ...(data === undefined ? {} : { data }), metadata: { command, reason: 'OK', result: 1, version: 1, ...(raw ? { output: { raw } } : {}) } });
const no = (command: string, reason: string) => json({ metadata: { command, reason, result: 0, version: 1 } });
const cpanelOk = (data: unknown) => ok('uapi_cpanel', { uapi: { data, errors: null, messages: null, warnings: null, status: 1 } });
const cpanelNo = (errors: string[], whmResult = 1) =>
  json({ data: { uapi: { data: null, errors, status: 0 } }, metadata: { command: 'uapi_cpanel', reason: 'OK', result: whmResult, version: 1 } });

{
  let { calls, provider } = server([ok('myprivs', { privileges: [{ 'list-accts': 1, 'kill-acct': 0, 'basic-whm-functions': '1' }] })]);
  expect('privs: read as names', await provider.capabilities(), { ok: true, value: { privileges: ['basic-whm-functions', 'list-accts'] } });
  const first = calls[0]!;
  expect('call: the address', first.url, 'https://srv.example.net:2087/json-api/myprivs');
  expect('call: POST', first.method, 'POST');
  expect('call: the header', first.auth, `whm ubunifu:${config.token}`);
  expect('call: a form body', first.type, 'application/x-www-form-urlencoded');
  expect('call: api.version=1 in the body', first.body.get('api.version'), '1');
  expect('call: no redirects followed', first.redirect, 'error');
  expect('call: nothing in the address', new URL(first.url).search, '');

  ({ calls, provider } = server([ok('myprivs', { privileges: { 'list-accts': 1 } })]));
  expect('privs: a map in place of the list', await provider.capabilities(), { ok: true, value: { privileges: ['list-accts'] } });

  // Failures, each read one way.
  ({ provider } = server([new TypeError('fetch failed')]));
  expect('fail: network down', await provider.capabilities(), { ok: false, problem: 'unreachable' });
  ({ provider } = server([new DOMException('The operation timed out.', 'TimeoutError')]));
  expect('fail: no answer in time', await provider.listPlans(), { ok: false, problem: 'unreachable', detail: 'The server did not answer within 15 seconds.' });
  ({ provider } = server([json({ cpanelresult: { error: 'Access denied' } }, 403)]));
  expect('fail: a refused token, 403 with no WHM answer', await provider.capabilities(), { ok: false, problem: 'refused' });
  ({ provider } = server([new Response('Unauthorized', { status: 401 })]));
  expect('fail: 401 with text', await provider.capabilities(), { ok: false, problem: 'refused' });
  ({ provider } = server([new Response('<html>Bad gateway</html>', { status: 502 })]));
  expect('fail: the server erroring', await provider.capabilities(), { ok: false, problem: 'unreachable', detail: 'The server answered with HTTP 502.' });
  ({ provider } = server([new Response('<html>welcome</html>', { status: 200 })]));
  expect('fail: 200 that is not WHM', (await provider.capabilities() as { problem?: string }).problem, 'unreachable');
  ({ provider } = server([no('myprivs', 'Permission denied: You do not have the required privileges to run “myprivs”.')]));
  expect('fail: a missing privilege', (await provider.capabilities() as { problem?: string }).problem, 'not_allowed');
  ({ provider } = server([json({ metadata: { command: 'x', reason: 'Permission denied', result: 0 } }, 403)]));
  expect('fail: 403 that is a WHM answer is read as one', (await provider.capabilities() as { problem?: string }).problem, 'not_allowed');
  ({ provider } = server([no('accountsummary', 'The “ghost” account does not exist.')]));
  expect('fail: no such account', await provider.getAccount('ghost'), { ok: false, problem: 'not_found', detail: 'The “ghost” account does not exist.' });
  ({ provider } = server([ok('accountsummary', { acct: [] })]));
  expect('fail: an empty summary is not found', (await provider.getAccount('ghost') as { problem?: string }).problem, 'not_found');
  ({ provider } = server([json({ metadata: { command: 'myprivs', reason: 'OK', result: '1' }, data: { privileges: [{}] } })]));
  expect('read: a result of "1" as text', (await provider.capabilities()).ok, true);

  // Plans, accounts, numbers as the server writes them.
  ({ calls, provider } = server([ok('listpkgs', { pkg: [{ name: 'gold', QUOTA: 'unlimited', BWLIMIT: '10000', MAXPOP: '25', MAX_EMAILACCT_QUOTA: 5120 }, { nothing: 1 }] })]));
  expect('plans: read, upper-case keys', await provider.listPlans(), { ok: true, value: [{ name: 'gold', diskMb: null, bandwidthMb: 10000, mailboxLimit: 25, mailboxQuotaMb: 5120 }] });
  expect('plans: asks for creatable ones', calls[0]!.body.get('want'), 'creatable');

  const row = { user: 'mwangaba', domain: 'mwangabakery.example', plan: 'gold', owner: 'ubunifu', email: 'o@mwangabakery.example', suspended: 0, suspendreason: 'not suspended', suspendtime: null, diskused: '14M', disklimit: '1000M', startdate: '13 May 22 16:03', unix_startdate: 1_652_457_780, maxpop: 'unlimited', max_emailacct_quota: 'unlimited' };
  ({ calls, provider } = server([ok('listaccts', { acct: [row, { ...row, user: 'x2', domain: 'x2.example', suspended: 1, suspendreason: 'Unpaid', disklimit: 'unlimited', maxpop: '10' }] })]));
  const listed = await provider.listAccounts();
  expect('accounts: two read', listed.ok && listed.value.map((account) => [account.username, account.diskUsedMb, account.diskLimitMb, account.mailboxLimit, account.suspended, account.suspendedReason]), [
    ['mwangaba', 14, 1000, null, false, null],
    ['x2', 14, null, 10, true, 'Unpaid'],
  ]);
  expect('accounts: asks for named fields', calls[0]!.body.get('want')?.split(',').includes('diskused'), true);
  ({ provider } = server([ok('listaccts', {})]));
  expect('accounts: none at all', await provider.listAccounts(), { ok: true, value: [] });

  // Creating an account: the name checked first, a password made and dropped.
  const raw = 'New Account Info | UserName: newone | PassWord: SECRETFROMSERVER99';
  ({ calls, provider } = server([ok('verify_new_username'), ok('createacct', { ip: '192.0.2.1', package: 'gold' }, raw)]));
  const created = await provider.createAccount({ username: 'NewOne', domain: 'NewOne.example', plan: 'gold', contactEmail: 'o@newone.example' });
  expect('create: the name is checked first', calls.map((call) => call.url.split('/').pop()), ['verify_new_username', 'createacct']);
  expect('create: lower case sent', [calls[1]!.body.get('username'), calls[1]!.body.get('domain')], ['newone', 'newone.example']);
  const sentPassword = calls[1]!.body.get('password') ?? '';
  expect('create: a generated password, in the body', sentPassword.length === 20 && [...sentPassword].every((char) => rules.PASSWORD_ALPHABET.includes(char)), true);
  expect('create: the result holds no password', JSON.stringify(created).includes(sentPassword) || JSON.stringify(created).includes('SECRETFROMSERVER99'), false);
  expect('create: read back', created.ok && [created.value.username, created.value.plan], ['newone', 'gold']);
  ({ calls, provider } = server([no('verify_new_username', 'The username “mwangab” conflicts with the existing account “mwangaba”.')]));
  const clash = await provider.createAccount({ username: 'mwangab', domain: 'x.example', plan: 'gold', contactEmail: 'o@x.example' });
  expect('create: a clash is refused before creating', [(clash as { problem?: string }).problem, calls.length], ['conflict', 1]);

  ({ calls, provider } = server([ok('suspendacct', undefined, 'Suspending… done')]));
  expect('suspend: done', await provider.setSuspended('X2', true, 'Unpaid INV-2026-007'), { ok: true, value: { suspended: true } });
  expect('suspend: user and reason', [calls[0]!.url.endsWith('/suspendacct'), calls[0]!.body.get('user'), calls[0]!.body.get('reason')], [true, 'x2', 'Unpaid INV-2026-007']);
  ({ calls, provider } = server([ok('unsuspendacct')]));
  await provider.setSuspended('x2', false);
  expect('resume: unsuspendacct', calls[0]!.url.endsWith('/unsuspendacct'), true);
  ({ calls, provider } = server([ok('changepackage'), ok('accountsummary', { acct: [{ ...row, plan: 'silver' }] })]));
  const changed = await provider.changePlan('mwangaba', 'silver');
  expect('plan: changed and read back', [changed.ok && changed.value.plan, calls[0]!.body.get('pkg')], ['silver', 'silver']);
  ({ calls, provider } = server([ok('removeacct')]));
  expect('remove: done', await provider.removeAccount('X2'), { ok: true, value: null });
  expect('remove: the username parameter', calls[0]!.body.get('username'), 'x2');

  // Mailboxes, through uapi_cpanel.
  ({ calls, provider } = server([cpanelOk([
    { email: 'Main Account', login: 'mwangaba', _diskused: 18432, _diskquota: 0, suspended_login: 0 },
    { email: 'info@mwangabakery.example', login: 'info@mwangabakery.example', _diskused: 483, _diskquota: 0, suspended_login: 0, suspended_incoming: 0 },
    { email: 'orders@mwangabakery.example', login: 'orders@mwangabakery.example', _diskused: '1048576', _diskquota: '5368709120', suspended_login: '1', suspended_incoming: 0 },
  ])]));
  expect('mailboxes: the main account left out, bytes read', await provider.listMailboxes('MWANGABA'), {
    ok: true,
    value: [
      { address: 'info@mwangabakery.example', usedBytes: 483, quotaBytes: null, signInStopped: false, incomingStopped: false },
      { address: 'orders@mwangabakery.example', usedBytes: 1_048_576, quotaBytes: 5_368_709_120, signInStopped: true, incomingStopped: false },
    ],
  });
  expect('mailboxes: the cPanel call named', [calls[0]!.url.endsWith('/uapi_cpanel'), calls[0]!.body.get('cpanel.user'), calls[0]!.body.get('cpanel.module'), calls[0]!.body.get('cpanel.function')], [true, 'mwangaba', 'Email', 'list_pops_with_disk']);

  ({ calls, provider } = server([cpanelOk('new+mwangabakery.example')]));
  expect('add: done', await provider.createMailbox('mwangaba', { address: 'New@MwangaBakery.example', password: 'Pw3456789012345678ab', quotaMb: 2048 }), { ok: true, value: null });
  expect('add: the parts sent', ['email', 'domain', 'quota', 'send_welcome_email'].map((name) => calls[0]!.body.get(name)), ['new', 'mwangabakery.example', '2048', '0']);
  expect('add: the password in the body, not the address', [calls[0]!.body.get('password'), calls[0]!.url.includes('Pw34')], ['Pw3456789012345678ab', false]);
  ({ provider } = server([cpanelNo(['The account new@mwangabakery.example already exists!'])]));
  expect('add: cPanel says no while WHM says yes', await provider.createMailbox('mwangaba', { address: 'new@mwangabakery.example', password: 'x', quotaMb: 1 }), { ok: false, problem: 'conflict', detail: 'The account new@mwangabakery.example already exists!' });
  ({ provider } = server([cpanelNo(['Sorry, the password you selected cannot be used because it is too weak.'], 0)]));
  expect('add: cPanel and WHM both say no', (await provider.createMailbox('mwangaba', { address: 'n@mwangabakery.example', password: 'x', quotaMb: 1 }) as { problem?: string }).problem, 'invalid');
  ({ provider } = server([cpanelNo(['The password “Echo5678901234567890” is in a dictionary.'])]));
  const echoed = await provider.createMailbox('mwangaba', { address: 'e@mwangabakery.example', password: 'Echo5678901234567890', quotaMb: 1 });
  expect('add: a password the server repeats is not passed on', JSON.stringify(echoed).includes('Echo5678901234567890'), false);
  ({ provider } = server([no('create_user_session', 'Bad password Echo5678901234567890 given.')]));
  const echoedReset = await provider.setMailboxPassword('mwangaba', 'info@mwangabakery.example', 'Echo5678901234567890');
  expect('password: a password the server repeats is not passed on', JSON.stringify(echoedReset).includes('Echo5678901234567890'), false);
  ({ calls, provider } = server([]));
  expect('add: not an address, nothing sent', [(await provider.createMailbox('mwangaba', { address: 'nobody', password: 'x', quotaMb: 1 }) as { problem?: string }).problem, calls.length], ['invalid', 0]);

  ({ calls, provider } = server([cpanelOk(null)]));
  await provider.setMailboxPassword('mwangaba', 'info@mwangabakery.example', 'Pw3456789012345678ab');
  expect('password: passwd_pop with its parts', ['cpanel.function', 'email', 'domain'].map((name) => calls[0]!.body.get(name)), ['passwd_pop', 'info', 'mwangabakery.example']);
  ({ calls, provider } = server([cpanelOk(null)]));
  await provider.setMailboxQuota('mwangaba', 'info@mwangabakery.example', 1024);
  expect('quota: edit_pop_quota', ['cpanel.function', 'quota'].map((name) => calls[0]!.body.get(name)), ['edit_pop_quota', '1024']);
  ({ calls, provider } = server([cpanelOk(null), cpanelOk(null)]));
  await provider.setMailboxSignIn('mwangaba', 'info@mwangabakery.example', false);
  await provider.setMailboxSignIn('mwangaba', 'info@mwangabakery.example', true);
  expect('sign-in: stop and allow, with the whole address', calls.map((call) => `${call.body.get('cpanel.function')} ${call.body.get('email')}`), ['suspend_login info@mwangabakery.example', 'unsuspend_login info@mwangabakery.example']);
  ({ calls, provider } = server([cpanelOk(null)]));
  await provider.removeMailbox('mwangaba', 'info@mwangabakery.example');
  expect('remove mailbox: delete_pop', ['cpanel.function', 'email', 'domain'].map((name) => calls[0]!.body.get(name)), ['delete_pop', 'info', 'mwangabakery.example']);
  ({ provider } = server([cpanelOk([{ domain: 'mwangabakery.example' }, 'mwangacakes.example'])]));
  expect('mail domains: either shape', await provider.listMailDomains('mwangaba'), { ok: true, value: ['mwangabakery.example', 'mwangacakes.example'] });

  ({ provider } = server([cpanelOk({ account: 'info@x.example', inbox_service: 'imap', inbox_host: 'mail.x.example', inbox_port: 993, inbox_insecure_port: '143', inbox_username: 'info@x.example', smtp_host: 'mail.x.example', smtp_port: 465, smtp_insecure_port: 25, smtp_username: 'info@x.example' })]));
  expect('mail settings: read', await provider.mailSettings('x', 'info@x.example'), {
    ok: true,
    value: { username: 'info@x.example', incoming: { protocol: 'IMAP', host: 'mail.x.example', port: 993, insecurePort: 143 }, outgoing: { host: 'mail.x.example', port: 465, insecurePort: 25 } },
  });
  ({ calls, provider } = server([cpanelOk([{ id: 'diskusage', _count: '1.75', _max: 'unlimited', units: 'MB' }, { id: 'emailaccounts', _count: '3', _max: '10' }])]));
  expect('usage: text numbers, unlimited', await provider.usage('x'), { ok: true, value: { diskUsedMb: 1.75, diskLimitMb: null, mailboxes: 3, mailboxLimit: 10 } });
  expect('usage: both asked for at once', calls[0]!.body.get('display'), 'diskusage|emailaccounts');
  ({ provider } = server([cpanelOk([{ id: 'diskusage', _count: '2', _max: '10', units: 'GB' }])]));
  expect('usage: GB read as MB', (await provider.usage('x') as { value?: { diskLimitMb: number } }).value?.diskLimitMb, 10240);

  const sessionUrl = 'https://srv.example.net:2083/cpsess1234567890/login/?session=mwangaba:RFw6secretkey';
  ({ calls, provider } = server([ok('create_user_session', { url: sessionUrl, session: 'mwangaba:RFw6secretkey', cp_security_token: '/cpsess1234567890' })]));
  expect('session: the address handed back', await provider.openControlPanel('mwangaba'), { ok: true, value: { url: sessionUrl } });
  expect('session: for cPanel', calls[0]!.body.get('service'), 'cpaneld');
  ({ provider } = server([ok('create_user_session', { url: 'http://insecure.example/' })]));
  expect('session: only an https address', (await provider.openControlPanel('mwangaba') as { problem?: string }).problem, 'unreachable');
  ({ provider } = server([no('create_user_session', 'You do not have permission to create sessions for the user “root”.')]));
  expect('session: someone else’s account is not found', (await provider.openControlPanel('root') as { problem?: string }).problem, 'not_found');
}

// ── The environment ──────────────────────────────────────────────────────────
const savedEnv = { ...process.env };
function env(values: Record<string, string | undefined>) {
  for (const name of ['WHM_HOST', 'WHM_PORT', 'WHM_USERNAME', 'WHM_API_TOKEN', 'FAKE_WHM_FAULT', 'FAKE_WHM_STATE', 'VERCEL_ENV']) delete process.env[name];
  for (const [name, value] of Object.entries(values)) if (value !== undefined) process.env[name] = value;
}
const scratch = mkdtempSync(join(tmpdir(), 'check-services-'));
try {
  env({});
  expect('env: nothing set', hostingConnection(), { kind: 'none' });
  expect('env: every call says not configured', await hostingProvider().listAccounts(), { ok: false, problem: 'not_configured' });
  expect('env: awaiting the provider itself settles', (await Promise.race([Promise.resolve(hostingProvider()).then(() => 'settled'), new Promise((resolve) => setTimeout(() => resolve('hung'), 500))])), 'settled');
  env({ WHM_HOST: 'srv.example.net', WHM_USERNAME: 'ubunifu' });
  expect('env: no token is incomplete', [hostingConnection().kind, whmSettings().problems], ['incomplete', ['WHM_API_TOKEN is not set.']]);
  expect('env: no provider without a token', whmFromEnv(), null);
  env({ WHM_HOST: 'https://srv.example.net', WHM_USERNAME: 'ubunifu', WHM_API_TOKEN: 'x' });
  expect('env: a host written as a link is refused', whmSettings().problems.length, 1);
  env({ WHM_HOST: 'srv.example.net', WHM_PORT: '2087', WHM_USERNAME: 'ubunifu', WHM_API_TOKEN: 'secret-token-value' });
  const set = hostingConnection();
  expect('env: set', set, { kind: 'whm', host: 'srv.example.net', port: 2087, username: 'ubunifu' });
  expect('env: what the page is told holds no token', JSON.stringify(set).includes('secret-token-value') || JSON.stringify(whmSettings()).includes('secret-token-value'), false);
  env({ WHM_HOST: 'fake', VERCEL_ENV: 'production' });
  expect('env: the stand-in is refused in production', hostingConnection().kind, 'fake_refused');
  expect('env: and every call says not configured', (await hostingProvider().capabilities() as { problem?: string }).problem, 'not_configured');
  let threw = false;
  try {
    createFakeWhm({ stateFile: join(scratch, 'never.json') });
  } catch {
    threw = true;
  }
  expect('env: the stand-in itself refuses production', threw, true);
  env({ WHM_HOST: 'fake', FAKE_WHM_STATE: join(scratch, 'env.json'), FAKE_WHM_FAULT: 'slow, bogus' });
  expect('env: the stand-in, with its faults', hostingConnection(), { kind: 'fake', faults: ['slow'], stateFile: join(scratch, 'env.json') });
  expect('faults: read', readFaults('refused,no_sessions,typo'), ['refused', 'no_sessions']);
  expect('sentence: with the server’s words', problemSentence({ problem: 'conflict', detail: 'It exists' }).endsWith('The server said: It exists.'), true);
} finally {
  process.env = savedEnv;
}

// ── Through the stand-in ─────────────────────────────────────────────────────
try {
  const stateFile = join(scratch, 'state.json');
  const through = (faults: ReturnType<typeof readFaults> = [], slowMs?: number) =>
    createWhm({ host: 'stand-in.whm.invalid', port: 2087, username: 'ubunifu', token: 'stand-in' }, createFakeWhm({ stateFile, faults, slowMs }));
  const whm = through();

  const privs = await whm.capabilities();
  expect('stand-in: every privilege', privs.ok && rules.describePrivileges(privs.value.privileges).cannot, []);
  const plans = await whm.listPlans();
  expect('stand-in: three plans', plans.ok && plans.value.map((plan) => plan.name), ['ubunifu_business', 'ubunifu_email', 'ubunifu_site']);
  const accounts = await whm.listAccounts();
  expect('stand-in: starts with two accounts', accounts.ok && accounts.value.map((account) => account.username), ['mwangaba', 'pwanilod']);
  expect('stand-in: disk read from "M" text', accounts.ok && accounts.value[0]!.diskLimitMb, 20480);
  expect('stand-in: its state is in the file', existsSync(stateFile), true);

  const boxes = await whm.listMailboxes('mwangaba');
  expect('stand-in: mailboxes without the main account', boxes.ok && boxes.value.length, 4);
  const domainsHere = await whm.listMailDomains('mwangaba');
  expect('stand-in: two mail domains', domainsHere.ok && domainsHere.value, ['mwangabakery.example', 'mwangacakes.example']);

  const password = rules.generatePassword(randomInt);
  expect('stand-in: add a mailbox', await whm.createMailbox('mwangaba', { address: 'sales@mwangabakery.example', password, quotaMb: 1024 }), { ok: true, value: null });
  expect('stand-in: the same again is a conflict', (await whm.createMailbox('mwangaba', { address: 'sales@mwangabakery.example', password, quotaMb: 1024 }) as { problem?: string }).problem, 'conflict');
  expect('stand-in: a weak password is invalid', (await whm.createMailbox('mwangaba', { address: 'weak@mwangabakery.example', password: 'short', quotaMb: 1024 }) as { problem?: string }).problem, 'invalid');
  expect('stand-in: reset its password', (await whm.setMailboxPassword('mwangaba', 'sales@mwangabakery.example', rules.generatePassword(randomInt))).ok, true);
  expect('stand-in: resize it', (await whm.setMailboxQuota('mwangaba', 'sales@mwangabakery.example', 2048)).ok, true);
  expect('stand-in: stop its sign-in', (await whm.setMailboxSignIn('mwangaba', 'sales@mwangabakery.example', false)).ok, true);
  const afterStop = await whm.listMailboxes('mwangaba');
  const sales = afterStop.ok ? afterStop.value.find((box) => box.address === 'sales@mwangabakery.example') : null;
  expect('stand-in: the change is read back', [sales?.quotaBytes, sales?.signInStopped], [2048 * 1024 * 1024, true]);
  const settings = await whm.mailSettings('mwangaba', 'sales@mwangabakery.example');
  expect('stand-in: mail settings', settings.ok && [settings.value.incoming.host, settings.value.incoming.port, settings.value.outgoing.port], ['mail.mwangabakery.example', 993, 465]);
  const usage = await whm.usage('mwangaba');
  expect('stand-in: usage', usage.ok && [usage.value.mailboxes, usage.value.mailboxLimit, usage.value.diskLimitMb], [5, 25, 20480]);
  expect('stand-in: remove the mailbox', (await whm.removeMailbox('mwangaba', 'sales@mwangabakery.example')).ok, true);
  expect('stand-in: a mailbox that is not there', (await whm.removeMailbox('mwangaba', 'sales@mwangabakery.example') as { problem?: string }).problem, 'not_found');

  expect('stand-in: a taken username', (await whm.createAccount({ username: 'mwangabakery', domain: 'other.example', plan: 'ubunifu_email', contactEmail: 'a@other.example' }) as { problem?: string }).problem, 'conflict');
  const made = await whm.createAccount({ username: 'kilitour', domain: 'kilitours.example', plan: 'ubunifu_email', contactEmail: 'a@kilitours.example' });
  expect('stand-in: create an account', made.ok && made.value.username, 'kilitour');
  expect('stand-in: it is in a fresh stand-in on the same file', (await through().getAccount('kilitour')).ok, true);
  expect('stand-in: change its plan', (await whm.changePlan('kilitour', 'ubunifu_business') as { value?: { plan: string } }).value?.plan, 'ubunifu_business');
  expect('stand-in: suspend', (await whm.setSuspended('kilitour', true, 'Check')).ok && (await whm.getAccount('kilitour') as { value?: { suspended: boolean } }).value?.suspended, true);
  expect('stand-in: resume', (await whm.setSuspended('kilitour', false)).ok && (await whm.getAccount('kilitour') as { value?: { suspended: boolean } }).value?.suspended, false);
  const session = await whm.openControlPanel('kilitour');
  expect('stand-in: a cPanel session', session.ok && session.value.url.startsWith('https://stand-in.whm.invalid:2083/cpsess'), true);
  expect('stand-in: remove the account', (await whm.removeAccount('kilitour')).ok, true);
  expect('stand-in: gone', (await whm.getAccount('kilitour') as { problem?: string }).problem, 'not_found');

  expect('fault: unreachable', (await through(['unreachable']).listAccounts() as { problem?: string }).problem, 'unreachable');
  expect('fault: refused', (await through(['refused']).capabilities() as { problem?: string }).problem, 'refused');
  const noSessions = through(['no_sessions']);
  const limited = await noSessions.capabilities();
  expect('fault: no sessions, said', limited.ok && rules.describePrivileges(limited.value.privileges).sessions, false);
  expect('fault: no sessions, refused', (await noSessions.openControlPanel('mwangaba') as { problem?: string }).problem, 'not_allowed');
  const started = Date.now();
  expect('fault: slow still answers', (await through(['slow'], 120).listPlans()).ok, true);
  expect('fault: slow is slow', Date.now() - started >= 100, true);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

// ── The console's services, against the stand-in and the database ────────────
// Every staff action, run as people with and without the permission, on a
// client made for the check and removed after it. What they write to
// Activity and to the log is searched afterwards for every password made and
// every session address handed out.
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
  // The rate limits key their rows with the session secret; a stand-in is
  // enough here, and is put back with the rest of the environment after.
  process.env.CONSOLE_SESSION_SECRET ||= `check-services-${randomInt(1e9)}-${Date.now()}`;
  const dbScratch = mkdtempSync(join(tmpdir(), 'check-services-db-'));
  env({ WHM_HOST: 'fake', FAKE_WHM_STATE: join(dbScratch, 'state.json') });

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
    rmSync(dbScratch, { recursive: true, force: true });
    return;
  }
  const managed = await import('../src/lib/console/services/managed-services');
  const accounts = await import('../src/lib/console/services/accounts');
  const domains = await import('../src/lib/console/services/domains');
  const mailboxes = await import('../src/lib/console/services/mailboxes');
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
  const waiting: Promise<void>[] = [];
  const later = (task: () => Promise<void>) => void waiting.push(task());
  const settle = async () => {
    while (waiting.length) await waiting.shift();
  };
  const passwords: string[] = [];
  const sessions: string[] = [];
  const server = createWhm({ host: 'stand-in.whm.invalid', port: 2087, username: 'ubunifu', token: 'stand-in' }, createFakeWhm({ stateFile: join(dbScratch, 'state.json') }));
  const serverBoxes = async (username: string) => {
    const read = await server.listMailboxes(username);
    return read.ok ? read.value.map((box) => box.address).sort() : read.problem;
  };

  const client = await db.client.create({ data: { name: `Check Services ${tag}`, slug: `check-services-${tag}` }, select: { id: true } });
  const serviceIds: string[] = [];
  const sessionIds: string[] = [];
  let otherClientId: string | null = null;
  const realFetch = globalThis.fetch;
  // A live read abandoned at its timeout still finishes; cleaning up waits for it.
  let abandonedReadEnds = 0;
  /** The owner's notice settings as this check found them, put back at the end. */
  let noticeFound: { suspendNoticeDays: number; suspendNoticesNeeded: number; overdueRemindersOn: boolean } | null = null;
  // The storefront's address as this database had it, put back at the end.
  let restoreShop: (() => Promise<void>) | null = null;
  let shopServiceId = '';
  let shopUrl = '';
  /** Set while a case needs the mail provider to refuse. */
  let mailFails = false;
  try {
    const domain = `${tag}.check.example`;
    const base = { clientId: client.id, selfService: false, lineItemId: '' };

    // Without the permission, nothing at all.
    expect('console: a member cannot list services', await managed.listServices(member, { view: 'all', query: '' }), null);
    expect('console: nor create one', (await accounts.createHostingService({ ...base, staff: member, kind: 'hosting', domain, plan: 'ubunifu_site', username: tag.slice(0, 8), contactEmail: 'a@check.example', later })).ok, false);
    expect('console: nor link one', (await accounts.linkHostingService({ ...base, staff: member, kind: 'hosting', username: 'pwanilod' })).ok, false);
    expect('console: nothing was written for them', await db.managedService.count({ where: { clientId: client.id } }), 0);

    // Nothing on a protected domain.
    const guardedTry = await accounts.createHostingService({ ...base, staff: admin, kind: 'hosting', domain: 'shop.ubunifutech.com', plan: 'ubunifu_site', username: 'shopubun', contactEmail: 'a@check.example', later });
    expect('console: no account on our own domain', [guardedTry.ok, guardedTry.ok ? '' : guardedTry.message], [false, rules.PROTECTED_DOMAIN]);
    await server.createAccount({ username: 'ourshop', domain: 'shop.ubunifutech.com', plan: 'ubunifu_site', contactEmail: 'a@check.example' });
    expect('console: an account on our domain cannot be linked', (await accounts.linkHostingService({ ...base, staff: admin, kind: 'hosting', username: 'ourshop' })).ok, false);
    expect('console: nor is it offered for linking', ((await accounts.unlinkedAccounts(admin)) as { accounts?: { username: string }[] }).accounts?.some((account) => account.username === 'ourshop'), false);
    expect('console: nothing was written for it', await db.managedService.count({ where: { clientId: client.id } }), 0);

    // Create, then the call to the server once the answer has gone back.
    const username = `c${tag}`.slice(0, 8);
    const made = await accounts.createHostingService({ ...base, staff: admin, kind: 'hosting', domain, plan: 'ubunifu_site', username, contactEmail: 'office@check.example', later });
    expect('console: an admin creates an account', made.ok, true);
    if (!made.ok) throw new Error(made.message);
    serviceIds.push(made.serviceId);
    expect('console: written as being set up first', (await db.hostingAccount.findUnique({ where: { managedServiceId: made.serviceId }, select: { status: true } }))?.status, 'provisioning');
    await settle();
    expect('console: and active once the server answered', (await db.hostingAccount.findUnique({ where: { managedServiceId: made.serviceId }, select: { status: true } }))?.status, 'active');
    expect('console: it is on the server', (await server.getAccount(username)).ok, true);
    expect('console: the same domain again is refused', (await accounts.createHostingService({ ...base, staff: admin, kind: 'email', domain, plan: 'ubunifu_site', username: 'other123', contactEmail: 'a@check.example', later })).ok, false);

    // Mailboxes, by someone without the permission.
    expect('mailbox: a member cannot add one', (await mailboxes.addMailbox({ staff: member, serviceId: made.serviceId, name: 'sneak', domain, sizeMb: 1024, forWhom: '' })).ok, false);
    expect('mailbox: nor see the choices', (await mailboxes.mailboxChoices(member, made.serviceId)).ok, false);
    expect('mailbox: nothing reached the server', await serverBoxes(username), []);

    // Add: the password comes back once, and goes nowhere else.
    const added = await mailboxes.addMailbox({ staff: admin, serviceId: made.serviceId, name: 'bookings', domain, sizeMb: 1024, forWhom: 'Asha <b>at</b> the desk' });
    expect('mailbox: added', added.ok, true);
    const address = `bookings@${domain}`;
    if (added.ok) passwords.push(added.password);
    expect('mailbox: the password is returned to the person who made it', added.ok && added.password.length >= 16, true);
    expect('mailbox: it is on the server', await serverBoxes(username), [address]);
    const reset = await mailboxes.resetMailboxPassword({ staff: admin, serviceId: made.serviceId, address });
    if (reset.ok) passwords.push(reset.password);
    expect('mailbox: reset gives a new password', reset.ok && added.ok && reset.password !== added.password, true);
    expect('mailbox: a size the plan does not allow is refused', (await mailboxes.changeMailboxSize({ staff: admin, serviceId: made.serviceId, address, sizeMb: 123 })).ok, false);
    expect('mailbox: storage changed', (await mailboxes.changeMailboxSize({ staff: admin, serviceId: made.serviceId, address, sizeMb: 2048 })).ok, true);
    expect('mailbox: sign-in stopped', (await mailboxes.setMailboxSignIn({ staff: admin, serviceId: made.serviceId, address, allowed: false })).ok, true);
    expect('mailbox: sign-in allowed', (await mailboxes.setMailboxSignIn({ staff: admin, serviceId: made.serviceId, address, allowed: true })).ok, true);
    expect('mailbox: an address on a domain the account does not have is refused', (await mailboxes.addMailbox({ staff: admin, serviceId: made.serviceId, name: 'x', domain: 'mwangabakery.example', sizeMb: 1024, forWhom: '' })).ok, false);
    expect('mailbox: an address on our own domain is refused', (await mailboxes.addMailbox({ staff: admin, serviceId: made.serviceId, name: 'x', domain: 'ubunifutech.com', sizeMb: 1024, forWhom: '' })).ok, false);
    expect('mailbox: removing needs the address typed', (await mailboxes.removeMailbox({ staff: admin, serviceId: made.serviceId, address, typed: 'bookings' })).ok, false);
    expect('mailbox: so it is still there', await serverBoxes(username), [address]);
    expect('mailbox: removed with the address typed', (await mailboxes.removeMailbox({ staff: admin, serviceId: made.serviceId, address, typed: ` ${address.toUpperCase()} ` })).ok, true);
    expect('mailbox: gone from the server', await serverBoxes(username), []);
    const detail = await managed.serviceDetail(admin, made.serviceId);
    expect('mailbox: the page reads no password back', passwords.some((password) => JSON.stringify(detail).includes(password)), false);

    // Plan, client management, cPanel.
    expect('service: a member cannot change the plan', (await accounts.changeHostingPlan({ staff: member, serviceId: made.serviceId, plan: 'ubunifu_business' })).ok, false);
    expect('service: a plan the server does not have is refused', (await accounts.changeHostingPlan({ staff: admin, serviceId: made.serviceId, plan: 'no_such_plan' })).ok, false);
    expect('service: plan changed', (await accounts.changeHostingPlan({ staff: admin, serviceId: made.serviceId, plan: 'ubunifu_business' })).ok, true);
    expect('service: on the server too', ((await server.getAccount(username)) as { value?: { plan: string } }).value?.plan, 'ubunifu_business');
    expect('service: client may manage it', (await managed.setSelfService({ staff: admin, serviceId: made.serviceId, on: true })).ok, true);
    expect('service: a member cannot open cPanel', (await accounts.openStaffControlPanel({ staff: member, serviceId: made.serviceId })).ok, false);
    const opened = await accounts.openStaffControlPanel({ staff: admin, serviceId: made.serviceId });
    if (opened.ok) sessions.push(opened.url);
    expect('service: cPanel opens for an admin', opened.ok && opened.url.includes('/cpsess'), true);

    // Link an account that exists, once.
    expect('link: a member cannot see unlinked accounts', (await accounts.unlinkedAccounts(member)).ok, false);
    await server.createAccount({ username: 'linkme12', domain: `link.${domain}`, plan: 'ubunifu_email', contactEmail: 'a@check.example' });
    const linked = await accounts.linkHostingService({ ...base, staff: admin, kind: 'email', username: 'linkme12' });
    expect('link: linked', linked.ok, true);
    if (linked.ok) serviceIds.push(linked.serviceId);
    expect('link: not twice', (await accounts.linkHostingService({ ...base, staff: admin, kind: 'email', username: 'linkme12' })).ok, false);

    // An account not linked to a client here is never acted on: the actions
    // find the account through the service, so a service with none has none.
    const bare = await domains.createDomainService({ ...base, staff: admin, name: `bare.${domain}`, registrar: '', registrant: '', expires: '', autoRenew: false });
    if (bare.ok) serviceIds.push(bare.serviceId);
    const before = await serverBoxes('pwanilod');
    expect('unlinked: no mailbox through a service without an account', (await mailboxes.addMailbox({ staff: admin, serviceId: bare.ok ? bare.serviceId : '', name: 'x', domain: 'pwanilodge.example', sizeMb: 1024, forWhom: '' })).ok, false);
    expect('unlinked: no cPanel either', (await accounts.openStaffControlPanel({ staff: admin, serviceId: bare.ok ? bare.serviceId : '' })).ok, false);
    expect('unlinked: the account on the server is untouched', await serverBoxes('pwanilod'), before);

    // Bought in the storefront: a record and nothing else. No server is asked,
    // and nothing that acts on an account finds one through it.
    const storefront = await import('../src/lib/console/services/storefront');
    const shopFound = (await db.orgSettings.findUnique({ where: { id: 'default' }, select: { storefrontUrl: true } }))?.storefrontUrl ?? null;
    restoreShop = () => db.orgSettings.update({ where: { id: 'default' }, data: { storefrontUrl: shopFound } }).then(() => undefined);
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
    const accountsBefore = await db.hostingAccount.count({ where: { clientId: client.id } });
    const bought = await storefront.createStorefrontService({ ...shopBase, staff: admin });
    expect('storefront: recorded by an admin', bought.ok, true);
    const boughtId = bought.ok ? bought.serviceId : '';
    if (bought.ok) serviceIds.push(boughtId);
    expect('storefront: not twice for the same domain', (await storefront.createStorefrontService({ ...shopBase, staff: admin })).ok, false);
    const shopRow = await db.managedService.findUnique({ where: { id: boughtId }, select: { kind: true, label: true, identifier: true, provider: true, notes: true, autoRenew: true, selfService: true, renewsAt: true } });
    expect(
      'storefront: kept as typed, tidied, with nothing that looks like markup',
      shopRow && { ...shopRow, renewsAt: shopRow.renewsAt?.toISOString().slice(0, 10) },
      { kind: 'email', label: `shop.${domain}`, identifier: `shop.${domain}`, provider: 'storefront', notes: 'Professional bEmail/b, 3 mailboxes', autoRenew: true, selfService: false, renewsAt: '2027-06-30' },
    );
    expect('storefront: no account was made for it', await db.hostingAccount.count({ where: { clientId: client.id } }), accountsBefore);
    const shopDetail = await managed.serviceDetail(admin, boughtId);
    expect('storefront: its page asks no server, and it is active', [shopDetail?.live ?? null, shopDetail?.state.key, shopDetail && managed.runsOn(shopDetail.row)], [null, 'active', 'The storefront']);
    expect('storefront: no mailbox through it', (await mailboxes.addMailbox({ staff: admin, serviceId: boughtId, name: 'x', domain: `shop.${domain}`, sizeMb: 1024, forWhom: '' })).ok, false);
    expect('storefront: no cPanel through it', (await accounts.openStaffControlPanel({ staff: admin, serviceId: boughtId })).ok, false);
    expect('storefront: not corrected by a member', (await storefront.updateStorefrontService({ staff: member, serviceId: boughtId, product: 'x', renews: '', autoRenew: false })).ok, false);
    expect('storefront: a domain we track is not corrected as if it were one', (await storefront.updateStorefrontService({ staff: admin, serviceId: bare.ok ? bare.serviceId : '', product: 'x', renews: '', autoRenew: false })).ok, false);
    expect('storefront: saved unchanged, nothing changed', (await storefront.updateStorefrontService({ staff: admin, serviceId: boughtId, product: 'Professional bEmail/b, 3 mailboxes', renews: '2027-06-30', autoRenew: true })).message, 'Nothing changed.');
    expect('storefront: the renewal date is corrected by hand', (await storefront.updateStorefrontService({ staff: admin, serviceId: boughtId, product: 'Professional Email, 5 mailboxes', renews: '2028-06-30', autoRenew: false })).message, 'Saved.');
    expect(
      'storefront: and that is what is kept',
      await db.managedService.findUnique({ where: { id: boughtId }, select: { notes: true, autoRenew: true, renewsAt: true } }).then((row) => row && { ...row, renewsAt: row.renewsAt?.toISOString().slice(0, 10) }),
      { notes: 'Professional Email, 5 mailboxes', autoRenew: false, renewsAt: '2028-06-30' },
    );
    shopServiceId = boughtId;
    shopUrl = shopAddress;

    // A linked account on a protected domain, as an older row might be.
    const guardedService = await db.managedService.create({
      data: { clientId: client.id, kind: 'hosting', label: 'mail.ubunifutech.com', identifier: 'mail.ubunifutech.com' },
      select: { id: true },
    });
    serviceIds.push(guardedService.id);
    await db.hostingAccount.create({ data: { clientId: client.id, managedServiceId: guardedService.id, username: 'ourshop', domain: 'shop.ubunifutech.com', status: 'active' } });
    const ourBefore = await serverBoxes('ourshop');
    expect('protected: no mailbox on it', (await mailboxes.addMailbox({ staff: owner, serviceId: guardedService.id, name: 'x', domain: 'shop.ubunifutech.com', sizeMb: 1024, forWhom: '' })).ok, false);
    expect('protected: no cPanel', (await accounts.openStaffControlPanel({ staff: owner, serviceId: guardedService.id })).ok, false);
    expect('protected: no plan change', (await accounts.changeHostingPlan({ staff: owner, serviceId: guardedService.id, plan: 'ubunifu_business' })).ok, false);
    expect('protected: not removed', (await accounts.removeService({ staff: owner, serviceId: guardedService.id, typed: 'shop.ubunifutech.com' })).ok, false);
    expect('protected: untouched on the server', [await serverBoxes('ourshop'), (await server.getAccount('ourshop')).ok], [ourBefore, true]);

    // Removing a whole service: owners only, with the domain typed.
    expect('remove: not by an admin', (await accounts.removeService({ staff: admin, serviceId: made.serviceId, typed: domain })).ok, false);
    expect('remove: not without the domain typed', (await accounts.removeService({ staff: owner, serviceId: made.serviceId, typed: 'yes' })).ok, false);
    expect('remove: still on the server', (await server.getAccount(username)).ok, true);
    expect('remove: by an owner with the domain typed', (await accounts.removeService({ staff: owner, serviceId: made.serviceId, typed: domain })).ok, true);
    expect('remove: gone from the server', ((await server.getAccount(username)) as { problem?: string }).problem, 'not_found');

    // Activity: every action is there, and nothing secret is.
    const lines = await db.auditEvent.findMany({ where: { entityId: { in: serviceIds } }, select: { action: true, summary: true, metadata: true } });
    const actions = new Set(lines.map((line) => line.action));
    expect(
      'activity: each action is recorded',
      ['service.created', 'hosting_account.created', 'mailbox.created', 'mailbox.password_reset', 'mailbox.quota_changed', 'mailbox.sign_in_changed', 'mailbox.removed', 'hosting_account.plan_changed', 'service.self_service_changed', 'hosting_account.session_opened', 'hosting_account.linked', 'hosting_account.removed'].filter((action) => !actions.has(action)),
      [],
    );
    expect('activity: what a person typed is kept as text', lines.some((line) => line.summary?.includes('<b>')), false);
    const written = JSON.stringify(lines) + JSON.stringify(await db.auditEvent.findMany({ where: { createdAt: { gte: started }, actorId: { startsWith: 'check-services-' } } }));
    expect('activity: something was found to search', passwords.length === 2 && sessions.length === 1, true);
    expect('activity: no password in it', passwords.filter((password) => written.includes(password)), []);
    expect('activity: no session address in it', /cpsess|session=/.test(written) || sessions.some((url) => written.includes(url)), false);
    const rows = JSON.stringify(await db.hostingAccount.findMany({ where: { clientId: client.id } }));
    expect('stored: no password or session address on the account rows', passwords.some((password) => rows.includes(password)) || /cpsess/.test(rows), false);
    const all = logged.join('\n');
    expect('log: no password made here', passwords.filter((password) => all.includes(password)), []);
    expect('log: no session address handed out', sessions.some((url) => all.includes(url)) || /cpsess\d/.test(all), false);

    // ── The portal: the same actions as a client's own people ──────────────
    // Two clients, so every refusal is proved with an id that is real but
    // someone else's. Each client function is tried as the main contact, a
    // colleague without the switch, a colleague with it, and the main contact
    // of the other client. Every email sent is captured and searched.
    const clientSide = await import('../src/lib/console/services/client-services');
    const clientMailboxes = await import('../src/lib/console/services/client-mailboxes');
    const { hashPassword } = await import('../src/lib/console/crypto');
    const portalPassword = `Check-${tag}-pass!`;
    const hash = await hashPassword(portalPassword);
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

    const other = await db.client.create({ data: { name: `Check Services Other ${tag}`, slug: `check-services-other-${tag}` }, select: { id: true } });
    otherClientId = other.id;
    const contact = async (clientId: string, name: string, extra: { isPrimary?: boolean; canManageServices?: boolean }) => {
      const row = await db.clientContact.create({
        data: { clientId, name, email: `${name.toLowerCase().replace(/\W+/g, '.')}.${tag}@check.example`, passwordHash: hash, activatedAt: new Date(), ...extra },
        select: { id: true, email: true, name: true },
      });
      const session = await db.session.create({
        data: { tokenHash: `check-${row.id}`, actorType: 'client_contact', actorId: row.id, audience: 'portal', expiresAt: new Date(Date.now() + 3_600_000) },
        select: { id: true },
      });
      sessionIds.push(session.id);
      const actor = {
        contact: { id: row.id, email: row.email!, name: row.name, clientId, clientName: 'Check', isActivated: true, isPrimary: Boolean(extra.isPrimary) },
        sessionId: session.id,
      };
      return actor;
    };
    const main = await contact(client.id, 'Main Contact', { isPrimary: true });
    const plain = await contact(client.id, 'Plain Colleague', {});
    const trusted = await contact(client.id, 'Trusted Colleague', { canManageServices: true });
    const stranger = await contact(other.id, 'Other Main', { isPrimary: true });
    const strangerColleague = await contact(other.id, 'Other Colleague', { canManageServices: true });

    const account = async (clientId: string, user: string, accountDomain: string, selfService: boolean, status: 'active' | 'suspended' | 'provisioning' = 'active') => {
      if (status !== 'provisioning') await server.createAccount({ username: user, domain: accountDomain, plan: 'ubunifu_business', contactEmail: 'a@check.example' });
      const service = await db.managedService.create({ data: { clientId, kind: 'hosting', label: accountDomain, identifier: accountDomain, selfService }, select: { id: true } });
      serviceIds.push(service.id);
      await db.hostingAccount.create({ data: { clientId, managedServiceId: service.id, username: user, domain: accountDomain, plan: 'ubunifu_business', status } });
      return service.id;
    };
    const ours = await account(client.id, `p${tag}`.slice(0, 8), `p.${domain}`, true);
    const managedOnly = await account(client.id, `m${tag}`.slice(0, 8), `m.${domain}`, false);
    const theirs = await account(other.id, `o${tag}`.slice(0, 8), `o.${domain}`, true);
    const pausedId = await account(client.id, `s${tag}`.slice(0, 8), `s.${domain}`, true, 'suspended');
    const settingUp = await account(client.id, `n${tag}`.slice(0, 8), `n.${domain}`, true, 'provisioning');
    const oursUser = `p${tag}`.slice(0, 8);
    const theirsUser = `o${tag}`.slice(0, 8);
    // An older row may point at an account on our own domain; it is never acted on.
    const guardedClient = await db.managedService.create({ data: { clientId: client.id, kind: 'hosting', label: 'webmail.ubunifutech.com', selfService: true }, select: { id: true } });
    serviceIds.push(guardedClient.id);
    await server.createAccount({ username: 'ourmail1', domain: 'webmail.ubunifutech.com', plan: 'ubunifu_site', contactEmail: 'a@check.example' });
    await db.hostingAccount.create({ data: { clientId: client.id, managedServiceId: guardedClient.id, username: 'ourmail1', domain: 'webmail.ubunifutech.com', status: 'active' } });

    // Everything a client can call, against one service, by one person.
    const tryAll = async (who: typeof main, serviceId: string, onDomain: string) => {
      const address = `info@${onDomain}`;
      return {
        detail: (await clientSide.clientServiceDetail(who, serviceId)) === null ? 'none' : 'shown',
        settings: (await clientMailboxes.clientMailSettings(who, serviceId)).ok,
        choices: (await clientMailboxes.clientMailboxChoices(who, serviceId)).ok,
        add: (await clientMailboxes.clientAddMailbox({ actor: who, serviceId, name: 'sneak', domain: onDomain, sizeMb: 1024, forWhom: '' })).ok,
        reset: (await clientMailboxes.clientResetMailboxPassword({ actor: who, serviceId, address, password: portalPassword })).ok,
        size: (await clientMailboxes.clientChangeMailboxSize({ actor: who, serviceId, address, sizeMb: 2048 })).ok,
        signIn: (await clientMailboxes.clientSetMailboxSignIn({ actor: who, serviceId, address, allowed: false })).ok,
        remove: (await clientMailboxes.clientRemoveMailbox({ actor: who, serviceId, address, typed: address, password: portalPassword })).ok,
        ask: (await clientMailboxes.clientAskToRemoveMailbox({ actor: who, serviceId, address })).ok,
        cpanel: (await clientSide.openClientControlPanel({ actor: who, serviceId, password: portalPassword })).ok,
      };
    };
    const nothing = { detail: 'none', settings: false, choices: false, add: false, reset: false, size: false, signIn: false, remove: false, ask: false, cpanel: false };
    // The other client's mailbox, which must survive everything below.
    await server.createMailbox(theirsUser, { address: `info@o.${domain}`, password: 'Theirs-Untouched-12345', quotaMb: 1024 });
    const theirBefore = await serverBoxes(theirsUser);
    expect('portal: another client’s service is not found for their main contact, whatever is tried', await tryAll(main, theirs, `o.${domain}`), nothing);
    expect('portal: nor for a colleague who may manage email', await tryAll(trusted, theirs, `o.${domain}`), nothing);
    expect('portal: and theirs is not found for ours either', await tryAll(stranger, ours, `p.${domain}`), nothing);
    expect('portal: nor for their colleague', await tryAll(strangerColleague, ours, `p.${domain}`), nothing);
    expect('portal: an id that is nobody’s is not found', (await tryAll(main, 'no-such-service', `p.${domain}`)).detail, 'none');
    expect('portal: their mailbox on the server is untouched', await serverBoxes(theirsUser), theirBefore);
    const refusalOf = async (result: Promise<{ ok: boolean; code?: string }>) => {
      const read = await result;
      return read.ok ? 'done' : read.code;
    };
    expect(
      'portal: refused as not found, not as anything that says it exists',
      await refusalOf(clientMailboxes.clientAddMailbox({ actor: main, serviceId: theirs, name: 'x', domain: `o.${domain}`, sizeMb: 1024, forWhom: '' })),
      'not_found',
    );

    // Self-service off: shown, never changed.
    const offTry = await tryAll(main, managedOnly, `m.${domain}`);
    expect('portal: self-service off, the page is shown', offTry.detail, 'shown');
    expect('portal: self-service off, nothing can be changed or opened', [offTry.choices, offTry.add, offTry.reset, offTry.size, offTry.signIn, offTry.remove, offTry.ask, offTry.cpanel], [false, false, false, false, false, false, false, false]);
    expect('portal: self-service off says we look after it', await refusalOf(clientMailboxes.clientAddMailbox({ actor: main, serviceId: managedOnly, name: 'x', domain: `m.${domain}`, sizeMb: 1024, forWhom: '' })), 'managed');
    expect('portal: self-service off, nothing reached the server', await serverBoxes(`m${tag}`.slice(0, 8)), []);

    // An account that is not active: suspended, or still being set up.
    expect('portal: suspended, nothing changes', await refusalOf(clientMailboxes.clientAddMailbox({ actor: main, serviceId: pausedId, name: 'x', domain: `s.${domain}`, sizeMb: 1024, forWhom: '' })), 'inactive');
    expect('portal: suspended, no cPanel', await refusalOf(clientSide.openClientControlPanel({ actor: main, serviceId: pausedId, password: portalPassword })), 'inactive');
    expect('portal: being set up, nothing changes', await refusalOf(clientMailboxes.clientAddMailbox({ actor: main, serviceId: settingUp, name: 'x', domain: `n.${domain}`, sizeMb: 1024, forWhom: '' })), 'inactive');
    expect('portal: a suspended account’s page is still shown', (await clientSide.clientServiceDetail(main, pausedId)) !== null, true);

    // Our own domain, whatever row points at it.
    const ourMailBefore = await serverBoxes('ourmail1');
    expect('portal: an account on our domain is not changed', await refusalOf(clientMailboxes.clientAddMailbox({ actor: main, serviceId: guardedClient.id, name: 'x', domain: 'webmail.ubunifutech.com', sizeMb: 1024, forWhom: '' })), 'protected');
    expect('portal: nor opened', await refusalOf(clientSide.openClientControlPanel({ actor: main, serviceId: guardedClient.id, password: portalPassword })), 'protected');
    expect('portal: nor are its settings read', (await clientMailboxes.clientMailSettings(main, guardedClient.id)).ok, false);
    expect('portal: it is untouched on the server', await serverBoxes('ourmail1'), ourMailBefore);
    expect('portal: an address on our domain is refused on their own account', await refusalOf(clientMailboxes.clientAddMailbox({ actor: main, serviceId: ours, name: 'x', domain: 'ubunifutech.com', sizeMb: 1024, forWhom: '' })), 'invalid');

    // A colleague without the switch reads, and changes nothing.
    const plainTry = await tryAll(plain, ours, `p.${domain}`);
    expect('portal: a colleague without the switch sees the page', plainTry.detail, 'shown');
    expect('portal: and changes nothing', [plainTry.choices, plainTry.add, plainTry.reset, plainTry.size, plainTry.signIn, plainTry.remove, plainTry.ask, plainTry.cpanel], [false, false, false, false, false, false, false, false]);
    expect('portal: they are told who can let them', await refusalOf(clientMailboxes.clientAddMailbox({ actor: plain, serviceId: ours, name: 'x', domain: `p.${domain}`, sizeMb: 1024, forWhom: '' })), 'not_allowed');
    expect('portal: their page carries no username', (await clientSide.clientServiceDetail(plain, ours))?.username ?? null, null);

    // One bought in the storefront: the client is told where it is managed
    // and given the address, never our note of what they bought.
    const shopSeen = await clientSide.clientServiceDetail(main, shopServiceId);
    expect(
      'portal: a storefront service says where it is managed, and gives the address',
      shopSeen && { inShop: shopSeen.row.inShop, word: shopSeen.row.kindWord, lookedAfter: shopSeen.row.lookedAfter, shop: shopSeen.shop, account: shopSeen.account, live: shopSeen.live, may: shopSeen.manage.may },
      { inShop: true, word: 'Business email', lookedAfter: 'You, in the hosting shop', shop: { url: shopUrl }, account: null, live: null, may: false },
    );
    expect('portal: our note of what they bought is not in it', JSON.stringify(shopSeen).includes('5 mailboxes'), false);
    expect('portal: another client’s people are not shown it', await clientSide.clientServiceDetail(stranger, shopServiceId), null);
    await db.orgSettings.update({ where: { id: 'default' }, data: { storefrontUrl: null } });
    expect('portal: with no address set, none is given', (await clientSide.clientServiceDetail(main, shopServiceId))?.shop, { url: null });
    await db.orgSettings.update({ where: { id: 'default' }, data: { storefrontUrl: shopUrl } });
    expect('portal: only the main contact gives the switch', (await clientSide.setColleagueServicesAccess({ actor: trusted, contactId: plain.contact.id, on: true })).ok, false);
    expect('portal: and only to their own people', (await clientSide.setColleagueServicesAccess({ actor: main, contactId: strangerColleague.contact.id, on: false })).ok, false);
    expect('portal: the other client’s colleague kept theirs', (await db.clientContact.findUnique({ where: { id: strangerColleague.contact.id }, select: { canManageServices: true } }))?.canManageServices, true);

    // The main contact, and a colleague with the switch, do the work.
    const addedByMain = await clientMailboxes.clientAddMailbox({ actor: main, serviceId: ours, name: 'office', domain: `p.${domain}`, sizeMb: 1024, forWhom: 'the front desk' });
    expect('portal: the main contact adds a mailbox', addedByMain.ok, true);
    if (addedByMain.ok) passwords.push(addedByMain.password);
    const officeAddress = `office@p.${domain}`;
    const addedByColleague = await clientMailboxes.clientAddMailbox({ actor: trusted, serviceId: ours, name: 'sales', domain: `p.${domain}`, sizeMb: 1024, forWhom: '' });
    expect('portal: a colleague with the switch adds one', addedByColleague.ok, true);
    if (addedByColleague.ok) passwords.push(addedByColleague.password);
    expect('portal: both are on the server', await serverBoxes(oursUser), [officeAddress, `sales@p.${domain}`]);
    expect('portal: an address on a domain the account does not have is refused', await refusalOf(clientMailboxes.clientAddMailbox({ actor: main, serviceId: ours, name: 'x', domain: `o.${domain}`, sizeMb: 1024, forWhom: '' })), 'invalid');

    // Rule 12: the password again, within 15 minutes.
    expect('password: a reset without it asks for it', await refusalOf(clientMailboxes.clientResetMailboxPassword({ actor: trusted, serviceId: ours, address: officeAddress, password: null })), 'needs_password');
    expect('password: so does cPanel', await refusalOf(clientSide.openClientControlPanel({ actor: trusted, serviceId: ours, password: null })), 'needs_password');
    expect('password: a wrong one is refused', await refusalOf(clientMailboxes.clientResetMailboxPassword({ actor: trusted, serviceId: ours, address: officeAddress, password: 'not-the-password' })), 'wrong_password');
    expect('password: and written to Activity', await db.auditEvent.count({ where: { actorId: trusted.contact.id, action: 'client.reauth_failed' } }), 1);
    expect('password: another person’s session does not count', await refusalOf(clientMailboxes.clientResetMailboxPassword({ actor: { contact: trusted.contact, sessionId: main.sessionId }, serviceId: ours, address: officeAddress, password: portalPassword })), 'not_found');
    const resetByColleague = await clientMailboxes.clientResetMailboxPassword({ actor: trusted, serviceId: ours, address: officeAddress, password: portalPassword });
    expect('password: with it, the colleague resets the main contact’s mailbox', resetByColleague.ok, true);
    if (resetByColleague.ok) passwords.push(resetByColleague.password);
    const resetAgain = await clientMailboxes.clientResetMailboxPassword({ actor: trusted, serviceId: ours, address: officeAddress, password: null });
    expect('password: and is not asked again within 15 minutes', resetAgain.ok, true);
    if (resetAgain.ok) passwords.push(resetAgain.password);
    const lastReset = await db.auditEvent.findFirst({ where: { actorId: trusted.contact.id, action: 'mailbox.password_reset' }, orderBy: { createdAt: 'desc' } });
    expect('password: the reset is recorded under their name, from the portal', lastReset?.summary?.endsWith('from the portal'), true);
    await db.session.update({ where: { id: trusted.sessionId }, data: { reauthAt: new Date(Date.now() - 16 * 60_000) } });
    expect('password: after 15 minutes it is asked again', await refusalOf(clientSide.openClientControlPanel({ actor: trusted, serviceId: ours, password: null })), 'needs_password');
    const openedByClient = await clientSide.openClientControlPanel({ actor: trusted, serviceId: ours, password: portalPassword });
    expect('cpanel: opens for a colleague with the switch and the password', openedByClient.ok && openedByClient.url.includes('/cpsess'), true);
    if (openedByClient.ok) sessions.push(openedByClient.url);
    expect('password: only the session that gave it is marked', (await db.session.findUnique({ where: { id: main.sessionId }, select: { reauthAt: true } }))?.reauthAt ?? null, null);

    // Removing: a client may ask us, or remove it themselves.
    const asked = await clientMailboxes.clientAskToRemoveMailbox({ actor: main, serviceId: ours, address: `sales@p.${domain}` });
    expect('remove: asking raises a request with the address in it', asked.ok, true);
    const askedTicket = asked.ok ? await db.ticket.findFirst({ where: { reference: asked.reference }, select: { clientId: true, kind: true, subject: true, managedServiceId: true } }) : null;
    expect('remove: the request is this client’s, about this service', askedTicket, { clientId: client.id, kind: 'email', subject: `Remove the mailbox sales@p.${domain}`, managedServiceId: ours });
    expect('remove: and nothing changed on the server', (await serverBoxes(oursUser) as string[]).includes(`sales@p.${domain}`), true);
    expect('remove: removing it themselves needs the address typed', await refusalOf(clientMailboxes.clientRemoveMailbox({ actor: main, serviceId: ours, address: `sales@p.${domain}`, typed: 'sales', password: portalPassword })), 'invalid');
    await db.session.update({ where: { id: main.sessionId }, data: { reauthAt: null } });
    expect('remove: and the password', await refusalOf(clientMailboxes.clientRemoveMailbox({ actor: main, serviceId: ours, address: `sales@p.${domain}`, typed: `sales@p.${domain}`, password: null })), 'needs_password');
    expect('remove: with both, it is removed', await refusalOf(clientMailboxes.clientRemoveMailbox({ actor: main, serviceId: ours, address: `sales@p.${domain}`, typed: `SALES@p.${domain} `, password: portalPassword })), 'done');
    expect('remove: gone from the server', await serverBoxes(oursUser), [officeAddress]);

    // Limits, which refuse once reached: 20 changes an hour, 5 removals a day, 10 cPanel an hour.
    const counted = async (times: number, run: () => Promise<{ ok: boolean; code?: string }>) => {
      const seen: string[] = [];
      for (let index = 0; index < times; index += 1) {
        const read = await run();
        seen.push(read.ok ? 'done' : read.code!);
      }
      return seen;
    };
    // The trusted colleague has used 3 changes (the add and two resets) so far.
    const changes = await counted(18, () => clientMailboxes.clientSetMailboxSignIn({ actor: trusted, serviceId: ours, address: officeAddress, allowed: true }));
    expect('limit: twenty changes an hour, then refused', [changes.slice(0, 17).every((code) => code === 'done'), changes[17]], [true, 'limited']);
    expect('limit: cPanel ten an hour, then refused', (await counted(10, () => clientSide.openClientControlPanel({ actor: trusted, serviceId: ours, password: portalPassword }))).slice(8), ['done', 'limited']);
    for (let index = 0; index < 5; index += 1) {
      await server.createMailbox(oursUser, { address: `gone${index}@p.${domain}`, password: 'Gone-12345678901234', quotaMb: 1024 });
    }
    let removalIndex = 0;
    const removals = await counted(6, () => clientMailboxes.clientRemoveMailbox({ actor: main, serviceId: ours, address: `gone${removalIndex}@p.${domain}`, typed: `gone${removalIndex++}@p.${domain}`, password: portalPassword }));
    expect('limit: five removals a day counting the one before, then refused', removals, ['done', 'done', 'done', 'done', 'limited', 'limited']);
    expect('limit: refused when it cannot count', await (await import('../src/lib/console/rate-limit')).allowOrRefuse('portal-service-change', null, { limit: 20, windowMinutes: 60 }), false);

    // What the person is shown: our words, unless it was about what they typed.
    expect('words: the server being down is said in our words', rules.clientProblemSentence({ problem: 'unreachable', detail: 'connect ECONNREFUSED 10.0.0.1:2087' }).includes('ECONNREFUSED'), false);
    expect('words: a refusal the server explains in its words is said in ours', rules.clientProblemSentence({ problem: 'refused', detail: 'Access denied for root on cpsrv01' }).includes('cpsrv01'), false);
    expect('words: a page that could not read says nothing of changes or requests', ['unreachable', 'refused', 'timeout'].map((problem) => /changed|request/.test(rules.clientReadSentence(problem))), [false, false, false]);
    expect('words: what they typed being invalid is said as the server put it', rules.clientProblemSentence({ problem: 'invalid', detail: 'The name is too long.' }).includes('too long'), true);

    // Rule 15: the main contact is told, by email, never the password.
    const staffReset = await mailboxes.resetMailboxPassword({ staff: admin, serviceId: ours, address: officeAddress });
    if (staffReset.ok) passwords.push(staffReset.password);
    expect('email: a staff reset is done', staffReset.ok, true);
    await server.createMailbox(oursUser, { address: `staffgone@p.${domain}`, password: 'Staff-Gone-1234567890', quotaMb: 1024 });
    expect('email: a staff removal is done', (await mailboxes.removeMailbox({ staff: admin, serviceId: ours, address: `staffgone@p.${domain}`, typed: `staffgone@p.${domain}` })).ok, true);
    const toMain = emails.filter((email) => email.to === main.contact.email);
    expect('email: the main contact was told of each reset and removal, from the portal and from staff', [
      toMain.filter((email) => email.subject === `The password for ${officeAddress} was reset`).length,
      toMain.filter((email) => email.subject === `sales@p.${domain} was removed`).length,
      toMain.filter((email) => email.subject === `staffgone@p.${domain} was removed`).length,
    ], [3, 1, 1]);
    expect('email: it says who did it', toMain.some((email) => email.html.includes('Trusted Colleague')) && toMain.some((email) => email.html.includes('Check admin at Ubunifu')), true);
    expect('email: nobody else was told', emails.filter((email) => /was reset|was removed/.test(email.subject) && email.to !== main.contact.email).length, 0);
    expect('email: the other client’s main contact heard nothing', emails.some((email) => email.to === stranger.contact.email), false);
    const sent = JSON.stringify(emails);
    expect('email: something was sent to search', emails.length >= 5 && passwords.length >= 6, true);
    expect('email: no password in any email', passwords.filter((password) => sent.includes(password)), []);
    expect('email: no session address in any email', /cpsess/.test(sent) || sessions.some((url) => sent.includes(url)), false);
    const emailLogs = await db.emailLog.findMany({ where: { toAddress: { endsWith: `${tag}@check.example` } } });
    expect('email: each was logged against the service', emailLogs.filter((log) => log.template.startsWith('mailbox_')).every((log) => log.entityType === 'ManagedService' && serviceIds.includes(log.entityId ?? '')), true);
    expect('email: the logged emails hold no password either', passwords.filter((password) => JSON.stringify(emailLogs).includes(password)), []);

    // ── Suspending for non-payment, and resuming ─────────────────────────────
    // An account billed by a fee, with an invoice for that fee overdue. The
    // rule is the pause rule; here it is the service that is proved: owners
    // only, claimed first, put back when the server says no, recorded, the
    // main contact told, and the portal showing the invoice to pay.
    const suspension = await import('../src/lib/console/services/service-stop');
    const billedUser = `b${tag}`.slice(0, 8);
    const billedDomain = `b.${domain}`;
    const billed = await account(client.id, billedUser, billedDomain, true);
    const project = await db.project.create({
      data: { clientId: client.id, name: `Check ${tag}`, slug: `check-services-${tag}`, reference: `CHK-${tag}`, serviceLine: 'web' },
      select: { id: true },
    });
    const fee = await db.lineItem.create({
      data: { projectId: project.id, label: 'Hosting and email', billingKind: 'recurring_annual', status: 'active', amountMinor: BigInt(12_000), position: 1, intervalMonths: 12, nextDueAt: new Date(Date.now() + 200 * 86_400_000) },
      select: { id: true },
    });
    await db.managedService.update({ where: { id: billed }, data: { lineItemId: fee.id, projectId: project.id } });
    const dayAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    const unpaid = await db.invoice.create({
      data: {
        number: `CHK-${tag}-1`, clientId: client.id, projectId: project.id, status: 'overdue', totalMinor: BigInt(12_000), subtotalMinor: BigInt(12_000), paidMinor: BigInt(2_000),
        issuedAt: dayAgo(40), dueAt: dayAgo(25),
        lines: { create: { lineItemId: fee.id, label: 'Hosting and email', amountMinor: BigInt(12_000), position: 1 } },
      },
      select: { id: true, number: true },
    });
    const onServer = async () => ((await server.getAccount(billedUser)) as { value?: { suspended: boolean } }).value?.suspended;
    const stored = async () => db.hostingAccount.findUnique({ where: { managedServiceId: billed }, select: { status: true, suspendedAt: true, suspendedReason: true } });
    const suspendedLines = () => db.auditEvent.count({ where: { entityId: billed, action: 'service.stopped' } });
    const said = async (result: Promise<{ ok: boolean; message: string }>) => {
      const read = await result;
      return read.ok ? 'done' : read.message;
    };

    // The cases below are written for seven days and one notice, whatever this database holds.
    const hostingServer = await import('../src/lib/console/services/hosting-server');
    noticeFound = await db.orgSettings.findUnique({ where: { id: 'default' }, select: { suspendNoticeDays: true, suspendNoticesNeeded: true, overdueRemindersOn: true } });
    const setNotice = (days: number, notices: number) =>
      db.orgSettings.upsert({ where: { id: 'default' }, update: { suspendNoticeDays: days, suspendNoticesNeeded: notices }, create: { id: 'default', suspendNoticeDays: days, suspendNoticesNeeded: notices } });
    await setNotice(7, 1);
    // And with the automatic reminders off, until the cases that turn them on.
    await db.orgSettings.update({ where: { id: 'default' }, data: { overdueRemindersOn: false } });

    expect('suspend: not by an admin', await said(suspension.stopService({ staff: admin, serviceId: billed })), 'Only an owner can do this.');
    expect('suspend: not by a member', (await suspension.stopService({ staff: member, serviceId: billed })).ok, false);
    expect('suspend: not without a notice on record', (await said(suspension.stopService({ staff: owner, serviceId: billed }))).includes(`${unpaid.number} is overdue, but no overdue notice is recorded`), true);
    const notice = await db.overdueNotice.create({ data: { invoiceId: unpaid.id, givenAt: dayAgo(3), channel: 'email' }, select: { id: true } });
    expect('suspend: not before the wait is over', (await said(suspension.stopService({ staff: owner, serviceId: billed }))).includes('The account can be suspended from'), true);
    expect('suspend: nothing was changed while refused', [await onServer(), (await stored())?.status], [false, 'active']);
    await db.overdueNotice.update({ where: { id: notice.id }, data: { givenAt: dayAgo(10) } });

    // The owner's settings: saved by an owner only, inside the bounds, and read by the next press.
    const saveNotice = (staff: typeof owner, days: string, notices: string) => hostingServer.saveSuspensionNotice({ staff, days, notices });
    expect('settings: only an owner saves them', [(await saveNotice(admin, '14', '2')).ok, (await saveNotice(member, '14', '2')).ok, await hostingServer.suspensionNotice()], [false, false, { days: 7, notices: 1 }]);
    expect('settings: refused outside the bounds, or not whole numbers', [(await saveNotice(owner, '0', '1')).ok, (await saveNotice(owner, '91', '1')).ok, (await saveNotice(owner, '7', '6')).ok, (await saveNotice(owner, '7.5', '1')).ok, (await saveNotice(owner, '', '1')).ok, (await saveNotice(owner, '2', '3')).ok], [false, false, false, false, false, false]);
    expect('settings: and nothing was saved by those', await hostingServer.suspensionNotice(), { days: 7, notices: 1 });
    expect('settings: an owner saves a longer wait and two notices', [(await saveNotice(owner, '14', '2')).message, await hostingServer.suspensionNotice()], ['Saved.', { days: 14, notices: 2 }]);
    expect('settings: saved again unchanged, nothing changed', (await saveNotice(owner, '14', '2')).message, 'Nothing changed.');
    const settingLines = await db.auditEvent.findMany({ where: { action: 'settings.hosting_saved', actorId: owner.id, createdAt: { gte: started } }, select: { summary: true } });
    expect('settings: recorded once, with what it was', settingLines.map((line) => line.summary), ['Before suspending an account or pausing a site, 14 days after the first of 2 notices (was 7 days after the client was given notice)']);
    expect('settings: the next press reads them: one notice of two, refused', (await said(suspension.stopService({ staff: owner, serviceId: billed }))).includes(`1 of 2 notices about ${unpaid.number}`), true);
    const secondNotice = await db.overdueNotice.create({ data: { invoiceId: unpaid.id, givenAt: dayAgo(2), channel: 'whatsapp' }, select: { id: true } });
    expect('settings: two notices, the first ten days ago, still inside fourteen days', (await said(suspension.stopService({ staff: owner, serviceId: billed }))).includes('The account can be suspended from'), true);
    expect('settings: nothing was changed while refused', [await onServer(), (await stored())?.status], [false, 'active']);
    // Stopping the project's website on Vercel reads the same setting.
    const site = await db.managedService.create({
      data: { clientId: client.id, projectId: project.id, kind: 'website', label: `Check site ${tag}`, hostedApps: { create: { clientId: client.id, platform: 'vercel', externalId: `prj_checkNotice${tag}`, name: 'check-notice', status: 'active' } } },
      select: { id: true },
    });
    const pauseUnder = async () => (await suspension.stopFacts(site.id))?.standing;
    const strict = await pauseUnder();
    expect('settings: a pause is refused under the same fourteen days', [strict?.allowed, strict && !strict.allowed && strict.reason.includes('Hosting can be paused from')], [false, true]);
    await db.overdueNotice.delete({ where: { id: secondNotice.id } });
    const oneOfTwo = await pauseUnder();
    expect('settings: and needs the same two notices', oneOfTwo && !oneOfTwo.allowed && oneOfTwo.reason.includes(`1 of 2 notices about ${unpaid.number}`), true);
    await setNotice(7, 1);
    expect('settings: back at seven days and one notice, the pause is allowed', (await pauseUnder())?.allowed, true);
    await db.hostedApp.updateMany({ where: { managedServiceId: site.id }, data: { status: 'removed', removedAt: new Date() } });
    await db.managedService.update({ where: { id: site.id }, data: { isActive: false } });
    expect('suspend: not a service no fee bills', await said(suspension.stopService({ staff: owner, serviceId: ours })), 'No fee bills this service, so there is no invoice to suspend it for.');
    expect('suspend: never on our own domain', await said(suspension.stopService({ staff: owner, serviceId: guardedClient.id })), rules.PROTECTED_DOMAIN);
    expect('suspend: never a service with no account', (await suspension.stopService({ staff: owner, serviceId: bare.ok ? bare.serviceId : '' })).ok, false);
    expect('suspend: never another id', (await suspension.stopService({ staff: owner, serviceId: 'no-such-service' })).ok, false);
    expect('suspend: our domain and the other accounts are untouched on the server', [
      ((await server.getAccount('ourmail1')) as { value?: { suspended: boolean } }).value?.suspended,
      ((await server.getAccount(oursUser)) as { value?: { suspended: boolean } }).value?.suspended,
    ], [false, false]);

    // The server says no: the row is put back, and the attempt is recorded.
    for (const fault of ['refused', 'unreachable'] as const) {
      env({ WHM_HOST: 'fake', FAKE_WHM_STATE: join(dbScratch, 'state.json'), FAKE_WHM_FAULT: fault });
      const refused = await suspension.stopService({ staff: owner, serviceId: billed });
      expect(`suspend: the server ${fault}, refused in our words`, [refused.ok, !refused.ok && refused.message === problemSentence({ problem: fault })], [false, true]);
      expect(`suspend: the server ${fault}, the row is put back`, await stored(), { status: 'active', suspendedAt: null, suspendedReason: null });
    }
    env({ WHM_HOST: 'fake', FAKE_WHM_STATE: join(dbScratch, 'state.json') });
    expect('suspend: each failure is recorded', await db.auditEvent.count({ where: { entityId: billed, action: 'service.stop_failed' } }), 2);
    expect('suspend: and the account still runs', await onServer(), false);
    expect('suspend: nobody was told of a suspension that did not happen', emails.some((email) => email.subject.includes('is suspended')), false);

    // Two presses at once: one suspends, once.
    const both = await Promise.all([
      suspension.stopService({ staff: owner, serviceId: billed }),
      suspension.stopService({ staff: owner, serviceId: billed }),
    ]);
    expect('suspend: two presses act once', both.filter((result) => result.ok).length, 1);
    expect('suspend: recorded once', await suspendedLines(), 1);
    expect('suspend: on the server', await onServer(), true);
    const afterSuspend = await stored();
    expect('suspend: stored with the day and the invoice', [afterSuspend?.status, Boolean(afterSuspend?.suspendedAt), afterSuspend?.suspendedReason], ['suspended', true, `Unpaid invoice ${unpaid.number}`]);
    expect('suspend: not twice', (await said(suspension.stopService({ staff: owner, serviceId: billed }))).startsWith('The account has been suspended since'), true);
    const toldSuspended = emails.filter((email) => email.subject === `The hosting for ${billedDomain} is suspended`);
    expect('suspend: the main contact is told, once, with the invoice to pay', [toldSuspended.length, toldSuspended[0]?.to, toldSuspended[0]?.html.includes(unpaid.number), toldSuspended[0]?.html.includes('US$100.00')], [1, main.contact.email, true, true]);
    expect('suspend: the email says nothing is deleted, and nothing secret', [/Nothing is deleted/.test(toldSuspended[0]?.html ?? ''), (toldSuspended[0]?.html ?? '').includes(billedUser)], [true, false]);
    expect('suspend: nobody else is told', emails.filter((email) => email.subject.includes(billedDomain) && email.to !== main.contact.email).length, 0);
    const clientView = await clientSide.clientServiceDetail(main, billed);
    expect('suspend: the client sees it suspended, with the invoice to pay', [clientView?.state.key, clientView?.invoice?.number], ['suspended', unpaid.number]);
    expect('suspend: and can change nothing on it', await refusalOf(clientMailboxes.clientAddMailbox({ actor: main, serviceId: billed, name: 'x', domain: billedDomain, sizeMb: 1024, forWhom: '' })), 'inactive');
    const onInvoice = (await suspension.stoppedFor(unpaid.number))[0];
    expect('suspend: the invoice knows the account it stopped, with no payment since', [onInvoice?.service.id, onInvoice?.paidSince], [billed, null]);
    expect('suspend: an invoice that bills nothing suspended knows of none', await suspension.stoppedFor('no-such-invoice'), []);

    // A payment is recorded. It resumes nothing by itself; the receipt offers Resume.
    await db.payment.create({ data: { invoiceId: unpaid.id, amountMinor: BigInt(10_000), receivedAt: new Date() } });
    expect('pay: a payment resumes nothing by itself', [(await stored())?.status, await onServer()], ['suspended', true]);
    expect('pay: the receipt can say it was paid since', (await suspension.stoppedFor(unpaid.number))[0]?.paidSince?.invoiceNumber, unpaid.number);

    expect('resume: not by an admin', await said(suspension.resumeService({ staff: admin, serviceId: billed })), 'Only an owner can do this.');
    env({ WHM_HOST: 'fake', FAKE_WHM_STATE: join(dbScratch, 'state.json'), FAKE_WHM_FAULT: 'refused' });
    expect('resume: the server refuses, refused', (await suspension.resumeService({ staff: owner, serviceId: billed })).ok, false);
    expect('resume: and the suspension is put back as it was', await stored(), afterSuspend);
    env({ WHM_HOST: 'fake', FAKE_WHM_STATE: join(dbScratch, 'state.json') });
    const resumedBoth = await Promise.all([
      suspension.resumeService({ staff: owner, serviceId: billed }),
      suspension.resumeService({ staff: owner, serviceId: billed }),
    ]);
    expect('resume: two presses act once', resumedBoth.filter((result) => result.ok).length, 1);
    expect('resume: running again, here and on the server', [await stored(), await onServer()], [{ status: 'active', suspendedAt: null, suspendedReason: null }, false]);
    const resumedLine = await db.auditEvent.findMany({ where: { entityId: billed, action: 'service.resumed' }, select: { summary: true } });
    expect('resume: recorded once, saying it followed a payment', [resumedLine.length, resumedLine[0]?.summary?.includes(`after a payment on ${unpaid.number}`)], [1, true]);
    const toldResumed = emails.filter((email) => email.subject === `The hosting for ${billedDomain} is working again`);
    expect('resume: the main contact is told, once', [toldResumed.length, toldResumed[0]?.to], [1, main.contact.email]);
    expect('resume: not when it is not suspended', await said(suspension.resumeService({ staff: owner, serviceId: billed })), 'The account is not suspended.');
    expect('resume: the client sees it active', (await clientSide.clientServiceDetail(main, billed))?.state.key, 'active');
    const suspendAudit = JSON.stringify(await db.auditEvent.findMany({ where: { entityId: billed } }));
    expect('suspend: Activity holds no password or session address', passwords.some((password) => suspendAudit.includes(password)) || /cpsess/.test(suspendAudit), false);

    // The pages' answers carry no password and no session address.
    const pages = JSON.stringify([
      await clientSide.clientServiceDetail(main, ours),
      await clientMailboxes.clientMailSettings(main, ours),
      await clientSide.clientServiceList(main.contact),
    ]);
    expect('portal: the page reads back no password or session address', passwords.some((password) => pages.includes(password)) || /cpsess/.test(pages), false);
    const clientAudit = JSON.stringify(await db.auditEvent.findMany({ where: { actorId: { in: [main.contact.id, plain.contact.id, trusted.contact.id, stranger.contact.id] } } }));
    expect('portal: Activity holds no password or session address', passwords.some((password) => clientAudit.includes(password)) || /cpsess/.test(clientAudit), false);
    expect('portal: Activity has the portal’s changes', ['mailbox.created', 'mailbox.password_reset', 'mailbox.removed', 'mailbox.sign_in_changed', 'hosting_account.session_opened'].filter((action) => !clientAudit.includes(`"${action}"`)), []);
    // ── The daily read (GET /api/cron/services) ──────────────────────────────
    // Narrowed to this check's clients so it cannot touch the rest of the
    // database; the team is told through a stand-in that keeps what it was
    // given, except once, where the real alertTeam goes through the captured
    // fetch. Nothing on the server may change.
    const sync = await import('../src/lib/console/services/hosting-sync');
    const told: { subject: string; html: string }[] = [];
    const tellTeam = (async (input: { subject: string; html: string }) => {
      told.push({ subject: input.subject, html: input.html });
      return { ok: true };
    }) as unknown as NonNullable<Parameters<typeof sync.syncHostingServices>[0]>['tellTeam'];
    const scoped = (now = new Date(), more: { budgetMs?: number } = {}) =>
      sync.syncHostingServices({ now, clientIds: [client.id, other.id], tellTeam, ...more });
    const keysTold = async () =>
      (await db.auditEvent.findMany({ where: { action: sync.ALERTED, createdAt: { gte: started } }, select: { metadata: true } }))
        .map((row) => (row.metadata as { key?: string } | null)?.key ?? '')
        .sort();
    const stateFile = join(dbScratch, 'state.json');
    const readState = () => JSON.parse(readFileSync(stateFile, 'utf8')) as { accounts: Record<string, { filesMb: number; suspended: boolean }> };

    env({ WHM_HOST: '' });
    const none = await scoped();
    expect('sync: no server connected, nothing is read and it says so', [none.ran, none.failed, none.said], [false, false, 'No hosting server is connected, so nothing was read and nothing was changed.']);
    for (const fault of ['unreachable', 'refused'] as const) {
      env({ WHM_HOST: 'fake', FAKE_WHM_STATE: stateFile, FAKE_WHM_FAULT: fault });
      const down = await scoped();
      expect(`sync: the list cannot be read (${fault}), a failed run that changes nothing`, [down.ran, down.failed, down.accounts.notOnServer, /Nothing was changed/.test(down.said)], [false, true, 0, true]);
    }
    env({ WHM_HOST: 'fake', FAKE_WHM_STATE: stateFile });
    expect('sync: nothing was marked or told while the server could not be read', [await db.hostingAccount.count({ where: { clientId: { in: [client.id, other.id] }, lastError: { startsWith: rules.NOT_ON_SERVER } } }), await keysTold(), told.length], [0, [], 0]);

    // Something to find: an account gone from the server, one nearly full, one
    // nothing here points at, and a renewal in ten days.
    const goneUser = `g${tag}`.slice(0, 8);
    const gone = await db.managedService.create({ data: { clientId: client.id, kind: 'hosting', label: `g.${domain}`, identifier: `g.${domain}` }, select: { id: true } });
    serviceIds.push(gone.id);
    await db.hostingAccount.create({ data: { clientId: client.id, managedServiceId: gone.id, username: goneUser, domain: `g.${domain}`, plan: 'ubunifu_business', status: 'active' } });
    const strayUser = `u${tag}`.slice(0, 8);
    await server.createAccount({ username: strayUser, domain: `u.${domain}`, plan: 'ubunifu_email', contactEmail: 'a@check.example' });
    const full = readState();
    full.accounts[oursUser]!.filesMb = 18_500;
    writeFileSync(stateFile, JSON.stringify(full, null, 2));
    await db.managedService.update({ where: { id: managedOnly }, data: { renewsAt: new Date(Date.now() + 10 * 86_400_000) } });
    await db.hostingAccount.update({ where: { managedServiceId: ours }, data: { diskUsedMb: 1, syncedAt: null } });
    const serverBefore = readFileSync(stateFile, 'utf8');

    const first = await scoped();
    expect('sync: it ran', [first.ran, first.failed], [true, false]);
    const oursRow = await db.hostingAccount.findUnique({ where: { managedServiceId: ours }, select: { diskUsedMb: true, diskLimitMb: true, syncedAt: true, mailboxCount: true } });
    expect('sync: the stored figures are updated', [(oursRow?.diskUsedMb ?? 0) >= 18_500, oursRow?.diskLimitMb, Boolean(oursRow?.syncedAt)], [true, 20_480, true]);
    const goneRow = await db.hostingAccount.findUnique({ where: { managedServiceId: gone.id }, select: { status: true, lastError: true } });
    expect('sync: an account the server no longer has is marked, its status left alone', [goneRow?.status, goneRow?.lastError?.startsWith(rules.NOT_ON_SERVER)], ['active', true]);
    expect('sync: and never deleted', [await db.hostingAccount.count({ where: { managedServiceId: gone.id } }), (await db.managedService.findUnique({ where: { id: gone.id }, select: { isActive: true } }))?.isActive], [1, true]);
    const keys = await keysTold();
    expect('sync: the team is told of each, once', [
      keys.includes(`storage:${(await db.hostingAccount.findUnique({ where: { managedServiceId: ours }, select: { id: true } }))?.id}`),
      keys.some((key) => key.startsWith('missing:')),
      keys.includes(`unlinked:${strayUser}`),
      keys.some((key) => key.startsWith(`renewal:${managedOnly}:`)),
    ], [true, true, true, true]);
    expect('sync: in one email, in plain words', [told.length, told[0]?.subject.startsWith('Hosting: '), /Nearly out of storage/.test(told[0]?.html ?? ''), /No longer on the server/.test(told[0]?.html ?? '')], [1, true, true, true]);
    expect('sync: the protected domain is neither read nor offered', keys.some((key) => /ourshop|ourmail1/.test(key)), false);
    expect('sync: nothing on the server changed', readFileSync(stateFile, 'utf8'), serverBefore);

    const second = await scoped();
    expect('sync: run twice, the second tells nothing new', [second.alerts.told, second.alerts.heldBack > 0, told.length, (await keysTold()).length], [0, true, 1, keys.length]);
    expect('sync: and changes nothing the first did not', (await db.hostingAccount.findUnique({ where: { managedServiceId: gone.id }, select: { lastError: true } }))?.lastError, goneRow?.lastError);
    const month = await scoped(new Date(Date.now() + 31 * 86_400_000));
    expect('sync: still true a month later, told again', [month.alerts.told > 0, told.length], [true, 2]);

    // Two runs at the same moment send one email.
    const later62 = new Date(Date.now() + 62 * 86_400_000);
    const pair = await Promise.all([scoped(later62), scoped(later62)]);
    expect('sync: two runs at once tell the team once', [pair.filter((run) => run.alerts.told > 0).length, told.length], [1, 3]);

    // Found again: the mark goes.
    await server.createAccount({ username: goneUser, domain: `g.${domain}`, plan: 'ubunifu_business', contactEmail: 'a@check.example' });
    await scoped();
    expect('sync: an account found again loses the mark', (await db.hostingAccount.findUnique({ where: { managedServiceId: gone.id }, select: { lastError: true } }))?.lastError, null);

    // An email that does not send: Activity does not say the team was told, and the next run tells them.
    const later93 = new Date(Date.now() + 93 * 86_400_000);
    const recordedBefore = (await keysTold()).length;
    const unsent = await sync.syncHostingServices({
      now: later93,
      clientIds: [client.id, other.id],
      tellTeam: (async () => ({ ok: false, error: 'check' })) as unknown as typeof tellTeam,
    });
    expect('sync: an email that does not send leaves no record that the team was told', [unsent.alerts.email, unsent.alerts.told, (await keysTold()).length, /the next run tells them/.test(unsent.said)], ['failed', 0, recordedBefore, true]);
    const resent = await scoped(later93);
    expect('sync: and the next run tells them', [resent.alerts.told > 0, resent.alerts.email], [true, 'sent']);

    // Bounded: with no time left no mailbox is read, and it says so.
    const rushed = await scoped(new Date(), { budgetMs: 0 });
    expect('sync: out of time, the mailbox reads are left for the next run', [rushed.accounts.mailboxesRead, rushed.accounts.notReached > 0, /left for the next run/.test(rushed.said)], [0, true, true]);

    // The real alertTeam, through the captured fetch: the team inbox, logged, nothing secret.
    const realSent = emails.length;
    await db.managedService.update({ where: { id: theirs }, data: { renewsAt: new Date(Date.now() + 5 * 86_400_000) } });
    const viaEmail = await sync.syncHostingServices({ clientIds: [client.id, other.id] });
    const teamEmail = emails.slice(realSent).find((email) => email.subject.startsWith('Hosting: '));
    expect('sync: sent through alertTeam and logged', [viaEmail.alerts.email, Boolean(teamEmail), await db.emailLog.count({ where: { template: 'hosting_sync_alert', createdAt: { gte: started } } }) >= 1], ['sent', true, true]);
    const sentText = JSON.stringify([...told, teamEmail ?? '']);
    expect('sync: the emails hold no password, token or session address', passwords.some((password) => sentText.includes(password)) || /cpsess|stand-in|WHM_API_TOKEN/.test(sentText), false);

    // The live read on a service's page gives up after its timeout.
    const liveRow = await db.hostingAccount.findUnique({ where: { managedServiceId: ours }, select: { id: true, server: true, username: true, plan: true } });
    env({ WHM_HOST: 'fake', FAKE_WHM_STATE: stateFile, FAKE_WHM_FAULT: 'slow' });
    const liveStarted = Date.now();
    const slowRead = await managed.readAccountLive(liveRow!, 1_000);
    const liveTook = Date.now() - liveStarted;
    abandonedReadEnds = liveStarted + 9_000;
    env({ WHM_HOST: 'fake', FAKE_WHM_STATE: stateFile });
    expect('live: a slow server is waited for no longer than the timeout', [slowRead.live.ok, slowRead.cache, liveTook < 3_000], [false, null, true]);

    // ── The overdue reminders the daily run emails ───────────────────────────
    // Narrowed to this check's client, with the day given, so the run is the
    // real one and the rest of the database is not touched. The emails go
    // through the captured fetch; the team is told through the stand-in.
    const reminders = await import('../src/lib/console/services/overdue-reminders');
    const { formatShortDate, businessDay } = await import('../src/lib/console/money');
    await db.invoice.update({ where: { id: unpaid.id }, data: { status: 'paid', paidMinor: BigInt(12_000) } });
    const late = await db.invoice.create({
      data: {
        number: `CHK-${tag}-2`, clientId: client.id, projectId: project.id, status: 'sent', totalMinor: BigInt(30_000), subtotalMinor: BigInt(30_000), paidMinor: BigInt(0),
        issuedAt: dayAgo(20), dueAt: dayAgo(3),
        lines: { create: { lineItemId: fee.id, label: 'Hosting and email', amountMinor: BigInt(30_000), position: 1 } },
      },
      select: { id: true, number: true },
    });
    // An overdue invoice nothing would be stopped for: no fee of a hosted service, no site.
    await db.invoice.create({
      data: { number: `CHK-${tag}-3`, clientId: client.id, status: 'sent', totalMinor: BigInt(5_000), subtotalMinor: BigInt(5_000), paidMinor: BigInt(0), issuedAt: dayAgo(20), dueAt: dayAgo(3), lines: { create: { label: 'Design work', amountMinor: BigInt(5_000), position: 1 } } },
    });
    const base0 = new Date();
    const at = (days: number) => new Date(base0.getTime() + days * 86_400_000);
    const toldBefore = told.length;
    const remindRun = (now: Date) => reminders.runOverdueReminders({ now, clientIds: [client.id], tellTeam });
    const lateNotices = () => db.overdueNotice.findMany({ where: { invoiceId: late.id }, orderBy: { givenAt: 'asc' }, select: { channel: true, automatic: true, note: true, recordedById: true } });
    const reminderEmails = () => emails.filter((email) => email.subject.includes(late.number));

    const whileOff = await remindRun(at(0));
    expect('reminders: off until an owner turns them on, and then nothing at all happens', [whileOff.on, whileOff.said, whileOff.sent, (await lateNotices()).length, reminderEmails().length], [false, 'Overdue reminders are off, so none was sent.', 0, 0, 0]);
    expect('reminders: an invoice’s page says they are off', await reminders.reminderFacts(late.id, at(0)), { on: false });
    const turnOn = (staff: typeof owner) => hostingServer.saveSuspensionNotice({ staff, days: '14', notices: '3', reminders: true });
    expect('reminders: only an owner turns them on', [(await turnOn(admin)).ok, await hostingServer.remindersOn()], [false, false]);
    expect('reminders: an owner does, and it is recorded', [(await turnOn(owner)).message, await hostingServer.remindersOn(), (await db.auditEvent.findFirst({ where: { action: 'settings.hosting_saved', actorId: owner.id }, orderBy: { createdAt: 'desc' }, select: { summary: true } }))?.summary?.endsWith('; notices now emailed automatically (were recorded by hand)')], ['Saved.', true, true]);
    expect('reminders: saved again unchanged, nothing changed', (await turnOn(owner)).message, 'Nothing changed.');

    // A project with a website on Vercel: any invoice on it counts for the website.
    const shop = await db.project.create({
      data: { clientId: client.id, name: 'Shop', slug: `check-shop-${tag}`, reference: `CHK-${tag}-S`, serviceLine: 'web' },
      select: { id: true },
    });
    const shopSite = await db.managedService.create({
      data: { clientId: client.id, projectId: shop.id, kind: 'website', label: 'Shop', hostedApps: { create: { clientId: client.id, platform: 'vercel', externalId: `prj_checkShop${tag}`, name: 'shop', status: 'active' } } },
      select: { id: true },
    });
    const running = await reminders.stopsFor({ clientId: client.id, lines: [{ lineItemId: fee.id }, { lineItemId: null }], projectId: shop.id });
    await db.hostedApp.updateMany({ where: { managedServiceId: shopSite.id }, data: { status: 'stopped', stoppedAt: new Date() } });
    const pausedShop = await reminders.stopsFor({ clientId: client.id, lines: [{ lineItemId: fee.id }], projectId: shop.id });
    await db.hostedApp.updateMany({ where: { managedServiceId: shopSite.id }, data: { status: 'removed', removedAt: new Date() } });
    await db.managedService.update({ where: { id: shopSite.id }, data: { isActive: false } });
    expect('reminders: what would be stopped, in the client’s words', [
      running,
      pausedShop,
      await reminders.stopsFor({ clientId: other.id, lines: [{ lineItemId: fee.id }], projectId: null }),
      await reminders.stopsFor({ clientId: client.id, lines: [{ lineItemId: null }], projectId: shop.id }),
    ], [[`the website and email for ${billedDomain}`, 'the website for Shop'], [`the website and email for ${billedDomain}`], [], []]);

    const firstRun = await remindRun(at(0));
    const firstEmail = reminderEmails()[0];
    expect('reminders: the first run emails the main contact, once', [firstRun.on, firstRun.sent, reminderEmails().length, firstEmail?.to, firstEmail?.subject], [true, 1, 1, main.contact.email, `Invoice ${late.number} is overdue`]);
    expect('reminders: with the amount, what stops, the day, and which notice it is', [firstEmail?.html.includes('US$300.00'), firstEmail?.html.includes(`the website and email for ${billedDomain}`), firstEmail?.html.includes(formatShortDate(at(14))), firstEmail?.html.includes('This is notice 1 of 3.'), firstEmail?.html.includes('Nothing would be deleted')], [true, true, true, true, true]);
    expect('reminders: and no username, server or password', [firstEmail?.html.includes(billedUser), /stand-in|cpsess|:2083|:2087/.test(firstEmail?.html ?? ''), passwords.some((password) => (firstEmail?.html ?? '').includes(password))], [false, false, false]);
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
    expect('reminders: and nothing was stopped by any of it', [await onServer(), (await stored())?.status, reminderEmails().length], [false, 'active', 2]);
    const pageNow = await reminders.reminderFacts(late.id, at(16));
    expect('reminders: the invoice’s page knows all were given', pageNow.on && !pageNow.standing.due && pageNow.standing.why, 'all_given');

    // Nobody to email: the team is told to reach the client another way.
    await db.overdueNotice.deleteMany({ where: { invoiceId: late.id } });
    await db.clientContact.update({ where: { id: main.contact.id }, data: { isPrimary: false } });
    const nobody = await remindRun(at(20));
    await db.clientContact.update({ where: { id: main.contact.id }, data: { isPrimary: true } });
    expect('reminders: with no main contact to email, the team is told and no notice is recorded', [nobody.sent, nobody.nobody, (await lateNotices()).length, told.slice(toldBefore).length, told[told.length - 1]?.html.includes('no main contact with an email')], [0, 1, 0, 2, true]);
    const reminderText = JSON.stringify([reminderEmails(), told.slice(toldBefore)]);
    expect('reminders: no email holds a username, a password or a session address', reminderText.includes(billedUser) || passwords.some((password) => reminderText.includes(password)) || /cpsess/.test(reminderText), false);
    await db.orgSettings.update({ where: { id: 'default' }, data: { overdueRemindersOn: false, suspendNoticeDays: 7, suspendNoticesNeeded: 1 } });

    // The route: 401 without the secret, and nothing read.
    const route = await import('../src/app/api/cron/services/route');
    const call = (authorization?: string) =>
      route.GET(new Request('http://localhost/api/cron/services', { headers: authorization === undefined ? {} : { authorization } }));
    const statusOf = async (authorization?: string) => (await call(authorization)).status;
    // No server connected for any of these: if the route ever let a call through
    // wrongly, it would read nothing from a database this check shares.
    env({ WHM_HOST: '' });
    delete process.env.CRON_SECRET;
    // A Request trims its headers; a bare object does not, so "Bearer " with nothing after it is tried too.
    const untrimmed = { headers: { get: (name: string) => (name.toLowerCase() === 'authorization' ? 'Bearer ' : null) } } as unknown as Request;
    expect('route: no CRON_SECRET set, 401 whatever is sent', [await statusOf(), await statusOf('Bearer '), await statusOf('Bearer undefined'), (await route.GET(untrimmed)).status], [401, 401, 401, 401]);
    process.env.CRON_SECRET = `check-${tag}-cron`;
    expect('route: a missing or wrong secret, 401', [await statusOf(), await statusOf('Bearer wrong'), await statusOf(`check-${tag}-cron`), await statusOf(`Bearer check-${tag}-cron-and-more`)], [401, 401, 401, 401]);
    const allowed = await call(`Bearer check-${tag}-cron`);
    const allowedBody = (await allowed.json()) as { said: string; reminders: { on: boolean | null; said: string } };
    expect('route: the right secret runs it; with no server it does nothing and says so', [allowed.status, allowedBody.said], [200, 'No hosting server is connected, so nothing was read and nothing was changed.']);
    expect('route: and the reminders, off here, say so too', [allowedBody.reminders.on, allowedBody.reminders.said], [false, 'Overdue reminders are off, so none was sent.']);
    expect('route: the secret is never logged', logged.some((line) => line.includes(`check-${tag}-cron`)), false);
    delete process.env.CRON_SECRET;
    env({ WHM_HOST: 'fake', FAKE_WHM_STATE: stateFile });

    globalThis.fetch = realFetch;
    delete process.env.RESEND_API_KEY;
  } finally {
    await settle().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, abandonedReadEnds - Date.now())));
    globalThis.fetch = realFetch;
    const clientIds = [client.id, ...(otherClientId ? [otherClientId] : [])];
    const contactIds = (await db.clientContact.findMany({ where: { clientId: { in: clientIds } }, select: { id: true } })).map((row) => row.id);
    await db.auditEvent.deleteMany({
      where: {
        OR: [
          { entityId: { in: [...serviceIds, ...contactIds] } },
          { actorId: { in: contactIds } },
          { actorId: { startsWith: `check-services-` }, createdAt: { gte: started } },
        ],
      },
    });
    // The daily read's record of what it told, written by the runs above (some dated ahead).
    await db.auditEvent.deleteMany({ where: { action: 'service.team_alerted', createdAt: { gte: started }, OR: [{ entityId: { in: serviceIds } }, { entityType: 'HostingServer' }] } });
    if (noticeFound) await db.orgSettings.update({ where: { id: 'default' }, data: noticeFound }).catch(() => undefined);
    if (restoreShop) await restoreShop().catch(() => undefined);
    await db.session.deleteMany({ where: { id: { in: sessionIds } } });
    await db.emailLog.deleteMany({ where: { OR: [{ toAddress: { endsWith: `${tag}@check.example` } }, { entityId: { in: serviceIds } }, { template: 'hosting_sync_alert', createdAt: { gte: started } }] } });
    await db.hostingAccount.deleteMany({ where: { clientId: { in: clientIds } } });
    await db.hostedApp.deleteMany({ where: { clientId: { in: clientIds } } });
    await db.managedService.deleteMany({ where: { clientId: { in: clientIds } } });
    const invoiceIds = (await db.invoice.findMany({ where: { clientId: { in: clientIds } }, select: { id: true } })).map((row) => row.id);
    await db.auditEvent.deleteMany({ where: { entityId: { in: invoiceIds } } });
    await db.payment.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
    await db.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
    await db.client.deleteMany({ where: { id: { in: clientIds } } });
    await db.$disconnect();
    process.env = savedForDb;
    rmSync(dbScratch, { recursive: true, force: true });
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
  const assistant = walk('src/lib/console/staff-agent');
  expect('assistant: its files were found', assistant.length >= 10, true);
  const banned = /from ['"](@\/lib\/console\/|\.\.?\/(\.\.\/)*)(integrations(\/[\w-]+)?|services\/(mailboxes|managed-services|accounts|domains|hosting-server|client-services|client-mailboxes|mailbox-notice|hosting-suspension|service-stop|apps|hosting-sync|overdue-reminders|registrar|storefront)|service-rules)['"]/;
  expect(
    'assistant: no file imports the server connection or the services that use it',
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
  const forbidden = (file: string) =>
    /^src\/lib\/console\/(integrations\/|services\/(mailboxes|managed-services|accounts|domains|hosting-server|client-services|client-mailboxes|mailbox-notice|hosting-suspension|service-stop|apps|hosting-sync|overdue-reminders|registrar|storefront)\.ts$|service-rules\.ts$)|^src\/components\/services\/|^src\/app\/(admin|portal)\/services\/|^src\/app\/api\/cron\//.test(file);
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
    'assistant: nothing it imports, however far down, reaches the server connection or the services pages',
    [...reached].filter(([file]) => forbidden(file)).map(([file, via]) => `${file} (from ${via})`),
    [],
  );
  const brief = readFileSync('src/lib/console/portal-brief.ts', 'utf8');
  expect('assistant: the portal brief knows the services, from its own reading', /SERVICES WE HOST OR MANAGE/.test(brief) && /db\.managedService\.findMany/.test(brief), true);
  expect('assistant: and is never given a mailbox list, a username or a password', /listMailboxes|username: true|passwordHash|mailboxes: \{/.test(brief), false);
  const names = assistant.flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/^\s{2}name: '([a-z_]+)',$/gm)].map((match) => match[1]!));
  expect('assistant: nothing it can call names a mailbox, cPanel or an account', names.filter((name) => /mailbox|cpanel|whm|hosting_account|service|suspend/.test(name)), []);

  const readers = walk('src').filter((file) => /WHM_API_TOKEN/.test(readFileSync(file, 'utf8')) && /process\.env/.test(readFileSync(file, 'utf8')) && /process\.env(\.WHM_API_TOKEN|\[['"]WHM_API_TOKEN)/.test(readFileSync(file, 'utf8')));
  expect('token: read only in integrations/whm.ts', readers, ['src/lib/console/integrations/whm.ts']);
  const clientFiles = walk('src').filter((file) => /^['"]use client['"]/m.test(readFileSync(file, 'utf8')));
  expect('token: no client component imports the connection', clientFiles.filter((file) => /integrations/.test(readFileSync(file, 'utf8'))), []);
}

// ── The daily read's secret is optional in a production build ──────────────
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
  expect('cron: the daily read is scheduled once a day', cron.filter((job) => job.path === '/api/cron/services').map((job) => /^\d+ \d+ \* \* \*$/.test(job.schedule)), [true]);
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

// ── Nothing secret was logged ────────────────────────────────────────────────
{
  const all = logged.join('\n');
  expect('log: something was logged on failure, so this case means something', logged.length > 5, true);
  expect('log: never the token', all.includes(config.token) || all.includes('secret-token-value'), false);
  expect('log: never a password the server echoed', all.includes('SECRETFROMSERVER99'), false);
  expect('log: never a password we sent', all.includes('Pw3456789012345678ab'), false);
  expect('log: never a password the server repeated', all.includes('Echo5678901234567890'), false);
  expect('log: never a session address', /cpsess\d|RFw6/.test(all), false);
}

Object.assign(console, realConsole);
if (failures.length > 0) {
  console.error(`Services check failed, ${failures.length} of ${count}:`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(
  `Services check passed: ${count} cases. Addresses, usernames and passwords follow the rules; every call to the server is a POST with the token in its header only; each failure is read one way; nothing secret is logged; the assistants cannot reach any of it.`,
);
