/**
 * Fills a laptop's database with enough to judge a screen by: five clients
 * with projects at different stages, invoices in every state, payments and
 * receipts, requests, fees that renew, and, against the stand-in hosting
 * server, two hosting accounts and three domains. A screen cannot be judged
 * empty, and an empty one is judged with the plain seed instead.
 *
 * For a laptop only. It refuses a database that is not on this computer, and
 * refuses to run where VERCEL_ENV is production. Run the plain seed first:
 * the projects are led by its owner.
 *
 * Run it again and it starts the demo clients afresh: everything under them
 * is removed and made again, and nothing else is touched. Dates are counted
 * from today, so what is overdue or renewing soon stays so.
 *
 * Run with: npm run db:seed:demo
 */
import { createRequire } from 'node:module';
import type { BillingKind, InvoiceStatus, ProjectStatus, TicketStatus } from '../src/generated/prisma/client';

process.loadEnvFile('.env');

if (process.env.VERCEL_ENV === 'production') {
  console.error('The demo seed never runs in production.');
  process.exit(1);
}
const url = new URL(process.env.DATABASE_URL ?? 'postgresql://missing');
if (!['localhost', '127.0.0.1', '::1', '[::1]', ''].includes(url.hostname)) {
  console.error(`The demo seed only writes to a database on this computer, and DATABASE_URL points at ${url.hostname}.`);
  process.exit(1);
}

// The stand-in hosting server is server code; an empty module stands in for
// `server-only` so it can be loaded here, as in the checks.
const requireFromHere = createRequire(import.meta.url);
const serverOnly = requireFromHere.resolve('server-only');
requireFromHere.cache[serverOnly] = new (requireFromHere('node:module').Module)(serverOnly);
requireFromHere.cache[serverOnly]!.filename = serverOnly;
requireFromHere.cache[serverOnly]!.loaded = true;
requireFromHere.cache[serverOnly]!.exports = {};
const { createFakeWhm, FAKE_HOST } = await import('../src/lib/console/integrations/fake-whm');
const { createWhm } = await import('../src/lib/console/integrations/whm');
const { businessYear, nextInSequence } = await import('../src/lib/console/sequence');
const { PrismaPg } = await import('@prisma/adapter-pg');
const { databaseTarget } = await import('../src/lib/db-connection');
const { PrismaClient } = await import('../src/generated/prisma/client');

const db = new PrismaClient({ adapter: new PrismaPg(databaseTarget(process.env.DATABASE_URL!)) });

/** A day some days from today, at noon UTC like a typed date. */
function day(offset: number): Date {
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + offset);
  return date;
}
const usd = (dollars: number) => BigInt(Math.round(dollars * 100));

type Fee = {
  label: string;
  amount: number;
  billingKind?: BillingKind;
  status?: 'planned' | 'active';
  /** For a recurring fee: months between periods and the next one's day, from today. */
  every?: number;
  nextDue?: number;
};
type Bill = {
  status: InvoiceStatus;
  /** Which fees it bills, by label. */
  fees: string[];
  issued?: number;
  due?: number;
  /** Paid so far, in dollars, as payments on these days. */
  payments?: { amount: number; on: number }[];
  noticeOn?: number;
};
type Request = { subject: string; status: TicketStatus; body: string; reply?: string; daysAgo: number };
type DemoClient = {
  slug: string;
  name: string;
  contact: { name: string; email: string; role: string };
  projects: { name: string; slug: string; status: ProjectStatus; line: 'web' | 'hosting' | 'branding' | 'data'; summary: string; start: number; target: number; fees: Fee[]; bills: Bill[] }[];
  requests: Request[];
  /** A hosting or email account on the stand-in, by its cPanel username. */
  hosting?: { username: string; kind: 'hosting' | 'email'; label: string; fee: string; selfService: boolean };
  domain?: { name: string; renewsIn: number; registrar: string; autoRenew: boolean; fee?: string };
};

const CLIENTS: DemoClient[] = [
  {
    slug: 'demo-mwanga-bakery',
    name: 'Mwanga Bakery',
    contact: { name: 'Neema Mushi', email: 'neema@mwangabakery.example', role: 'Owner' },
    projects: [
      {
        name: 'Mwanga Bakery ordering site',
        slug: 'demo-mwanga-ordering',
        status: 'in_progress',
        line: 'web',
        summary: 'A site that takes cake orders by WhatsApp and shows the day’s bread.',
        start: -40,
        target: 25,
        fees: [
          { label: 'Design and build', amount: 900, billingKind: 'installment', status: 'active' },
          { label: 'Hosting and business email', amount: 180, billingKind: 'recurring_annual', status: 'active', every: 12, nextDue: 300 },
        ],
        bills: [
          { status: 'paid', fees: ['Design and build'], issued: -38, due: -24, payments: [{ amount: 900, on: -30 }] },
          { status: 'sent', fees: ['Hosting and business email'], issued: -3, due: 11 },
        ],
      },
    ],
    requests: [
      {
        subject: 'Add the Christmas cake menu',
        status: 'in_progress',
        body: 'Can the menu page show the Christmas cakes from 15 December? Photos are in the shared folder.',
        reply: 'Yes. We will have it up by the 15th and send you the link to check first.',
        daysAgo: 4,
      },
    ],
    hosting: { username: 'mwangaba', kind: 'hosting', label: 'Hosting and business email', fee: 'Hosting and business email', selfService: true },
  },
  {
    slug: 'demo-pwani-lodge',
    name: 'Pwani Lodge',
    contact: { name: 'Juma Said', email: 'manager@pwanilodge.example', role: 'General manager' },
    projects: [
      {
        name: 'Pwani Lodge website',
        slug: 'demo-pwani-website',
        status: 'launched',
        line: 'web',
        summary: 'Rooms, rates and a booking enquiry form for a beach lodge in Pangani.',
        start: -120,
        target: -30,
        fees: [
          { label: 'Website', amount: 1200, billingKind: 'installment', status: 'active' },
          { label: 'Business email', amount: 8, billingKind: 'recurring_monthly', status: 'active', every: 1, nextDue: 9 },
        ],
        bills: [
          { status: 'part_paid', fees: ['Website'], issued: -60, due: -40, payments: [{ amount: 600, on: -45 }] },
          { status: 'overdue', fees: ['Business email'], issued: -35, due: -21, noticeOn: -12 },
        ],
      },
    ],
    requests: [
      {
        subject: 'Reservations mailbox is full',
        status: 'open',
        body: 'Guests say their emails to reservations@ are bouncing. Can you make it bigger?',
        daysAgo: 1,
      },
    ],
    hosting: { username: 'pwanilod', kind: 'email', label: 'Business email', fee: 'Business email', selfService: false },
    domain: { name: 'pwanilodge.example', renewsIn: -6, registrar: 'TzRegistrar', autoRenew: false },
  },
  {
    slug: 'demo-kilima-coffee',
    name: 'Kilima Coffee Co-operative',
    contact: { name: 'Anna Lyimo', email: 'anna@kilimacoffee.example', role: 'Secretary' },
    projects: [
      {
        name: 'Kilima Coffee brand and labels',
        slug: 'demo-kilima-brand',
        status: 'proposal_sent',
        line: 'branding',
        summary: 'A mark, a palette and bag labels for the co-operative’s first export roast.',
        start: 10,
        target: 60,
        fees: [{ label: 'Brand identity', amount: 650, status: 'planned' }],
        bills: [{ status: 'draft', fees: ['Brand identity'] }],
      },
    ],
    requests: [],
    domain: { name: 'kilimacoffee.example', renewsIn: 21, registrar: 'TzRegistrar', autoRenew: false, fee: 'Domain name' },
  },
  {
    slug: 'demo-serengeti-guides',
    name: 'Serengeti Field Guides',
    contact: { name: 'Baraka Laizer', email: 'baraka@serengetiguides.example', role: 'Director' },
    projects: [
      {
        name: 'Guide booking dashboard',
        slug: 'demo-serengeti-dashboard',
        status: 'on_hold',
        line: 'data',
        summary: 'Which guide is where, which vehicle, and which client, on one screen.',
        start: -90,
        target: -10,
        fees: [{ label: 'Dashboard build', amount: 2400, billingKind: 'installment', status: 'active' }],
        bills: [
          { status: 'void', fees: ['Dashboard build'], issued: -80, due: -66 },
          { status: 'paid', fees: ['Dashboard build'], issued: -70, due: -56, payments: [{ amount: 1200, on: -60 }, { amount: 1200, on: -50 }] },
        ],
      },
    ],
    requests: [
      {
        subject: 'Pause the dashboard work until March',
        status: 'resolved',
        body: 'We have to wait for the new season’s budget. Can we pick this up in March?',
        reply: 'Of course. The project is on hold and nothing more will be billed until you say.',
        daysAgo: 20,
      },
    ],
    domain: { name: 'serengetiguides.example', renewsIn: 210, registrar: 'Namecheap', autoRenew: true },
  },
  {
    slug: 'demo-jamii-clinic',
    name: 'Jamii Health Clinic',
    contact: { name: 'Dr Rehema Kweka', email: 'rehema@jamiiclinic.example', role: 'Medical director' },
    projects: [
      {
        name: 'Jamii Clinic appointment reminders',
        slug: 'demo-jamii-reminders',
        status: 'lead',
        line: 'web',
        summary: 'SMS reminders the day before an appointment.',
        start: 30,
        target: 90,
        fees: [],
        bills: [],
      },
      {
        name: 'Jamii Clinic first website',
        slug: 'demo-jamii-website',
        status: 'closed',
        line: 'web',
        summary: 'Opening hours, services and how to find the clinic.',
        start: -300,
        target: -240,
        fees: [{ label: 'Website', amount: 500, status: 'active' }],
        bills: [{ status: 'paid', fees: ['Website'], issued: -250, due: -236, payments: [{ amount: 500, on: -240 }] }],
      },
    ],
    requests: [
      {
        subject: 'Question about the reminders',
        status: 'waiting_on_client',
        body: 'Would the reminders work for patients without a smartphone?',
        reply: 'Yes, they are plain SMS. How many appointments a day do you book, roughly?',
        daysAgo: 6,
      },
    ],
  },
];

async function main() {
  const owner = await db.staffUser.findUnique({ where: { email: 'info@ubunifutech.com' } });
  if (!owner) {
    console.error('Run npm run db:seed first: the demo projects are led by its owner.');
    process.exit(1);
  }

  // The stand-in's accounts, read through the same code a real server is.
  const whm = createWhm(
    { host: FAKE_HOST, port: 2087, username: 'ubunifu', token: 'stand-in' },
    createFakeWhm(),
  );
  const accounts = await whm.listAccounts();
  if (!accounts.ok) throw new Error(`The stand-in did not answer: ${accounts.problem}`);

  // Starting afresh: what blocks removing a client goes first.
  const slugs = CLIENTS.map((client) => client.slug);
  const existing = await db.client.findMany({ where: { slug: { in: slugs } }, select: { id: true } });
  const ids = existing.map((client) => client.id);
  if (ids.length > 0) {
    await db.hostingAccount.deleteMany({ where: { clientId: { in: ids } } });
    await db.hostedApp.deleteMany({ where: { clientId: { in: ids } } });
    await db.payment.deleteMany({ where: { invoice: { clientId: { in: ids } } } });
    await db.invoice.deleteMany({ where: { clientId: { in: ids } } });
    await db.client.deleteMany({ where: { id: { in: ids } } });
  }

  const year = businessYear(new Date());
  const next = async (prefix: string, table: 'project' | 'invoice' | 'receipt' | 'ticket') => {
    const field = table === 'invoice' || table === 'receipt' ? 'number' : 'reference';
    const rows = (await (db[table] as unknown as { findMany: (args: unknown) => Promise<Record<string, string>[]> }).findMany({
      where: { [field]: { startsWith: prefix } },
      select: { [field]: true },
    })) as Record<string, string>[];
    return nextInSequence(prefix, rows.map((row) => row[field]!));
  };

  let invoices = 0;
  let hosting = 0;
  let domains = 0;
  for (const demo of CLIENTS) {
    const client = await db.client.create({
      data: {
        slug: demo.slug,
        name: demo.name,
        currency: 'USD',
        notes: 'Demo data from npm run db:seed:demo.',
        contacts: { create: { ...demo.contact, isPrimary: true, canSignIn: false } },
      },
      include: { contacts: true },
    });
    const contact = client.contacts[0]!;

    for (const plan of demo.projects) {
      const project = await db.project.create({
        data: {
          clientId: client.id,
          name: plan.name,
          slug: plan.slug,
          reference: await next(`UBU-${year}-`, 'project'),
          serviceLine: plan.line,
          status: plan.status,
          summary: plan.summary,
          currency: 'USD',
          startDate: day(plan.start),
          targetDate: day(plan.target),
          launchedAt: plan.status === 'launched' || plan.status === 'closed' ? day(plan.target) : null,
          closedAt: plan.status === 'closed' ? day(plan.target + 10) : null,
          ownerId: owner.id,
          phases: {
            create: [
              { name: 'Plan and design', position: 0, status: plan.start < -20 ? 'complete' : 'not_started', startDate: day(plan.start), endDate: day(plan.start + 20) },
              { name: 'Build and launch', position: 1, status: plan.status === 'in_progress' ? 'in_progress' : plan.start < -60 ? 'complete' : 'not_started', startDate: day(plan.start + 21), endDate: day(plan.target) },
            ],
          },
        },
      });

      const fees = new Map<string, { id: string; amount: bigint; label: string }>();
      for (const [position, fee] of plan.fees.entries()) {
        const row = await db.lineItem.create({
          data: {
            projectId: project.id,
            label: fee.label,
            billingKind: fee.billingKind ?? 'one_off',
            status: fee.status ?? 'active',
            amountMinor: usd(fee.amount),
            currency: 'USD',
            position,
            intervalMonths: fee.every,
            nextDueAt: fee.nextDue === undefined ? null : day(fee.nextDue),
            dueDay: fee.nextDue === undefined ? null : day(fee.nextDue).getUTCDate(),
          },
        });
        fees.set(fee.label, { id: row.id, amount: row.amountMinor, label: row.label });
      }

      for (const bill of plan.bills) {
        const lines = bill.fees.map((label) => fees.get(label)!);
        const total = lines.reduce((sum, line) => sum + line.amount, BigInt(0));
        const paid = usd((bill.payments ?? []).reduce((sum, payment) => sum + payment.amount, 0));
        const invoice = await db.invoice.create({
          data: {
            number: await next(`INV-${year}-`, 'invoice'),
            clientId: client.id,
            projectId: project.id,
            status: bill.status,
            currency: 'USD',
            subtotalMinor: total,
            totalMinor: total,
            paidMinor: paid,
            issuedAt: bill.issued === undefined ? null : day(bill.issued),
            dueAt: bill.due === undefined ? null : day(bill.due),
            paidAt: bill.status === 'paid' && bill.payments?.length ? day(bill.payments.at(-1)!.on) : null,
            voidedAt: bill.status === 'void' ? day((bill.issued ?? 0) + 5) : null,
            lines: {
              create: lines.map((line, position) => ({ lineItemId: line.id, label: line.label, amountMinor: line.amount, position })),
            },
          },
        });
        invoices += 1;
        for (const payment of bill.payments ?? []) {
          await db.payment.create({
            data: {
              invoiceId: invoice.id,
              amountMinor: usd(payment.amount),
              currency: 'USD',
              method: 'mobile_money',
              reference: `DEMO${Math.abs(payment.on)}`,
              receivedAt: day(payment.on),
              recordedById: owner.id,
              receipt: { create: { number: await next(`RCP-${year}-`, 'receipt'), issuedAt: day(payment.on) } },
            },
          });
        }
        if (bill.noticeOn !== undefined) {
          await db.overdueNotice.create({
            data: { invoiceId: invoice.id, givenAt: day(bill.noticeOn), channel: 'whatsapp', recordedById: owner.id, note: 'Reminded on WhatsApp.' },
          });
        }
      }

      if (demo.hosting && fees.has(demo.hosting.fee)) {
        const account = accounts.value.find((candidate) => candidate.username === demo.hosting!.username);
        const usage = account ? await whm.usage(account.username) : null;
        const service = await db.managedService.create({
          data: {
            clientId: client.id,
            projectId: project.id,
            lineItemId: fees.get(demo.hosting.fee)!.id,
            kind: demo.hosting.kind,
            label: demo.hosting.label,
            identifier: account?.domain ?? null,
            provider: 'Stand-in server',
            selfService: demo.hosting.selfService,
            startsAt: account?.createdAt ?? day(-200),
            renewsAt: day(plan.fees.find((fee) => fee.label === demo.hosting!.fee)?.nextDue ?? 300),
          },
        });
        await db.hostingAccount.create({
          data: {
            clientId: client.id,
            managedServiceId: service.id,
            username: demo.hosting.username,
            domain: account?.domain ?? `${demo.hosting.username}.example`,
            plan: account?.plan ?? null,
            status: account ? 'active' : 'failed',
            lastError: account ? null : 'The stand-in has no such account. Delete .next/fake-whm.json and seed again.',
            diskUsedMb: account?.diskUsedMb === null || !account ? null : Math.round(account.diskUsedMb),
            diskLimitMb: account?.diskLimitMb === null || !account ? null : Math.round(account.diskLimitMb),
            mailboxCount: usage?.ok ? usage.value.mailboxes : null,
            mailboxLimit: usage?.ok ? usage.value.mailboxLimit : null,
            syncedAt: account ? new Date() : null,
          },
        });
        hosting += 1;
      }
    }

    if (demo.domain) {
      let lineItemId: string | null = null;
      if (demo.domain.fee) {
        const project = await db.project.findFirst({ where: { clientId: client.id }, orderBy: { createdAt: 'asc' } });
        if (project) {
          const fee = await db.lineItem.create({
            data: {
              projectId: project.id,
              label: demo.domain.fee,
              billingKind: 'recurring_annual',
              status: 'active',
              amountMinor: usd(18),
              currency: 'USD',
              position: 99,
              intervalMonths: 12,
              nextDueAt: day(demo.domain.renewsIn),
              dueDay: day(demo.domain.renewsIn).getUTCDate(),
            },
          });
          lineItemId = fee.id;
        }
      }
      await db.managedService.create({
        data: {
          clientId: client.id,
          lineItemId,
          kind: 'domain',
          label: demo.domain.name,
          identifier: demo.domain.name,
          provider: demo.domain.registrar,
          registrant: demo.name,
          autoRenew: demo.domain.autoRenew,
          startsAt: day(demo.domain.renewsIn - 365),
          renewsAt: day(demo.domain.renewsIn),
        },
      });
      domains += 1;
    }

    for (const request of demo.requests) {
      const ticket = await db.ticket.create({
        data: {
          reference: await next(`TCK-${year}-`, 'ticket'),
          clientId: client.id,
          projectId: (await db.project.findFirst({ where: { clientId: client.id }, select: { id: true } }))?.id,
          openedById: contact.id,
          kind: 'support',
          status: request.status,
          subject: request.subject,
          createdAt: day(-request.daysAgo),
          resolvedAt: request.status === 'resolved' ? day(-request.daysAgo + 1) : null,
          messages: {
            create: [
              { actorType: 'client_contact', actorId: contact.id, body: request.body, createdAt: day(-request.daysAgo) },
              ...(request.reply
                ? [{ actorType: 'staff' as const, actorId: owner.id, body: request.reply, createdAt: day(-request.daysAgo + 1) }]
                : []),
            ],
          },
        },
      });
      void ticket;
    }
  }

  console.log('Demo data seeded');
  console.log(`  clients            ${CLIENTS.length} (${CLIENTS.map((client) => client.name).join(', ')})`);
  console.log(`  invoices           ${invoices}, one or more in every state`);
  console.log(`  hosting accounts   ${hosting}, on the stand-in`);
  console.log(`  domains            ${domains}`);
  if ((process.env.WHM_HOST ?? '').trim() !== 'fake') {
    console.log('  WHM_HOST is not "fake", so the console will not read these accounts. Set it in .env to see them.');
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
