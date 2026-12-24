# Hosting, email and domains: build plan

Written 14 December 2026. This is the plan for selling hosting, business email
and domains to clients and letting them see and manage those services in the
portal, with staff running everything from the console. It is written to be
implemented phase by phase, one pull request per phase. Section 12, added the
same day, extends it to websites and apps deployed on Vercel and Railway.

**Read section 14 first.** On 16 December 2026 the owner decided against a
hosting server of our own, and the code sections 1 to 11 describe was
removed. They are kept as the record of what was built and why; sections 12
(Vercel and Railway), 13 (the storefront and the registrar) and 14 are what
stands.

Read this with [`README.md`](../README.md), which owns the conventions the code
already follows, and [`HOSTING_SERVICES_RESEARCH.md`](HOSTING_SERVICES_RESEARCH.md),
which holds the provider, pricing and design research this plan rests on.

---

## 1. What this builds

A client of Ubunifu can have a hosting account, mailboxes on their own domain
and a domain name looked after by us. Today that work is done by hand and
recorded nowhere but the fee that bills it. After this:

- **Staff** see every service for every client on one console page, create a
  hosting account, add and remove mailboxes, reset a password, open a client's
  cPanel, and see what is close to its limit or its renewal date.
- **Clients** see their services in the portal with renewal dates and usage.
  Where we have switched self-service on, the people they choose can add a
  mailbox, reset a password, change a mailbox's storage and open cPanel or
  webmail without a second sign-in. Where we manage it for them, the page says
  so and a change is one request away.
- **Billing stays where it is.** Fees, renewals, invoices, payments and
  receipts are the console's own. Nothing here replaces them.

### What it does not build

- **No WHMCS.** The console already holds clients, people, recurring fees,
  renewals, invoices, payments, receipts, refunds and requests. WHMCS would be
  a second copy of all of that.
- **No online checkout.** A client does not buy a plan with a card or mobile
  money in this build. Staff create the service and the fee that bills it.
  Payments are still recorded by a person (`PaymentMethod`, `Payment`).
- **No registrar or DNS API yet.** Domains are tracked (name, registrar,
  expiry, who it is registered to) and renewed by a person. Registering and
  editing DNS from the portal is section 11.
- **No copy of cPanel.** Files, databases, FTP, SSL and everything else a
  client rarely touches stay in cPanel, one button away.
- **Nothing for sites we host on Vercel.** The Hosting section on a project
  (`services/hosting.ts`) is untouched. cPanel is for email and for PHP or
  WordPress sites; the Next.js sites we build stay on Vercel. (True of
  phases 1 to 5. Section 12, added afterwards, brings those sites and apps
  on Railway into the same list.)

---

## 2. Decisions

Made, with the reason. Change one only with the owner.

| Decision | Why |
|---|---|
| The console is the billing engine; `ManagedService` is the record of a service | It exists, it already links a service to the fee that bills it, and Renewals already reads it. |
| Mailboxes are not stored in our database | The server is the truth. A copy would drift the first time someone adds a mailbox in cPanel. We keep counts and usage as a cache with the time they were read. |
| A mailbox password is never stored, logged, emailed or written to Activity | Whoever holds it reads that person's mail. It is generated on the server, shown once to the person who asked, and gone. |
| Self-service is off until someone switches it on, per service | The safe default for a consultancy whose promise is "we look after it". |
| Managing services is a permission a client's main contact gives a colleague | Resetting a mailbox password is the power to read a colleague's mail. Being in the portal is not enough. |
| Staff create and remove accounts; clients never do | Creating costs us an account slot; removing destroys mail. |
| Copilot gets no action for any of this | Same rule as pausing hosting. A check fails if one is added. |
| The server is reached through one small interface with a cPanel implementation behind it | A second server, or a dedicated email provider for a premium tier, becomes a new implementation and not a rewrite of the screens. |
| A stand-in server ships with the code | There is no reseller account yet. The stand-in lets every screen be built, checked and demonstrated, and stays as the test double afterwards. |

Still open, for the owner:

1. **Which host.** Section 3 of the research names a shortlist and the three
   questions that decide it. Nothing in phases 1 to 4 depends on the answer.
2. **Whether clients may delete a mailbox themselves** when self-service is on.
   **Decided, 14 December 2026: yes**, behind a typed confirmation and the
   portal password, and they can still ask us to do it instead.
3. **The second factor for staff** (phase 0) is planned as a code from an
   authenticator app. Passkeys are the alternative: better to use, more to
   build.
4. **What suspending for non-payment does to email.** Suspending a cPanel
   account stops the site and the mail together. The plan reuses the existing
   rule (overdue, notice on record for seven days, an owner presses the
   button) and says so in the warning. The owner may prefer a longer notice
   for email than for a website. **Decided, 14 December 2026: the owner sets
   it.** Settings, Hosting holds the notice period in days and how many
   notices the client must be given; seven days and one notice until changed.
   The same setting governs pausing a site on Vercel. **Also decided that
   day: the notices can be emailed automatically.** An owner turns it on in
   the same place; the daily run then emails the main contact, spread across
   the notice period, and records each email as a notice. A call or a
   WhatsApp message stays a person's job and is recorded by hand. Suspending
   and pausing stay with an owner: the run only tells the team when the
   period is over.

---

## 3. How it fits the code

The existing Vercel link is the pattern, in three layers. Follow it.

| Layer | Vercel today | This build |
|---|---|---|
| Transport: says what to send and reads the answer. No rules, no database. | `src/lib/console/hosting.ts` | `src/lib/console/integrations/whm.ts`, `integrations/fake-whm.ts`, `integrations/index.ts` |
| Rules: pure functions, no database, no network, so a check script can call them. | `src/lib/console/hosting-rules.ts` | `src/lib/console/service-rules.ts` |
| Service: permission, database, the call, the audit line. Forms call this and nothing else. | `src/lib/console/services/hosting.ts` | `src/lib/console/services/managed-services.ts`, `services/mailboxes.ts` |
| Check | `scripts/check-hosting.mts` | `scripts/check-services.mts`, added to `npm run check` |

`integrations/` is new, and is where every outside system goes from now on: a
registrar and a payment gateway will follow this one. `hosting.ts` (Vercel)
stays where it is in this build; moving it is a rename for a quiet day, not
part of this work.

Two things in the code today are not the pattern and should not be copied:

- Rules written inside `'use server'` action files. There are far more
  database calls in `*actions.ts` than in `services/`. Everything new goes in
  a service that takes an actor, so that a scheduled job or a webhook can call
  it later without a staff session.
- `isOwner` as the gate (`services/hosting.ts`). New gates are a permission,
  with owner-only kept for what destroys or suspends.

### The provider interface

```ts
// src/lib/console/integrations/types.ts
export type ProviderProblem =
  | 'not_configured' | 'refused' | 'not_allowed' | 'not_found'
  | 'conflict' | 'invalid' | 'unreachable';

export type ProviderResult<Value> =
  | { ok: true; value: Value }
  | { ok: false; problem: ProviderProblem; detail?: string };

export interface HostingProvider {
  /** What this token may do, read from the server: for the settings page, and to hide what is not granted. */
  capabilities(): Promise<ProviderResult<Capabilities>>;
  listPlans(): Promise<ProviderResult<Plan[]>>;
  listAccounts(): Promise<ProviderResult<Account[]>>;
  getAccount(username: string): Promise<ProviderResult<Account>>;
  createAccount(input: { username: string; domain: string; plan: string; contactEmail: string }): Promise<ProviderResult<Account>>;
  setSuspended(username: string, suspended: boolean, reason?: string): Promise<ProviderResult<{ suspended: boolean }>>;
  changePlan(username: string, plan: string): Promise<ProviderResult<Account>>;
  removeAccount(username: string): Promise<ProviderResult<null>>;

  listMailDomains(username: string): Promise<ProviderResult<string[]>>;
  listMailboxes(username: string): Promise<ProviderResult<Mailbox[]>>;
  createMailbox(username: string, input: { address: string; password: string; quotaMb: number }): Promise<ProviderResult<null>>;
  setMailboxPassword(username: string, address: string, password: string): Promise<ProviderResult<null>>;
  setMailboxQuota(username: string, address: string, quotaMb: number): Promise<ProviderResult<null>>;
  setMailboxSignIn(username: string, address: string, allowed: boolean): Promise<ProviderResult<null>>;
  removeMailbox(username: string, address: string): Promise<ProviderResult<null>>;

  /** Server names and ports for a mail app. */
  mailSettings(username: string, address: string): Promise<ProviderResult<MailSettings>>;
  usage(username: string): Promise<ProviderResult<Usage>>;

  /** A one-time address that signs the person in to cPanel. Never logged, never stored. */
  openControlPanel(username: string): Promise<ProviderResult<{ url: string }>>;
}
```

`detail` is the server's own sentence when it has one (a password it found too
weak, a mailbox that already exists). It is shown to staff. A client sees it
only for `invalid` and `conflict`, where it is about what they typed.

`integrations/index.ts` returns the provider for a server key. `WHM_HOST=fake`
returns the stand-in. The stand-in is refused when `VERCEL_ENV=production`.

There is deliberately no call that signs someone in to a mailbox. The server
can do it (`create_user_session` with `webmaild` and an address), and it would
let anyone who manages services read a colleague's mail silently. A reset at
least locks the owner out and is noticed. "Open webmail" is a plain link to
the webmail sign-in page.

### Data model

Additive only, as the release rules require. New tables, and new columns that
are nullable or have a default.

```prisma
enum HostingAccountStatus {
  provisioning // written before the server is asked, so a timeout is not a mystery
  active
  suspended
  failed       // the server said no; lastError says why; Retry is offered
  removed
}

/// One cPanel account on a server we resell. The commercial side (what it is
/// called, what bills it, when it renews) is its ManagedService.
model HostingAccount {
  id               String               @id @default(cuid())
  clientId         String
  client           Client               @relation(fields: [clientId], references: [id], onDelete: Restrict)
  managedServiceId String               @unique
  managedService   ManagedService       @relation(fields: [managedServiceId], references: [id], onDelete: Restrict)
  /// Which server it is on. One today; a column so a second is not a migration.
  server           String               @default("primary")
  /// The cPanel user. Never taken from a request: always read from this row.
  username         String
  domain           String
  plan             String?
  status           HostingAccountStatus @default(provisioning)
  suspendedAt      DateTime?
  suspendedReason  String?
  lastError        String?
  /// What the server said when last asked. A cache, shown with syncedAt.
  diskUsedMb       Int?
  diskLimitMb      Int?
  mailboxCount     Int?
  mailboxLimit     Int?
  syncedAt         DateTime?
  createdAt        DateTime             @default(now())
  updatedAt        DateTime             @updatedAt
  removedAt        DateTime?

  @@unique([server, username])
  @@index([clientId])
  @@index([status])
}
```

Added to existing models:

- `ManagedService.selfService Boolean @default(false)`: whether the client's
  own people may manage it in the portal.
- `ManagedService.registrant String?` and `ManagedService.notes String?`: for a
  domain, whose name it is registered in, and anything staff need to remember.
- `ClientContact.canManageServices Boolean @default(false)`: the main contact
  can always; they give it to a colleague on the Team page.
- `ManagedService.hostingAccount HostingAccount?`, `Client.hostingAccounts`.
- `OrgSettings.hostingAccountLimit Int?` and `hostingDiskLimitMb Int?`: what our
  plan with the host allows, typed in by an owner. The server does not tell a
  reseller its own limits.
- `Session.reauthAt DateTime?`: when this session last proved its password
  (rule 12).
- Phase 0 adds the staff second factor's columns; see there.

New `AuditAction`s in `src/lib/console/activity.ts`, each with a label:
`service.created`, `service.updated`, `service.removed`,
`service.self_service_changed`, `hosting_account.created`,
`hosting_account.linked`, `hosting_account.failed`, `hosting_account.suspended`,
`hosting_account.resumed`, `hosting_account.plan_changed`,
`hosting_account.removed`, `hosting_account.session_opened`, `mailbox.created`,
`mailbox.password_reset`, `mailbox.quota_changed`, `mailbox.sign_in_changed`,
`mailbox.removed`, `contact.services_access_changed`. The summary names the
mailbox address. Metadata never holds a password or a session address.

### Environment

Added to `.env.example` with the same care as the others, and to
`scripts/check-env.mjs` as optional:

```
WHM_HOST=""            # server123.example.com, or "fake" for the stand-in
WHM_PORT=""            # empty means 2087
WHM_USERNAME=""        # the reseller's WHM user
WHM_API_TOKEN=""       # made in WHM, Development, Manage API Tokens
WHM_PROTECTED_DOMAINS="" # comma-separated; empty means ubunifutech.com. See rule 5.
MAIL_HOST=""           # what clients type as their mail server; empty means what the server reports
WEBMAIL_URL=""         # empty means https://<WHM_HOST>:2096
CRON_SECRET=""         # phase 5: the daily read; Vercel sends it as a Bearer token
```

---

## 4. The server contract

The full reference, with sample answers and the documentation address for
each call, is in the research document, section 7. This is the part the code
depends on. It comes from cPanel's published API description (version
11.138). None of it has been run against a live server yet: section 8 is
where that happens.

**How to call**

- `https://<WHM_HOST>:<WHM_PORT>/json-api/<function>`, with
  `Authorization: whm <WHM_USERNAME>:<WHM_API_TOKEN>` and `api.version=1`.
- Send every call as `POST` with the parameters in a form body, never in the
  address. The documentation shows `GET`, and a password in an address ends
  up in the server's access log. Confirm on the first real connection that
  `POST` is accepted for each call (section 8).
- Booleans are `1` and `0`. Usernames are sent in lower case.
- Never turn certificate checking off. Call the name the certificate covers.
- 15 seconds for a read, 90 for `createacct` and `removeacct`.

**How to read the answer**

1. The HTTP status first. A bad or expired token is reported as 403 with a
   body that is not the usual shape. Read that as `refused`.
2. Then `metadata.result`: `1` worked, `0` did not, and `metadata.reason`
   says why. A reason starting "Permission denied" is `not_allowed`.
3. For a cPanel function called through WHM, then `data.uapi.status` and
   `data.uapi.errors`. Both levels must say yes.
4. Numbers often arrive as text ("14M", "unlimited", "1.75"). Parse them in
   one place. Mailbox sizes: use `_diskused` and `_diskquota`, which are
   bytes; `_diskquota` of 0 means no limit.
5. Throw away `metadata.output.raw` without reading it. For `createacct` it
   holds the account's password.

**Which call does what**

| Interface | Server call | Privilege on the token |
|---|---|---|
| `capabilities` | `myprivs` | `basic-whm-functions` |
| `listPlans` | `listpkgs` with `want=creatable` | `list-pkgs` |
| `listAccounts` | `listaccts` with a `want` list | `list-accts` |
| `getAccount` | `accountsummary` | `acct-summary` |
| `createAccount` | `verify_new_username`, then `createacct` with a password we generate and discard | `create-acct` |
| `setSuspended` | `suspendacct`, `unsuspendacct` | `suspend-acct` |
| `changePlan` | `changepackage` | `upgrade-account` |
| `removeAccount` | `removeacct` | `kill-acct` |
| every mailbox call | `uapi_cpanel` with `cpanel.user`, `cpanel.module=Email`, `cpanel.function` | `cpanel-api` and `list-accts` |
| `listMailDomains` | `Email::list_mail_domains` | |
| `listMailboxes` | `Email::list_pops_with_disk`, leaving out the row called "Main Account" | |
| `createMailbox` | `Email::add_pop` (`email` is the part before the @, `quota` in MB, `send_welcome_email=0`) | |
| `setMailboxPassword` | `Email::passwd_pop` | |
| `setMailboxQuota` | `Email::edit_pop_quota` | |
| `setMailboxSignIn` | `Email::suspend_login`, `Email::unsuspend_login` (full address) | |
| `removeMailbox` | `Email::delete_pop` | |
| `mailSettings` | `Email::get_client_settings` | |
| `usage` | `StatsBar::get_stats` with `display=diskusage\|emailaccounts` | |
| `openControlPanel` | `create_user_session` with `service=cpaneld` | `create-user-session` |

The token is made with exactly the privileges in the right-hand column and no
others. Not `all`, not `passwd`, not `manage-api-tokens`. cPanel's own
documentation warns that `create-user-session` lets a token step outside its
other limits; that is the price of Open cPanel, and the reason the host may
refuse it. `capabilities` reads what was granted, and the screens hide what
was not.

**Things the documentation says that are easy to get wrong**

- A cPanel username is at most 16 characters, lower-case letters and digits,
  not starting with a digit or `test`, and its first eight characters must be
  unique on the server. Suggest one from the domain and check it with
  `verify_new_username` before creating.
- A reseller can only touch accounts it owns. For anyone else's the server
  answers as if the account did not exist.
- Disk figures can be up to 15 minutes old, and a mailbox's size can lag
  after mail is deleted. Show "as of" and do not promise live numbers.
- A session address works once, for the person who follows it. Make it when
  the button is pressed and redirect at once.
- The weak-password sentence is not documented. Our generated passwords pass
  any setting; a person's own typed password is not offered in this build.
- No rate limits are documented. Stay gentle: no page makes more than three
  calls, and the list pages make none.

---

## 5. Security rules

Every one of these is checked in the service layer on the server, whatever a
page showed. A page showing a button is never what allows it.

**The token**

1. `WHM_API_TOKEN` is read only in `integrations/whm.ts`, which is
   `server-only`. It never reaches a client component, a log line, an error
   message or Activity.
2. Nothing the server sends back is logged or shown raw. `whm.ts` returns
   typed results and its own sentences, as `hosting.ts` does for Vercel. One
   function strips the token, the `Authorization` header, any `cpsess`
   address and any `password=` value from whatever is logged on failure.
3. The token has only the privileges in section 4.
4. The token cannot be tied to an address from Vercel's ordinary functions,
   which have no fixed one. Vercel's Static IPs would allow it and is worth
   its price once clients' mail depends on this. Until then the limited
   privileges and rotation are the control. Rotating is one environment
   variable and a redeploy; the README says how.

**Who may do what**

5. **Our own domain is out of bounds.** Staff sign in to the console with a
   link sent to their mailbox, so whoever can reset a staff mailbox can
   become that member of staff. No account may be created or linked for a
   domain in `WHM_PROTECTED_DOMAINS`, and no mailbox action is taken on one,
   by anyone, from either side. The sentence says why.
6. Console: seeing services needs the `services` permission (new; on for
   admins, off for members). So do creating, linking, changing a plan and
   opening a client's cPanel. Suspending, resuming and removing an account
   are owners only, like pausing hosting.
7. Portal: every read and every action finds the `HostingAccount` by its id
   **and** the signed-in contact's own `clientId`, in one query. Never by a
   cPanel username, a domain or an address from the request.
8. Portal actions also need all of: the service's `selfService` is on; the
   contact is the main contact or has `canManageServices`; the account is
   `active`; the session is a full sign-in, never a shared link
   (`portal/link/[token]`). Each refusal has its own plain sentence.
9. A mailbox address in a request is split, and its domain must be one the
   server lists for that account. The part before the @ must match
   `^[a-z0-9][a-z0-9._-]{0,62}$` and must not be `cpanel`. Nothing a person
   typed is sent to the server before both pass.

**Passwords and sessions**

10. A new or reset mailbox password is generated on the server with
    `crypto.randomInt`, 20 characters from an alphabet without look-alikes,
    and returned once in the action's result. It is not in an address, a
    cookie, a log or Activity.
11. A password travels to the server in a `POST` body only.
12. **Asking again.** In the portal, resetting a password, removing a mailbox
    and opening cPanel need the person's own portal password to have been
    entered in the last 15 minutes (`Session.reauthAt`, checked with the same
    function `changePassword` uses). The dialog asks for it in place when it
    is needed. A stolen session, which lasts 30 days, is then not enough.
13. Opening cPanel is a form `POST` to a route handler that checks every rule
    above, asks the server for a session address, records
    `hosting_account.session_opened`, and answers with a redirect carrying
    `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. Never a link
    a browser could prefetch.
14. Staff opening a client's cPanel is recorded under the staff member's name
    and shows in the client's Activity.
15. **The owner of the account hears about it.** When a mailbox password is
    reset or a mailbox is removed, the client's main contact is emailed who
    did it and when, with no password in the message. A colleague quietly
    taking over someone's mailbox is then not quiet.

**Limits and damage**

16. Portal changes are counted per contact in `RateLimitHit`: 20 changes an
    hour, 5 removals a day, 10 cPanel openings an hour. `allow()` lets a
    request through when the count cannot be read; these use a new variant
    that refuses instead.
17. Removing a mailbox asks for the address to be typed. Removing a hosting
    account asks for the domain, says how many mailboxes go with it, and is
    refused while the fee that bills it is still active.
18. Creating an account writes the row as `provisioning` first, with the
    username under the unique index, and returns. The call to the server runs
    in `after()`. The audit line for the intent is written with the row, in
    one transaction, not after the call. If no answer comes back the account
    is read once to see whether it exists. A row still `provisioning` after
    two minutes is checked again the next time anyone opens it or the list,
    and by the daily job in phase 5.
19. Suspending for non-payment uses `pauseStanding` from `hosting-rules.ts`
    unchanged: an invoice overdue today, a notice on record for `NOTICE_DAYS`,
    an owner, two presses. The warning says email stops as well as the site.
    A payment never resumes anything by itself. The row is claimed first
    (`updateMany … where status`), then the server is asked, as `pauseHosting`
    does.

**The assistants**

20. `staff-agent/actions/` gains nothing. `check-services.mts` fails if any
    file under `staff-agent/` imports from `integrations/`,
    `services/mailboxes` or `services/managed-services`.
21. The portal's Help may say what services a client has and when they renew,
    from the same query the page uses. It cannot change anything and is never
    given a mailbox list.

**Before the real token is set in production**

A review of the code as it stands found no way for one client to reach
another's records and no injection path. It also found that the console and
portal were built for a system that could not destroy anything outside its own
database. These close that gap. All of them are phase 0, and the token waits
for them; building against the stand-in does not.

| What | Why it matters now | Size |
|---|---|---|
| A second factor for staff sign-in | A staff session will be able to reset any client's mail. Today a session is one emailed link away. | Medium |
| Session cookies renamed with the `__Host-` prefix | Any other site on `ubunifutech.com` (Sifa is one) can otherwise plant a cookie that puts someone in another person's session. Signs everyone out once. | Small |
| The portal checks its own host, as the console does (`assertAdminHost`) | The split between hosts is routing; pages must not rely on it. | Small |
| `sameOrigin` on every `POST` route handler | Server actions check it already; the upload and sign-out routes do not. | Small |
| A content security policy with a nonce on the console and portal hosts | Nine places render HTML from a hand-written renderer. It is careful, and one mistake in it would now be worth a cPanel session. Start in report-only. | Medium |
| A GitHub Action that runs every check, including the ones the build leaves out (`check:proxy`, `check:billing`, `check:transitions`, `check:renewals`, `check:signatures`) with a Postgres service | Every push to `main` deploys. Nothing runs the access and money checks today. | Small |

---

## 6. Screens

One rule above the rest: these are working screens, so they are tables,
plain status words and one clear action, in the vocabulary the console and
portal already have (`src/styles/forms.module.css`, `table.module.css`,
`tones.module.css`, `Figures`, `ListToolbar`, `RowMenu`, `Modal`, `Callout`,
`ConfirmRemoval`). No new visual language.

### Design rules

From the research (section 6 there has the sources) and from what is already
here:

1. **Home opens with what needs the person**, most urgent first, each with one
   action. Then how things stand. Then the lists. Never a grid of equal
   number cards.
2. **Rows and columns are a table.** Services, mailboxes, domains, plans.
   Sortable where there can be more than a screenful, numerals lined up
   (`font-variant-numeric: tabular-nums`), dividers between rows, no zebra.
3. **A status is a word with a mark beside it**, from one fixed list, with
   colour last. Nothing moves unless work is in progress.
4. **Each state says its cause, what to do and how long.** Being set up,
   failed, suspended, over its storage, renewing soon and server not answering
   are different states with different sentences.
5. **The server not answering is not an error page.** The page shows what was
   last read with "as of" and its time, a line saying so, and the buttons that
   need the server are inactive with the reason.
6. **Typed confirmation only where something is destroyed.** Everything else
   is a plain confirm or needs none.
7. **A button to somewhere else says where**: "Open cPanel", "Open webmail".
   New tab. When it fails, say so and give the address to sign in by hand.
8. **Settings a person needs twice have a page.** Mail server names and ports
   are never shown only once.
9. **Navigation never wraps.** On a phone the portal's sections are one row
   that scrolls, and a table becomes a list that keeps its status and its
   action.
10. **Words.** Sentence case. Say what the thing is, not what the screen is.
    No sentence that only repeats its heading. Dates and money through
    `formatDate`, `formatShortDate` and `formatMoney`.
11. Type sizes, weights and tracking come from the tokens. `npm run
    check:typography` and `check:css` must pass.

The fixed list of states, used on both sides:

| State | Word | Tone | Shown when |
|---|---|---|---|
| provisioning | Being set up | live | the row is `provisioning` |
| active | Active | good | |
| over storage | Storage full | warn | a mailbox or the account is at 100% |
| near storage | Nearly full | warn | at 85% or more |
| renewing soon | Renews in N days | warn | within 30 days |
| past renewal | Renewal overdue | bad | `renewsAt` has passed |
| suspended | Suspended | bad | `suspended` |
| failed | Could not be set up | bad | `failed` |
| unknown | Not checked since … | neutral | the server did not answer |

### What is already here and should change

Both sides were looked at as they are today, signed in as the seeded owner and
the seeded client, at 1440 and 390 wide. These are worth fixing as part of
this work, because the new screens will sit beside them and inherit them.

**Both sides**

1. **An empty list draws a whole table.** Invoices, Payments, Requests and the
   console Home show a row of column headings over a tall blank box. An empty
   list is one sentence and, where there is one, the action that would fill
   it. No headings, no box. Fix it once in the shared table pieces
   (`table.module.css`, `InvoicesTable`, `PaymentsTable`, `ListToolbar`) so
   every list gets it.
2. **Remove has a card of its own** at the foot of the client page and the
   project page, as large as the sections that matter. Both pages already
   have a menu at the top right. Remove goes there.
3. **Headings in two colours** in the portal ("Invoices and receipts", "Your
   requests"). Colour should mean something on a working screen. One colour.

**Portal**

4. **The bar wraps to two rows on a phone** and has no Home. Fixed by the
   navigation in this section.
5. **Home is a grid of project cards** with one card in it for most clients,
   and says nothing about money or services. Fixed by Home in this section.
6. **Requests opens on the form**, with the list of requests, which is what
   someone comes back to read a reply in, below the fold. The list comes
   first. New request is a button that opens the form. The form gains "About
   a service" beside "Which project", and the kinds gain email, hosting and
   domain.
7. **A project's "What we need from you" is six open text boxes**, each with
   its own button, about two screens long. Each item becomes a row that says
   what is needed and whether it is done, and opens to answer. Done items
   close up.
8. **Team** says anyone listed "can see your projects, documents and
   invoices". With services that sentence has to become true again: say what
   everyone sees, and what only people who manage services can do.

**Console**

9. **Home has no standing picture.** When nothing needs the person it is a
   greeting and an empty table. Fixed by Home in this section.
10. **A client's page is one long scroll** of five sections, most of them
    empty for a new client. It gets the tabs the project page already has:
    Overview (figures, what is open, lately), Projects, Money, Services,
    People, Activity. `Tabs` exists.
11. **A project's header carries three buttons and a paragraph** pushed to the
    right ("Send the proposal", "Start the work", "Raise an invoice", and a
    sentence about the deposit). One next step as the main button, the rest
    in the menu, and the sentence under the title where it will be read.
12. **A project's Hosting box is an open form** in the side column for every
    project, linked or not. Unlinked, it is one line and a Link button. It
    also names the client's hosting or email service when there is one.
13. **Renewals is four number boxes over four tables**, three of them usually
    empty. Fixed by Renewals in this section.

Each of these is its own commit with a before and after picture. None of them
removes something a person can do today; `npm run check:links` passes after
each.

Past this list: when a screen being changed has a problem of the same kind,
fix it and say so in the pull request. When it has a different kind of
problem, write it down in the pull request and leave it.

### Portal

**Navigation.** Home, Projects, Services, Invoices, Documents, Requests. Team
leaves the bar: it is already in the profile menu, and it is an account
matter. Services appears only when the client has one. A number beside
Services counts services that need the client (suspended, storage full,
renewal overdue).

**Home (`/portal`)**, replacing today's page of project cards:

1. The greeting and one sentence that is true: "Two things need you." or
   "Nothing is waiting on you."
2. **Needs you**: the existing list (invoices to pay, documents to sign, items
   to send, requests to answer) plus service lines (a suspended service with
   its invoice, a mailbox that is full, a domain inside 30 days of expiry
   where the client renews it themselves).
3. **How things stand**: one `Figures` strip, each figure a link: projects in
   progress; services, with the next renewal date under it; what is owed;
   open requests.
4. **Projects** as a table: name, stage, progress, waiting on you, aiming for.
   One project is one row, not one card in an empty grid.
5. **Services** as a table: the first five, with "All services" when there are
   more.
6. Shortcuts as plain buttons under the heading: New request; Add a mailbox
   (when they may); Pay, when something is owed.

**Projects (`/portal/projects`)**: the same table, all of them, with finished
ones under a view.

**Services (`/portal/services`)**: one table.

| Service | For | Status | Renews | Looked after by |
|---|---|---|---|---|
| Business email | nifuate.co.tz, 8 mailboxes | Active | 31 Oct 2027 | You and Ubunifu |
| Domain name | nifuate.co.tz | Renews in 21 days | 4 Jan 2027 | Ubunifu |

"Looked after by" is "Ubunifu" when self-service is off, "You and Ubunifu"
when it is on. Empty state: one sentence saying services we host or manage for
them appear here, and a New request button.

**A hosting or email service (`/portal/services/[id]`)**

- Header: the domain, the plan in plain words, the status, the renewal date,
  and two buttons. Open webmail is a plain link to the webmail sign-in page,
  for anyone. Open cPanel signs the person in, and is there only for people
  who may manage and only when the server grants sessions.
- A suspended account has a `Callout` at the top naming the invoice with a
  link to it, saying mail and the site are stopped and nothing is deleted.
  Everything below stays readable; the buttons are inactive.
- **Mailboxes**, a table:

  | Address | Storage | Status | |
  |---|---|---|---|
  | info@nifuate.co.tz | 1.2 GB of 5 GB, with a thin bar | Active | row menu |

  Row menu: Reset password, Change storage, Stop sign-in or Allow sign-in,
  Remove. Above the table: "8 of 20 mailboxes" and Add a mailbox.
- **Add a mailbox** is a `Modal`: the name, then `@` and the domain (a select
  when the account has more than one, plain text when it has one); storage
  from a short list (1, 2, 5, 10 GB, limited to what the plan leaves); who it
  is for, optional, for our own record in Activity. Submitting shows, in the
  same dialog, the address and the password with a Copy button each, the line
  "This password is shown once. Give it to the person and ask them to change
  it in webmail.", and a link to Set up a phone or computer. Reset password
  ends on the same step. Where rule 12 needs the person's portal password,
  the dialog asks for it as its first field, once, and not again for 15
  minutes.
- **Set up a phone or computer (`/portal/services/[id]/setup`)**: incoming and
  outgoing server, ports, encryption, "your full email address" as the
  username, the webmail address. Each value has Copy. It is a page, linked
  from the header and from the dialog, so it can be found again.
- **Usage**: storage used of the plan's limit, and the time it was read.
- **When we manage it** (self-service off, or a person without the
  permission): the mailbox table is still there to read, with no row menus and
  no Add button, under the line "Ubunifu looks after this for you. Tell us
  what to change and we will do it." with a button that opens a new request
  with the service named in its subject.

**A domain (`/portal/services/[id]` for kind `domain`)**: the name, who it is
registered to, the registrar, the expiry date, whether we renew it
automatically, and the same request button. No actions in this build.

**Team (`/portal/team`)**: the main contact sees a "Can manage services" switch
on each colleague's row, with one line under the heading saying what it
allows, including that it lets them reset a colleague's email password.

### Console

**Navigation.** Services, between Projects and Money, with a count of
services needing attention. Shown to roles with the `services` permission.

**Home.** Above the table that is there now, one `Figures` strip: open
projects; owed to us; renewals due in 45 days; services needing attention.
Each is a link to its list, already filtered. The attention table gains
service rows: could not be set up, storage full, renewal overdue, suspended.

**Services (`/admin/services`)**: `ListToolbar` with views All, Needs
attention, Hosting and email, Domains, and search. Above it, one line of
capacity read from the server: "14 of 25 accounts, 31 GB of 80 GB, as of
09:12". A table:

| Service | Client | Kind | Plan | Usage | Status | Renews | Fee |
|---|---|---|---|---|---|---|---|

Fee is the linked fee's amount and cycle, or "Not billed" in the warn tone: a
service nobody is charging for is a thing to notice.

**New service (`/admin/services/new`, and from the New menu and a client's
page)**: one form. Client; kind (Hosting and email, Email only, Domain); then
by kind:

- Hosting or email: domain; plan (from the server); cPanel username,
  suggested from the domain and editable; contact email for the account;
  whether the client's people may manage it; the fee that bills it (choose an
  existing recurring fee of the client's, or leave unbilled). Or **Link an
  account that already exists**: pick from accounts on the server that no
  service points at.
- Domain: name; registrar; registered to; expiry; renews automatically; fee.

Creating shows the service's page with "Being set up", which becomes Active
or "Could not be set up" with the server's sentence and Retry.

**A service (`/admin/services/[id]`)**: header with client, status, plan,
renewal, fee, and the actions: Open cPanel, Change plan, Client may manage
(on or off), and for owners Suspend, Resume, Remove. Then the same Mailboxes
table as the portal with the same row menu, Usage, and the record's Activity.
One shared server component draws the mailbox table for both sides; what
differs is which actions it is given.

**A client's page**: a Services section, a table, between Projects and
Invoices, with New service.

**Settings, Hosting (`/admin/settings/hosting`)**: owners only. Whether the
connection is set (never the token), a Test connection button that reads the
privileges and says in words what this token can and cannot do, the plans on
the server, and the mail server names clients are shown.

**Settings, Team**: the `services` permission appears in the list.

**Renewals (`/admin/renewals`)**: the four stacked sections become one table
with views (Past their date, Due soon, Further out, Invoiced), opening on the
first that has rows, the way Projects and Invoices already open on Open. A
renewal row whose fee has a service names it and links to it.

---

## 7. Phases

Each phase is one pull request that leaves `main` deployable. Each ends with
`npm run check` passing, the new check script extended, the README section
written, and screenshots of every new or changed screen at 1440 and 390 wide
in the pull request.

### How to work

- Read the README first. Comments here say why, in full sentences, and the
  words on screen are plain: match both.
- To run it: Postgres on 5432, `cp .env.example .env` with `DATABASE_URL` and
  `CONSOLE_SESSION_SECRET`, `npx prisma migrate deploy`, `npm run db:seed`,
  `npm run dev -- --port 3001`. The console is `admin.localhost:3001`, the
  portal `portal.localhost:3001`. Sign-in links are printed in the dev
  server's terminal.
- Look at every screen you change in a browser, at both widths, before
  calling it done. A screen that passes the checks and reads badly is not
  done.
- Migrations only add. No new dependency without a reason written in the pull
  request.
- Where this plan and the code disagree about how something works today,
  the code is right: say so in the pull request and carry on in the spirit
  of the plan.
- Where the plan is silent on a choice a client or the owner would notice,
  stop and ask.

### Phase 0: foundations

Everything in the table at the end of section 5. No new feature.

- **Second factor for staff.** A time-based code from an authenticator app
  (TOTP, RFC 6238, with `node:crypto`; no new dependency). `StaffUser` gains
  `totpSecret String?` (encrypted with a key derived from
  `CONSOLE_SESSION_SECRET`), `totpConfirmedAt DateTime?` and ten one-time
  recovery codes stored as hashes. Enrolment is on the profile page: a QR
  code, the secret as text, and a code typed back to confirm. Once set, the
  emailed link leads to the code, and only then to a session. Owners must
  enrol at their next sign-in. Everyone else is asked and may put it off,
  until phase 1 adds the `services` permission: anyone whose role has it must
  enrol before a services page or action will open. An owner can clear a
  colleague's second factor, which is recorded. A check
  script covers the code window, replay of the same code, and recovery codes
  being single use.
- **Cookies**: `__Host-` names in `session.ts`. Everyone is signed out once;
  say so in the pull request.
- **Portal host assertion** in `getClientActor`, the mirror of
  `assertAdminHost`.
- **`sameOrigin`** on the upload routes and sign-out.
- **Content security policy** with a nonce, on the console and portal hosts,
  through `harden()` in `src/proxy.ts`. Ship it as
  `Content-Security-Policy-Report-Only` first; switch it to enforcing in a
  second pull request after a few days with no reports.
- **`.github/workflows/check.yml`**: `npm ci`, `npm run check`, then the
  database checks against a Postgres service container.

Done when: the checks run on every pull request; a staff member with a second
factor cannot get a session from the emailed link alone; an old cookie name is
ignored; a portal page asked for on the public host is not found.

### Phase 1: the server connection

No screens a client sees.

- `integrations/types.ts`, `integrations/whm.ts`, `integrations/fake-whm.ts`,
  `integrations/index.ts`, `service-rules.ts`.
- The stand-in starts with two accounts and keeps what is done to it in a
  file (`FAKE_WHM_STATE`, by default under `.next/`), so a restart of the dev
  server does not leave the database pointing at accounts that have vanished.
  It can be told to fail (unreachable, refused, slow, no session privilege)
  through `FAKE_WHM_FAULT`, so every state in section 6 can be seen. It
  answers through the same parsing code as the real server, by standing in
  for `fetch` and returning the shapes in the research, section 7, so the
  parsing is what gets exercised.
- `scripts/check-services.mts`: every provider call against a stand-in for
  `fetch` (the address, the header, how each failure is read); the redaction
  function against a token and a session address; address validation;
  password generation; state derivation; the assistant import ban.
- Schema migration: `HostingAccount`, the new columns, the `services`
  permission.
- Environment variables in `.env.example` and `check-env.mjs`.
- Settings, Hosting, with Test connection.
- `scripts/seed-demo.mts` (`npm run db:seed:demo`), for a laptop only: five
  clients with projects at different stages, invoices in every state,
  requests, renewals, and against the stand-in two hosting accounts and three
  domains. A screen cannot be judged empty. Every picture in a pull request
  from here on is taken with this data, and again with the plain seed for the
  empty states.

Done when: `npm run check` passes; with `WHM_HOST=fake` the settings page says
what the connection can do; with `WHM_HOST` empty it says it is not set up and
nothing else on the site changes.

Built. Where it differs from the text above: `capabilities()` answers with
the list of privileges the token holds, and `service-rules.ts` says what each
is for; a service has one more state, removed; saving the limits on Settings,
Hosting is written to Activity as `settings.hosting_saved`; saved role
permissions now record which permissions the form showed, so a permission
added later takes its default until an owner saves the form again;
`CRON_SECRET` waits for phase 5.

One thing for phase 2 to settle: `prisma/seed.ts` deletes the seeded
client's managed service on every run, and a hosting account now holds its
service in place, so the seed must stop doing that before an account is
linked to that service.

### Phase 2: the console

- `services/managed-services.ts`, `services/mailboxes.ts`.
- Services list, New service (create and link), a service's page, mailboxes
  with every row action, Open cPanel for staff, Change plan, the Services
  section on a client's page, the nav item and its count.
- Activity labels. Search finds a service by domain.

Done when: with the stand-in, a staff member can create an account for the
seeded client, add a mailbox and see the password once, reset it, change its
storage, stop and allow sign-in, remove it with the typed address, link an
existing account, and each of those is in Activity with no password in it; a
member without the permission sees none of it; each fault mode shows its
state and not an error page.

Built. Where it differs from the text above:

- The Services list and the capacity line read what is stored, with the time
  it was read, and never ask the server. A service's own page asks. So the
  list can say Active for a service whose page says Nearly full because of
  one mailbox, since mailbox sizes are not stored. Phase 5's daily read is
  where the list catches up.
- An account still being set up after two minutes is settled when its page is
  opened, not from the list.
- Suspend and Resume wait for phase 4, with the money rules they depend on.
  Remove is here: owners only, the domain typed, refused while a fee still
  bills the service.
- The email to the main contact when a password is reset or a mailbox removed
  (rule 15) waits for phase 3, where clients first see any of this.
- Retry sends the main contact's address, or our own inbox, as the account's
  contact, because the address first typed is not kept.
- Creating an account that the server says already exists counts as created
  when the server's account has the same username and domain: it is our own
  earlier attempt.
- A domain we only track is refused on a protected domain too.
- When Open cPanel fails, the person is returned to the service's page, which
  says why in our words and where to sign in by hand.
- A removed service keeps its page, which says it was removed.
- A slow server has no loading screen on a service's page: one would answer
  200 before the permission check and show a member a page that should be
  Not found.
- The forms send the browser on from the client after an action, not with
  `redirect()`. In local development a redirect from a console action showed
  Not found, because the console's host check reads the Host header only.
  `projects/new`, invoices and posts use `redirect()` and have not been
  checked for the same; neither has production.

Two things found on the way and changed: a centred dialog was never centred,
because the reset in `globals.css` removed the margin a browser centres it
with; and the proxy now lets the Open cPanel route send no referrer, where
before it overwrote whatever a route set.

Still to look at: a project's Hosting tab (`projects/[slug]/Hosting.tsx`,
the Vercel link) and a service's page now both speak of hosting. Phase 4
should say on each what the other is.

### Phase 3: the portal

- Navigation, Home, Projects, Services, a service's page, Set up a phone or
  computer, the managed-for-you state, the suspended state, Open webmail and
  Open cPanel, the Team switch.
- Rate limits, asking for the password again (rule 12), the email to the
  main contact (rule 15). The Help assistant's brief knows about services.
- From "What is already here": items 1 to 8.

Done when: the seeded client's main contact can do every mailbox action on a
self-service account and none on a managed one; a colleague without the
permission can read and cannot act; a second client's contact gets "not
found" for the first client's service id on every page and every action (a
check script does this, not a person); the portal's bar does not wrap at 390.

Built. Where it differs from the text above:

- Item 6 needed a migration after all: `TicketKind` gains `email`, `hosting`
  and `domain`, which phase 1 did not add. It adds values only, and with it
  `Ticket.managedServiceId` (nullable), so a request can be about a service.
- A colleague without the switch, on a self-service account, is told that
  their main contact can let them manage email on the Team page, not "Ubunifu
  looks after this for you", which would not be true. The managed-for-you
  line is for self-service off.
- Home's service lines are a suspended account (linked to the invoice that
  bills it, or else the oldest overdue one), storage full, and a renewal
  overdue (the nav counts those three). "A domain inside 30 days of expiry
  where the client renews it themselves" is not there: nothing records who
  renews a domain, only whether it renews automatically at the registrar.
  The lines read what is stored, so Home does not wait on the server; "a
  mailbox that is full" is the account's storage as last read, since mailbox
  sizes are not stored.
- The suspended `Callout` names the invoice that bills the service's fee; with
  none unpaid, the oldest overdue one; with neither, a link to ask why.
- Add a mailbox on Home goes to the first account the person may add to, with
  the dialog open.
- The email to the main contact goes even when the main contact did it: if it
  was not them, that is how they find out.
- The Requests form is its own page, `/requests/new`. Old links to
  `/requests?kind=…` are sent there.
- Item 1 is done in the shared pieces: a table with nothing in it drops its
  headings and its box (`table.module.css`, `:has(.emptyCell)`), so every list
  in the console and the portal changes at once; `EmptyList` is for pages
  that show no table at all when empty.
- Item 2: Remove is the last item of the menu that was already at the top
  right (the client's "…", the project's "More moves"), and opens the same
  two-step confirmation in place.
- Item 7: each item is a row that opens (`<details>`); all start closed, the
  ones still needed marked Needed, so the list is one screen.
- The Team page's column and its sentence about services appear only for a
  client with a hosting or email account.
- The assistant reads services through its own query in `portal-brief.ts`,
  counts and dates only, and the check proves it imports none of the
  services code.
- Removing a mailbox was built behind a constant that was off until the owner
  decided. It is decided and the constant is gone: a mailbox's menu offers
  Remove, with the address typed and the portal password, and Ask us to
  remove it beside it.
- The rate limits use the console's session secret like every other limit;
  with no secret they refuse, so the check sets a stand-in one.

### Phase 4: money

- Suspend and Resume on the same rule as pausing hosting, on the service's
  page and offered on the overdue invoice and the receipt as today.
- Renewals as one table, with the service named.
- Console Home: the figures strip and the service rows.
- From "What is already here": items 9 to 13.

Done when: `check:hosting` still passes unchanged; the pause cases in it are
repeated for a cPanel account; a suspended account shows the client its
invoice.

Built. Where it differs from the text above:

- Suspending reads the pause rule itself: `pauseStanding` takes its words,
  its wait and how many notices it needs as arguments, and `suspendStanding`
  passes `SUSPEND_WORDS` and what the owner set on Settings, Hosting
  (`OrgSettings.suspendNoticeDays` and `suspendNoticesNeeded`, one migration,
  additions only; seven days and one notice by default, from 1 to 90 days
  and 1 to 5 notices). Notices count one a day, given after the invoice fell
  due; the wait is counted from the first. Pausing a site on Vercel reads
  the same setting (`services/notice-settings.ts`), as the owner asked, so
  there is one policy. `check:hosting` is unchanged;
  `check:services` repeats every pause case for `suspendStanding` and adds
  the settings.
- Only an invoice that bills the service's own fee counts, the narrower
  reading: a service no fee bills cannot be suspended, and says so. Any
  overdue invoice of the client's would let one unpaid project stop mail
  that is paid for.
- No migration: `HostingAccount.status`, `suspendedAt` and `suspendedReason`
  ("Unpaid invoice N", also the reason the server is given) carry it.
- Suspend is in the service's menu, for owners on an active account that is
  not on a protected domain. Its warning says the website and every mailbox
  on the account stop together, how many mailboxes that is, that nothing is
  deleted, that the main contact is emailed with the invoice, and that it is
  in Activity. Suspend and Resume are inactive, with the reason, while the
  server is not answering (design rule 5).
- When the server cannot be reached after Suspend or Resume, the account is
  read back once, as pausing on Vercel does, before the row is put back.
- The invoice says the account it bills is suspended; the receipt offers
  Resume to owners once a payment has been recorded since the suspension.
  A payment resumes nothing by itself.
- The main contact's email names the invoice and what is left to pay, with a
  link to it in the portal, and never a username or a server.
- Home's service rows are the four the plan names, read from what is stored.
  With nothing to do, Home offers what the person can start. Its list, the
  Renewals table and a client's Projects and People fit a phone without
  scrolling sideways: what a narrow screen cannot hold goes under the item.
- A client's Overview tab holds the figures, a line when a service needs
  attention, their open projects, Lately and Notes. A tab a role cannot open
  falls back to Overview, as on a project.
- A project's main button is the move that takes it on, else the next thing
  done elsewhere (send the proposal), else Mark complete, else Raise an
  invoice. When a move and Send the proposal are both on offer, the move
  stays the main button, as it was the filled one before. "Add a note" reads
  "Add a note to the move", now that it sits under the title.
- The Hosting box names the client's hosting or email account on our server
  and says pausing there stops only the Vercel project; the service's page
  says the reverse.

### Phase 5: keeping it true

- `GET /api/cron/services` behind `CRON_SECRET`, in `vercel.json` once a day:
  reads every account, updates the cache, marks what no longer exists, and
  alerts the team (`alertTeam`) about storage at 85%, renewals inside 30 days
  and accounts the server has that no service points at.
- A page-load never waits on the server for the list pages: they read the
  cache. A service's own page reads live, with a short timeout, and falls back
  to the cache.

Built. Where it differs from the text above:

- `src/app/api/cron/services/route.ts` answers `GET` only, at 03:17 UTC
  (`vercel.json`). With `CRON_SECRET` unset, or any `Authorization` other than
  `Bearer <CRON_SECRET>`, it answers 401 and reads nothing; the comparison is
  of two SHA-256 hashes with `timingSafeEqual`, made even when no secret is
  set. Which host Vercel calls cannot be checked from inside the route; the
  proxy already answers 404 for it on the console and portal hosts, and
  `check:proxy` now says so. It is not a page.
- With no server connected it answers 200, does nothing and says so; that is
  production today. When the server's list of accounts cannot be read it
  marks nothing and answers 502, so Vercel's cron log shows a failed run.
  `CRON_SECRET` is optional in `check-env.mjs`, with a warning.
- The work is in `src/lib/console/services/hosting-sync.ts`, which the
  assistants cannot import. One `listAccounts` call gives the plan, the
  storage figures and the mailbox limit of every account; the mailbox counts
  are one call each, four at a time, the accounts read longest ago first,
  none started after 40 seconds and at most 200 a run (`maxDuration` is 60).
  What is left is picked up by the next run.
- An account linked here that the server no longer has keeps its row and its
  status. Its `lastError` is set to "The hosting server no longer has this
  account. Noticed on D." and its page says so in a callout; the mark goes
  when a run finds the account again. No migration. It is not a state of its
  own in the lists, because the list of states is fixed (the more
  conservative reading); it reaches the team by email instead. A suspended
  status that differs from the server's is not corrected either: the daily
  read changes no status.
- The team is told in one email a run, by section (nearly out of storage,
  renewing within 30 days or past, on the server with no service here, no
  longer on the server). Each thing is written to Activity as "Team told"
  before the email goes, and is not told again for 30 days while it stays
  true; a renewal's key includes its date, so a new date is told at once. The
  record is written inside a transaction holding an advisory lock, so two
  runs at the same moment send one email. An email that fails is logged as
  failed and its "Team told" lines are taken back, so the next run tells the
  team.
- Accounts on the server with no row here are counted across the whole
  server, never on a protected domain. Renewals are read from what is stored,
  the same `renewsOn` as the Services list.
- A service's own page waits five seconds for the server
  (`LIVE_READ_TIMEOUT_MS`) and then shows what is stored, with when it was
  read. An answer that comes later still updates what is stored.

---

## 8. Before the first real connection

The stand-in proves the screens. It does not prove the server. On the day a
reseller account exists, before any client is put on it:

1. Make a token with only the privileges in section 4. Set the four `WHM_`
   variables in Vercel for Production only.
2. Settings, Hosting, Test connection. It must name every capability as
   granted. If sessions are not granted, Open cPanel and Open webmail hide
   themselves; ask the host for the privilege.
3. Create a test account on a spare domain. Add, reset, resize, stop, allow
   and remove a mailbox. Send and receive with it from a phone using the Set
   up page exactly as written.
4. Open cPanel from the console and from the portal. Follow the webmail link
   and sign in with the test mailbox.
5. Suspend and resume the test account. Confirm what a sender sees while it is
   suspended, and put that sentence in the warning.
6. Compare every answer with section 4. Where the real server differs, fix
   `whm.ts` and the stand-in together, and add the case to the check. Phase 1
   was written from cPanel's published description alone, so these in
   particular are still to be seen on a real server:
   - every call is accepted as a POST;
   - a bad token is answered with a 403 and no `metadata`;
   - whether a cPanel function that fails also sets WHM's `metadata.result`
     to 0;
   - the shape of the `myprivs` answer, and whether `listaccts` leaves out
     `acct` when there are no accounts;
   - how disk limits are written (`1000M`), and the units `StatsBar` uses;
   - the sentence `verify_new_username` gives for a name that is taken, and
     the one for a weak password;
   - that a generated 20-character password passes the server's strength
     setting;
   - the "Main Account" row in the mailbox list;
   - how `create_user_session` words a refusal for an account that is not
     ours.
7. Remove the test account.

---

## 9. What the owner needs to arrange

| What | Needed for | Notes |
|---|---|---|
| A reseller hosting account with WHM | Phase 2 onwards in production | See the research, section 3. Ask the three API questions in writing first. |
| The host's answer on API tokens and sessions | Everything, and Open cPanel | Without tokens nothing here works. Without sessions everything but Open cPanel does. |
| Private nameservers (`ns1.` and `ns2.ubunifutech.com`) | Clients not seeing the host's name | Ask the host; set at the registrar. |
| `mail.` and `webmail.` names, or the host's own | The Set up page | Decide what clients type. |
| Plans created in WHM | New service | Three is enough to start. Sizes must add up to less than the account's disk. |
| Terms for hosting and email | Before the first sale | What we manage, backups, what happens on non-payment, how a client leaves with their mail and domain. |
| A decision on who backs up mail | Before the first sale | The host's backups are theirs. Ask what they keep and for how long. |

---

## 10. Risks

| Risk | What limits it |
|---|---|
| The host does not grant API tokens or sessions to resellers | Ask before paying. The research lists who documents it. A small managed server with its own cPanel licence is the fallback. |
| The real server answers differently from the documentation | Section 8, before any client is on it. |
| A mailbox password leaks through a log or Activity | Rules 2, 10 and 11, and a check that searches Activity metadata written during the check for the generated password. |
| One client reaches another's mailboxes | Rule 7, and the cross-client check in phase 3. |
| The token is stolen | Limited privileges, no copy outside Vercel's settings, rotation written down, Static IPs later. |
| Email on a shared server is slow to deliver or lands in spam | A host that filters outbound mail; SPF, DKIM and DMARC set on every domain; a dedicated email provider for clients who live in their inbox (section 11). |
| Storage is oversold | The capacity line on the Services page and the 85% alert. |
| The server is down and the portal looks broken | Design rule 5. |

---

## 11. Later, not in this build

In the order they are likely to be worth doing:

1. **Domains through a registrar's API**: search, register in the client's
   own name, renew, point nameservers. The research favours a registrar whose
   API takes a token and does not demand a fixed address.
2. **DNS records in the portal**: a table of records with a check beside each
   one, presets for our own mail, and a warning before a record that mail
   depends on is removed.
3. **A second email provider behind the same interface** for clients who need
   large mailboxes, calendars and two-step sign-in.
4. **Paying an invoice in the portal** by mobile money or card. The gateway
   writes the same `Payment` rows a person writes today.
5. **Ordering a service in the portal**, once payment exists.
6. **File storage** as its own product. It is not website hosting and should
   not live on the hosting server.

---

## 12. Websites and apps on Vercel and Railway

Added 14 December 2026, after phases 1 to 5. The owner asked for the console
to deploy and run client websites and apps on Vercel and Railway through
their APIs, so that with cPanel beside them almost any kind of app can be
sold and looked after from one place. Two instructions came with it and
govern everything below:

- **Fix the shape now.** Where the code as it stands would make this a third
  thing bolted on, reshape it first, backend included, instead of carrying
  the debt.
- **The client never meets the backend.** A client has a website, an app,
  email and a domain. They are never asked to know which company's servers
  those run on, and nothing in the portal says Vercel, Railway, cPanel or
  WHM. They see how their thing is doing and the few things they can do
  about it. Staff see where it runs.

The facts this rests on are in the research, section 9, each with its source.

### 12.1 What this builds, and what it does not

1. **One list of everything we run for a client**, whatever it runs on. A
   website on Vercel, an API and database on Railway and a mail account on
   the hosting server are all services, with one state, one fee, one place to
   stop them for an unpaid invoice and one page each.
2. **Staff create and link** a Vercel project or a Railway project from the
   console, see its deployments, publish the latest version again, go back
   to an earlier one, and add a domain with the records to set.
3. **Clients see** their website or app as live, being updated, needing
   attention or stopped, when it was last updated, its address, and the
   domains on it with what is still to be set. With self-service on, a
   client who may manage services can add a domain. Everything else is
   "Ask us".
4. **Usage is read every day**, the team is warned before a client's app
   costs more than was allowed for, and the client sees their usage against
   their plan in plain words.

Not built here:

- **Writing or pushing code.** A deployment starts from a push to the Git
  repository, as it does today. The console can publish again what is
  already there; it does not hold code.
- **Environment variables and secrets.** Set at Vercel or Railway by a
  person. The console never reads a value and, in this build, never writes
  one. See 12.5, rule 3.
- **Build and runtime logs in the portal.** Logs can hold secrets and are
  written for developers. Staff get a link to the platform's own page.
- **Deleting anything at the platform.** Removing a service here unlinks it.
  The project and its data are deleted at Vercel or Railway by a person.
- **A client's own developers pushing code or holding platform access.**
  When a client has developers, they get the Git repository. That is section
  12.9.

### 12.2 Decisions

Decided by the owner, 14 December 2026:

1. **Staff deploy, clients watch.** The portal starts with seeing, and with
   adding a domain behind self-service.
2. **The backend is hidden from clients.** See above. This also changes one
   thing already built: the portal's "Open cPanel" becomes "Open the control
   panel". The console keeps the product's name, because staff need it.
3. **Reshape first.** Phase 6 changes how things are stored and adds no new
   power.

Recommended here, and the owner's to confirm before the phase named:

4. **Client work runs apart from our own** (before phase 8). The console's
   database is on Railway and the console itself is on Vercel. A token that
   can stop a client's app must not be able to reach either. On Railway that
   means a separate workspace for client apps, with the token made there. On
   Vercel the console's own project is already refused by id; a separate
   team for client sites is safer and costs a second plan. The research has
   the prices.
   **Decided, 14 December 2026:** separate on both. Client apps on Railway
   go in a workspace of their own, and client sites on Vercel in a team of
   their own, each with its token made there. The console's own project is
   still refused by id as well. What this asks of the owner is in 12.11.
5. **What can be stopped for which invoice** (before phase 6 ships). Today a
   site on Vercel can be paused for any overdue invoice on its project,
   which includes the invoice for building it, while a hosting or email
   account can be suspended only for an invoice that bills its own fee. This
   plan keeps both as they are: a website or app follows the first rule, an
   account the second. Mail is not stopped over a design invoice.
6. **Databases are never stopped by the console** (phase 8). Stopping for
   non-payment stops what the public reaches. The data stays up and stays
   backed up, so resuming is one press and nothing is lost.
7. **How usage is charged** (before phase 9). The recommendation is plans
   with an allowance: a fixed monthly fee that covers usage up to an amount,
   a warning to us at 80% of it, and a conversation with the client past it.
   Passing the platform's bill through line by line is more exact and harder
   for a client to read.
8. **Each platform's say on hosting client work** (before the first sale).
   Vercel's terms forbid making the service "available to any third party"
   and using it "for the benefit of a third-party". Railway's say it is used
   "not on behalf of or for the benefit of any third party", and its fair
   use policy names "reselling compute resources". Both also publish
   guidance for agencies and for platforms with one project per customer,
   and agencies host client sites on both every day. The terms are what
   binds, so ask each in writing before a client pays for this. What we
   sell is our building and looking after the client's app, with the
   platform's cost inside our fee, and that is how to put the question.
   The fallback is in 12.12.

### 12.3 What is wrong with the shape today

Four things would each get worse with a third platform.

1. **Two ways to stop a service for non-payment.** A Vercel site is three
   columns on `Project` (`vercelProjectId`, `vercelProjectName`,
   `hostingPausedAt`), paused by `services/hosting.ts`, recorded as
   `project.hosting_paused`. A cPanel account is a `HostingAccount` row,
   suspended by `services/hosting-suspension.ts`, recorded as
   `hosting_account.suspended`. They share the rule (`pauseStanding`) and
   nothing else: different tables, different invoices looked at, different
   pages, different emails, and `overdue-reminders.ts` has to know both.
2. **A site on Vercel is not a service.** It is not in the Services list, in
   Renewals, on the client's Services tab or in the portal. A client whose
   only thing with us is a website sees an empty Services page.
3. **The Vercel code is outside `integrations/`** (`src/lib/console/hosting.ts`),
   has no stand-in, and its failures have their own type. Its service is
   gated on `isOwner` for linking as well as pausing.
4. **Two files hold too much.** `services/managed-services.ts` (1,135 lines)
   is the list, the detail page, cPanel provisioning, domains, plans, removal
   and the control panel. `services/client-services.ts` (844 lines) is the
   same for the portal. A second kind of thing behind a service would double
   both.

### 12.4 The shape after phase 6

**One service, one or more things behind it.** `ManagedService` stays what it
is: the thing the client has, with its client, its fee, its renewal date and
whether the client may manage it. What changes is what can sit behind it.

| Behind a service | Table | Platform |
|---|---|---|
| A hosting or email account | `HostingAccount` (unchanged) | the hosting server |
| A part of a website or app | `HostedApp` (new), one or more per service | Vercel or Railway |
| Nothing | none | a domain, a certificate, anything we only track |

A service can have several parts because that is how the apps we build are
made: the pages on Vercel, the API and the database on Railway. The client
has one app, one state and one fee. Staff see its parts.

```prisma
enum ManagedServiceKind {
  // existing: domain, hosting, email, ssl, maintenance, other
  website // new: pages and nothing else
  app     // new: anything with a server or a database of its own
}

enum AppPlatform {
  vercel
  railway
}

enum HostedAppStatus {
  provisioning // written before the platform is asked
  active
  stopped      // by us, for an unpaid invoice
  failed       // the platform said no; lastError says why
  removed
}

enum AppPartRole {
  site     // what the public opens
  server   // an API, a worker
  database // never stopped by the console
}

model HostedApp {
  id               String          @id @default(cuid())
  clientId         String
  client           Client          @relation(fields: [clientId], references: [id], onDelete: Restrict)
  managedServiceId String
  managedService   ManagedService  @relation(fields: [managedServiceId], references: [id], onDelete: Restrict)
  platform         AppPlatform
  /// Which team or workspace it is in. One each today; a column so a second is not a migration.
  account          String          @default("primary")
  /// The platform's own id for the project. Never taken from a request: always read from this row.
  externalId       String
  /// Railway only: the environment that is production.
  environmentId    String?
  /// The platform's name for it. Staff only.
  name             String
  role             AppPartRole     @default(site)
  status           HostedAppStatus @default(provisioning)
  stoppedAt        DateTime?
  stoppedReason    String?
  lastError        String?
  /// What the platform said when last asked. A cache, shown with syncedAt.
  address          String?
  lastDeployState  String?
  lastDeployAt     DateTime?
  syncedAt         DateTime?
  createdAt        DateTime        @default(now())
  updatedAt        DateTime        @updatedAt
  removedAt        DateTime?

  usage AppUsage[]

  @@unique([platform, account, externalId])
  @@index([clientId])
  @@index([managedServiceId])
  @@index([status])
}

/// What one part cost at the platform in one month, as the daily run last read it. Phase 9.
model AppUsage {
  id          String    @id @default(cuid())
  hostedAppId String
  hostedApp   HostedApp @relation(fields: [hostedAppId], references: [id], onDelete: Cascade)
  /// The first day of the month, at noon UTC like a typed date.
  period      DateTime
  /// In the platform's billing currency, US cents.
  costMinor   BigInt
  readAt      DateTime

  @@unique([hostedAppId, period])
}
```

`ManagedService` gains `usageAllowanceMinor BigInt?` in phase 9: what the
plan covers each month.

**Moving what exists.** The same migration writes, for every project with a
`vercelProjectId`, one `ManagedService` (kind `website`, the project's name,
client and project) and one `HostedApp` (`vercel`, the id and name, `stopped`
with `stoppedAt` where `hostingPausedAt` is set, else `active`). The three
columns on `Project` stay, because migrations only add, and are no longer
read or written; a comment on them says so and a check fails if code reads
them. Old Activity lines keep their action names and their labels.

**One way to stop and resume.** `services/service-stop.ts` replaces
`pauseHosting`, `resumeHosting`, `suspendHostingAccount` and
`resumeHostingAccount`:

- `stopFacts(serviceId)` reads the service, what is behind it, and the
  invoices that count for it (decision 5), and asks the rule, which does not
  change.
- `stopService` and `resumeService` are owner-only, claim the rows first,
  ask each platform, put back what was claimed if any answer is no, write
  one Activity line (`service.stopped`, `service.resumed`,
  `service.stop_failed`) and email the main contact once.
- What "stop" means is each kind's own business, in one small function per
  kind: suspend the account; pause the Vercel project; on Railway, what
  research section 9 says keeps the data and stops the public part.
  A part whose role is `database` is skipped.
- `overdue-reminders.ts`, the invoice page, the receipt and Home ask this one
  module what an invoice could stop and what it has stopped.

**One interface per kind of platform.** `integrations/types.ts` keeps
`HostingProvider` for the hosting server and gains `AppPlatformClient` for
Vercel and Railway. They share `ProviderResult` and `ProviderProblem`, so the
sentences for "not connected", "turned away" and "did not answer" are written
once.

```ts
export interface AppPlatformClient {
  /** Which team or workspace the token is for, and whether it works. For the settings page. */
  whoAmI(): Promise<ProviderResult<{ account: string; name: string }>>;
  listProjects(): Promise<ProviderResult<PlatformProject[]>>;
  getProject(id: string): Promise<ProviderResult<PlatformProject>>;
  createProject(input: { name: string; repository: string | null }): Promise<ProviderResult<PlatformProject>>;
  setStopped(id: string, stopped: boolean): Promise<ProviderResult<{ stopped: boolean }>>;

  listDeployments(id: string, limit: number): Promise<ProviderResult<PlatformDeployment[]>>;
  /** Publishes again what production already runs. */
  redeploy(id: string): Promise<ProviderResult<PlatformDeployment>>;
  /** Makes an earlier deployment production again. */
  rollBack(id: string, deploymentId: string): Promise<ProviderResult<PlatformDeployment>>;

  listDomains(id: string): Promise<ProviderResult<PlatformDomain[]>>;
  addDomain(id: string, name: string): Promise<ProviderResult<PlatformDomain>>;
  checkDomain(id: string, name: string): Promise<ProviderResult<PlatformDomain>>;

  /** What the project has cost so far in the month that holds `day`. */
  usage(id: string, day: Date): Promise<ProviderResult<{ costMinor: number }>>;
}
```

There is no call that deletes, none that reads or writes an environment
variable, and none that returns a log. A capability a platform does not have
answers `not_allowed` with a sentence, and the screen hides the button.

| Layer | File |
|---|---|
| Transport | `integrations/vercel.ts` (moved from `hosting.ts`), `integrations/railway.ts`, with `fake-vercel.ts` and `fake-railway.ts`: stand-ins for `fetch` with their state in a file and the same faults as `fake-whm.ts`, chosen by setting the token to `fake` and refused in production |
| Rules | `app-rules.ts`: a deployment's state in our words, a service's one state from its parts, which domain records are still to be set, usage against an allowance. `hosting-rules.ts` keeps the stop rule |
| Services | `services/apps.ts` (create, link, deployments, domains), `services/service-stop.ts`, `services/app-sync.ts` (the daily read), `services/client-apps.ts` (the portal's side, by session, never by id alone) |
| Checks | `scripts/check-apps.mts`, in `npm run check`; `check-hosting.mts` keeps every case it has |

**The two large files are split by what they do, with nothing rewritten.**
`managed-services.ts` keeps the list, the detail and the state.
Provisioning, linking, plans and removal of a hosting account move to
`services/accounts.ts`; domains to `services/domains.ts`. The portal's
mailbox calls move from `client-services.ts` to `services/client-mailboxes.ts`.
Each move is cut and paste with the imports fixed, in its own commit, with
`check:services` passing unchanged before and after. If a move needs a
change to pass, stop and say so.

**One state, from the parts.** `serviceState` already gives one word from a
fixed list. It gains what a website or app can be:

| State | Word (portal) | Tone | Shown when |
|---|---|---|---|
| updating | Being updated | live | a deployment is building or queued |
| update failed | Last update did not go out | warn | the newest deployment failed and an older one is still serving |
| down | Not working | bad | production has no deployment that is serving |
| stopped | Stopped | bad | stopped by us for an unpaid invoice (the word "Suspended" stays for an account) |
| over allowance | Over its plan | warn | phase 9 |

A service with several parts shows the most urgent of its parts' states.
"Update failed" is a warning and not an alarm for the client: their site is
still up on the previous version, and the sentence says so.

### 12.5 Security rules

These add to section 5 and are checked the same way: in the service layer,
on the server, whatever a page showed.

**The tokens**

1. `VERCEL_ACCESS_TOKEN` is read only in `integrations/vercel.ts` and
   `RAILWAY_API_TOKEN` only in `integrations/railway.ts`. Neither reaches a
   client component, a log line, an error message or Activity. The check
   that proves this for `WHM_API_TOKEN` is extended to both.
2. **These tokens can do far more than the console does.** A Vercel team
   token can delete a project and read the decrypted value of an environment
   variable; a Railway workspace token can delete a project, a service and a
   volume. Neither platform offers a narrower token for what is needed here
   (research 9.6). So the limit is in the code: the interface in 12.4 is the
   whole of what can be sent, a check fails if any file but the two
   transports calls `api.vercel.com` or `backboard.railway.com`, and a check
   fails if either transport contains a delete, an environment-variable or a
   log call.
3. **No environment variable is ever read or written.** Not by staff, not by
   the daily run. A value read once is a value that can leak into a log.
4. **Nothing is retried by itself after it was sent.** Railway says a
   mutation that answered ran, and "retrying may duplicate it". The row is
   claimed first, the call is made once, and a timeout says "check whether it
   went through before trying again", as it does for the hosting server.
5. **Railway answers a refused token with HTTP 200** and an `errors` list.
   The transport reads `errors` before anything else and never treats 200 as
   success.

**What is out of bounds**

6. **Our own.** The Vercel project the console runs on (`VERCEL_PROJECT_ID`,
   already refused) and the Railway project that holds its database
   (`RAILWAY_PROTECTED_PROJECTS`, new) cannot be linked, stopped, redeployed
   or given a domain. Refused in the service, and the list that offers
   projects for linking leaves them out. The stronger control is decision
   4: a token made in the workspace or team that holds client work cannot
   reach the one that holds ours at all.
7. **A database is never stopped**, redeployed or rolled back from the
   console (decision 6).
8. **Only what we linked.** Every call takes the platform's id from a
   `HostedApp` row found by service id, never from a request. A project at
   the platform that no row points at can be seen in one place, the list for
   linking, by staff with the services permission.

**Who may do what**

| Action | Console | Portal |
|---|---|---|
| See state, address, updates, domains | services permission | any contact of that client |
| Create or link a project | services permission | never |
| Publish again, go back to an earlier version, publish the newest again | services permission; asks first | never in this build |
| Add a domain, check it again | services permission | may manage services, self-service on |
| Stop, resume | owner | never |
| See which platform, its ids, a link to its dashboard | services permission | never |

9. **Going back a version stays with staff.** On Vercel, after a roll-back
   new pushes stop going live until someone publishes the newest again. A
   client who pressed it would freeze their own site without knowing.
10. **The portal's answers carry nothing of the platform.** No platform
    name, project id, team, deployment URL on the platform's own domain,
    commit hash or author. A check reads every answer `client-apps.ts` gives
    and fails on any of them.
11. **Every portal call starts from the session's client.** As rule 7 of
    section 5: a service id from another client answers "not found", and the
    check tries it for every new call.
12. **The assistants cannot reach any of it.** The import ban in
    `check-services.mts` gains the new files.

**What is recorded**

13. Activity gets a line for every create, link, publish, roll-back, domain
    added, stop and resume, with who did it. Never a token, never a
    deployment's logs, never an environment variable's name or value.
14. Webhooks, when they come (12.9), are verified before they are read:
    Vercel signs with `x-vercel-signature`; Railway does not sign, so the
    address carries a secret header and what arrives is only a hint to read
    the platform again.

### 12.6 Screens

The design rules in section 6 apply unchanged. What follows is what they
mean here.

**Words.** The portal says website, app, address, update, domain, plan. It
never says deployment, build, project, environment, repository, commit,
production, DNS without saying what to do, or the name of a platform. The
console may say all of them.

**Console**

- **Services** gains a view, "Websites and apps", and one column for
  everyone: "Runs on". The row's state is the service's one state.
- **A website or app's page**, top to bottom: the state with its sentence;
  **Parts**, a table (Part, Runs on, State, Address, Last update) with a
  link out to each platform's page for it; **Updates**, a table (When, What
  changed, State, Who) where the row menu has Publish again and Go back to
  this version, and a line above it when publishing is held after a
  roll-back, with "Publish the newest again"; **Domains**, a table (Domain,
  State, What is still to set) with Add a domain and Check again;
  **Billing**, as on every service, with usage against the allowance in
  phase 9; **Activity**.
- **Add a service** asks one question first: a website or app, hosting and
  email, a domain, or something we only keep track of. For a website or app
  it then asks whether we already run it (pick from the projects no service
  points at, as for accounts) or it is new (a name, the repository, and
  where each part runs).
- **A project's page** loses its Hosting box. In its place is one line per
  service the project has, with its state, linking to the service. Pause and
  Resume live on the service's page, where Suspend and Resume already are.
- **An invoice's page, the receipt and Home** say "stopped" for whatever was
  stopped and offer Resume in one way.
- **Settings, Hosting** becomes **Settings, Platforms**: one section each for
  the hosting server, Vercel and Railway, each saying whether it is
  connected, as whom, and what is protected. The notice settings stay where
  they are on that page.

**Portal**

- **Services** lists a website or app like anything else: its name, what it
  is, its state. A client with only a website no longer sees an empty page.
- **A website or app's page**: its state and sentence; its address, as a
  button that opens it; "Last updated" with the day; **Updates**, a short
  table (When, State) with no technical text; **Domains** (Domain, State)
  where a domain that is not yet working opens the records to set, written
  as "At the company where you bought the domain, add this", each with a
  copy button, and Check again; "Ask us about this" as on every service.
- **Stopped for an unpaid invoice** reads as the suspended account does
  today: what is stopped, the invoice, what paying does. Nothing is deleted,
  and it says so.
- **Home** counts websites and apps with everything else.
- **"Open cPanel" becomes "Open the control panel"** (decision 2).

Sentences for the new states, portal side:

| State | Sentence |
|---|---|
| Being updated | "A new version is going out. This usually takes a few minutes. Your site stays up while it does." |
| Last update did not go out | "The latest update did not finish, so your site is still on the version before it. We have been told." |
| Not working | "Your site is not answering. We have been told and are looking at it." |
| Stopped | "Stopped on 3 Dec 2026 because invoice INV-2026-014 is unpaid. Nothing has been deleted. It comes back once the payment is recorded." |

"We have been told" must be true: both states alert the team through
`tellOnce`.

### 12.7 The platforms' contracts

What each transport may send. Every line is from the research, section 9,
which names the page it was read on. Nothing here has been sent to either
platform yet; 12.10 is what the first real connection has to prove.

**Vercel** (`https://api.vercel.com`, `Authorization: Bearer`, `teamId` on
every call)

| Call | Sent |
|---|---|
| `whoAmI`, `listProjects`, `getProject` | `GET /v10/projects` (20 a page, `until` for the next), `GET /v9/projects/{id}` |
| `createProject` | `POST /v11/projects` with `name` and `gitRepository: { type: "github", repo }`. 409 is `conflict` |
| `setStopped` | `POST /v1/projects/{id}/pause`, `POST /v1/projects/{id}/unpause` (as today) |
| `listDeployments` | `GET /v7/deployments?projectId=&target=production` |
| `redeploy` | `POST /v13/deployments` with `deploymentId` of what production runs |
| `rollBack` | `POST /v1/projects/{id}/rollback/{deploymentId}`; the newest again is `POST /v10/projects/{id}/promote/{deploymentId}` |
| `listDomains`, `addDomain`, `checkDomain` | `GET /v9/projects/{id}/domains`, `POST /v10/projects/{id}/domains`, `POST /v9/projects/{id}/domains/{domain}/verify`, `GET /v6/domains/{domain}/config` |
| `usage` | `GET /v1/billing/charges?from=&to=`, one line a day per charge, whose `Tags` carry the project |

- A deployment is `QUEUED`, `INITIALIZING`, `BUILDING`, `READY`, `ERROR`,
  `CANCELED` or `BLOCKED`. `READY` is not yet serving: wait for
  `readySubstate: PROMOTED`.
- A paused project answers visitors with 503, refuses every new deployment
  until resumed, and does not build afterwards what was pushed meanwhile:
  after Resume, say so and offer Publish again.
- A new project follows the team's protection setting. Leave it: previews
  stay behind a login, the domain is public.
- Limits on the Pro plan are far above anything here (6,000 deployments a
  day, 100 domain changes a minute). A 429 carries `Retry-After` and is
  `unreachable` with that time in its sentence.

**Railway** (`https://backboard.railway.com/graphql/v2`, `Authorization:
Bearer` with a workspace token, GraphQL)

| Call | Sent |
|---|---|
| `listProjects`, `getProject` | `projects(workspaceId)`, `project(id)` with its services and environments |
| `createProject` | `projectCreate(input: { name, workspaceId })`, then `serviceCreate(input: { projectId, name, source: { repo } })`. Without `workspaceId` it lands in the personal account: always send it |
| `setStopped` | stop: `deploymentStop(id)` on the serving deployment of each part that is not a database. Resume: `serviceInstanceRedeploy(serviceId, environmentId)`. To be proved first, see 12.10 |
| `listDeployments` | `deployments(input: { projectId, serviceId, environmentId }, first)` |
| `redeploy` | `serviceInstanceRedeploy(serviceId, environmentId)` |
| `rollBack` | `deploymentRollback(id)`, only where `canRollback` is true |
| `listDomains`, `addDomain`, `checkDomain` | `domains(...)`, `customDomainCreate(input: { projectId, environmentId, serviceId, domain })`, `customDomain(id, projectId)` for `status.dnsRecords` and `status.verificationToken` |
| `usage` | not documented as a query. The command line reads it per project and uses the same API; find the query by introspection at the first connection. Until then Railway usage is read by a person |

- A deployment is `QUEUED`, `WAITING`, `BUILDING`, `DEPLOYING`, `SUCCESS`,
  `FAILED`, `CRASHED`, `REMOVED`, `SLEEPING` or `SKIPPED`.
- A custom domain needs two records, a CNAME and a TXT. Railway publishes no
  address for an A record, so a bare domain (`example.co.tz`) works only at
  a DNS company that offers ALIAS or flattening. The rule of thumb for what
  we build: the public site on Vercel, the API on a subdomain at Railway.
- The spending limit is the workspace's, and reaching it takes every
  workload in the workspace offline. There is no limit per project. Phase 9
  watches each project so that we act long before Railway does.
- 1,000 requests an hour on Hobby and 10,000 on Pro. The daily read spaces
  its calls and stops for the day on 429.

### 12.8 Phases

Section 7's "How to work" applies. Each phase is its own set of commits
that leaves the branch deployable, ends with `npm run check` passing and
`check-apps.mts` extended, the README written, and every new or changed
screen looked at in a browser at 1440 and 390 wide. Nothing in any phase
contacts a real platform: the tokens are `fake`.

**Phase 6: one shape.** No new power; the same things work, stored one way.

- The migration in 12.4, with the move of existing Vercel links. Proved on a
  copy of a database that has a linked project, one of them paused.
- `integrations/vercel.ts` behind `AppPlatformClient` (only the calls that
  exist today: get, list, stop), with `fake-vercel.ts`.
- `services/service-stop.ts` replaces the four functions; both old services
  go. `overdue-reminders.ts`, the invoice page, the receipt, Home, Renewals
  and the project page read it.
- A website is a service: in Services, on the client's tab, in the portal,
  with the stopped state and its sentence. Linking and unlinking move to the
  service and take the services permission; stopping stays with the owner.
- The splits of the two large files, each in its own commit.
- The portal's wording: no platform or product named. "Open the control
  panel".
- Checks: every case in `check-hosting.mts` still passes against the new
  service, with the same refusals in the same words; the move is checked
  both ways (a linked project becomes a service; a paused one is stopped and
  can be resumed); a member cannot link; another client's service is not
  found; no code reads the three old columns.

Built. Where it differs from the text above:

- Two migrations, not one: `20261215090000_website_app_kinds` adds
  `website` and `app` to `ManagedServiceKind` alone, because Postgres cannot
  use an enum value in the transaction that adds it;
  `20261215090100_hosted_apps` adds `HostedApp` and its enums and moves the
  links. `AppUsage` and `usageAllowanceMinor` wait for phase 9. The three
  columns on `Project` stay, unread and unwritten. Where two projects named
  the same Vercel project, the one changed last keeps it. The move is proved
  by `check:apps` on a database it makes, deploys to the last migration
  before phase 6, fills in the old shape (a linked project, a paused one, a
  deleted one, one without a name) and then deploys the rest; running the
  move again moves nothing twice.
- `AppPlatformClient` is declared whole, as 12.4 has it; the calls phase 7
  adds answer `not_allowed` and send nothing. The transport also has the
  list of projects, for choosing one to link. The stand-in keeps its
  projects in `.next/fake-vercel.json` (`FAKE_VERCEL_STATE`) and has the
  faults `fake-whm.ts` has.
- `service-stop.ts` has `stopService`, `resumeService`, `stopFacts`,
  `stopsFor` and `stoppedFor`; linking and unlinking are in `apps.ts`.
  Activity names are `service.stopped`, `service.stop_failed`,
  `service.resumed`, `service.resume_failed` (not in the text above, but a
  failed resume needed its own line), `service.linked` and
  `service.unlinked`. A hosting account keeps its own words ("Suspend"),
  emails and email templates; a website says "Stop" and has an email of its
  own that does not name Vercel. A website's several parts are claimed in one
  transaction, so a second press finds nothing to claim and changes nothing.
- Renewals reads nothing about hosting, so it did not change. Home's "since"
  for a stopped website is the part's `stoppedAt`.
- Unlinking is in the service's menu and is refused while the website is
  stopped or billed; it marks the service inactive and its part removed, and
  changes nothing on Vercel. Remove is not offered for a website. A website
  linked with no project takes the client's name, never the Vercel name. A Vercel project already paused when it is linked is stored as
  stopped, with no invoice.
- Settings, Hosting was not renamed to Platforms; it gained a "Vercel, for
  websites" table (connection, team, the project that is never linked or
  stopped).
- The project page's Hosting box became a Services table of the services tied
  to the project, with "Add a service".
- The portal hides any `vercel.app` or Railway address, and a stopped
  website's sentence names the oldest unpaid invoice that counts.
- `check:assistant` lists the moved files; its A2 case fails before and after
  this phase for a reason of its own (a blog address).

**Phase 7: Vercel.** Create, deployments, publish again, roll back, domains.

- The rest of the Vercel contract in 12.7, in the transport and the
  stand-in, with faults for each call.
- Add a service for a website (new or linked), the service page's Updates
  and Domains, the held-after-roll-back line.
- Portal: Updates, Domains with records to set and Check again.
- The daily run reads each website: state, last deployment, domains. It
  tells the team once about a production deployment that failed, a site
  that is down, a domain that stopped verifying, and a project Vercel has
  that no service points at.
- Checks: each call's refusal and each fault; claim-first on create; two
  presses publish once; a roll-back holds publishing and says so; the
  portal's answers hold nothing of the platform (rule 10); a client without
  self-service cannot add a domain; nothing is retried.

**Phase 8: Railway.** The same for apps with a server or a database.

- Not started until decision 4 is made and 12.10 has been run against a
  throwaway Railway project.
- `integrations/railway.ts` and `fake-railway.ts`; parts and their roles; a
  service with a Vercel part and Railway parts shows one state.
- Link first. Creating a Railway project from the console comes after
  linking has run for real for a month.
- Stop skips databases. Protected projects are refused everywhere.
- Checks: as phase 7, and: a refused token on a 200 is read as refused; a
  database part is never sent a stop, a redeploy or a roll-back; a protected
  project cannot be linked; a stop that fails half way puts every part back.

**Phase 9: usage and plans.**

- Not started until decision 7 is made.
- The daily run reads each part's cost for the month into `AppUsage`.
  `usageAllowanceMinor` on the service. The team is told at 80% and at 100%
  of the allowance, once each a month.
- Console: usage against allowance on the service and in the list. Portal:
  "This month: about two thirds of your plan", a bar and the day it resets,
  no money unless decision 7 says so.
- Per-project budgets at Vercel are worth setting by hand as a backstop:
  a project budget can pause only that project.

### 12.9 Later

1. **Webhooks** from both platforms, so a state changes in seconds instead
   of at the next page load. Verified as rule 14 says.
2. **Environment variables**, if staff ask for it: write-only, never read
   back, owner only.
3. **Creating a Railway project** from a template: a web service and a
   Postgres database with a backup schedule.
4. **A client's own developers.** They get the Git repository. Railway
   skips its approval step for a change only "when the author has a Deployer
   role (or higher) and their GitHub account is connected", so their pushes
   may wait for one of us.
5. **A database's page**: size, last backup, restore asked for through us.
6. **Dropping the three old columns on `Project`**, once production has run
   on the new shape for a release.

### 12.10 Before the first real connection

As section 8, for each platform, with a project made for the purpose and
never a client's:

1. Vercel: create with a repository, publish again, roll back, see that
   publishing is held, publish the newest again, pause, see the 503, resume,
   add a domain and read its records, read a month of charges and find the
   project in `Tags`. Confirm what scope and expiry the token page offers,
   and that a token made for the client team cannot read a project in the
   team the console runs in. Move a project from one team to the other and
   write down whether it keeps its id and its domains.
2. Railway: make a workspace token and confirm it cannot see another
   workspace. Stop a deployment and write down what a visitor gets, what is
   still billed, and whether `serviceInstanceRedeploy` brings it back with
   the same variables and volume. If it does not, stopping on Railway is not
   offered and the plan says so. Find the usage query. Add a custom domain.
3. Both: send each call with a wrong token and write down the answer, so
   the stand-ins say the same.

### 12.11 What the owner needs to arrange

| What | Needed for | Notes |
|---|---|---|
| **Each platform's answer, in writing, on hosting client work** | Before the first sale | Both sets of terms, read plainly, do not allow it without their say (research 9.1). Agencies do this every day and both platforms publish guidance for it, but the terms are what binds. Ask. |
| A second Vercel team on the Pro plan, for client sites only | Before `VERCEL_ACCESS_TOKEN` is set in production | Decision 4. The Hobby plan is for non-commercial use only. The token is made for that team and goes in `VERCEL_ACCESS_TOKEN`, with the team's id in `VERCEL_TEAM_ID`. A client site already in the team the console runs in is moved across on Vercel (the project's Settings, Transfer) before it is linked here; one linked already is checked again afterwards, in case its id changed. |
| A Railway workspace for client apps, apart from our own | Phase 8 | A new workspace needs the Pro plan. Its token goes in `RAILWAY_API_TOKEN`. |
| The GitHub organisation the repositories live in, with each platform's app installed | Creating from the console | |
| A decision on plans and allowances | Phase 9 | Decision 7. |
| Words in the hosting terms for apps | Before the first sale | What is covered, what happens past the allowance and on non-payment, and how a client leaves with their code and data. |

### 12.12 Risks

| Risk | What limits it |
|---|---|
| A platform says no to hosting client work, or ends an account for it | Ask first (12.11). Each client's repository and data are theirs to take; a project can be transferred to a team or workspace the client owns. |
| A token is stolen and something is deleted | Rule 2 limits what the console sends, not what the token can do. Separate team and workspace (decision 4), rotation written down, and backups of every database that do not live in the same workspace. |
| One client's traffic takes every Railway app offline | The workspace limit is set well above normal use; phase 9 warns per project at 80%; a noisy client is moved to a workspace of their own. |
| A client's usage costs more than they pay | Phase 9, and a Vercel budget on the project. |
| The move of existing Vercel links goes wrong | Additive: the old columns stay. Proved on a copy first; the check compares before and after. |
| The platforms change their APIs | Each is behind one file with a stand-in. Railway's is "the same API that powers the Railway dashboard", so it moves when they do: the daily read failing is the alarm. |
| Stopping a Railway app loses something | Databases are never stopped; 12.10 point 2 before it is offered at all. |

---

## 13. No server of our own, for now (16 December 2026)

The owner's decision, after reading what the suppliers offer: a server is
too much to look after long term. Sections 1 to 11 stay as written. Their
code was first switched off, then removed the same day (section 14).

| Decision | Why |
|---|---|
| Hosting and business email are sold through a white-label reseller storefront | It takes payment, renews, and gives the client the control panel and mailboxes, with nothing for us to patch or keep off blocklists. |
| Two sign-ins are acceptable | The client signs in to the portal for projects, invoices and requests, and to the storefront for hosting and email. |
| A client who pays by mobile money pays us, and we pay the storefront by card | The storefront takes cards only. |
| The console keeps clients, projects, billing, and websites and apps on Vercel and Railway | Section 12 is unchanged. |
| The storefront opens in a new tab | It refuses to be shown inside another site's page. |

What was built for it: the storefront address in Settings, storefront
services recorded by hand with a renewal date, and the link in the portal. The README section "The storefront, and no
server of our own" describes the code.

What was found about the suppliers (prices as read on 16 December 2026):

- GoDaddy reseller programme: Basic, up to 25 customers, $53.88 the first
  year then $8.99 a month; Pro, unlimited, $89.88 then $14.99 a month.
  Wholesale .com $13.19 or $11.59; Professional Email $2.01 or $1.61 a
  month. Support in English. No .tz.
- GoDaddy's developer API (domains, DNS, email plans and mailboxes, on one
  GoDaddy account of ours, charged to its saved card) is the route to doing
  more inside the console. It is the next build, behind the provider
  interface with a stand-in, domains and DNS first.
- .tz names still need a Tanzanian registrar. Route Africa is accredited
  and takes resellers by application; nobody has written to them yet.
- WHMCS Cloud takes only pre-approved modules and gives no file access, so
  it cannot carry a Tanzanian registrar's or gateway's module.

Open: whether a name bought through the API can be registered in the
client's own name, and which registrar carries .tz.

### 13.1 The registrar connection

Built in this order, each its own pull request, behind a stand-in as the
earlier phases were:

1. **Domains and DNS, reading and records.** Done: the account's domains,
   a domain's standing, and its DNS records added, changed and removed.
   Nothing that spends money.
2. **Finding and buying a name.** Done (17 December 2026), against the
   stand-in only: search, a held price, and a registration or renewal an
   owner confirms on the order's page by typing the domain and ticking the
   registrar's agreements. GoDaddy charges the card on our account and the
   purchase cannot be undone; it also wants the real moment a person agreed,
   so that moment is written down first and nothing automatic ever buys.
   One purchase is capped at US$300 before tax, and premium names are left
   to the registrar's own site. Auto-renew is an owner's switch.
3. **Email.** Plans and mailboxes on domains the account holds.

What the first real connection needs from the owner: a GoDaddy account for
client domains with a card and contact details on file, holding at least
one domain (GoDaddy refuses management calls on an empty account), and a
personal access token with `domains.domain:read` and `domains.dns:update`.

Whose name a domain is in (17 and 18 December 2026). Version 3 takes no
registrant and no payment method in the call: both come from the profile of
the account the call acts in. The owner's rule is that the console must do
what the reseller storefront does, where each client has an account of
their own and never sees GoDaddy. So the console makes a customer account
per client (Shoppers API, `POST /v1/shoppers/subaccount`) and buys inside
it with `X-Shopper-Id`, which the version 3 contract describes as
"Reseller on-behalf-of". Built against the stand-in on 18 December.

Three things GoDaddy has to confirm before a real purchase, asked of the
owner on 17 December:

1. Whether the reseller plan (Basic or Pro) includes this API access.
2. Whose payment method is charged for a purchase in a customer's account.
3. Whether a personal access token is accepted, or only the older key.

The answer to 2 decides how payment is shown and collected; the code that
agrees and buys does not change. The token also needs
`domains.domain:create` and `domains.domain:update`.

The owner's answer to 2 (23 December 2026): the client enters their own
card, GoDaddy charges it directly, the client controls their account, and
commission reaches us later. Our own products stay invoiced by us. 1 and 3
are still for GoDaddy to confirm; the owner will get new keys when ready.

Built that day against the stand-in: the client's main contact finds a
name, sets up their account, asks a price and buys in the portal, and
renews or changes auto-renew on their own domains there
(`services/client-domain-orders.ts`). `DomainOrder.placedBy` says whether
staff or the client placed an order.

The card itself cannot be taken in the portal. GoDaddy's payment-profile
page says a payment method is set in the account's own pages, not through
the API, and the Domains API accepts no card numbers; a call on an account
with none fails with `NO_PAYMENT_PROFILE`. So the client adds a card once
in the hosting shop, and the portal sends them there when the registrar
says one is missing. Whether a reseller's customer may add it there, and
whether a new customer account also needs an address and phone before its
first purchase (`MISSING_CONTACT`), is for the first real try to show.

Mailboxes (step 3, first half, built 23 December against the stand-in).
The Email API (`/v1/email`) lists mailboxes, checks whether an address can
have one and makes one, on domains "owned by the authenticated account".
It has no call to remove a mailbox, change one or set a password, and says
nothing of resellers acting in a customer's account; we send
`X-Shopper-Id` as the Domains API describes, unconfirmed. A mailbox needs
an entitlement: a plan, or a trial whose consent (`FREETRIAL_AUTORENEW`)
the buyer has to give. The console and portal list mailboxes on a domain's
page and add one after that consent is ticked.

The shop (built 24 December against the stand-in). Everything else the
registrar sells goes through its Shopping API: a catalog, a checkout
session, and a completion that charges a saved payment instrument on the
account, the same card rule as domains. Its catalog lists hosting as well
as email, so a client can buy an email plan, hosting or a certificate for
one of their domains in the portal (Services, Email and hosting).

Read again on 24 December: the Shopping API's changelog entry says
"Reseller (private label) accounts aren't supported", and `X-Shopper-Id`
is documented for the Domains API alone (versions 1 and 3). So as
documented, a reseller cannot buy email, hosting or certificates in a
customer's account through the API, and may not be able to make mailboxes
there either. The shop and mailbox screens are built against the stand-in
and wait on GoDaddy's answer. The alternatives are the white-label
storefront for those products, or buying them in an account of our own
and invoicing the client ourselves.

Not built: a console screen for an owner to buy in the shop for a client
(the service allows it), upgrading or cancelling a plan, and anything that
manages what a hosting plan runs. The Shopping API has upgrade and add-on
calls; it has none for a hosting plan's control panel.

## 14. The hosting server's code removed (16 December 2026)

The owner asked for the switched-off server support to go for good, so that
nothing unused is left to read, test or keep safe.

| Removed | Kept |
|---|---|
| The WHM connection and its stand-in, and every `WHM_*` setting | The storefront address, storefront services, and the link in the portal |
| Creating, linking, suspending and removing a cPanel account; Change plan; Open cPanel | Domains we track, and the registrar connection (section 13.1) |
| Mailboxes, in the console and in the portal, and the emails about them | Websites on Vercel: link, stop for an unpaid invoice, resume, unlink |
| The portal's self-service: the switch on a service, "Manages email" on the Team page, the portal password asked again | The notice period and overdue reminders (Settings, Hosting) |
| The daily read of the server | The daily run, which now emails the team what is renewing, and the reminders |
| Settings, Hosting: connection, Test connection, plans, limits, mail names | Removing a service from our record, by an owner (`services/removal.ts`) |

What did not change: the database. `HostingAccount`, `ManagedService.selfService`,
`ClientContact.canManageServices`, `Session.reauthAt` and the hosting limits
on `OrgSettings` stay in the schema, unread, because migrations only add.
No row of `HostingAccount` was ever made in production.

`WHM_PROTECTED_DOMAINS` is now `PROTECTED_DOMAINS`. It was never set in
production, where the default (`ubunifutech.com`) applies.

If a server of our own is wanted again, this plan's sections 1 to 11 and the
repository's history before this change are where to start.
