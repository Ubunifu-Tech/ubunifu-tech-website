/**
 * Buying at the registrar: a new domain, a renewal, and whether a domain
 * renews by itself. A purchase charges our card and cannot be undone, so
 * this checks who can start one, what must be agreed first, what is sent,
 * and that nothing else in the code can send it.
 *
 * The rules first. Then what the console says to the registrar, to a
 * stand-in for fetch. Then whole purchases against the database and
 * fake-godaddy.ts, on a client made for the check and removed after it, and
 * skipped, saying so, when there is no database. Then what the code may not
 * do. Nothing here contacts a registrar.
 *
 * Run with: npm run check:domain-orders
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** `server-only` throws on import outside Next; an empty module stands in for it, as in the other checks. */
const requireFromHere = createRequire(import.meta.url);
function standIn(name: string, exports: object) {
  const path = requireFromHere.resolve(name);
  requireFromHere.cache[path] = Object.assign(new (requireFromHere('node:module').Module)(path), { filename: path, loaded: true, exports });
}
standIn('server-only', {});

const rules = await import('../src/lib/console/domain-order-rules');
const purchases = await import('../src/lib/console/integrations/godaddy-purchases');
const accounts = await import('../src/lib/console/integrations/godaddy-accounts');
const godaddy = await import('../src/lib/console/integrations/godaddy');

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
const realFetch = globalThis.fetch;

// ── The rules ───────────────────────────────────────────────────────────────
{
  expect('years: the ones offered', ['1', 2, '3', '5'].map((value) => rules.readYears(value)), [1, 2, 3, 5]);
  expect('years: nothing else', ['0', '4', '10', '1.5', '', 'two', null].map((value) => rules.readYears(value)), [null, null, null, null, null, null, null]);

  const usd = (minor: number) => ({ minor, currency: 'USD' });
  expect('price: an ordinary one is fine', rules.priceProblem(usd(919), 0), null);
  expect('price: the ceiling itself is fine', rules.priceProblem(usd(rules.ORDER_CEILING_MINOR), 0), null);
  expect('price: over the ceiling is refused', rules.priceProblem(usd(rules.ORDER_CEILING_MINOR + 1), 0) !== null, true);
  expect('price: a premium fee is refused', rules.priceProblem(usd(919), 1) !== null, true);
  expect('price: another currency is refused', rules.priceProblem({ minor: 919, currency: 'EUR' }, 0) !== null, true);
  expect('price: none is refused', [rules.priceProblem(usd(0), 0) !== null, rules.priceProblem(usd(9.5), 0) !== null], [true, true]);

  expect('search: a whole name', rules.readSearch(' HTTPS://www.Mwanga-Cafe.com/ '), { ok: true, domain: 'mwanga-cafe.com', word: 'mwanga-cafe' });
  expect('search: a bare word has no name to check', rules.readSearch('mwangacafe'), { ok: true, domain: null, word: 'mwangacafe' });
  expect('search: nothing, a space, or too long', [rules.readSearch('  ').ok, rules.readSearch('my cafe').ok, rules.readSearch(`${'a'.repeat(101)}.com`).ok], [false, false, false]);

  const now = new Date('2026-12-17T10:00:00Z');
  const order = (seconds: number, status: 'quoted' | 'submitted' = 'quoted', token: string | null = 'q') => ({ status, quoteToken: token, quoteExpiresAt: new Date(now.getTime() + seconds * 1000) });
  expect('quote: usable with time left', rules.quoteUsable(order(120), now), true);
  expect('quote: not in its last seconds, or after', [rules.quoteUsable(order(15), now), rules.quoteUsable(order(-1), now)], [false, false]);
  expect('quote: not once sent, or with no token', [rules.quoteUsable(order(120, 'submitted'), now), rules.quoteUsable(order(120, 'quoted', null), now)], [false, false]);

  const consent = (agreed: boolean, typed: string) => rules.consentProblem({ agreed, typed, domain: 'mwangacafe.com' })?.field ?? null;
  expect('consent: typed and ticked', consent(true, ' MwangaCafe.com '), null);
  expect('consent: the wrong name', consent(true, 'mwangacafe.co'), 'typed');
  expect('consent: nothing typed', consent(true, ''), 'typed');
  expect('consent: not ticked', consent(false, 'mwangacafe.com'), 'agreed');
}

// ── What is sent ────────────────────────────────────────────────────────────
type Call = { method: string; url: string; body: string | null; once: string | null; as?: string };
function stub(answers: Response[]): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const as = headers.get('x-shopper-id');
    calls.push({ method: init?.method ?? 'GET', url: String(input), body: typeof init?.body === 'string' ? init.body : null, once: headers.get('idempotency-key'), ...(as ? { as } : {}) });
    const answer = answers.shift();
    if (!answer) throw new Error('unexpected call');
    return answer;
  }) as typeof fetch;
  return calls;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const BASE = 'https://api.godaddy.com/v3/domains';
const agreedAt = new Date('2026-12-17T10:00:00.000Z');
const KEY = '0f6f3c1e-6f0e-4b53-9c59-6f8f0d1c2a3b';
try {
  env({ GODADDY_ACCESS_TOKEN: undefined, GODADDY_ENV: undefined, VERCEL_ENV: undefined, FAKE_GODADDY_FAULT: undefined });
  let calls = stub([]);
  expect('no token: a purchase says so', await purchases.buyRegistration({ token: 'q', domain: 'a.com', period: 1, agreedAt, agreementTypes: [], once: KEY }), { ok: false, problem: 'not_configured' });
  expect('no token: nothing is sent', calls.length, 0);

  env({ GODADDY_ACCESS_TOKEN: 'pat-for-the-check-0123456789' });
  calls = stub([
    json(200, {
      quoteToken: 'qt_1',
      expiresAt: '2026-12-17T10:10:00Z',
      domain: 'a.com',
      period: 2,
      available: true,
      price: { currencyCode: 'USD', value: 2078 },
      renewalPrice: { currencyCode: 'USD', value: 1159 },
      resolved: { registrantSummary: { name: 'Ubunifu Tech' }, autoRenew: true, privacy: false },
      requiredAgreements: [{ agreementType: 'DNRA', title: 'Domain Name Registration Agreement', url: 'https://example.com/dnra' }],
    }),
  ]);
  const quote = await purchases.quoteRegistration('a.com', 2);
  expect('quote: one POST of the name and the years, with no key', calls, [{ method: 'POST', url: `${BASE}/registration-quotes`, body: JSON.stringify({ domain: 'a.com', period: 2 }), once: null }]);
  expect('quote: read', quote.ok && [quote.value.token, quote.value.price, quote.value.fees, quote.value.agreements.map((row) => row.type), quote.value.expiresAt.toISOString()], ['qt_1', { minor: 2078, currency: 'USD' }, 0, ['DNRA'], '2026-12-17T10:10:00.000Z']);
  calls = stub([json(200, { domain: 'a.com', period: 1, available: false })]);
  expect('quote: a taken name is said to be taken', await purchases.quoteRegistration('a.com', 1), { ok: false, problem: 'unavailable' });
  calls = stub([json(200, { quoteToken: 'qt_1', domain: 'a.com', period: 1, available: true })]);
  expect('quote: an answer with no price is not believed', await purchases.quoteRegistration('a.com', 1), { ok: false, problem: 'unreachable' });

  calls = stub([json(202, { registrationId: 'reg_1', status: 'EXECUTING' })]);
  const bought = await purchases.buyRegistration({ token: 'qt_1', domain: 'a.com', period: 2, agreedAt, agreementTypes: ['DNRA'], once: KEY });
  expect('register: one POST, the quote, the moment agreed, and the key', calls, [
    {
      method: 'POST',
      url: `${BASE}/registrations`,
      body: JSON.stringify({ quoteToken: 'qt_1', domain: 'a.com', period: 2, consent: { agreedAt: '2026-12-17T10:00:00.000Z', agreementTypes: ['DNRA'] } }),
      once: KEY,
    },
  ]);
  expect('register: accepted is not finished', bought.ok && [bought.value.id, bought.value.status], ['reg_1', 'pending']);
  calls = stub([json(200, { registrationId: 'reg_1', status: 'COMPLETED', expiresAt: '2028-12-17T10:00:05Z' })]);
  const done = await purchases.readRegistration('reg_1');
  expect('register: read again until done', [calls[0]?.method, calls[0]?.url, done.ok && done.value.status, done.ok && done.value.expiresAt?.toISOString()], ['GET', `${BASE}/registrations/reg_1`, 'completed', '2028-12-17T10:00:05.000Z']);
  calls = stub([json(409, { name: 'QUOTE_EXPIRED', message: 'The quote has expired.' })]);
  const late = await purchases.buyRegistration({ token: 'qt_1', domain: 'a.com', period: 2, agreedAt, agreementTypes: ['DNRA'], once: KEY });
  expect('register: a refusal carries the registrar’s reason', late.ok === false && [late.problem, late.code], ['conflict', 'QUOTE_EXPIRED']);
  expect('register: a refusal is not sent again', calls.length, 1);

  calls = stub([json(202, { renewalId: 'ren_1', status: 'EXECUTING' })]);
  await purchases.buyRenewal({ token: 'qt_2', domain: 'a.com', period: 1, agreedAt, once: KEY });
  expect('renew: one POST, the quote, the moment agreed, and the key', calls, [
    { method: 'POST', url: `${BASE}/renewals`, body: JSON.stringify({ quoteToken: 'qt_2', domain: 'a.com', period: 1, consent: { agreedAt: '2026-12-17T10:00:00.000Z' } }), once: KEY },
  ]);
  calls = stub([json(202, {})]);
  expect('auto-renew: said', await purchases.setAutoRenew('a.com', false, KEY), { ok: true, value: null });
  expect('auto-renew: one POST, the bare word, and a key', calls, [{ method: 'POST', url: `${BASE}/domain-names/a.com/auto-renew`, body: 'false', once: KEY }]);

  // In a customer's account.
  calls = stub([json(200, { domain: 'a.com', period: 1, available: false })]);
  await purchases.quoteRegistration('a.com', 1, '700000123');
  expect('account: a quote names the customer account in one header', [calls[0]?.as, calls[0]?.url], ['700000123', `${BASE}/registration-quotes`]);
  calls = stub([json(202, { registrationId: 'reg_2', status: 'EXECUTING' })]);
  await purchases.buyRegistration({ token: 'qt_1', domain: 'a.com', period: 1, agreedAt, agreementTypes: ['DNRA'], once: KEY, as: '700000123' });
  expect('account: so does the purchase, with its key', [calls[0]?.as, calls[0]?.once], ['700000123', KEY]);
  calls = stub([json(200, { registrationId: 'reg_2', status: 'EXECUTING' })]);
  await purchases.readRegistration('reg_2', '700000123');
  expect('account: and reading it again', calls[0]?.as, '700000123');
  calls = stub([json(202, {})]);
  await purchases.setAutoRenew('a.com', true, KEY, '700000123');
  expect('account: and auto-renew', calls[0]?.as, '700000123');
  calls = stub([json(200, {})]);
  await godaddy.listDnsRecords('a.com', '700000123');
  expect('account: and its DNS records', calls[0]?.as, '700000123');
  calls = stub([]);
  expect('account: a number that is not one is never sent', [await purchases.quoteRegistration('a.com', 1, '12 34'), await godaddy.getRegistrarDomain('a.com', '../x'), calls.length], [{ ok: false, problem: 'invalid' }, { ok: false, problem: 'invalid' }, 0]);
  calls = stub([json(200, { quoteToken: 'q', domain: 'a.com', period: 1, available: false })]);
  await purchases.quoteRegistration('a.com', 1);
  expect('account: with none, no header at all', 'as' in calls[0]!, false);

  calls = stub([json(200, { shopperId: '700000123', customerId: 'c-1' })]);
  const opened = await accounts.createCustomerAccount({ email: 'amina@example.com', firstName: 'Amina', lastName: 'Mwanga', password: 'pw-for-the-check-1A!' });
  expect('account: made with one POST, no key and no customer header', [calls.length, calls[0]?.method, calls[0]?.url, calls[0]?.once, 'as' in calls[0]!], [1, 'POST', 'https://api.godaddy.com/v1/shoppers/subaccount', null, false]);
  expect('account: what is sent', JSON.parse(calls[0]!.body!), { email: 'amina@example.com', password: 'pw-for-the-check-1A!', nameFirst: 'Amina', nameLast: 'Mwanga' });
  expect('account: its number comes back, and never the password', [opened.ok && opened.value.shopperId, JSON.stringify(opened).includes('pw-for-the-check')], ['700000123', false]);
  calls = stub([json(200, { shopperId: 'not-a-number' })]);
  expect('account: an answer with no number is not believed', await accounts.createCustomerAccount({ email: 'a@example.com', firstName: 'A', lastName: 'B', password: 'pw-for-the-check-1A!' }), { ok: false, problem: 'unreachable' });
  calls = stub([json(200, { shopperId: '700000999', email: 'x@example.com', nameFirst: 'X', nameLast: 'Y' })]);
  expect('account: reading one checks it is the one asked for', [await accounts.getCustomerAccount('700000123'), calls[0]?.url], [{ ok: false, problem: 'unreachable' }, 'https://api.godaddy.com/v1/shoppers/700000123']);
} finally {
  globalThis.fetch = realFetch;
  process.env = { ...savedEnv };
}

// ── Whole purchases, against the database and the stand-in ──────────────────
await (async () => {
  if (!process.env.DATABASE_URL) {
    console.log('Domain orders check: the purchase cases were SKIPPED, there is no DATABASE_URL. Set one to run them.');
    return;
  }
  process.env.CONSOLE_SESSION_SECRET ||= `check-domain-orders-${Date.now()}`;
  standIn('next/navigation', { redirect: () => undefined, notFound: () => undefined });
  standIn('next/headers', { headers: async () => ({ get: () => null }), cookies: async () => ({ get: () => undefined }) });

  const { db } = await import('../src/lib/db');
  try {
    await db.$queryRaw`select 1`;
  } catch {
    console.log('Domain orders check: the purchase cases were SKIPPED, the database did not answer.');
    return;
  }
  const orders = await import('../src/lib/console/services/domain-orders');
  const clientAccounts = await import('../src/lib/console/services/registrar-accounts');
  const registrar = await import('../src/lib/console/services/registrar');
  const { PERMISSION_KEYS } = await import('../src/lib/console/permissions');

  const started = new Date();
  const tag = `chk${Date.now().toString(36)}`;
  const person = (role: 'owner' | 'admin' | 'member', permissions: readonly string[]) => ({
    id: `check-orders-${role}-${tag}`,
    email: `${role}.${tag}@check.example`,
    name: `Check ${role}`,
    role,
    title: null,
    permissions: [...permissions] as (typeof PERMISSION_KEYS)[number][],
  });
  const owner = person('owner', PERMISSION_KEYS);
  const admin = person('admin', PERMISSION_KEYS);
  const member = person('member', PERMISSION_KEYS.filter((key) => key !== 'services'));

  const scratch = mkdtempSync(join(tmpdir(), 'check-domain-orders-'));
  const client = await db.client.create({ data: { name: `Check Orders ${tag}`, slug: `check-orders-${tag}` }, select: { id: true } });
  const second = await db.client.create({ data: { name: `Check Orders Other ${tag}`, slug: `check-orders-other-${tag}` }, select: { id: true } });
  const clientIds = [client.id, second.id];
  try {
    env({ GODADDY_ACCESS_TOKEN: 'fake', FAKE_GODADDY_STATE: join(scratch, 'fake-godaddy.json'), FAKE_GODADDY_FAULT: undefined, GODADDY_ENV: undefined, VERCEL_ENV: undefined, PROTECTED_DOMAINS: undefined });
    const fault = (name?: string) => env({ FAKE_GODADDY_FAULT: name });
    const row = (id: string) => db.domainOrder.findUniqueOrThrow({ where: { id } });
    const servicesFor = (domain: string) => db.managedService.findMany({ where: { clientId: client.id, kind: 'domain', identifier: domain } });
    const quoteFor = async (domain: string, years: string | number = 1) => {
      const quoted = await orders.quoteNewDomain({ staff: owner, clientId: client.id, domain, years });
      if (!quoted.ok) throw new Error(`no quote for ${domain}: ${quoted.message}`);
      return quoted.orderId;
    };

    // Looking.
    const name = `${tag}-cafe.com`;
    expect('find: not without the permission', (await orders.findDomains(member, name)).ok, false);
    const found = await orders.findDomains(admin, name);
    expect('find: the name asked for comes first, free, with a price', found.ok && [found.exact, found.offers[0]?.domain, found.offers[0]?.available, found.offers[0]?.price, found.offers[0]?.blocked], [name, name, true, { minor: 919, currency: 'USD' }, null]);
    const taken = await orders.findDomains(admin, `taken-${tag}.com`);
    expect('find: a taken name is shown as taken', taken.ok && [taken.offers[0]?.available, taken.offers[0]?.blocked], [false, null]);
    const premium = await orders.findDomains(admin, `premium-${tag}.com`);
    expect('find: a premium name is marked, not offered', premium.ok && premium.offers[0]?.blocked, 'Premium');
    expect('find: looking keeps nothing', await db.domainOrder.count({ where: { clientId: client.id } }), 0);

    // The client's own account at the registrar.
    const who = { firstName: 'Amina', lastName: 'Mwanga', email: `amina.${tag}@check.example` };
    const noAccount = await orders.quoteNewDomain({ staff: owner, clientId: client.id, domain: name, years: 1 });
    expect('account: with none, no price is asked for', [noAccount.ok, /no account at the registrar/.test(noAccount.message)], [false, true]);
    expect('account: an admin cannot make one', (await clientAccounts.openClientAccount({ staff: admin, clientId: client.id, ...who })).ok, false);
    expect('account: not without a name or with a bad email', [(await clientAccounts.openClientAccount({ staff: owner, clientId: client.id, ...who, firstName: ' ' })).ok, (await clientAccounts.openClientAccount({ staff: owner, clientId: client.id, ...who, email: 'amina' })).ok], [false, false]);
    fault('not_reseller');
    const notAllowed = await clientAccounts.openClientAccount({ staff: owner, clientId: client.id, ...who });
    expect('account: an account of ours that is no reseller is told so, and nothing is kept', [notAllowed.ok, /reseller/.test(notAllowed.message), (await db.client.findUniqueOrThrow({ where: { id: client.id } })).registrarShopperId], [false, true, null]);
    fault('unreachable');
    expect('account: no answer keeps nothing', [(await clientAccounts.openClientAccount({ staff: owner, clientId: client.id, ...who })).ok, (await db.client.findUniqueOrThrow({ where: { id: client.id } })).registrarShopperId], [false, null]);
    fault();
    expect('account: an owner makes it', (await clientAccounts.openClientAccount({ staff: owner, clientId: client.id, ...who })).ok, true);
    const withAccount = await db.client.findUniqueOrThrow({ where: { id: client.id } });
    const shopperId = withAccount.registrarShopperId!;
    expect('account: its number, email and day are kept', [/^\d{1,10}$/.test(shopperId), withAccount.registrarAccountEmail, Boolean(withAccount.registrarAccountAt)], [true, who.email, true]);
    expect('account: not a second one', (await clientAccounts.openClientAccount({ staff: owner, clientId: client.id, ...who, email: `other.${tag}@check.example` })).ok, false);
    const seen = await clientAccounts.clientAccount(admin, client.id);
    expect('account: shown to staff who manage services, changed by owners', [seen?.account?.shopperId, seen?.mayChange, await clientAccounts.clientAccount(member, client.id)], [shopperId, false, null]);
    expect('account: one number is never tied to two clients', (await clientAccounts.linkClientAccount({ staff: owner, clientId: second.id, shopperId })).ok, false);
    expect('account: a number we have no customer for is not tied', (await clientAccounts.linkClientAccount({ staff: owner, clientId: second.id, shopperId: '123' })).ok, false);
    expect('account: nor one that is not a number', (await clientAccounts.linkClientAccount({ staff: owner, clientId: second.id, shopperId: '12a' })).ok, false);
    const opening = await db.auditEvent.findFirst({ where: { entityId: client.id, action: 'client.registrar_account_opened' }, select: { actorId: true, summary: true } });
    expect('account: making it is in Activity under the owner', [opening?.actorId, (opening?.summary ?? '').includes(shopperId)], [owner.id, true]);
    expect('account: the password is kept nowhere', [/password/i.test(JSON.stringify(withAccount)), /password/i.test(opening?.summary ?? ''), /password/i.test(readFileSync(join(scratch, 'fake-godaddy.json'), 'utf8'))], [false, false, false]);

    // A price.
    expect('quote: an admin cannot ask', (await orders.quoteNewDomain({ staff: admin, clientId: client.id, domain: name, years: 1 })).ok, false);
    expect('quote: nor someone without the permission', (await orders.quoteNewDomain({ staff: member, clientId: client.id, domain: name, years: 1 })).ok, false);
    expect('quote: not a taken name', (await orders.quoteNewDomain({ staff: owner, clientId: client.id, domain: `taken-${tag}.com`, years: 1 })).ok, false);
    expect('quote: not a premium name', (await orders.quoteNewDomain({ staff: owner, clientId: client.id, domain: `premium-${tag}.com`, years: 1 })).ok, false);
    expect('quote: not one of our own domains', (await orders.quoteNewDomain({ staff: owner, clientId: client.id, domain: 'shop.ubunifutech.com', years: 1 })).ok, false);
    expect('quote: not for four years', (await orders.quoteNewDomain({ staff: owner, clientId: client.id, domain: name, years: 4 })).ok, false);
    expect('quote: not for a client that is not there', (await orders.quoteNewDomain({ staff: owner, clientId: 'nobody', domain: name, years: 1 })).ok, false);
    fault('no_card');
    expect('quote: not with no card on the account', (await orders.quoteNewDomain({ staff: owner, clientId: client.id, domain: name, years: 1 })).ok, false);
    fault();
    expect('quote: a refusal keeps nothing', await db.domainOrder.count({ where: { clientId: client.id } }), 0);

    const first = await quoteFor(name, 2);
    const held = await row(first);
    expect('quote: kept, with its price and whose name', [held.status, held.kind, held.period, held.priceMinor, held.currency, held.agreedAt, held.externalId, Boolean(held.quoteToken), held.registrant, held.shopperId], ['quoted', 'register', 2, 919 + 1159, 'USD', null, null, true, 'Amina Mwanga', shopperId]);
    expect('quote: buys nothing', (await servicesFor(name)).length, 0);

    // Agreeing.
    const agree = (staff: typeof owner, orderId: string, agreed = true, typed = name, now?: Date) => orders.agreeAndBuy({ staff, orderId, agreed, typed, now });
    expect('buy: an admin cannot', (await agree(admin, first)).ok, false);
    expect('buy: not without the tick', (await agree(owner, first, false)).ok, false);
    expect('buy: not without the name typed', (await agree(owner, first, true, 'something-else.com')).ok, false);
    expect('buy: not after the price ran out', (await agree(owner, first, true, name, new Date(held.quoteExpiresAt.getTime() + 1000))).ok, false);
    expect('buy: every refusal leaves it unsent', [(await row(first)).status, (await row(first)).agreedAt], ['quoted', null]);

    const both = await Promise.all([agree(owner, first), agree(owner, first)]);
    expect('buy: two clicks at once, one purchase', both.filter((result) => result.ok).length, 1);
    const boughtRow = await row(first);
    expect('buy: bought, and when and by whom is kept', [boughtRow.status, boughtRow.agreedById, Boolean(boughtRow.agreedAt), Boolean(boughtRow.externalId), boughtRow.quoteToken], ['completed', owner.id, true, true, null]);
    const made = await servicesFor(name);
    expect('buy: the domain becomes one service, at the registrar', [made.length, made[0]?.provider, made[0]?.id === boughtRow.serviceId, Boolean(made[0]?.renewsAt)], [1, 'GoDaddy', true, true]);
    expect('buy: it sits in the client’s account, not ours', [made[0]?.registrarShopperId, (await godaddy.getRegistrarDomain(name, shopperId)).ok, await godaddy.getRegistrarDomain(name)], [shopperId, true, { ok: false, problem: 'not_found' }]);
    const shown = await registrar.registrarView(admin, { ...made[0]!, kind: 'domain' });
    expect('buy: its page reads it there, and a DNS record is added there', [shown.kind, (await registrar.addDnsRecord({ staff: admin, serviceId: made[0]!.id, type: 'A', name: 'www', data: '76.76.21.21', ttl: '3600', priority: '' })).ok, (await godaddy.listDnsRecords(name, shopperId)).ok], ['held', true, true]);
    expect('buy: not a second time', (await agree(owner, first)).ok, false);
    expect('buy: a name already a service gets no new price', (await orders.quoteNewDomain({ staff: owner, clientId: client.id, domain: name, years: 1 })).ok, false);
    const written = await db.auditEvent.findMany({ where: { OR: [{ entityId: first }, { entityId: boughtRow.serviceId! }] }, select: { action: true, actorId: true } });
    expect(
      'buy: agreeing and the purchase are both in Activity, under the owner',
      ['domain_order.registration_agreed', 'service.domain_registered'].map((action) => written.find((event) => event.action === action)?.actorId),
      [owner.id, owner.id],
    );

    // The registrar says no, or says nothing.
    const refused = `${tag}-refused.com`;
    const refusedId = await quoteFor(refused);
    fault('declined');
    expect('declined: said', (await agree(owner, refusedId, true, refused)).ok, false);
    fault();
    expect('declined: marked not bought, with no service', [(await row(refusedId)).status, Boolean((await row(refusedId)).failure), (await servicesFor(refused)).length], ['failed', true, 0]);

    const slow = `${tag}-slow.com`;
    const slowId = await quoteFor(slow);
    fault('pending');
    const waiting = await agree(owner, slowId, true, slow);
    expect('pending: accepted, not finished, no service yet', [waiting.ok, (await row(slowId)).status, (await servicesFor(slow)).length], [true, 'submitted', 0]);
    expect('pending: no second price while it is going', (await orders.quoteNewDomain({ staff: owner, clientId: client.id, domain: slow, years: 1 })).ok, false);
    fault();
    expect('pending: not checked without the permission', (await orders.checkOrder({ staff: member, orderId: slowId })).ok, false);
    expect('pending: an admin checking again finishes it', [(await orders.checkOrder({ staff: admin, orderId: slowId })).ok, (await row(slowId)).status, (await servicesFor(slow)).length], [true, 'completed', 1]);

    const silent = `${tag}-silent.com`;
    const silentId = await quoteFor(silent);
    fault('unreachable');
    const unanswered = await agree(owner, silentId, true, silent);
    const silentRow = await row(silentId);
    expect('no answer: said, and kept as sent with the moment agreed', [unanswered.ok, silentRow.status, Boolean(silentRow.agreedAt), silentRow.externalId], [false, 'submitted', true, null]);
    fault();
    expect('no answer: an admin checking again sends nothing', [(await orders.checkOrder({ staff: admin, orderId: silentId })).ok, (await row(silentId)).status, (await servicesFor(silent)).length], [true, 'submitted', 0]);
    expect('no answer: the owner checking again sends the same purchase, once', [(await orders.checkOrder({ staff: owner, orderId: silentId })).ok, (await row(silentId)).status, (await servicesFor(silent)).length], [true, 'completed', 1]);

    // Renewing.
    const service = made[0]!;
    const before = service.renewsAt!;
    expect('renew: an admin cannot ask', (await orders.quoteDomainRenewal({ staff: admin, serviceId: service.id, years: 1 })).ok, false);
    const renewal = await orders.quoteDomainRenewal({ staff: owner, serviceId: service.id, years: 1 });
    const renewalId = renewal.ok ? renewal.orderId : '';
    const renewalRow = await row(renewalId);
    expect('renew: a price is kept, with the date before and after', [renewalRow.kind, renewalRow.priceMinor, renewalRow.serviceId, renewalRow.shopperId, renewalRow.expiresAfter!.getTime() > renewalRow.expiresBefore!.getTime()], ['renew', 1159, service.id, shopperId, true]);
    expect('renew: asking moves nothing', (await db.managedService.findUniqueOrThrow({ where: { id: service.id } })).renewsAt?.getTime(), before.getTime());
    expect('renew: not without the name typed', (await agree(owner, renewalId, true, '')).ok, false);
    expect('renew: bought', (await agree(owner, renewalId)).ok, true);
    const after = await db.managedService.findUniqueOrThrow({ where: { id: service.id } });
    expect('renew: the date moves on a year, and no second service is made', [after.renewsAt!.getUTCFullYear() - before.getUTCFullYear(), (await servicesFor(name)).length], [1, 1]);
    const other = await db.managedService.create({ data: { clientId: client.id, kind: 'domain', label: `elsewhere-${tag}.com`, identifier: `elsewhere-${tag}.com` }, select: { id: true } });
    expect('renew: not a domain that is not in our account', (await orders.quoteDomainRenewal({ staff: owner, serviceId: other.id, years: 1 })).ok, false);

    // Auto-renew.
    expect('auto-renew: an admin cannot change it', (await orders.setDomainAutoRenew({ staff: admin, serviceId: service.id, on: false })).ok, false);
    expect('auto-renew: an owner turns it off, and our record follows', [(await orders.setDomainAutoRenew({ staff: owner, serviceId: service.id, on: false })).ok, (await db.managedService.findUniqueOrThrow({ where: { id: service.id } })).autoRenew], [true, false]);
    fault('no_scope');
    expect('auto-renew: a token that may not is told so, and our record stays', [(await orders.setDomainAutoRenew({ staff: owner, serviceId: service.id, on: true })).ok, (await db.managedService.findUniqueOrThrow({ where: { id: service.id } })).autoRenew], [false, false]);
    const scopeId = await quoteFor(`${tag}-scope.com`).catch(() => null);
    expect('a token that may not buy gets no price', scopeId, null);
    fault();

    // The pages.
    expect('page: an order is not shown without the permission', await orders.orderView(member, first, new Date()), null);
    const view = await orders.orderView(admin, first, new Date());
    expect('page: an admin sees it and may not buy', view && [view.status, view.mayBuy, view.agreedBy !== undefined], ['completed', false, true]);
    expect('page: the list is what was agreed to, never a bare price', (await orders.ordersAgreed(admin, {}, 50)).some((line) => (line.status as string) === 'quoted'), false);

    env({ VERCEL_ENV: 'production' });
    const prodId = await db.domainOrder.create({
      data: { kind: 'register', domain: `${tag}-prod.com`, period: 1, clientId: client.id, shopperId, priceMinor: 919, currency: 'USD', agreements: [], quoteToken: 'q', quoteExpiresAt: new Date(Date.now() + 600_000), idempotencyKey: `${tag}-prod-key-0000000000`, quotedById: owner.id },
      select: { id: true },
    });
    expect('production: with the stand-in, nothing is bought', [(await agree(owner, prodId.id, true, `${tag}-prod.com`)).ok, (await row(prodId.id)).status], [false, 'quoted']);
    env({ VERCEL_ENV: undefined });

    // A client buying for themselves, in the portal.
    const own = await import('../src/lib/console/services/client-domain-orders');
    const contact = (clientId: string, label: string, isPrimary = true) => ({ id: `check-orders-contact-${label}-${tag}`, email: `${label}.${tag}@check.example`, name: 'Neema Mushi', clientId, clientName: 'Check', isActivated: true, isPrimary });
    const main = contact(second.id, 'main');
    const colleague = contact(second.id, 'colleague', false);
    const stranger = contact(client.id, 'stranger');
    const theirs = `${tag}-duka.com`;
    expect('portal: on, with no account yet', (({ on, hasAccount, maySpend }) => [on, hasAccount, maySpend])(await own.clientShop(main)), [true, false, true]);
    expect('portal: a search shows only names that are free', await (async () => {
      const free = await own.clientFind(main, theirs);
      const gone = await own.clientFind(main, `taken-${tag}.com`);
      return [free.ok && free.offers[0]?.domain, free.ok && free.offers[0]?.priceMinor, gone.ok && gone.taken, gone.ok && gone.offers.some((offer) => offer.domain === `taken-${tag}.com`)];
    })(), [theirs, 919, true, false]);
    expect('portal: no price before the account is set up', (await own.clientQuoteNew({ contact: main, domain: theirs, years: 1 })).ok, false);
    expect('portal: only the main contact sets it up', [(await own.clientOpenAccount(colleague)).ok, (await db.client.findUniqueOrThrow({ where: { id: second.id } })).registrarShopperId], [false, null]);
    expect('portal: the main contact sets it up, in their own name', (await own.clientOpenAccount(main)).ok, true);
    const theirAccount = await db.client.findUniqueOrThrow({ where: { id: second.id } });
    const madeBy = await db.auditEvent.findFirst({ where: { entityId: second.id, action: 'client.registrar_account_opened' }, select: { actorType: true, actorId: true } });
    expect('portal: the account is theirs, and Activity says who made it', [Boolean(theirAccount.registrarShopperId), theirAccount.registrarShopperId === shopperId, theirAccount.registrarAccountEmail, madeBy], [true, false, main.email, { actorType: 'client_contact', actorId: main.id }]);
    expect('portal: a colleague cannot ask a price', (await own.clientQuoteNew({ contact: colleague, domain: theirs, years: 1 })).ok, false);
    fault('no_card');
    const cardless = await own.clientQuoteNew({ contact: main, domain: theirs, years: 1 });
    expect('portal: with no card on their account, they are sent to add one', [cardless.ok, !cardless.ok && cardless.needsCard, /registrar|godaddy|ubunifu/i.test(cardless.message)], [false, true, false]);
    fault('refused');
    const pRefused = await own.clientQuoteNew({ contact: main, domain: theirs, years: 1 });
    expect('portal: what staff would be told is not told to a client', [pRefused.ok, /godaddy|token|credential|account/i.test(pRefused.message)], [false, false]);
    fault();
    const asked = await own.clientQuoteNew({ contact: main, domain: theirs, years: 1 });
    if (!asked.ok) throw new Error(`no quote for ${theirs}: ${asked.message}`);
    const theirOrder = await row(asked.orderId);
    expect('portal: the price is held in their own account, under their name', [theirOrder.status, theirOrder.clientId, theirOrder.shopperId, theirOrder.placedBy, theirOrder.quotedById, theirOrder.registrant], ['quoted', second.id, theirAccount.registrarShopperId, 'client', main.id, 'Neema Mushi']);
    expect('portal: another client cannot see it, agree to it or check it', [await own.clientOrderView(stranger, asked.orderId, new Date()), (await own.clientAgree({ contact: stranger, orderId: asked.orderId, agreed: true, typed: theirs })).ok, (await own.clientCheck({ contact: stranger, orderId: asked.orderId })).ok, (await row(asked.orderId)).status], [null, false, false, 'quoted']);
    expect('portal: nor can a client agree to an order staff made in our own account', await (async () => {
      const ours = await db.domainOrder.create({
        data: { kind: 'register', domain: `${tag}-ours.com`, period: 1, clientId: second.id, priceMinor: 919, currency: 'USD', agreements: [], quoteToken: 'q', quoteExpiresAt: new Date(Date.now() + 600_000), idempotencyKey: `${tag}-ours-key-0000000000`, quotedById: owner.id },
        select: { id: true },
      });
      return [(await own.clientAgree({ contact: main, orderId: ours.id, agreed: true, typed: `${tag}-ours.com` })).ok, (await row(ours.id)).status];
    })(), [false, 'quoted']);
    expect('portal: a colleague can look but not buy', [(await own.clientOrderView(colleague, asked.orderId, new Date()))?.mayBuy, (await own.clientAgree({ contact: colleague, orderId: asked.orderId, agreed: true, typed: theirs })).ok], [false, false]);
    expect('portal: not without the tick, nor without the name typed', [(await own.clientAgree({ contact: main, orderId: asked.orderId, agreed: false, typed: theirs })).ok, (await own.clientAgree({ contact: main, orderId: asked.orderId, agreed: true, typed: 'other.com' })).ok, (await row(asked.orderId)).agreedAt], [false, false, null]);
    const pBought = await own.clientAgree({ contact: main, orderId: asked.orderId, agreed: true, typed: theirs });
    const pDone = await row(asked.orderId);
    const theirService = await db.managedService.findFirst({ where: { clientId: second.id, kind: 'domain', identifier: theirs } });
    expect('portal: the main contact buys, and the domain is theirs', [pBought.ok, pDone.status, pDone.agreedById, pDone.placedBy, theirService?.registrarShopperId, theirService?.registrant], [true, 'completed', main.id, 'client', theirAccount.registrarShopperId, 'Neema Mushi']);
    const agreedBy = await db.auditEvent.findFirst({ where: { entityId: asked.orderId, action: 'domain_order.registration_agreed' }, select: { actorType: true, actorId: true } });
    expect('portal: Activity says the client agreed, not staff', agreedBy, { actorType: 'client_contact', actorId: main.id });
    expect('portal: their purchases list it, and nobody else’s', [(await own.clientOrders(main)).some((order) => order.id === asked.orderId), (await own.clientOrders(stranger)).some((order) => order.id === asked.orderId)], [true, false]);

    // Renewing and auto-renew, on their own domain only.
    const someoneElses = (await servicesFor(name))[0];
    expect('portal: controls only on a domain in their own account', [await own.clientDomainControls(main, theirService!.id), someoneElses ? await own.clientDomainControls(main, someoneElses.id) : null], [{ autoRenew: theirService!.autoRenew, maySpend: true }, null]);
    if (someoneElses) {
      expect('portal: no price on another client’s domain, and its auto-renew stays', [(await own.clientQuoteRenewal({ contact: main, serviceId: someoneElses.id, years: 1 })).ok, (await own.clientSetAutoRenew({ contact: main, serviceId: someoneElses.id, on: !someoneElses.autoRenew })).ok, (await db.managedService.findUniqueOrThrow({ where: { id: someoneElses.id } })).autoRenew], [false, false, someoneElses.autoRenew]);
    }
    const kept = await db.managedService.create({ data: { clientId: second.id, kind: 'domain', label: `${tag}-kept.com`, identifier: `${tag}-kept.com`, provider: 'GoDaddy' }, select: { id: true } });
    expect('portal: nor on a domain of theirs that sits in our account', [(await own.clientQuoteRenewal({ contact: main, serviceId: kept.id, years: 1 })).ok, await own.clientDomainControls(main, kept.id)], [false, null]);
    const again = await own.clientQuoteRenewal({ contact: main, serviceId: theirService!.id, years: 1 });
    expect('portal: a renewal is priced, then pBought by the main contact', [again.ok, again.ok && (await own.clientAgree({ contact: main, orderId: again.orderId, agreed: true, typed: theirs })).ok, again.ok && (await row(again.orderId)).status], [true, true, 'completed']);
    expect('portal: a colleague cannot change auto-renew, the main contact can', [(await own.clientSetAutoRenew({ contact: colleague, serviceId: theirService!.id, on: !theirService!.autoRenew })).ok, (await own.clientSetAutoRenew({ contact: main, serviceId: theirService!.id, on: !theirService!.autoRenew })).ok, (await db.managedService.findUniqueOrThrow({ where: { id: theirService!.id } })).autoRenew], [false, true, !theirService!.autoRenew]);

    // Mailboxes on a domain.
    const mail = await import('../src/lib/console/services/registrar-mailboxes');
    const boxTyped = { serviceId: theirService!.id, local: 'info', firstName: 'Neema', lastName: 'Mushi', agreed: false };
    const boxes = async () => (await own.clientMailboxes(main, theirService!.id))?.mailboxes.map((box) => [box.address, box.status]);
    expect('mailbox: a domain in their own account starts with none, and only the main contact may add', [await boxes(), (await own.clientMailboxes(main, theirService!.id))?.mayAdd, (await own.clientMailboxes(colleague, theirService!.id))?.mayAdd], [[], true, false]);
    expect('mailbox: not shown for another client’s domain, nor one in our account', [someoneElses ? await own.clientMailboxes(main, someoneElses.id) : null, await own.clientMailboxes(main, kept.id)], [null, null]);
    expect('mailbox: a colleague cannot add one', (await own.clientAddMailbox({ contact: colleague, ...boxTyped, agreed: true })).ok, false);
    expect('mailbox: nor anyone on another client’s domain', someoneElses ? (await own.clientAddMailbox({ contact: main, ...boxTyped, serviceId: someoneElses.id, agreed: true })).ok : false, false);
    const asked1 = await own.clientAddMailbox({ contact: main, ...boxTyped });
    expect('mailbox: a trial that renews by itself is said in words first, and nothing is made', [asked1.ok, !asked1.ok && asked1.field, !asked1.ok && /card on the account is charged/.test(asked1.consent?.[0] ?? ''), await boxes()], [false, 'agreed', true, []]);
    expect('mailbox: a bad address is refused before the registrar is asked', [(await own.clientAddMailbox({ contact: main, ...boxTyped, local: 'info@x.com', agreed: true })).ok, (await own.clientAddMailbox({ contact: main, ...boxTyped, local: 'in fo', agreed: true })).ok, (await own.clientAddMailbox({ contact: main, ...boxTyped, firstName: ' ', agreed: true })).ok], [false, false, false]);
    fault('unreachable');
    const noAnswer = await own.clientAddMailbox({ contact: main, ...boxTyped, agreed: true });
    expect('mailbox: no answer makes nothing, and a client is not told why in our words', [noAnswer.ok, /registrar|godaddy|token/i.test(noAnswer.message)], [false, false]);
    fault();
    expect('mailbox: the main contact agrees and it is made', [(await own.clientAddMailbox({ contact: main, ...boxTyped, agreed: true })).ok, await boxes()], [true, [[`info@${theirs}`, 'EXECUTING']]]);
    expect('mailbox: a moment later it is ready', await boxes(), [[`info@${theirs}`, 'COMPLETED']]);
    const boxAdded = await db.auditEvent.findFirst({ where: { entityId: theirService!.id, action: 'service.mailbox_added' }, select: { actorType: true, actorId: true, summary: true } });
    expect('mailbox: Activity says who added it and what they agreed to', [boxAdded?.actorType, boxAdded?.actorId, /FREETRIAL_AUTORENEW/.test(boxAdded?.summary ?? '')], ['client_contact', main.id, true]);
    expect('mailbox: the same address is not made twice', [(await own.clientAddMailbox({ contact: main, ...boxTyped, agreed: true })).ok, (await boxes())?.length], [false, 1]);
    expect('mailbox: a second fits the trial', (await own.clientAddMailbox({ contact: main, ...boxTyped, local: 'sales', agreed: true })).ok, true);
    const noRoom = await own.clientAddMailbox({ contact: main, ...boxTyped, local: 'accounts', agreed: true });
    expect('mailbox: with no room left, they are told a plan is needed', [noRoom.ok, !noRoom.ok && noRoom.needsPlan, (await boxes())?.length], [false, true, 2]);
    expect('mailbox: staff who manage services see them, others do not', [(await mail.mailboxList(admin, theirService!.id))?.mailboxes.length, await mail.mailboxList(member, theirService!.id)], [2, null]);
    expect('mailbox: only an owner adds one in the console', [(await mail.addMailbox({ staff: admin, ...boxTyped, local: 'team', agreed: true })).ok, (await mail.addMailbox({ staff: member, ...boxTyped, local: 'team', agreed: true })).ok], [false, false]);
    expect('mailbox: nothing is made on one of our own domains', await (async () => {
      const ours = await db.managedService.create({ data: { clientId: second.id, kind: 'domain', label: 'ours', identifier: 'ubunifutech.com', provider: 'GoDaddy' }, select: { id: true } });
      return [await mail.mailboxList(owner, ours.id), (await mail.addMailbox({ staff: owner, ...boxTyped, serviceId: ours.id, agreed: true })).ok];
    })(), [null, false]);

    // The shop: an email plan, hosting, a certificate, in their own account.
    const shop = await import('../src/lib/console/services/shop-orders');
    const offers = await own.clientShopOffers(main);
    const plan = offers?.offers.find((offer) => offer.variantId === 'email-essentials:12mo');
    expect('shop: what is sold is listed with prices, for the domains in their own account', [plan?.price, plan?.kind, plan?.needsDomain, offers?.domains, offers?.offers.some((offer) => offer.variantId === 'hosting-ultimateapi:36mo')], ['US$23.88', 'email', true, [theirs], false]);
    expect('shop: a client with no account is shown nothing', await own.clientShopOffers(contact('nobody', 'nobody')), null);
    const choose = (who: typeof main, variantId = 'email-essentials:12mo', domain = theirs) => own.clientStartShopOrder({ contact: who, variantId, domain });
    expect('shop: a colleague cannot choose', (await choose(colleague)).ok, false);
    expect('shop: not for a domain that is not theirs, nor something not sold, nor over the ceiling', [(await choose(main, 'email-essentials:12mo', name)).ok, (await choose(main, 'email-nothing:12mo')).ok, (await choose(main, 'hosting-ultimateapi:36mo')).ok, await db.shopOrder.count({ where: { clientId: second.id } })], [false, false, false, 0]);
    const chosen = await choose(main);
    if (!chosen.ok) throw new Error(`no shop order: ${chosen.message}`);
    const shopRow = (id: string) => db.shopOrder.findUniqueOrThrow({ where: { id } });
    const held1 = await shopRow(chosen.orderId);
    expect('shop: choosing holds a price in their own account and buys nothing', [held1.status, held1.shopperId, held1.placedBy, held1.totalMinor, held1.currency, held1.domain, held1.kind, held1.agreedAt, held1.externalId, Boolean(held1.sessionId)], ['open', theirAccount.registrarShopperId, 'client', 2388, 'USD', theirs, 'email', null, null, true]);
    expect('shop: another client cannot see it, agree to it or check it', [await own.clientShopOrderView(stranger, chosen.orderId), (await own.clientAgreeShopOrder({ contact: stranger, orderId: chosen.orderId, agreed: true })).ok, (await own.clientCheckShopOrder({ contact: stranger, orderId: chosen.orderId })).ok], [null, false, false]);
    expect('shop: a colleague can look but not buy', [(await own.clientShopOrderView(colleague, chosen.orderId))?.mayBuy, (await own.clientAgreeShopOrder({ contact: colleague, orderId: chosen.orderId, agreed: true })).ok], [false, false]);
    expect('shop: not without the tick', [(await own.clientAgreeShopOrder({ contact: main, orderId: chosen.orderId, agreed: false })).ok, (await shopRow(chosen.orderId)).status], [false, 'open']);
    fault('no_card');
    const cardlessShop = await own.clientAgreeShopOrder({ contact: main, orderId: chosen.orderId, agreed: true });
    expect('shop: with no card on their account they are sent to add one, and the order stays open', [cardlessShop.ok, !cardlessShop.ok && cardlessShop.needsCard, (await shopRow(chosen.orderId)).status], [false, true, 'open']);
    fault('pending');
    const hung = await own.clientAgreeShopOrder({ contact: main, orderId: chosen.orderId, agreed: true });
    const shopWaiting = await shopRow(chosen.orderId);
    expect('shop: agreeing is written down first, and no answer leaves it to be checked', [hung.ok, shopWaiting.status, shopWaiting.agreedById, Boolean(shopWaiting.agreedAt)], [false, 'submitted', main.id, true]);
    expect('shop: it cannot be agreed to twice', (await own.clientAgreeShopOrder({ contact: main, orderId: chosen.orderId, agreed: true })).ok, false);
    fault();
    expect('shop: a colleague checking again sends nothing', [(await own.clientCheckShopOrder({ contact: colleague, orderId: chosen.orderId })).ok, (await shopRow(chosen.orderId)).status], [false, 'submitted']);
    const finished = await own.clientCheckShopOrder({ contact: main, orderId: chosen.orderId });
    const bought1 = await shopRow(chosen.orderId);
    const planService = bought1.serviceId ? await db.managedService.findUnique({ where: { id: bought1.serviceId } }) : null;
    expect('shop: the main contact checking again completes it, under the same key', [finished.ok, bought1.status, /^\d+$/.test(bought1.externalId ?? ''), bought1.sessionId], [true, 'completed', true, null]);
    expect('shop: what was bought is one of their services', [planService?.kind, planService?.clientId, planService?.identifier, planService?.registrarShopperId, await db.managedService.count({ where: { clientId: second.id, kind: 'email' } })], ['email', second.id, theirs, theirAccount.registrarShopperId, 1]);
    const shopAudit = await db.auditEvent.findMany({ where: { OR: [{ entityId: chosen.orderId }, { entityId: bought1.serviceId ?? '' }] }, select: { action: true, actorType: true, actorId: true }, orderBy: { createdAt: 'asc' } });
    expect('shop: Activity says the client agreed and what was bought', shopAudit.map((row) => [row.action, row.actorType, row.actorId]), [['shop_order.agreed', 'client_contact', main.id], ['shop_order.bought', 'client_contact', main.id]]);
    expect('shop: checking a finished order does nothing more', [(await own.clientCheckShopOrder({ contact: main, orderId: chosen.orderId })).ok, await db.managedService.count({ where: { clientId: second.id, kind: 'email' } })], [true, 1]);
    expect('shop: the plan makes room for the mailbox that did not fit', [(await own.clientAddMailbox({ contact: main, ...boxTyped, local: 'accounts', agreed: false })).ok, (await boxes())?.length], [true, 3]);
    const cert = await choose(main, 'ssl-standard:12mo');
    fault('declined');
    const turnedDown = cert.ok ? await own.clientAgreeShopOrder({ contact: main, orderId: cert.orderId, agreed: true }) : null;
    fault();
    expect('shop: a declined card buys nothing and says so', [turnedDown?.ok, turnedDown?.message, cert.ok && (await shopRow(cert.orderId)).status, await db.managedService.count({ where: { clientId: second.id, kind: 'ssl' } })], [false, 'The card on the account was declined. Nothing was bought.', 'failed', 0]);
    expect('shop: in the console only an owner chooses or agrees', [(await shop.startShopOrder({ staff: admin, clientId: second.id, variantId: 'ssl-standard:12mo', domain: theirs })).ok, (await shop.startShopOrder({ staff: member, clientId: second.id, variantId: 'ssl-standard:12mo', domain: theirs })).ok, cert.ok && (await shop.agreeShopOrder({ staff: admin, orderId: cert.orderId, agreed: true })).ok], [false, false, false]);
    const byOwner = await shop.startShopOrder({ staff: owner, clientId: second.id, variantId: 'hosting-economyapi:12mo', domain: theirs });
    expect('shop: an owner buys for a client, in the client’s account', [byOwner.ok, byOwner.ok && (await shop.agreeShopOrder({ staff: owner, orderId: byOwner.orderId, agreed: true })).ok, byOwner.ok && (await shopRow(byOwner.orderId)).status, await db.managedService.count({ where: { clientId: second.id, kind: 'hosting', registrarShopperId: theirAccount.registrarShopperId } })], [true, true, 'completed', 1]);
    env({ VERCEL_ENV: 'production' });
    const prodShop = await db.shopOrder.create({ data: { clientId: second.id, shopperId: theirAccount.registrarShopperId!, variantId: 'ssl-standard:12mo', title: 'Standard SSL', kind: 'ssl', domain: theirs, totalMinor: 6999, currency: 'USD', sessionId: 'cs_x', idempotencyKey: `${tag}-shop-prod-key`, startedById: owner.id }, select: { id: true } });
    expect('shop: in production, with the stand-in, nothing is bought', [(await shop.agreeShopOrder({ staff: owner, orderId: prodShop.id, agreed: true })).ok, (await shopRow(prodShop.id)).status], [false, 'open']);
    env({ VERCEL_ENV: undefined });
  } finally {
    const serviceIds = (await db.managedService.findMany({ where: { clientId: { in: clientIds } }, select: { id: true } })).map((service) => service.id);
    const orderIds = (await db.domainOrder.findMany({ where: { clientId: { in: clientIds } }, select: { id: true } })).map((order) => order.id);
    await db.auditEvent.deleteMany({ where: { OR: [{ entityId: { in: [...serviceIds, ...orderIds, ...clientIds] } }, { actorId: { startsWith: 'check-orders-' }, createdAt: { gte: started } }] } });
    const shopOrderIds = (await db.shopOrder.findMany({ where: { clientId: { in: clientIds } }, select: { id: true } })).map((order) => order.id);
    await db.auditEvent.deleteMany({ where: { entityId: { in: shopOrderIds } } });
    await db.shopOrder.deleteMany({ where: { clientId: { in: clientIds } } });
    await db.domainOrder.deleteMany({ where: { clientId: { in: clientIds } } });
    await db.managedService.deleteMany({ where: { clientId: { in: clientIds } } });
    await db.client.deleteMany({ where: { id: { in: clientIds } } });
    await db.$disconnect();
    rmSync(scratch, { recursive: true, force: true });
    process.env = { ...savedEnv };
  }
})();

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
  const importing = (pattern: RegExp) => files.filter(({ text }) => pattern.test(text)).map(({ file }) => file).sort();
  const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  expect('only the order service imports the calls that spend', importing(/from ['"][^'"]*godaddy-purchases['"]/), ['src/lib/console/services/domain-orders.ts']);
  expect('only the accounts service imports the calls that make an account', importing(/from ['"][^'"]*godaddy-accounts['"]/), ['src/lib/console/services/registrar-accounts.ts']);
  expect('only the purchase forms’ actions, the page that finds a name and the portal’s own service import the accounts service', importing(/from ['"][^'"]*services\/registrar-accounts['"]/), ['src/app/admin/services/domains/actions.ts', 'src/app/admin/services/domains/page.tsx', 'src/lib/console/services/client-domain-orders.ts']);
  const accountsService = strip(readFileSync('src/lib/console/services/registrar-accounts.ts', 'utf8'));
  for (const name of ['openClientAccount', 'linkClientAccount']) {
    expect(`${name}: the owner is asked for first`, new RegExp(`export async function ${name}\\([^\\n]*\\n\\s*if \\(!isOwner\\(input\\.staff\\)\\)`).test(accountsService), true);
  }
  expect('the password made for an account goes to the registrar and nowhere else', (accountsService.match(/\bpassword\b/g) ?? []).length, 2);
  expect('only the accounts service writes a client’s account number', files.filter(({ file, text }) => /registrarShopperId: (?!true|order|as\b|null|\{ not: null \})/.test(strip(text)) && !/^src\/lib\/console\/services\/(registrar-accounts|domain-orders)\.ts$/.test(file)).map(({ file }) => file), []);
  expect(
    'only the purchase forms’ actions, the staff pages and the portal’s own service import the order service',
    importing(/from ['"][^'"]*services\/domain-orders['"]/),
    [
      'src/app/admin/services/[id]/page.tsx',
      'src/app/admin/services/domains/actions.ts',
      'src/app/admin/services/domains/orders/[id]/page.tsx',
      'src/app/admin/services/domains/page.tsx',
      'src/app/admin/services/page.tsx',
      'src/lib/console/services/client-domain-orders.ts',
    ],
  );
  expect('only the mailbox service imports the calls that make a mailbox', importing(/from ['"][^'"]*godaddy-email['"]/), ['src/lib/console/services/registrar-mailboxes.ts']);
  expect(
    'the mailbox service is reached from the console’s service page and its actions, and the portal’s own service',
    importing(/from ['"][^'"]*services\/registrar-mailboxes['"]/),
    ['src/app/admin/services/[id]/page.tsx', 'src/app/admin/services/domains/actions.ts', 'src/lib/console/services/client-domain-orders.ts'],
  );
  expect('only the shop service imports the calls that buy in the shop', importing(/from ['"][^'"]*godaddy-shopping['"]/), ['src/lib/console/services/shop-orders.ts']);
  expect('the shop service is reached only by the portal’s own service', importing(/from ['"][^'"]*services\/shop-orders['"]/), ['src/lib/console/services/client-domain-orders.ts']);
  {
    const shopService = strip(readFileSync('src/lib/console/services/shop-orders.ts', 'utf8'));
    for (const name of ['startShopOrder', 'agreeShopOrder']) {
      expect(`${name}: the owner is asked for first`, new RegExp(`export async function ${name}\\([^\\n]*\\n\\s*if \\(!isOwner\\(input\\.staff\\)\\)`).test(shopService), true);
    }
    expect('a checkout is completed in one place, send', [(shopService.match(/await completeCheckout\(/g) ?? []).length, /async function send\([\s\S]*?await completeCheckout\(/.test(shopService)], [1, true]);
    expect('send is reached from an agreement, and from checking again', (shopService.match(/\bsend\(/g) ?? []).length, 3);
    expect('agreeing in the shop is written down before anything is sent', /status: 'submitted', agreedAt: now, agreedById: by\.id[\s\S]*?recordAudit\([\s\S]*?return send\(/.test(shopService), true);
    expect('only the shop service writes a shop order', files.filter(({ file, text }) => /shopOrder\.(create|update|updateMany|upsert|delete|deleteMany)\b/.test(text) && file !== 'src/lib/console/services/shop-orders.ts').map(({ file }) => file), []);
    expect('what skips the owner check in the shop is imported only by the portal’s own service', files.filter(({ text }) => /\b(startShopFor|agreeShopFor|checkShopFor)\b/.test(strip(text))).map(({ file }) => file).sort(), ['src/lib/console/services/client-domain-orders.ts', 'src/lib/console/services/shop-orders.ts']);
    const shopActions = strip(readFileSync('src/app/portal/services/shop/actions.ts', 'utf8'));
    expect('portal: every shop action finds who is signed in itself', [(shopActions.match(/export async function \w+Action\(/g) ?? []).length, (shopActions.match(/const contact = await clientForAction\(\);\n\s*if \(!contact\) return signedOut;/g) ?? []).length], [3, 3]);
  }
  {
    const mailService = strip(readFileSync('src/lib/console/services/registrar-mailboxes.ts', 'utf8'));
    expect('addMailbox: the owner is asked for first', /export async function addMailbox\([^\n]*\n\s*if \(!isOwner\(input\.staff\)\)/.test(mailService), true);
    expect('a mailbox is made in one place, after the consent is ticked', [(mailService.match(/await createMailbox\(/g) ?? []).length, /!input\.agreed\) return[\s\S]*?await createMailbox\(/.test(mailService)], [1, true]);
    expect('what skips the owner check for a mailbox is imported only by the portal’s own service', files.filter(({ text }) => /\b(addMailboxFor|mailboxesFor)\b/.test(strip(text))).map(({ file }) => file).sort(), ['src/lib/console/services/client-domain-orders.ts', 'src/lib/console/services/registrar-mailboxes.ts']);
  }
  const pages = files.filter(({ file, text }) => /page\.tsx$/.test(file) && /services\/domain-orders/.test(text));
  expect('the pages read from it and never buy', pages.filter(({ text }) => /\b(agreeAndBuy|quoteNewDomain|quoteDomainRenewal|setDomainAutoRenew|checkOrder)\b/.test(text)).map(({ file }) => file), []);
  expect('only the order service writes an order', files.filter(({ file, text }) => /domainOrder\.(create|update|updateMany|upsert|delete|deleteMany)\b/.test(text) && file !== 'src/lib/console/services/domain-orders.ts').map(({ file }) => file), []);

  const service = strip(readFileSync('src/lib/console/services/domain-orders.ts', 'utf8'));
  const body = (name: string) => service.slice(service.indexOf(`export async function ${name}(`)).split(/\nexport |\n\/\/ ──/)[0] ?? '';
  for (const name of ['quoteNewDomain', 'quoteDomainRenewal', 'agreeAndBuy', 'setDomainAutoRenew']) {
    expect(`${name}: the owner is asked for first`, /^[^{]*\{[^{}]*\}\): Promise<[^\n]*\{\n\s*if \(!isOwner\(input\.staff\)\)/.test(body(name)), true);
  }
  // Each of those hands on to a function that asks nobody: who may call it is settled by its two callers.
  expect(
    'what skips the owner check is imported only by the portal’s own service',
    files.filter(({ text }) => /\b(quoteNewFor|quoteRenewalFor|agreeFor|autoRenewFor|checkFor|openAccountFor)\b/.test(strip(text))).map(({ file }) => file).sort(),
    ['src/lib/console/services/client-domain-orders.ts', 'src/lib/console/services/domain-orders.ts', 'src/lib/console/services/registrar-accounts.ts'],
  );
  expect('a new name is never priced without the client’s own account', /if \(!client\.registrarShopperId\) return[\s\S]*?await quoteRegistration\(domain, years, as\)/.test(body('quoteNewFor')), true);
  expect('the calls that buy are made in one place, send', [(service.match(/await buyRegistration\(/g) ?? []).length, (service.match(/await buyRenewal\(/g) ?? []).length, /async function send\([\s\S]*?await buyRegistration\([\s\S]*?await buyRenewal\(/.test(service)], [1, 1, true]);
  expect('send is reached from an owner’s agreement, and from an owner checking again', (service.match(/\bsend\(/g) ?? []).length, 3);
  expect('agreeing is written down before anything is sent', /status: 'submitted', agreedAt: now, agreedById: by\.id, placedBy: by\.type[\s\S]*?recordAudit\([\s\S]*?return send\(/.test(body('agreeFor')), true);
  expect('checking again sends only for an owner', /resend: isOwner\(input\.staff\)/.test(body('checkOrder')) && /settle\(order, undefined, input\.resend\)/.test(body('checkFor')), true);
  expect('a view of an order never sends', /settle\(order\);/.test(body('orderViewFor')), true);

  const reach = /services\/(client-)?domain-orders|services\/registrar-accounts|services\/registrar-mailboxes|services\/shop-orders|godaddy-purchases|godaddy-accounts|godaddy-email|godaddy-shopping|domains\/DomainForms|domains\/actions|shop\/ShopForms|shop\/actions|services\/AddMailbox/;
  expect('schedule: no cron route reaches a purchase', files.filter(({ file, text }) => /^src\/app\/api\//.test(file) && reach.test(text)).map(({ file }) => file), []);
  // A client buys for themselves, in their own account, through one service that takes only who is signed in.
  const portal = files.filter(({ file }) => /^src\/app\/portal\//.test(file));
  expect('portal: nothing for clients reaches the staff service, the accounts service or the registrar', portal.filter(({ text }) => /services\/domain-orders|services\/registrar-accounts|services\/registrar-mailboxes|services\/shop-orders|integrations\/|admin\/services/.test(text)).map(({ file }) => file), []);
  expect(
    'portal: the client’s own service is reached from the domain screens only',
    importing(/from ['"][^'"]*services\/client-domain-orders['"]/),
    [
      'src/app/portal/services/[id]/page.tsx',
      'src/app/portal/services/domains/actions.ts',
      'src/app/portal/services/domains/orders/[id]/page.tsx',
      'src/app/portal/services/domains/page.tsx',
      'src/app/portal/services/page.tsx',
      'src/app/portal/services/shop/actions.ts',
      'src/app/portal/services/shop/orders/[id]/page.tsx',
      'src/app/portal/services/shop/page.tsx',
    ],
  );
  const own = strip(readFileSync('src/lib/console/services/client-domain-orders.ts', 'utf8'));
  expect('portal: no function takes a client from the request', /clientId: (?!contact\.clientId|input\.contact\.clientId)/.test(own), false);
  const ownBody = (name: string) => own.slice(own.indexOf(`export async function ${name}(`)).split(/\nexport /)[0] ?? '';
  for (const name of ['clientOpenAccount', 'clientQuoteNew', 'clientQuoteRenewal', 'clientAgree', 'clientSetAutoRenew', 'clientAddMailbox', 'clientStartShopOrder', 'clientAgreeShopOrder']) {
    expect(`portal: ${name} asks for the main contact first`, /\{\n\s*if \(!maySpend\((input\.)?contact\)\) return/.test(ownBody(name)), true);
  }
  expect('portal: every action finds who is signed in itself', (() => {
    const actions = strip(readFileSync('src/app/portal/services/domains/actions.ts', 'utf8'));
    const made = (actions.match(/export async function \w+Action\(/g) ?? []).length;
    return [made, (actions.match(/const contact = await clientForAction\(\);\n\s*if \(!contact\) return signedOut;/g) ?? []).length];
  })(), [7, 7]);
  expect('portal: no screen for clients names the registrar', portal.filter(({ text }) => /godaddy/i.test(text)).map(({ file }) => file), []);
  const assistant = walk('src/lib/console/staff-agent').map((file) => ({ file, text: readFileSync(file, 'utf8') }));
  expect('assistant: its files were found', assistant.length >= 10, true);
  expect('assistant: no file reaches a purchase', assistant.filter(({ text }) => reach.test(text) || /domain-order-rules|domainOrder\b/.test(text)).map(({ file }) => file), []);

  const forms = strip(readFileSync('src/app/admin/services/domains/DomainForms.tsx', 'utf8'));
  expect('the form that buys asks for the name typed and the box ticked', [/name="typed"/.test(forms), /name="agreed"/.test(forms)], [true, true]);
  const actions = strip(readFileSync('src/app/admin/services/domains/actions.ts', 'utf8'));
  expect('every action asks who is signed in', [(actions.match(/export async function \w+Action/g) ?? []).length, (actions.match(/const staff = await staffForAction\(\);\n\s*if \(!staff\) return signedOut;/g) ?? []).length], [8, 8]);
}

if (failures.length > 0) {
  console.error(`Domain orders check failed, ${failures.length} of ${count}:`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(
  `Domain orders check passed: ${count} cases. A purchase at the registrar starts only from an owner, or from a client’s main contact for their own client, who typed the domain and ticked the box, on a price still held and under the ceiling; a new name is bought in the client’s own account at the registrar; that moment is written down first; one key makes a second sending buy nothing; a client reaches only their own account, orders and domains; a mailbox is made only by an owner or the client’s main contact, after the trial’s renewal is agreed to in words; an email plan, hosting or a certificate is bought only in the client’s own account, after the box is ticked, with the same ceiling and one key; no schedule or assistant reaches any of it.`,
);
