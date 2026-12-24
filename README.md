# Ubunifu Technologies Website

Official website for **Ubunifu Technologies**, a Tanzanian technology consultancy that also builds and operates products.

**Consulting + products, built in Tanzania.**

---

## About

Ubunifu advises, designs, builds, hosts, and operates brand, web, software, data, and AI
systems for Tanzanian organisations. Alongside client work, the studio builds software
products around repeatable local workflows. Consulting keeps the team close to specific
problems; product work turns those lessons into reusable tools.

For the full positioning, voice, and messaging, see [`POSITIONING.md`](docs/POSITIONING.md).

### What we offer

**Consulting services** (`/build`) — six connected capabilities:
Websites & Custom Platforms · Hosting, Domains & Email · Brand Identity & Design ·
Data & Business Intelligence · AI & Automation · Technology Strategy & Advisory.

**Products** (`/products`) — software built and operated by Ubunifu:
- **Ubunifu Sifa** — *available* · sales, inventory, supplier, customer, and credit-ledger workflows in TZS (`sifa.ubunifutech.com`)
- **Ubunifu Rafiki** — *coming soon* · embeddable widgets (forms, booking, blog)

**Work** (`/work`) — named client case studies for Safari King Africa and Usambara
Destination. Product availability does not imply customer counts or adoption claims.

**Industries** (`/industries`) — Tourism & Hospitality is *proven* through the named work
above. SMEs/Retail, Finance, NGOs, Healthcare, Agriculture, Education, and Government are
presented as potential workflow fits, not claimed client experience.

---

## Tech stack

- **Framework:** Next.js 16 (App Router) · React 19
- **Language:** TypeScript
- **Styling:** CSS Modules + design tokens in [`src/app/globals.css`](src/app/globals.css)
- **Fonts:** Poppins (headings) · Inter (body) — via `next/font`
- **Animation:** Framer Motion · Lenis smooth scroll (reduced-motion gated)
- **Shaders:** `@paper-design/shaders-react` — ambient WebGL layer, dynamically imported and device-gated
- **Icons:** `lucide-react`
- **Content:** Markdown blog (`gray-matter` + `react-markdown`)
- **Email:** Resend (contact form), with honeypot + bounded rate-limit protection

---

## Getting started

### Prerequisites

- Node.js 20.9 or newer (required by Next.js 16)
- npm, using the committed `package-lock.json`
- Postgres 18 running locally (Postgres.app is the simplest on a Mac)

### Install & run

```bash
git clone https://github.com/rapaugustino/ubunifu-tech-website.git
cd ubunifu-tech-website
npm ci
cp .env.example .env     # then fill in DATABASE_URL and CONSOLE_SESSION_SECRET
createdb ubunifu_console_dev
npm run db:migrate       # creates the tables
npm run db:seed          # an owner, plan templates, terms, products and one sample client
npx tsx scripts/import-posts.mts   # copies the blog posts in _posts/ into the database

npm run dev -- --port 3001
```

The site is then on http://localhost:3001, the staff console on
http://admin.localhost:3001 and the client portal on
http://portal.localhost:3001. Keep the variables in `.env`: Prisma, the migration
script and every check script read only that file.

The site renders without email credentials. Without `RESEND_API_KEY` a
contact form message is still saved under Enquiries in the console but no email
goes out, and in development the console and portal print their sign-in links
in the dev server's terminal rather than sending them.

### Environment variables and Resend

Every variable the code reads is listed in `.env.example`, with its default and
what it does. A production deploy stops unless `DATABASE_URL`,
`CONSOLE_SESSION_SECRET` and `RESEND_API_KEY` are set in Vercel's Production
environment. Set `DATABASE_URL` for Production only: preview builds skip
migrations, and a preview that can see it would read and write the live
database.

To enable the contact form:

1. Verify `ubunifutech.com` as a sending domain in Resend and create an API key
   with permission to send from that domain.
2. Copy `.env.example` to `.env` and replace its placeholder value.
3. Restart the development server after changing `.env`.
4. Add `RESEND_API_KEY` as a secret environment variable in the production host;
   do not commit it or prefix it with `NEXT_PUBLIC_`.

The route sends team notifications from `notifications@ubunifutech.com` to
`info@ubunifutech.com` and sends acknowledgements from the same verified domain.
If the key is missing, the message is still saved in the console. Only when it
cannot be saved either does `POST /api/contact` return `503` and the form direct
the visitor to email `info@ubunifutech.com` instead. See `.env.example` for the
safe placeholder format.

The contact form is throttled per network address and per email address. The
counts are kept in the database (`RateLimitHit`, see
`src/lib/console/rate-limit.ts`), so they hold across server instances. A rule
for `/api/contact` in the
[Vercel WAF](https://vercel.com/docs/vercel-firewall/vercel-waf) is an optional
extra layer.

### Ubunifu Copilot

The console's agent, and a screen of its own (`/copilot`): the person's chats
down the side, the conversation in the middle, and what it is showing open
beside it. The Copilot button in the top band opens it from anywhere. It can
read records, show them and lay out changes; it cannot change anything itself.
Its name is one constant, `src/lib/console/staff-agent/identity.ts`.

- **It knows where you came from.** Opened from a record's own page (a
  project, client, document or invoice), it carries that record along: the
  record is read and given to it each turn, so "this" needs no lookup, and it
  is open beside the conversation until something else is shown.
- **It answers with the record.** The `show` tool opens a record as a card, or
  a project's fees, invoices, documents or billable lines as a table
  (`staff-agent/cards.ts`). `list_work` gives a table across every client:
  unsettled invoices, open projects, unsigned documents. Every value in these
  is read from the database: the model only says which. A card carries a
  button to the next step a person takes, such as the Send step.
- **It can put a view together.** `compose_view` builds a view from a fixed
  set of blocks (text, figures, a table, record cards) for a question no one
  record answers, such as a briefing before a call. Record blocks are filled
  in from the records. The text, figures and rows are the model's own, so the
  view says so and lists the records it read to check against.
- **It drafts documents.** `revise_document` writes or rewrites a proposal or
  agreement as a new version. It is a plan step: the person is shown what
  changes, block by block, beside the conversation, and it is saved only on
  Confirm. If someone edits the document in between, the step refuses. How
  documents are written (voice, layout, the shape of each kind, what an agent
  may never write) is `DRAFTING_RULES` in `src/lib/console/copilot.ts`, and
  `drafting_brief` gives it the project's facts. The Write step of a document
  opens Copilot on it. There is no separate drafting assistant.
- **Everything is on record.** Chats are kept when a new one is started. The
  Copilot page (`/copilot`) lists a person's chats and plans, with what each
  plan made; a past chat can be carried on. An owner can read everyone's and
  sees what every agent used this month. Plans laid out, confirmed and
  discarded are in Activity.
- **It can be told how to work.** Settings, Copilot holds house instructions
  for each of the four agents (Copilot, document drafting, the website chat,
  the portal's Help) and the notes Copilot keeps in mind. Both live in the
  database (`AgentInstruction`, `AgentMemory`). Instructions are sent after
  the built-in rules and cannot widen them. A note from a chat is a plan step
  (`remember`), so it is saved only when a person confirms.

- **Lookups** (`src/lib/console/staff-agent/lookups.ts`) run as the person
  asking and show what their role shows them on the matching page.
- **Actions** (`src/lib/console/staff-agent/actions/`) are the whole list of
  what it can ask to have changed: add a client, send a portal invitation,
  start a project, add or rename a fee, draft a document, and draft an invoice
  from fees that can be billed now. Sending a document or an invoice, recording
  a payment, pausing or resuming hosting and removing anything are not on the
  list and stay with a person.
- **Plans** (`src/lib/console/staff-agent/plan.ts`): the model calls one tool,
  `propose_plan`. Each step is checked with the same rules as the console's
  forms, and the review table is written from the checked values, not from the
  model's words. Nothing runs until the person who asked presses Confirm, and
  every step is then checked again against their role and the records as they
  stand. A step can also pin the figures the person was shown (an invoice pins
  its lines, total and due date): if they have moved by the time of Confirm,
  the step is refused, not carried out with different numbers. A plan is stored
  in `AssistantPlan` and its outcome in Activity.

`npm run check:assistant -- --only=C` runs the assistant's live cases with the
key in `.env`: real lookups and real plans against the local database, none of
them confirmed, each in a thread that is deleted when its case ends.

To add an action, write a `PlanAction` (its fields, a `check` and a `run`) and
add it to `PLAN_ACTIONS` in `actions/index.ts`. The tool schema, the review
table and the permission check all read from that list.

The rules the forms and the assistant share live in
`src/lib/console/services/` (clients, projects, fees, documents, invoices). A
form action reads the form and calls the service; an assistant action reads the
tool input and calls the same service. Put a new rule in the service, never in
one caller.

All three chat endpoints (website, portal, console) refuse a POST from another
origin and read the body with a size limit (`src/lib/console/request-guards.ts`).

### Starting things, fees and who signs

- **New**, at the top of every page, starts a client, a project, a proposal or
  agreement (`/documents/new`: choose the project, then the kind), an invoice
  (`/invoices/new`: every project with something to invoice now) and a payment.
- **An invoice is raised where you are.** A client's page has an Invoices
  section with Raise an invoice, which says how much can be invoiced now.
  `/invoices/new?client=` or `?project=` is the form itself (tick the fees, set
  the due date, raise the draft) when there is one project to bill, and a list
  to choose from otherwise. The Invoices list and a project's header have the
  same button.
- **Part of a fee now, the rest later.** On the form a one-off fee's amount can
  be lowered, for a starter payment before launch and the balance after. What
  is left stays ready to invoice, and each invoice line says whether it is
  part of the fee or its balance (`pickBillables` and `invoiceForBillables` in
  `src/lib/console/services/invoices.ts`). A period of a monthly or yearly fee
  is never split. Copilot still drafts invoices at the full amount left.
- **The due date** is a figure at the top of an invoice, and pressing it opens
  the date. A draft's date is free; an issued invoice the client has seen can
  only be given more time, part paid or not (`invoice-edits.ts`).
- **The sidebar narrows to its icons** from the button at its foot, remembered
  in the `console-nav` cookie so the page arrives at the right width. Pages
  use the width they are given, up to 128rem.
- **A record's activity shows its newest lines.** Earlier ones open under Show
  earlier, in a box that scrolls, so a busy client's page keeps its length.
- **Lists open on what is still open.** Projects and Invoices open on an Open
  view, so a new deal or a draft invoice is in front of you.
- **A fee is one form.** Name, how it is billed, price, and the first payment
  date for a monthly or yearly fee; quantity, payment terms, a description and
  a status are under More. A fee with no price is priced in its own row.
- **Who signs** a document is chosen on its Send step when the client has more
  than one person. It is their main contact unless somebody else is picked
  (`Document.signerId`), and only someone with portal access can sign.

### Where the portal lives

The client portal is at `portal.ubunifutech.com`, on a host of its own, like
the console at `admin.ubunifutech.com`. On a laptop it is
`http://portal.localhost:3001`, which needs no `/etc/hosts` entry.

- **Two spellings of one page.** In the code a portal page is under `/portal`:
  that is where its files are, what a sign-in link remembers and what the help
  chat is told to link. In the browser the same page has no `/portal` in front.
  `src/proxy.ts` turns the address into the path on the way in.
  `portalHref()` in `src/lib/portal-path.ts` turns the path into the address
  wherever a link is drawn, and `toPortal()` does it for a redirect.
- **Old links keep working.** Every email sent before the move points at
  `ubunifutech.com/portal/...`, one-time sign-in links among them. The public
  host sends those to the same page on the portal host with the query string
  untouched. A form post is not sent across.
- **Email links** are built from `consoleEnv.portalOrigin`
  (`CONSOLE_PORTAL_ORIGIN`, or `https://` plus `CONSOLE_PORTAL_HOST`).
- **The portal host serves only the portal.** A link to a page of the website,
  followed there, goes to the website. `/api/portal/*` is served; no other API.
- **The domain must exist before this code is live.** The host needs adding to
  the Vercel project and a CNAME at the DNS provider. Without it, every portal
  link redirects to an address that does not answer.

### Websites on Vercel

A client's website on Vercel is a service like their hosting account: it is on
Services (the "Websites and apps" view), on the client's Services tab, on the
project it belongs to, and in the client's portal. Its page lists its parts
(today one Vercel project; an app's web part and database fit the same table,
`HostedApp`). Owners can stop it for an unpaid invoice and resume it, the same
way and on the same page as a hosting account.

- **Link**: anyone with the Services permission chooses Add a service, then
  "Website on Vercel", the project it belongs to (the client sees the
  project's name; with none, the client's own name) and the Vercel project.
  With `VERCEL_ACCESS_TOKEN` set the list comes from Vercel; without it an id
  is typed and kept unchecked. The project this console runs on
  (`VERCEL_PROJECT_ID`) and a project already linked are refused. Nothing
  changes on Vercel. **Unlink** is in the service's menu; it is refused while
  the website is stopped or billed, and changes nothing on Vercel either.
- **Overdue notice**: on an overdue invoice's page, anyone who handles invoices
  records when and how the client was told (`OverdueNotice`). A call or a
  WhatsApp message is always recorded this way. The emails can be sent by
  the console instead: see "Overdue reminders" under Hosting and email.
- **Stop** is offered only when an invoice on the website's project, or one
  billing its own fee, is overdue today and the client was given notice after
  it fell due: as long ago, and as many times, as the owner set on Settings,
  Hosting (7 days and 1 notice until changed; the same setting a hosting
  account's suspension reads). The first notice starts the count; a later
  reminder does not restart it. It asks twice, then pauses the project on
  Vercel. The main contact is emailed in plain words, without naming Vercel.
- **Resume** is always there for an owner while a website is stopped. Once a
  payment is recorded after the stop, the invoice and the receipt offer it
  too. A payment never resumes anything by itself: a person presses the
  button.
- Both claim the rows first, so two presses act once, and put them back if
  Vercel says no. Linking, unlinking, stopping, resuming and each failed
  attempt are in Activity, which names the website, never the platform's ids.
- **The portal** shows the website with its project's name, its address
  (never a `vercel.app` one), when it last changed and, while stopped, since
  when, which invoice to pay and that nothing has been deleted.

The rule is `src/lib/console/hosting-rules.ts` (`pauseStanding`), the Vercel
calls are `src/lib/console/integrations/vercel.ts` behind `AppPlatformClient`,
with a stand-in in `fake-vercel.ts` for `VERCEL_ACCESS_TOKEN="fake"`. Stopping
and resuming any service is `src/lib/console/services/service-stop.ts`; linking
and unlinking is `src/lib/console/services/apps.ts`. `npm run check:hosting`
covers the rule and the calls, `npm run check:apps` the move from the old
project columns, the stop and resume on the stand-in and a scratch database,
and what the portal shows. The console assistant has no action for any of
this, and the check fails if one is added. Railway is not linked: the console
has no control over anything hosted there.

Client sites belong in a Vercel team of their own, apart from the team this
console runs in, with `VERCEL_ACCESS_TOKEN` made for that team and its id in
`VERCEL_TEAM_ID`. The token then cannot reach the console's own project at
all; the refusal by id is kept as a second guard.

### Hosting and email: the storefront, and no server of our own

Decided on 16 December 2026 ([plan, section 13](docs/HOSTING_SERVICES_PLAN.md)):
we do not run a hosting server. Hosting and business email are sold through
a white-label reseller storefront, which takes payment and gives the client
the control panel. The console keeps clients, projects, billing, domains and
the websites on Vercel.

Everything that was built for a cPanel and WHM server of our own was removed
the same day (plan, section 14): the connection, accounts, mailboxes, Open
cPanel, the daily read of the server, and the portal's self-service for
mailboxes. The tables it used (`HostingAccount` and the columns beside it)
stay in the schema, empty and unread, because migrations only add.

- **The storefront address** is `OrgSettings.storefrontUrl`, typed by an
  owner in Settings, Hosting. `readStorefrontUrl` in `service-rules.ts`
  takes `https` only, a real host, no sign-in details in the address. With
  no address nothing about a storefront shows anywhere.
- **A storefront service** is a `ManagedService` of kind hosting or email
  with `provider = 'storefront'` (`isStorefront`).
  Staff record the domain, the plan in their own words and the renewal date
  by hand (`services/storefront.ts`); Renewals reads it like any other. The
  console never signs in to the storefront and asks it nothing.
- **Where a person is sent.** A staff member gets "Open the storefront" on
  the service; a client gets "Open the hosting shop" on Services and on the
  service. Both open a new tab. The storefront cannot sit inside our pages:
  it refuses to be framed (`X-Frame-Options: SAMEORIGIN`).
- **What the client reads** never names the company behind it
  (`STOREFRONT_CLIENT`): it is "our hosting shop", with its own sign-in.
  A client who pays by mobile money raises a request and we pay for them.
- **Removing a service** (`services/removal.ts`) takes it off our record
  and touches nothing outside: owners only, with its name typed, refused
  while a fee still bills it. A website is unlinked instead.
- **The portal reads and changes nothing** about a service
  (`services/client-services.ts`). What was bought in the hosting shop is
  managed there; for anything else a client raises a request.
- **Our own domains** (`PROTECTED_DOMAINS`, `ubunifutech.com` when empty)
  are never recorded as a client's service and their DNS records are never
  changed from here.
- **The daily run** (`GET /api/cron/services`, `vercel.json`, needs
  `CRON_SECRET`) emails the team which services renew within 30 days or are
  past their date, each once and again after 30 days
  (`services/renewal-alerts.ts`), and sends the overdue reminders when an
  owner has turned them on (`services/overdue-reminders.ts`). A reminder
  goes only for an invoice a website would be stopped for.
- `npm run check:services` covers the rules for domains, the storefront's
  address and a service's state; who may record, correct and remove a
  service; what the portal shows; the renewals email and the reminders; and
  that no code reads a hosting server and no assistant reaches a service.

### The domain registrar

The first part of doing more inside the console after the storefront
decision ([plan, section 13](docs/HOSTING_SERVICES_PLAN.md)): the console
reads our account at GoDaddy through its Domains API, version 3, and staff
change a domain's DNS records without leaving the service's page.

- **One file holds the token.** `integrations/godaddy.ts` reads
  `GODADDY_ACCESS_TOKEN`, sends it in one header, and takes it out of
  anything the registrar says back. It lists the account's domains, reads
  one, and lists, adds, replaces and removes DNS records. Every call
  answers with a result and never throws.
- **What that file never sends.** Nothing that spends money (a
  registration, a renewal, a transfer) and nothing that moves a domain
  (name servers, the transfer lock, contacts). For reading and DNS the
  token needs only `domains.domain:read` and `domains.dns:update`.
  `npm run check:registrar` fails if the file starts to send any of them.
  Buying is a separate file, below.
- **The stand-in.** `GODADDY_ACCESS_TOKEN="fake"` uses
  `integrations/fake-godaddy.ts`, which stands in for `fetch` and answers
  in the shapes GoDaddy's contract gives. Three domains, kept in
  `.next/fake-godaddy.json`. `FAKE_GODADDY_FAULT` makes it fail
  (`unreachable`, `refused`, `no_scope`, `busy`, `slow`, `no_card`,
  `declined`, `pending`, `not_reseller`). It is refused in
  production, and a production build with it stops. `GODADDY_ENV="ote"`
  points a real token at GoDaddy's test environment.
- **The rules** for a record need no registrar and are in
  `src/lib/console/dns-rules.ts`: the console writes A, AAAA, CNAME, MX and
  TXT records, with a life of ten minutes to a day; NS, SOA, SRV and CAA
  are shown and left alone.
- **On a domain service** (`services/registrar.ts`), the page asks the
  registrar for the service's own domain as it opens. A domain in our
  account shows its status, expiry, name servers and records; one that is
  not says so and offers nothing. Nothing about a record is stored. When
  the registrar's expiry date or auto-renew differs from our record, "Use
  the registrar's dates" copies them, since Renewals reads our record.
- **Guards.** Changing a record needs the `services` permission and is one
  line in Activity. Our own domains (`PROTECTED_DOMAINS`) are refused
  before the registrar is asked. Clients see none of this in the portal,
  and neither assistant can reach it.
- **Settings, Hosting** (owners) lists every domain in the account, with
  the service that records each.

### Buying and renewing a domain

The second part ([plan, section 13.1](docs/HOSTING_SERVICES_PLAN.md)). The
registrar charges the card saved on the account a purchase is made in and
a purchase cannot be undone, so the order of things is fixed and a check
holds it there.

- **The client's own account.** A new name is never bought in our account.
  Each client has a customer account of their own at the registrar, as
  they would had they bought in the storefront, and the purchase is made
  inside it (`X-Shopper-Id`), so the domain is registered in the client's
  name. An owner makes the account from Find a domain (first name, last
  name, email) or ties the client to a customer number they already have.
  The registrar wants a password when an account is made: one is made for
  that call alone and kept nowhere, and the client sets their own from the
  storefront's forgotten-password link. `services/registrar-accounts.ts`,
  `integrations/godaddy-accounts.ts`.
- **Not yet confirmed by GoDaddy**, so only ever run against the stand-in:
  that our reseller plan may make customer accounts and act in them through
  the API, that a personal access token is accepted for it, and whose
  payment method is charged for a purchase made in a customer's account.
  The stand-in's `not_reseller` fault answers as GoDaddy would if it may
  not, and the console says so in plain words.
- **A client buys for themselves, in the portal** (owner's decision, 23
  December 2026). Services, Find a domain: the main contact sets up their
  account in their own name, searches, asks a price, types the domain,
  ticks the registrar's agreements and pays. The registrar charges the card
  on the client's own account; we never see or hold a card, and what we
  earn comes from the registrar afterwards. Our own products are still
  invoiced by us. Renewing and auto-renew are on the domain's page in the
  portal, for domains in the client's own account only.
  `services/client-domain-orders.ts` is the portal's one way in: every
  function takes the signed-in contact and holds it to their own client,
  only the main contact may spend, and what a client is told never names
  the registrar's company or our own account.
- **The card cannot be entered here.** GoDaddy's API takes no card: a
  payment method is added on the account's own pages, which for a
  reseller's customers is the storefront ("the hosting shop"). With none,
  the registrar refuses the price (`NO_PAYMENT_PROFILE`) and the portal
  says "Add a card to your account first." with the link to the shop.
- **An owner buying in the console** for a client with an account charges
  that client's card, not ours. It stays an owner's action for clients who
  ask us to do it for them.
- **Mailboxes** (23 December 2026). A domain's page, in the console and
  in the portal, lists its mailboxes as the registrar holds them and adds
  one: the address, a first and last name. A mailbox uses a plan on the
  domain or the trial that comes with it. A trial renews by itself and
  charges the card on the account, so the first press comes back with
  that in words and a box to tick, and nothing is made until it is ticked.
  An owner adds in the console, the main contact in the portal. Nothing is
  kept in our database; Activity keeps who added one and what they agreed
  to. `integrations/godaddy-email.ts`, `services/registrar-mailboxes.ts`,
  `mailbox-rules.ts`. GoDaddy's Email API cannot remove a mailbox, change
  one or set its password, and its pages do not say it may act in a
  customer's account (`X-Shopper-Id`): not confirmed, stand-in only. When
  a domain has no plan with room the page says so and links to Email and
  hosting.
- **Email and hosting** (portal, Services; 24 December 2026). What the
  registrar sells besides domains: email plans, hosting, certificates,
  for one of the domains in the client's own account. "Choose" makes a
  checkout at the registrar and keeps it as a `ShopOrder`, status `open`:
  a price, nothing bought. On the order's page the main contact ticks the
  registrar's agreements and presses the button that says the price; that
  moment is written down (`submitted`) before the registrar is asked, and
  each order has its own key, so completing twice charges once. The card
  on the client's own account is charged, now and at each renewal. When
  it is bought it appears under the client's services. The same US$300
  ceiling and US dollars only. With no card on the account the page says
  so and links to where one is added. An owner can do the same for a
  client through `services/shop-orders.ts`; the console has no screen for
  it yet. `integrations/godaddy-shopping.ts`, `shop-rules.ts`.
  **GoDaddy says this API is not for reseller accounts**: the Shopping
  API's changelog entry reads "Reseller (private label) accounts aren't
  supported", and only the Domains API documents `X-Shopper-Id`. As
  documented, then, these purchases cannot be made in a client's account
  under a reseller plan, and the Email API says nothing either way. The
  screens run against the stand-in only and wait on GoDaddy's answer. What a bought hosting plan is managed
  with (its control panel) is at the registrar, not here.
- **Find a domain** (Services, then a client) asks the registrar whether a
  name is free and what a year costs. Looking keeps nothing.
- **A price** is asked for by an owner and kept as a `DomainOrder`, status
  `quoted`. The registrar holds it for a few minutes. Nothing is bought.
- **The purchase** happens on the order's page only. An owner types the
  domain and ticks the registrar's agreements; that moment is written down
  (`submitted`, who, when) before the registrar is asked, and is what the
  registrar is told. Each order has its own key, so sending it twice buys
  once. A registration makes the domain's service when the registrar says
  it is done; a renewal moves the service's date.
- **What is refused.** Anyone but an owner; a price that ran out; a premium
  name; a price not in US dollars or over US$300 (`ORDER_CEILING_MINOR`);
  our own domains; a name already a service.
- **When the registrar is slow or silent**, the order stays `submitted` and
  its page offers "Check again". Only an owner's press sends the same
  purchase again, and only while the price still stands. No schedule and
  no retry starts or repeats a purchase.
- **Whose name.** GoDaddy registers to the profile of the account the
  purchase is made in, which is the client's; the console sends no
  registrant. The order shows that name before the owner agrees. Domains
  already in our own account stay there and are renewed there.
- **Auto-renew** on a domain's page is an owner's switch in the console
  and the main contact's in the portal, since on means the card on the
  account is charged when the domain comes due.
- **The token** needs `domains.domain:create` to register and
  `domains.domain:update` to renew or change auto-renew, on top of the two
  above. Without them the registrar refuses and the console says so.
- **Where the code is.** `integrations/godaddy-purchases.ts` holds the
  calls and is imported by `services/domain-orders.ts` alone;
  `domain-order-rules.ts` holds the rules. `npm run check:domain-orders`
  covers the rules, what is sent, whole purchases against the stand-in,
  and that no schedule, client page or assistant reaches any of it.

### Available scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Start the local Next.js development server. |
| `npm run build` | Checks production variables, runs the type-scale, editor round-trip and diff checks, applies migrations and reference data, then builds. |
| `npm start` | Serve an existing production build. |
| `npm run lint` | Run ESLint across the repository. |
| `npm run typecheck` | Run TypeScript without emitting files. |
| `npm run check` | Runs lint, typecheck, `check:typography`, `check:editor`, `check:diff`, `check:dates`, `check:css`, `check:hosting`, `check:apps` and `check:services`. Only `check:apps` and `check:services` use a database, and skip that part without one. |
| `npm run check:apps` | Websites and apps: the data move, stopping and resuming on the Vercel stand-in, linking, and what the portal shows, on a scratch database it makes and drops. |
| `npm run check:services` | The rules for the services we record, then the console's Services actions, the portal, the daily run and the reminders against the database; and that no hosting server is left in the code. |
| `npm run check:signatures`, `check:renewals`, `check:blog-parity`, `check:links`, `check:assistant` | The checks that need the database in `.env`. `check:links` also needs the dev server on port 3001, and `check:assistant` needs `ANTHROPIC_API_KEY`. |
| `npm run db:migrate` | Create and apply migrations on the local database. |
| `npm run db:seed` | Load an owner, plan templates, standard terms, products and one sample client into the local database. |
| `npm run db:seed:demo` | Add five demo clients with work, money, requests and services, for judging screens on a laptop. Run after `db:seed`. |
| `npm run db:deploy` | Apply pending migrations and reference data, the way a production build does. |

### Build for production

```bash
npm run build
npm start
```

### Releasing

Every push to `main` deploys to production.

- The build stops, and the previous deployment stays live, when a required
  Production variable is missing, or when the typography, editor or diff check
  fails. Preview builds skip migrations.
- Migrations only add things: new tables, and columns that are nullable or have
  a default. The previous deployment keeps serving while the new one builds, so
  a drop or rename waits for a later deploy, once no live code reads it.
- Take a manual backup in Railway before pushing a commit that has a migration.
- The functions run in Frankfurt (`regions` in `vercel.json`), because the
  Railway database is in Amsterdam. A console page makes its queries one group
  after another, each a round trip to the database, so the distance between
  the two is paid many times per page. From Washington, where Vercel puts
  functions by default, pages took about three times as long. If the database
  ever moves, move this with it.
- To roll back, use Vercel's Instant Rollback. Once a migration has shipped,
  never `git revert` or Redeploy an old commit: the rebuild's schema check sees
  the database is ahead of that code and stops the deploy.
- If a migration was wrong, fix it forward with a new one.

---

## Project structure

```
ubunifu-tech-website/
├── public/
│   ├── brand/              # Canonical Ubunifu Ligature SVG marks and lockups
│   ├── editorial/          # Subject-specific illustrations and labelled synthetic scenes
│   ├── logo-v2.png         # Navy social/avatar tile with the Ligature
│   ├── og.jpg              # Default social preview, 1200 × 630
│   └── og.png              # Campaign master the preview is cropped from
├── _posts/                  # Blog fallback for a build with no database
├── src/
│   ├── app/                 # Next.js App Router
│   │   ├── layout.tsx       # Root layout: fonts (Poppins + Inter), metadata, JSON-LD
│   │   ├── page.tsx         # Home
│   │   ├── globals.css      # Design tokens (CSS variables) + base styles
│   │   ├── icon.tsx         # Generated Ubunifu Ligature favicon
│   │   ├── apple-icon.tsx   # Generated Ubunifu Ligature touch icon
│   │   ├── build/           # /build — Services
│   │   ├── industries/      # /industries — sectors we serve
│   │   ├── work/            # /work + /work/[slug] — client case studies
│   │   ├── products/        # /products — Ubunifu software products
│   │   ├── about/           # /about — vision, mission, story, team
│   │   ├── blog/            # /blog + /blog/[slug]
│   │   ├── brand/           # /brand — live brand kit and asset downloads
│   │   ├── careers/         # /careers (footer link)
│   │   ├── contact/         # /contact — the single form
│   │   ├── privacy/         # /privacy — contact and careers privacy notice
│   │   └── api/contact/     # POST /api/contact (Resend + bot protection)
│   ├── components/          # Section + UI components (co-located CSS Modules)
│   ├── content/             # Editable page data — no JSX logic (see below)
│   └── lib/                 # Blog, email, metadata, and social-image helpers
├── .env.example             # Safe server-environment template
├── docs/                    # Positioning, brand, content map, roadmap, changelog, artwork notes
├── next.config.ts           # Next.js configuration and security headers
└── README.md                # This file
```

**Content is data.** Copy and lists live in [`src/content/`](src/content/) so marketing edits
don't touch component code: `site.ts` (company info, nav, footer), `services.tsx`,
`sectors.tsx`, `pillars.tsx`, `values.tsx`, `about.tsx`, `products.tsx`, `portfolio.tsx`,
`team.tsx`, `testimonials.tsx`.

---

## Brand

Light, warm, modern: a soft lavender background (`#F4F2FB`), a warm-orange primary
(`#FF6B2C`), and a deep-purple accent (`#6D3FE8`) on deep-navy text (`#1F1A36`). The
canonical logo is the original **Ubunifu Ligature**: an open-stroke orange U and violet T
interlocked as one forward-moving glyph. Dark navy anchors the wordmark and broader system.
Its full lockup spells **Ubunifu Technologies** at one size on one baseline. The mark uses two
solid identity colors; orange-to-purple gradients are a separate
device for large paths, headlines, and atmospheres. The company tagline remains supporting copy,
never part of the navigation or logo lockup.

Design tokens are the single source of truth — every color, font, and spacing value lives in
[`src/app/globals.css`](src/app/globals.css). See [`BRANDING.md`](docs/BRANDING.md) for the full
system, [`public/brand/`](public/brand/) for canonical SVG assets, and
[`/brand`](https://ubunifutech.com/brand) for the shareable brand kit and downloads.
`public/logo-v2.png` is the social avatar. `public/og.jpg` is the social preview, a 1200 × 630 crop of `public/og.png`, which remains campaign media rather than a canonical logo master.

---

## Documentation

| Doc | Owns |
|---|---|
| [`POSITIONING.md`](docs/POSITIONING.md) | Company model, services, products, sectors, claim boundaries, and voice |
| [`BRANDING.md`](docs/BRANDING.md) | Ubunifu Ligature, palette and contrast, typography, editorial imagery, and asset paths |
| [`WEBSITE_CONTENT.md`](docs/WEBSITE_CONTENT.md) | "Site as built" — page map, where each piece of content lives |
| [`PROJECT_ROADMAP.md`](docs/PROJECT_ROADMAP.md) | Development roadmap (phases + status) |
| [`SITE_IMPROVEMENTS.md`](docs/SITE_IMPROVEMENTS.md) | Running changelog of site work |
| [`HOSTING_SERVICES_PLAN.md`](docs/HOSTING_SERVICES_PLAN.md) | Build plan for hosting, email and domains in the console and portal: decisions, data model, security rules, screens, phases |
| [`HOSTING_SERVICES_RESEARCH.md`](docs/HOSTING_SERVICES_RESEARCH.md) | What that plan rests on: hosts, email and domain providers, design practice, the cPanel API, and a review of the code |

---

## Contact

- **Website:** [ubunifutech.com](https://ubunifutech.com)
- **Email:** info@ubunifutech.com
- **Phone / WhatsApp:** +255 748 548 816
- **Location:** Tanzania

---

© 2026 Ubunifu Technologies. All rights reserved.

**Built in Tanzania.**
