import 'server-only';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * A stand-in for the registrar's API, for a laptop and for the checks. Like
 * fake-vercel.ts it stands in for fetch, not for the client: it answers each
 * call integrations/godaddy.ts makes in the shapes GoDaddy's Domains v3
 * contract gives (developer.godaddy.com/openapi/domains-v3.json, read on
 * 16 December 2026), so the code that reads a real answer is the code that
 * runs. It knows only those calls: list domains, one domain, a zone's DNS
 * records listed, added, replaced and removed, and what
 * godaddy-purchases.ts asks: whether a name is free, suggestions, a quote
 * for a registration or a renewal, the purchase and its record, and
 * auto-renew. Nothing is charged, since there is nothing to charge.
 *
 * Names it treats specially: one starting "taken" is never free, one
 * starting "premium" carries a one-off fee, and anything outside .com,
 * .net, .org, .co and .africa is a TLD it does not sell.
 *
 * It starts with three domains and keeps what is done to it in a file
 * (FAKE_GODADDY_STATE, by default .next/fake-godaddy.json). Delete the file
 * to start again.
 *
 * FAKE_GODADDY_FAULT makes it misbehave: `unreachable` (no answer at all),
 * `refused` (the token is turned away with a 401), `no_scope` (reads work,
 * every change answers 403), `busy` (429 with no body, as the real one
 * does), `slow` (every answer takes eight seconds), `no_card` (a quote is
 * refused because the account has no payment method), `declined` (a
 * purchase is accepted and then fails), `pending` (a purchase never
 * finishes). Several can be given, separated by commas.
 *
 * Chosen by GODADDY_ACCESS_TOKEN="fake". Never in production: godaddy.ts
 * refuses it there, and so does this file.
 */

export const FAKE_GODADDY_FAULTS = ['unreachable', 'refused', 'no_scope', 'busy', 'slow', 'no_card', 'declined', 'pending', 'not_reseller', 'no_plan'] as const;
export type FakeGodaddyFault = (typeof FAKE_GODADDY_FAULTS)[number];
const SLOW_MS = 8_000;

/** The faults named in FAKE_GODADDY_FAULT that this stand-in knows. */
export function readGodaddyFaults(value: string | undefined): FakeGodaddyFault[] {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part): part is FakeGodaddyFault => (FAKE_GODADDY_FAULTS as readonly string[]).includes(part));
}

export function defaultGodaddyStateFile(): string {
  return process.env.FAKE_GODADDY_STATE?.trim() || join(process.cwd(), '.next', 'fake-godaddy.json');
}

type FakeRecord = { recordId: string; name: string; type: string; data: string; ttl: number; priority?: number };
type FakeDomain = {
  domain: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  autoRenew: boolean;
  privacy: boolean;
  transferLock: boolean;
  nameServers: string[];
  records: FakeRecord[];
  /** The customer account that holds it. Absent: our own account. */
  shopper?: string;
};
type FakeQuote = { token: string; kind: 'register' | 'renew'; domain: string; period: number; value: number; expiresAt: string; used: boolean; shopper?: string };
type FakePurchase = { id: string; kind: 'register' | 'renew'; key: string; domain: string; period: number; status: string; expiresAt?: string; polls: number; shopper?: string };
type FakeShopper = { shopperId: string; customerId: string; email: string; nameFirst: string; nameLast: string; externalId?: number };
type FakeState = {
  version: 1;
  nextId: number;
  domains: Record<string, FakeDomain>;
  quotes?: Record<string, FakeQuote>;
  purchases?: Record<string, FakePurchase>;
  shoppers?: Record<string, FakeShopper>;
  mailboxes?: Record<string, FakeMailbox>;
  checkouts?: Record<string, FakeCheckout>;
  /** Mailboxes a bought email plan allows on a domain, on top of the trial. */
  seats?: Record<string, number>;
};
type FakeCheckout = { id: string; key: string; variantId: string; input?: Record<string, unknown>; status: string; orderId?: string; completeKey?: string; shopper?: string };
/** What the shop sells besides domains: [product id, product, variant id, variant, price, renewal, needs a domain, mailboxes it allows]. */
const SHOP: [string, string, string, string, number, number, boolean, number][] = [
  ['email-essentials', 'Professional Email', 'email-essentials:12mo', '5 mailboxes, 1 year', 2388, 4788, true, 5],
  ['email-essentials', 'Professional Email', 'email-essentials:36mo', '5 mailboxes, 3 years', 6444, 4788, true, 5],
  ['email-plus', 'Professional Email Plus', 'email-plus:12mo', '25 mailboxes, 1 year', 4788, 8388, true, 25],
  ['hosting-economyapi', 'Economy Hosting', 'hosting-economyapi:12mo', '1 website, 1 year', 7188, 11988, true, 0],
  ['hosting-deluxeapi', 'Deluxe Hosting', 'hosting-deluxeapi:12mo', '10 websites, 1 year', 11988, 17988, true, 0],
  ['ssl-standard', 'Standard SSL', 'ssl-standard:12mo', '1 website, 1 year', 6999, 9999, true, 0],
  ['hosting-ultimateapi', 'Ultimate Hosting', 'hosting-ultimateapi:36mo', 'Unlimited websites, 3 years', 46764, 62964, true, 0],
];
type FakeMailbox = { mailboxId: string; emailAddress: string; firstName: string; lastName: string; status: string; createdAt: string; key: string; shopper?: string; polls: number };
/** How many mailboxes the trial that comes with a domain allows. */
const TRIAL_MAILBOXES = 2;

/** What a year costs, in cents: [the first year, each later year]. */
const PRICES: Record<string, [number, number]> = {
  com: [919, 1159],
  net: [1299, 1499],
  org: [799, 1199],
  co: [1999, 2999],
  africa: [1499, 1899],
};
const QUOTE_MINUTES = 15;
const tldOf = (domain: string) => domain.slice(domain.indexOf('.') + 1);
const usd = (value: number) => ({ currencyCode: 'USD', value });

const OWN_SERVERS = ['ns01.domaincontrol.com', 'ns02.domaincontrol.com'];

function initialState(): FakeState {
  let id = 0;
  const record = (name: string, type: string, data: string, ttl = 3600, priority?: number): FakeRecord => ({
    recordId: `rec_fake${String((id += 1)).padStart(6, '0')}`,
    name,
    type,
    data,
    ttl,
    ...(priority === undefined ? {} : { priority }),
  });
  const own = () => [
    record('@', 'NS', OWN_SERVERS[0]!),
    record('@', 'NS', OWN_SERVERS[1]!),
    record('@', 'SOA', `Primary nameserver: ${OWN_SERVERS[0]}`),
  ];
  const domains: FakeDomain[] = [
    {
      // The seed's client, Nifuate Tanzania Adventures, has a domain service for this name.
      domain: 'nifuatetanzania.com',
      status: 'ACTIVE',
      expiresAt: '2027-09-21T10:02:10Z',
      createdAt: '2023-09-21T10:02:10Z',
      autoRenew: true,
      privacy: true,
      transferLock: true,
      nameServers: OWN_SERVERS,
      records: [
        ...own(),
        record('@', 'A', '76.76.21.21', 600),
        record('www', 'CNAME', 'cname.vercel-dns.com'),
        record('@', 'MX', 'mx1.titan.email', 3600, 10),
        record('@', 'MX', 'mx2.titan.email', 3600, 20),
        record('@', 'TXT', 'v=spf1 include:spf.titan.email ~all'),
        record('_dmarc', 'TXT', 'v=DMARC1; p=none'),
      ],
    },
    {
      domain: 'mwangabakery.com',
      status: 'ACTIVE',
      expiresAt: '2027-02-03T08:00:00Z',
      createdAt: '2025-02-03T08:00:00Z',
      autoRenew: false,
      privacy: false,
      transferLock: true,
      nameServers: OWN_SERVERS,
      records: [...own(), record('@', 'A', '76.76.21.21', 600)],
    },
    {
      // Its name servers are somewhere else, so the records here are not the ones in use.
      domain: 'pwanilodge.com',
      status: 'ACTIVE',
      expiresAt: '2027-06-12T10:02:10Z',
      createdAt: '2024-06-12T10:02:10Z',
      autoRenew: true,
      privacy: true,
      transferLock: true,
      nameServers: ['ns1.vercel-dns.com', 'ns2.vercel-dns.com'],
      records: own(),
    },
  ];
  return { version: 1, nextId: id, domains: Object.fromEntries(domains.map((domain) => [domain.domain, domain])) };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'ratelimit-limit': '600', 'ratelimit-remaining': '599', 'ratelimit-reset': '60', ...headers },
  });
}

/** The v3 error shape: a name, a correlation id, a message, and details for a 4xx. */
function error(status: number, name: string, message: string, details?: { field?: string; issue: string; description?: string }[]): Response {
  return json({ name, correlationId: 'fake-correlation-id', message, ...(details ? { details } : {}) }, status);
}

const sleep = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

const TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SRV', 'SOA', 'CAA'];

export function createFakeGodaddy(options: { stateFile?: string; faults?: FakeGodaddyFault[]; slowMs?: number } = {}) {
  if (process.env.VERCEL_ENV === 'production') {
    throw new Error('The stand-in for the registrar is never used in production.');
  }
  const stateFile = options.stateFile ?? defaultGodaddyStateFile();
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
    domain: domain.domain,
    status: domain.status,
    expiresAt: domain.expiresAt,
    createdAt: domain.createdAt,
    autoRenew: domain.autoRenew,
    privacy: domain.privacy,
    transferLock: domain.transferLock,
    nameServers: domain.nameServers,
    links: [{ rel: 'self', href: `/v3/domains/domain-names/${domain.domain}` }],
  });

  /** What the registrar refuses in a record it was sent, or null. */
  function refusal(body: Record<string, unknown>): Response | null {
    const missing = ['name', 'type', 'data', 'ttl'].find((field) => body[field] === undefined || body[field] === '');
    if (missing) return error(400, 'MISSING_FIELD', 'A required field is missing.', [{ field: `/${missing}`, issue: 'MISSING_REQUIRED_FIELD' }]);
    if (typeof body.type !== 'string' || !TYPES.includes(body.type)) {
      return error(400, 'INVALID_FIELD', 'Unknown record type.', [{ field: '/type', issue: 'INVALID_VALUE' }]);
    }
    if (typeof body.ttl !== 'number' || body.ttl < 600 || body.ttl > 86_400) {
      return error(422, 'INVALID_TTL', 'TTL must be between 600 and 86400 seconds.', [{ field: '/ttl', issue: 'OUT_OF_RANGE' }]);
    }
    if (body.type === 'CNAME' && body.name === '@') {
      return error(422, 'CNAME_AT_APEX', 'A CNAME record cannot be created at the zone apex.', [{ field: '/name', issue: 'CNAME_AT_APEX' }]);
    }
    return null;
  }

  const managed = (record: FakeRecord) => record.name === '@' && (record.type === 'NS' || record.type === 'SOA');

  const wellFormed = (domain: string) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9-]+)+$/.test(domain);
  const free = (state: FakeState, domain: string) => !state.domains[domain] && !domain.startsWith('taken');
  const premium = (domain: string) => domain.startsWith('premium');
  /** One name as check-availability and suggestions give it. */
  const offer = (state: FakeState, domain: string) => {
    const price = PRICES[tldOf(domain)];
    const available = Boolean(price) && free(state, domain);
    return {
      domain,
      available,
      definitive: false,
      ...(available && price
        ? {
            prices: [1, 2, 3].map((period) => ({
              period,
              price: usd(price[0] + price[1] * (period - 1)),
              renewalPrice: usd(price[1]),
              ...(premium(domain) ? { fees: [{ type: 'ONE_TIME_PREMIUM_DOMAIN_PURCHASE', fee: usd(390_000) }] } : {}),
            })),
          }
        : {}),
    };
  };
  const addYears = (from: string | Date, years: number) => {
    const next = new Date(from);
    next.setUTCFullYear(next.getUTCFullYear() + years);
    return next.toISOString();
  };
  const purchaseBody = (purchase: FakePurchase) => ({
    [purchase.kind === 'register' ? 'registrationId' : 'renewalId']: purchase.id,
    operationId: purchase.id,
    domain: purchase.domain,
    period: purchase.period,
    status: purchase.status,
    ...(purchase.expiresAt ? { expiresAt: purchase.expiresAt } : {}),
    links: [{ rel: 'self', href: `/v3/domains/${purchase.kind === 'register' ? 'registrations' : 'renewals'}/${purchase.id}` }],
  });

  return async function fakeFetch(input: string, init: RequestInit): Promise<Response> {
    if (faults.has('unreachable')) throw new TypeError('fetch failed');
    if (faults.has('slow')) await sleep(options.slowMs ?? SLOW_MS, init.signal);
    if (faults.has('busy')) {
      return new Response(null, { status: 429, headers: { 'ratelimit-limit': '600', 'ratelimit-remaining': '0', 'ratelimit-reset': '1399' } });
    }

    const url = new URL(input);
    const auth = new Headers(init.headers).get('authorization') ?? '';
    if (faults.has('refused') || !/^Bearer \S+$/.test(auth)) {
      return error(401, 'UNAUTHENTICATED', 'Authentication credentials are missing or invalid.');
    }
    const method = init.method ?? 'GET';
    if (faults.has('no_scope') && method !== 'GET') {
      return error(403, 'FORBIDDEN', 'The token does not include the scope domains.dns:update.');
    }
    const state = load();
    const shoppers = (state.shoppers ??= {});
    // A reseller acting in a customer's account. Only an account it made is accepted.
    const shopper = new Headers(init.headers).get('x-shopper-id') ?? undefined;
    if (shopper !== undefined) {
      if (faults.has('not_reseller')) return error(403, 'RESELLER_REQUIRED', 'This account cannot act on behalf of another shopper.');
      if (!shoppers[shopper]) return error(403, 'SUBACCOUNT_NOT_OWNED', 'Specified Subaccount not owned by authenticated Shopper.');
    }
    /** A domain by name, when the account being acted in holds it. */
    const heldBy = (name: string): FakeDomain | undefined => {
      const domain = state.domains[name];
      return domain && domain.shopper === shopper ? domain : undefined;
    };
    const readBody = (): Record<string, unknown> => {
      try {
        const read = JSON.parse(typeof init.body === 'string' ? init.body : '');
        return read && typeof read === 'object' && !Array.isArray(read) ? (read as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    };

    // ── Customer accounts (the Shoppers API, version 1) ─────────────────────
    if (method === 'POST' && url.pathname === '/v1/shoppers/subaccount') {
      if (faults.has('not_reseller')) return error(403, 'RESELLER_REQUIRED', 'Only API Resellers can create subaccounts.');
      const sent = readBody();
      const missing = ['email', 'password', 'nameFirst', 'nameLast'].find((field) => typeof sent[field] !== 'string' || !sent[field]);
      if (missing) return error(422, 'MISSING_FIELD', '`subaccount` does not fulfill the schema.', [{ field: `/${missing}`, issue: 'MISSING_REQUIRED_FIELD' }]);
      const email = String(sent.email).toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return error(422, 'INVALID_FIELD', 'The email is not valid.', [{ field: '/email', issue: 'INVALID_VALUE' }]);
      if (String(sent.password).length < 9) return error(422, 'INVALID_FIELD', 'The password is too weak.', [{ field: '/password', issue: 'INVALID_VALUE' }]);
      if (Object.values(shoppers).some((row) => row.email === email)) return error(422, 'DUPLICATE_EMAIL', 'A shopper with that email already exists.', [{ field: '/email', issue: 'DUPLICATE' }]);
      state.nextId += 1;
      const shopperId = String(700_000_000 + state.nextId);
      const made: FakeShopper = {
        shopperId,
        customerId: `00000000-0000-4000-8000-${String(state.nextId).padStart(12, '0')}`,
        email,
        nameFirst: String(sent.nameFirst),
        nameLast: String(sent.nameLast),
        ...(typeof sent.externalId === 'number' ? { externalId: sent.externalId } : {}),
      };
      shoppers[shopperId] = made;
      save(state);
      // The password is taken and never kept or given back.
      return json({ shopperId: made.shopperId, customerId: made.customerId });
    }
    const oneShopper = /^\/v1\/shoppers\/(\d{1,10})$/.exec(url.pathname);
    if (method === 'GET' && oneShopper) {
      if (faults.has('not_reseller')) return error(403, 'RESELLER_REQUIRED', 'This account cannot read another shopper.');
      const found = shoppers[oneShopper[1]!];
      if (!found) return error(404, 'NOT_FOUND', 'The requested resource was not found.');
      return json({ shopperId: found.shopperId, customerId: found.customerId, email: found.email, nameFirst: found.nameFirst, nameLast: found.nameLast, marketId: 'en-US' });
    }

    // ── Mailboxes (the Email API, version 1) ────────────────────────────────
    if (url.pathname.startsWith('/v1/email/')) {
      const mailboxes = (state.mailboxes ??= {});
      const mine = () => Object.values(mailboxes).filter((row) => row.shopper === shopper);
      const shown = (row: FakeMailbox) => ({ mailboxId: row.mailboxId, emailAddress: row.emailAddress, mailboxType: 'TITAN', firstName: row.firstName, lastName: row.lastName, displayName: `${row.firstName} ${row.lastName}`.trim(), status: row.status, createdAt: row.createdAt, updatedAt: row.createdAt });
      /** Why an address cannot have a mailbox, or the trial it can be made on. */
      const standing = (address: string): { refused: Response } | { accountId: string } => {
        const [local, host] = address.toLowerCase().split('@');
        if (!local || !host || !/^[a-z0-9._-]{1,64}$/.test(local)) return { refused: error(422, 'INVALID_EMAIL', 'The email address is not valid.', [{ field: 'email', issue: 'INVALID_VALUE' }]) };
        if (!heldBy(host)) return { refused: error(422, 'DOMAIN_NOT_OWNED', 'The domain is not owned by the authenticated account.', [{ field: 'email', issue: 'DOMAIN_NOT_OWNED' }]) };
        const taken = mine().filter((row) => row.emailAddress.endsWith(`@${host}`) && row.status !== 'DELETED');
        if (taken.some((row) => row.emailAddress === address.toLowerCase())) return { refused: error(422, 'MAILBOX_ALREADY_EXISTS', 'A mailbox with that address already exists.', [{ field: 'email', issue: 'MAILBOX_ALREADY_EXISTS' }]) };
        const seats = faults.has('no_plan') ? 0 : TRIAL_MAILBOXES + (state.seats?.[`${shopper ?? ''}/${host}`] ?? 0);
        if (taken.length >= seats) return { refused: error(422, 'NOT_ELIGIBLE', 'The address is not eligible for provisioning.', [{ field: 'email', issue: 'EMAIL_PLAN_NOT_AVAILABLE' }]) };
        return { accountId: taken.length < TRIAL_MAILBOXES ? `trial-${host}` : `plan-${host}` };
      };
      if (method === 'GET' && url.pathname === '/v1/email/mailboxes') {
        const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
        const size = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 25) || 25));
        const all = mine();
        // Making one takes a moment: the first look after it still says EXECUTING.
        for (const row of all) {
          if (row.status === 'EXECUTING' && !faults.has('pending')) row.status = (row.polls += 1) > 1 ? 'COMPLETED' : 'EXECUTING';
        }
        save(state);
        return json({ items: all.slice((page - 1) * size, page * size).map(shown), links: [{ rel: 'self', href: `${url.pathname}${url.search}` }] });
      }
      if (method === 'GET' && url.pathname === '/v1/email/check-mailbox-eligibility') {
        const found = standing(url.searchParams.get('email') ?? '');
        if ('refused' in found) return found.refused;
        const trial = found.accountId.startsWith('trial-');
        return json({ isEligible: true, eligibleAccounts: [{ accountId: found.accountId, mailboxType: 'TITAN', accountName: trial ? 'Professional Email trial' : 'Professional Email', default: true, requirements: trial ? [{ type: 'FREETRIAL_AUTORENEW' }] : [] }] });
      }
      if (method === 'POST' && url.pathname === '/v1/email/mailboxes') {
        const key = new Headers(init.headers).get('idempotency-key');
        if (!key) return error(400, 'MISSING_HEADER', 'Idempotency-Key is required.');
        const again = Object.values(mailboxes).find((row) => row.key === key);
        if (again) return json(shown(again), 202);
        const sent = readBody();
        const address = String(sent.emailAddress ?? '').toLowerCase();
        const found = standing(address);
        if ('refused' in found) return found.refused;
        if (sent.accountId !== found.accountId) return error(422, 'INVALID_ACCOUNT', 'The entitlement is not one this address can use.', [{ field: 'accountId', issue: 'INVALID_VALUE' }]);
        const consents = Array.isArray(sent.consents) ? sent.consents.map((item) => (item as { type?: unknown } | null)?.type) : [];
        if (found.accountId.startsWith('trial-') && !consents.includes('FREETRIAL_AUTORENEW')) return error(422, 'CONSENT_REQUIRED', 'The entitlement has requirements that were not consented to.', [{ field: 'consents', issue: 'FREETRIAL_AUTORENEW' }]);
        state.nextId += 1;
        const made: FakeMailbox = { mailboxId: `mbx_fake${String(state.nextId).padStart(6, '0')}`, emailAddress: address, firstName: String(sent.firstName ?? ''), lastName: String(sent.lastName ?? ''), status: 'EXECUTING', createdAt: new Date().toISOString(), key, polls: 0, ...(shopper ? { shopper } : {}) };
        mailboxes[made.mailboxId] = made;
        save(state);
        return json(shown(made), 202);
      }
      return error(404, 'NOT_FOUND', 'The stand-in does not answer this call.');
    }

    // ── The shop (the Shopping API, version 1) ──────────────────────────────
    if (url.pathname.startsWith('/v1/shopping/')) {
      const ucp = { version: '2026-04-08' };
      const wrong = (status: number, code: string, content: string) => json({ ucp: { ...ucp, status: 'error' }, messages: [{ type: 'error', code, content_type: 'plain', content }] }, status);
      if (!new Headers(init.headers).get('request-id')) return wrong(400, 'invalid_request', 'Request-Id is required.');
      const products = () => {
        const byProduct = new Map<string, { id: string; title: string; variants: unknown[] }>();
        for (const [productId, product, id, title, price, renewal, needsDomain] of SHOP) {
          const row = byProduct.get(productId) ?? { id: productId, title: product, variants: [] };
          row.variants.push({
            id,
            title,
            price: { amount: price, currency: 'USD' },
            renewal_price: { amount: renewal, currency: 'USD' },
            availability: { available: true },
            ...(needsDomain ? { input_schema: { type: 'object', required: ['domain'], properties: { domain: { type: 'string' } } } } : {}),
          });
          byProduct.set(productId, row);
        }
        return [...byProduct.values()];
      };
      if (method === 'POST' && url.pathname === '/v1/shopping/catalog/search') return json({ products: products(), pagination: { has_next_page: false }, ucp });
      if (method === 'POST' && url.pathname === '/v1/shopping/catalog/lookup') {
        const ids = Array.isArray(readBody().ids) ? (readBody().ids as unknown[]) : [];
        const found = products()
          .map((product) => ({ ...product, variants: (product.variants as { id: string }[]).filter((variant) => ids.includes(variant.id)) }))
          .filter((product) => product.variants.length > 0);
        return found.length ? json({ products: found, ucp }) : wrong(404, 'product_not_found', 'No product has that id.');
      }
      const checkouts = (state.checkouts ??= {});
      const key = new Headers(init.headers).get('idempotency-key');
      const shown = (checkout: FakeCheckout) => {
        const item = SHOP.find((row) => row[2] === checkout.variantId)!;
        const totals = [{ type: 'subtotal', amount: item[4] }, { type: 'total', amount: item[4] }];
        const card = !faults.has('no_card');
        return {
          id: checkout.id,
          status: checkout.status === 'completed' ? 'completed' : card ? 'ready_for_complete' : 'incomplete',
          currency: 'USD',
          line_items: [{ id: '1', item: { id: checkout.variantId }, quantity: 1, ...(checkout.input ? { input: checkout.input } : {}), totals }],
          totals,
          payment: { instruments: card ? [{ id: 'pi_fake_card', handler_id: 'com.godaddy.payments', type: 'card', selected: true }] : [] },
          required_agreements: [{ key: 'universal_terms_and_conditions', title: 'Universal Terms of Service Agreement', required: true, url: 'https://www.godaddy.com/legal/agreements/universal-terms-of-service-agreement' }],
          ...(checkout.orderId ? { order: { id: checkout.orderId, permalink_url: `https://account.godaddy.com/receipts/view/${checkout.orderId}` } } : {}),
          ...(card ? {} : { messages: [{ type: 'error', code: 'payment_instrument_required', content_type: 'plain', content: 'Select an eligible saved payment instrument.' }] }),
          ucp,
        };
      };
      if (method === 'POST' && url.pathname === '/v1/shopping/checkout-sessions') {
        if (!key) return wrong(400, 'invalid_request', 'Idempotency-Key is required.');
        const again = Object.values(checkouts).find((row) => row.key === key);
        if (again) return json(shown(again), 201);
        const line = (Array.isArray(readBody().line_items) ? (readBody().line_items as Record<string, unknown>[])[0] : undefined) ?? {};
        const variantId = String((line.item as { id?: unknown } | undefined)?.id ?? '');
        const item = SHOP.find((row) => row[2] === variantId);
        if (!item) return wrong(422, 'item_not_found', 'No item has that id.');
        const input = line.input && typeof line.input === 'object' ? (line.input as Record<string, unknown>) : undefined;
        if (item[6] && !heldBy(String(input?.domain ?? '').toLowerCase())) return wrong(422, 'invalid_domain', 'The domain is not one this account holds.');
        state.nextId += 1;
        const made: FakeCheckout = { id: `cs_fake${String(state.nextId).padStart(6, '0')}`, key, variantId, status: 'open', ...(input ? { input } : {}), ...(shopper ? { shopper } : {}) };
        checkouts[made.id] = made;
        save(state);
        return json(shown(made), 201);
      }
      const session = /^\/v1\/shopping\/checkout-sessions\/([^/]+)(\/complete)?$/.exec(url.pathname);
      const checkout = session ? checkouts[decodeURIComponent(session[1]!)] : undefined;
      if (session && (!checkout || checkout.shopper !== shopper)) return wrong(404, 'checkout_not_found', 'No checkout has that id.');
      if (checkout && method === 'GET' && !session![2]) return json(shown(checkout));
      if (checkout && method === 'POST' && session![2]) {
        if (!key) return wrong(400, 'invalid_request', 'Idempotency-Key is required.');
        if (checkout.status === 'completed') return checkout.completeKey === key ? json(shown(checkout)) : wrong(409, 'checkout_completed', 'The checkout was already completed.');
        const sent = readBody();
        const consent = sent.consent as { agreement_types?: unknown; agreed_at?: unknown } | undefined;
        if (!Array.isArray(consent?.agreement_types) || !consent.agreement_types.includes('universal_terms_and_conditions') || typeof consent.agreed_at !== 'string' || Number.isNaN(Date.parse(consent.agreed_at))) {
          return wrong(400, 'validation_error', 'consent.agreement_types is missing a required agreement.');
        }
        const instrument = ((sent.payment as { instruments?: unknown } | undefined)?.instruments as { id?: unknown }[] | undefined)?.[0];
        if (faults.has('no_card') || faults.has('declined') || instrument?.id !== 'pi_fake_card') return wrong(400, 'payment_instrument_invalid', 'The selected payment profile is unavailable or ineligible.');
        if (faults.has('pending')) return new Response(null, { status: 504 });
        state.nextId += 1;
        checkout.status = 'completed';
        checkout.completeKey = key;
        checkout.orderId = String(2_211_000_000 + state.nextId);
        const item = SHOP.find((row) => row[2] === checkout.variantId)!;
        const domain = String(checkout.input?.domain ?? '').toLowerCase();
        if (item[7] > 0 && domain) (state.seats ??= {})[`${shopper ?? ''}/${domain}`] = (state.seats[`${shopper ?? ''}/${domain}`] ?? 0) + item[7];
        save(state);
        return json(shown(checkout));
      }
      return wrong(404, 'not_found', 'The stand-in does not answer this call.');
    }

    if (!url.pathname.startsWith('/v3/domains/')) return error(404, 'NOT_FOUND', 'The requested resource was not found.');
    const path = url.pathname.slice('/v3/domains'.length);
    const body = readBody;

    // GET /domain-names: by name, a page at a time, a link to the next.
    if (method === 'GET' && path === '/domain-names') {
      const size = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 25) || 25));
      const after = url.searchParams.get('pageToken') ?? '';
      const sorted = Object.values(state.domains)
        .filter((domain) => domain.shopper === shopper && domain.domain > after)
        .sort((a, b) => a.domain.localeCompare(b.domain));
      const page = sorted.slice(0, size);
      const links = [{ rel: 'self', href: `/v3/domains/domain-names?pageSize=${size}${after ? `&pageToken=${after}` : ''}` }];
      if (sorted.length > size) links.push({ rel: 'next', href: `/v3/domains/domain-names?pageSize=${size}&pageToken=${page[page.length - 1]!.domain}` });
      return json({ items: page.map(domainBody), links });
    }

    // GET /domain-names/{domain}
    const one = /^\/domain-names\/([^/]+)$/.exec(path);
    if (method === 'GET' && one) {
      const domain = heldBy(decodeURIComponent(one[1]!).toLowerCase());
      return domain ? json(domainBody(domain)) : error(404, 'NOT_FOUND', 'The requested resource was not found.');
    }

    // ── What godaddy-purchases.ts asks ──────────────────────────────────────
    const quotes = (state.quotes ??= {});
    const purchases = (state.purchases ??= {});
    const once = new Headers(init.headers).get('idempotency-key') ?? '';

    if (method === 'GET' && path === '/check-availability') {
      const domain = (url.searchParams.get('domain') ?? '').toLowerCase();
      if (!wellFormed(domain)) return error(400, 'INVALID_DOMAIN', 'The domain name is not valid.', [{ field: 'domain', issue: 'INVALID_VALUE' }]);
      return json(offer(state, domain));
    }

    if (method === 'GET' && path === '/suggestions') {
      const word = (url.searchParams.get('query') ?? '').toLowerCase().split('.')[0]!.replace(/[^a-z0-9-]/g, '');
      const size = Math.min(50, Math.max(1, Number(url.searchParams.get('pageSize') ?? 10) || 10));
      if (!word) return json({ items: [] });
      const names = [`${word}.com`, `${word}.net`, `${word}.org`, `${word}.co`, `${word}.africa`, `get${word}.com`, `${word}hq.com`];
      return json({
        items: names
          .map((name) => offer(state, name))
          .filter((item) => item.available)
          .slice(0, size),
      });
    }

    if (method === 'POST' && path === '/registration-quotes') {
      const sent = body();
      const domain = String(sent.domain ?? '').toLowerCase();
      const period = sent.period === undefined ? 1 : Number(sent.period);
      if (!wellFormed(domain)) return error(400, 'INVALID_DOMAIN', 'The domain name is not valid.', [{ field: '/domain', issue: 'INVALID_VALUE' }]);
      if (!Number.isInteger(period) || period < 1 || period > 10) return error(422, 'INVALID_PERIOD', 'The period must be between 1 and 10 years.');
      const price = PRICES[tldOf(domain)];
      if (!price) return error(422, 'UNSUPPORTED_TLD', 'This TLD is not supported for registration.');
      if (faults.has('no_card')) {
        return error(422, 'PAYMENT_PROFILE_REQUIRED', 'The account has no payment method on file.', [{ field: '/profile', issue: 'MISSING_PAYMENT_METHOD' }]);
      }
      if (!free(state, domain)) return json({ domain, available: false, period });
      state.nextId += 1;
      const token = `qt_fake${String(state.nextId).padStart(6, '0')}`;
      const value = price[0] + price[1] * (period - 1);
      const expiresAt = new Date(Date.now() + QUOTE_MINUTES * 60_000).toISOString();
      quotes[token] = { token, kind: 'register', domain, period, value, expiresAt, used: false, ...(shopper ? { shopper } : {}) };
      save(state);
      return json({
        quoteToken: token,
        expiresAt,
        domain,
        available: true,
        period,
        price: usd(value),
        renewalPrice: usd(price[1]),
        resolved: {
          contactSource: 'ACCOUNT',
          registrantSummary: shopper ? `${shoppers[shopper]!.nameFirst} ${shoppers[shopper]!.nameLast}` : 'Ubunifu Technologies, Dar es Salaam, TZ',
          autoRenew: true,
          privacy: true,
          nameServers: OWN_SERVERS,
        },
        requiredAgreements: [
          { agreementType: 'API_DPA', title: 'API Domain Purchase Agreement', url: 'https://www.godaddy.com/agreements/showdoc?pageid=reg_sa' },
        ],
        irreversible: true,
        ...(premium(domain) ? { fees: [{ type: 'ONE_TIME_PREMIUM_DOMAIN_PURCHASE', fee: usd(390_000) }] } : {}),
      });
    }

    if (method === 'POST' && path === '/renewal-quotes') {
      const sent = body();
      const held = heldBy(String(sent.domain ?? '').toLowerCase());
      const period = sent.period === undefined ? 1 : Number(sent.period);
      if (!held) return error(404, 'NOT_FOUND', 'The requested resource was not found.');
      if (!Number.isInteger(period) || period < 1 || period > 10) return error(422, 'INVALID_PERIOD', 'The period must be between 1 and 10 years.');
      const price = PRICES[tldOf(held.domain)];
      if (!price) return error(422, 'UNSUPPORTED_TLD', 'This TLD is not supported for renewal.');
      if (faults.has('no_card')) return error(422, 'PAYMENT_PROFILE_REQUIRED', 'The account has no payment method on file.');
      state.nextId += 1;
      const token = `qt_fake${String(state.nextId).padStart(6, '0')}`;
      const expiresAt = new Date(Date.now() + QUOTE_MINUTES * 60_000).toISOString();
      quotes[token] = { token, kind: 'renew', domain: held.domain, period, value: price[1] * period, expiresAt, used: false, ...(shopper ? { shopper } : {}) };
      save(state);
      return json({
        quoteToken: token,
        expiresAt,
        domain: held.domain,
        period,
        price: usd(price[1] * period),
        currentExpiresAt: held.expiresAt,
        resolvedNewExpiresAt: addYears(held.expiresAt, period),
        irreversible: true,
      });
    }

    const buying = method === 'POST' && (path === '/registrations' || path === '/renewals') ? (path === '/registrations' ? 'register' : 'renew') : null;
    if (buying) {
      if (once.length < 16 || once.length > 64) return error(400, 'MISSING_IDEMPOTENCY_KEY', 'An Idempotency-Key header of 16 to 64 characters is required.');
      // The same key again: the same purchase, and nothing bought twice.
      const before = Object.values(purchases).find((purchase) => purchase.key === once);
      if (before) return json(purchaseBody(before), 202);
      const sent = body();
      const quote = quotes[String(sent.quoteToken ?? '')];
      if (!quote || quote.kind !== buying || quote.shopper !== shopper) return error(422, 'QUOTE_MISMATCH', 'The quote token is not valid for this request.');
      if (quote.used) return error(409, 'QUOTE_CONSUMED', 'The quote has already been used.');
      if (new Date(quote.expiresAt).getTime() < Date.now()) return error(409, 'QUOTE_EXPIRED', 'The quote has expired. Request a new quote.');
      if (String(sent.domain ?? '').toLowerCase() !== quote.domain || (sent.period === undefined ? 1 : Number(sent.period)) !== quote.period) {
        return error(422, 'QUOTE_MISMATCH', 'A field no longer matches the quote.');
      }
      const consent = sent.consent as { agreedAt?: unknown; agreementTypes?: unknown } | undefined;
      if (typeof consent?.agreedAt !== 'string' || Number.isNaN(new Date(consent.agreedAt).getTime())) {
        return error(400, 'MISSING_FIELD', 'consent.agreedAt is required.', [{ field: '/consent/agreedAt', issue: 'MISSING_REQUIRED_FIELD' }]);
      }
      if (buying === 'register') {
        if (premium(quote.domain)) return error(422, 'QUOTE_MISMATCH', 'acknowledgedFees must match the quoted fees.');
        if (!Array.isArray(consent.agreementTypes) || consent.agreementTypes.join(',') !== 'API_DPA') {
          return error(422, 'INVALID_AGREEMENT_KEYS', 'The agreement types do not match the quote.');
        }
        if (!free(state, quote.domain)) return error(409, 'DOMAIN_UNAVAILABLE', 'The domain is no longer available.');
      }
      quote.used = true;
      state.nextId += 1;
      const id = `${buying === 'register' ? 'reg' : 'ren'}_fake${String(state.nextId).padStart(6, '0')}`;
      const purchase: FakePurchase = { id, kind: buying, key: once, domain: quote.domain, period: quote.period, status: 'EXECUTING', polls: 0, ...(shopper ? { shopper } : {}) };
      purchases[id] = purchase;
      save(state);
      return json(purchaseBody(purchase), 202, { location: `/v3/domains/${path.slice(1)}/${id}` });
    }

    // GET /registrations/{id} and /renewals/{id}: it finishes the first time it is read.
    const record = /^\/(registrations|renewals)\/([^/]+)$/.exec(path);
    if (method === 'GET' && record) {
      const purchase = purchases[decodeURIComponent(record[2]!)];
      if (!purchase || purchase.shopper !== shopper || (purchase.kind === 'register') !== (record[1] === 'registrations')) return error(404, 'NOT_FOUND', 'The requested resource was not found.');
      purchase.polls += 1;
      if (purchase.status === 'EXECUTING' && !faults.has('pending')) {
        if (faults.has('declined')) {
          purchase.status = 'FAILED';
        } else if (purchase.kind === 'register') {
          const now = new Date().toISOString();
          purchase.status = 'COMPLETED';
          purchase.expiresAt = addYears(now, purchase.period);
          state.domains[purchase.domain] = {
            domain: purchase.domain,
            status: 'ACTIVE',
            expiresAt: purchase.expiresAt,
            createdAt: now,
            autoRenew: true,
            privacy: true,
            transferLock: true,
            nameServers: OWN_SERVERS,
            records: [],
            ...(purchase.shopper ? { shopper: purchase.shopper } : {}),
          };
        } else {
          const held = state.domains[purchase.domain];
          if (held) {
            held.expiresAt = addYears(held.expiresAt, purchase.period);
            held.status = 'ACTIVE';
            purchase.expiresAt = held.expiresAt;
          }
          purchase.status = held ? 'COMPLETED' : 'FAILED';
        }
      }
      save(state);
      return json(purchaseBody(purchase));
    }

    // POST /domain-names/{domain}/auto-renew, with the bare word true or false.
    const renewing = /^\/domain-names\/([^/]+)\/auto-renew$/.exec(path);
    if (method === 'POST' && renewing) {
      const held = heldBy(decodeURIComponent(renewing[1]!).toLowerCase());
      if (!held) return error(404, 'NOT_FOUND', 'The requested resource was not found.');
      if (once.length < 16) return error(400, 'MISSING_IDEMPOTENCY_KEY', 'An Idempotency-Key header of 16 to 64 characters is required.');
      const wanted = typeof init.body === 'string' ? init.body.trim() : '';
      if (wanted !== 'true' && wanted !== 'false') return error(400, 'INVALID_BODY', 'The body must be a boolean value: true or false.');
      held.autoRenew = wanted === 'true';
      save(state);
      return json({ operationId: `op_fake_${held.domain}`, type: 'UPDATE_AUTO_RENEW', domain: held.domain, status: 'COMPLETED' }, 202);
    }

    // /zones/{zone}/dns-records and /zones/{zone}/dns-records/{recordId}
    const zone = /^\/zones\/([^/]+)\/dns-records(?:\/([^/]+))?$/.exec(path);
    if (zone) {
      const domain = heldBy(decodeURIComponent(zone[1]!).toLowerCase());
      if (!domain) return error(404, 'NOT_FOUND', 'The requested resource was not found.');
      const recordId = zone[2] ? decodeURIComponent(zone[2]) : null;

      if (method === 'GET' && !recordId) {
        const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
        const size = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 25) || 25));
        const type = url.searchParams.get('type');
        const all = domain.records.filter((record) => !type || record.type === type);
        return json({ items: all.slice((page - 1) * size, page * size), links: [{ rel: 'self', href: `${url.pathname}${url.search}` }] });
      }
      if (method === 'POST' && !recordId) {
        const sent = body();
        const refused = refusal(sent);
        if (refused) return refused;
        state.nextId += 1;
        const record: FakeRecord = {
          recordId: `rec_fake${String(state.nextId).padStart(6, '0')}`,
          name: String(sent.name),
          type: String(sent.type),
          data: String(sent.data),
          ttl: Number(sent.ttl),
          ...(typeof sent.priority === 'number' ? { priority: sent.priority } : {}),
        };
        domain.records.push(record);
        save(state);
        return json(record, 201, { location: `/v3/domains/zones/${domain.domain}/dns-records/${record.recordId}` });
      }
      if (recordId) {
        const index = domain.records.findIndex((record) => record.recordId === recordId);
        if (index < 0) return error(404, 'NOT_FOUND', 'The requested resource was not found.');
        if ((method === 'PUT' || method === 'DELETE') && managed(domain.records[index]!)) {
          return error(409, 'dns_record_not_mutable', 'Registrar-managed NS and SOA records cannot be changed.');
        }
        if (method === 'PUT') {
          const sent = body();
          const refused = refusal(sent);
          if (refused) return refused;
          const record: FakeRecord = {
            recordId,
            name: String(sent.name),
            type: String(sent.type),
            data: String(sent.data),
            ttl: Number(sent.ttl),
            ...(typeof sent.priority === 'number' ? { priority: sent.priority } : {}),
          };
          domain.records[index] = record;
          save(state);
          return json(record);
        }
        if (method === 'DELETE') {
          domain.records.splice(index, 1);
          save(state);
          return new Response(null, { status: 204 });
        }
      }
    }

    return error(404, 'NOT_FOUND', 'The stand-in does not answer this call.');
  };
}
