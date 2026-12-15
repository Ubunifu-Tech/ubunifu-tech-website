# Hosting, email and domains: research

Gathered 14 December 2026 for [`HOSTING_SERVICES_PLAN.md`](HOSTING_SERVICES_PLAN.md).
The plan says what to build. This says what was found out, where it came from,
and how far to trust it.

---

## 1. How far to trust this

- **Prices and plan details were not read from providers' own pages.** The
  research ran where most provider sites could not be opened, so sections 3,
  4 and 5 come from search-result summaries of those pages. Every figure
  there needs checking on the provider's site before money is spent. Where a
  figure came only from a third party, it says so.
- **Route Africa (in section 3) is the exception: first-hand.** Its reseller
  hosting page for Tanzania was opened in a browser on 15 December 2026.
  Nothing else on its site was read, and nothing was asked of it.
- **The cPanel API reference (section 7) is first-hand.** It was read from
  cPanel's published API description, version 11.138. It has not been run
  against a live server. cPanel documents only successful answers; how an
  invalid token or a missing privilege is reported is marked as not
  documented.
- **The code review (section 8) is first-hand** and read-only. Nothing was
  run. Items it could not confirm without a running production system are
  listed apart.
- **The design notes (section 6)** come from documentation, changelogs and
  design-system guidance, read as text. No screenshots were seen.
- **Vercel and Railway (section 9) is first-hand reading** of each
  company's documentation and terms, as published on 14 December 2026, with
  the page named for each statement. Nothing in it was run against either
  platform, and prices and terms change: read them again before relying on
  them.

---

## 2. What the console already does

The starting advice was to put WHMCS between Ubunifu and the hosting server.
WHMCS would give: customer accounts, recurring billing, invoices, payment
records, renewal reminders, support tickets, and a link from each of those to
a hosting account.

The console and portal already have every one of those except the last:

| WHMCS | Here |
|---|---|
| Customer accounts and sign-in | `Client`, `ClientContact`, the portal |
| Recurring billing and renewals | `LineItem` (monthly, yearly), `RenewalEvent`, the Renewals page |
| Invoices, payments, receipts, refunds | `Invoice`, `Payment`, `Receipt`, `Refund` |
| Support tickets | `Ticket`, Requests on both sides |
| A record of each domain, hosting plan and mailbox | `ManagedService`, in the schema since the start and not yet used by any screen |
| Suspend for non-payment | The pause rule for sites on Vercel |

So the work is the missing link to the server, and the screens for it. WHMCS
would be a second copy of the billing, with its own customer list to keep in
step.

One correction to the starting advice: cPanel suits email and PHP or WordPress
sites. The Next.js sites Ubunifu builds stay on Vercel. What is being sold
through cPanel is mostly business email, plus hosting for clients who arrive
with a WordPress site.

---

## 3. Which host

### What decides it

Two privileges that the host grants or withholds on a reseller account:

- **Manage API Tokens**: without it, nothing in the plan can talk to the
  server.
- **Create User Session**: without it, "Open cPanel" cannot sign a person in.
  Everything else still works.

cPanel's own documentation flags both as letting a token reach past its other
limits, which is why hosts on shared reseller plans sometimes withhold them.
A reseller must make the token in the WHM screens; making one over the API is
for root only.

### What was found

| Host | Where | Entry plan | API tokens for resellers | Notes |
|---|---|---|---|---|
| HostAfrica | Johannesburg (Nairobi listed, unconfirmed for reseller plans) | 20 accounts, 50 GB, about $23 a month; extra accounts about $0.30 | No evidence either way | Filters outbound mail (SpamExperts). Bought the Tanzanian host Zesha in August 2026. |
| domains.co.za | Johannesburg | 25 accounts, R419 a month | **Yes**, in its own help pages | Mail limits and backups not researched. |
| Brixly | UK | 20 accounts, 50 GB, £12.95 a month | **Yes**, in its own help pages | Publishes mail limits: 150 an hour per domain, 4,000 a day. |
| Verpex | London; none in Africa | 15 accounts, 50 GB, $17.16 rising to $22; 30 accounts $24.50 rising to $49 | **Yes**, in its own help pages | |
| GreenGeeks | Netherlands | 25 accounts, 60 GB, $19.95 rising to $34.95 | **Yes**, in its own help pages | |
| ChemiCloud | not researched | not researched | **Yes**, in its own help pages | Raised reseller renewals in January 2026, citing cPanel's prices. |
| InMotion | Amsterdam | 25 accounts, 80 GB, $19.99 rising to $35.99 | **Doubtful**: an old answer from them says tokens need a VPS | Backups are a paid extra. |
| hosting.com (was A2) | several | 30 accounts, 100 GB, about $20 to $25, renewing at about double | **Conflicting** | Owned by World Host Group since 2025; mixed support reviews. Absorbed Kenya Web Experts. |
| Namecheap | not found | 25 accounts, 30 GB, about $18 to $26 | No evidence | **50 emails an hour per domain** on the entry plan. Poor fit for business email. |
| KnownHost | Amsterdam | 25 accounts, 40 GB, about $10 rising to $17 to $20 | No evidence | 100 emails an hour. |
| MDDHosting | not found | about $15, 10 accounts; extra accounts $1 | No evidence | 500 an hour, 6,000 a day. |
| Krystal | UK | 25 accounts, 25 GB, £19.99 | Help pages describe a password, not a token | |
| Truehost | Kenya claimed | 20 accounts, KSh 1,500 | Weak | |
| Tanzanian hosts (DUHosting, Hostraha, NetPOA, Sakurahost, Zesha) | not found | from about TZS 40,000 a month | No evidence | Worth asking; none documents its API access. |
| Route Africa | Not stated on its page; sells in Tanzania with a Tanzanian phone number | Any number of accounts, 15 GB, TZS 20,900 a month; 50 GB for TZS 30,000 | No evidence: the page does not mention the API | Read first-hand. Priced in TZS and paid by mobile money or card. See "Route Africa" below. |

No host was found to document `Create User Session` for resellers. It has to
be asked and then tried.

Distance matters for a WordPress site read in Dar es Salaam. One published
measurement puts Johannesburg to Dar es Salaam at 45 ms and Johannesburg to
London at 158 ms. No figure for Dar es Salaam to Europe was found.

### Route Africa

Added 15 December 2026, from `routeafrica.net/tz/reseller-hosting/`. The
prices are loaded into the page from its billing system, so they are what a
browser showed that day and not text in the page.

| Plan | Storage | TZS a month | WHMCS licence |
|---|---|---|---|
| Starter | 15 GB | 20,900 | No |
| Starter Lite | 50 GB | 30,000 | Yes |
| Standard | 100 GB | 37,500 | Yes |
| Standard Pro | 200 GB | 55,000 | Yes |
| Business | 300 GB | 80,000 | Yes |

What the page says of every plan:

- WHM and cPanel, with any number of cPanel accounts: storage is the only
  limit. "Unlimited" bandwidth, email accounts and subdomains.
- "Set your own nameservers. Your clients see your brand".
- Free SSL certificates. Node.js, Python, PHP 8.x, SSH, Git and a terminal
  in cPanel.
- Billed monthly, quarterly, half-yearly or yearly, in TZS, by M-Pesa, Tigo
  Pesa, Airtel Money, HaloPesa, Visa or Mastercard.
- "24/7 ticket & email support".

Three things it gives away work only inside WHMCS, which the plan does not
use: the WHMCS licence itself, a module for reselling domains (`.co.tz`
among them, "at wholesale prices") and a mobile-money gateway it calls
RaPESA. Whether domains can be resold through an API without WHMCS is a
question for section 5.

What the page does not say, which is everything that decides it:

- Whether a reseller may make API tokens, or is granted Create User Session
  (questions 1 and 2).
- Where the servers are (question 4).
- How much mail a domain may send, and whether outbound mail is filtered
  (question 5). "Unlimited" email on a 15 GB shared plan is the claim to
  test hardest, since a shared sending address is the main risk to business
  email.
- Backups (question 6), CloudLinux and LiteSpeed (question 7), an uptime
  figure, and a refund period. A refund policy is linked in its footer and
  was not read.

Two places where the page disagrees with itself: the plans say "SSD" and the
text below them "NVMe"; and the Starter plan lists the domain module and the
gateway as free while one answer in its questions says they start from
Starter Lite.

### Recommendation

1. Write to **HostAfrica**, **domains.co.za** and **Route Africa** with the
   questions below. Take whichever confirms both privileges in writing. The
   first two are in Johannesburg. Route Africa is the cheapest in the table,
   has no limit on accounts and is paid in TZS, and does not say where its
   servers are.
2. If neither will, **Verpex** or **Brixly**: tokens are documented, the
   server is further away.
3. If no host grants sessions and Open cPanel matters, a **small managed
   server with its own cPanel licence**. It guarantees every function and
   gives Ubunifu its own sending address and reputation. It costs roughly two
   to four times an entry reseller plan, and the patching, backups and mail
   queue become Ubunifu's.

Nothing in the first four phases of the plan depends on which host is chosen.

### Questions to send before paying

1. Is "Manage API Tokens" enabled for reseller accounts on this plan, and can
   a token call `createacct`, `suspendacct`, `listaccts` and `uapi_cpanel`?
2. Is the "Create User Session" privilege granted, so `create_user_session`
   works for accounts I own?
3. Will calls to port 2087 from changing cloud addresses be blocked or
   slowed? Is there a name on port 443 for the API? Are there rate limits?
4. Which data centre is the plan in, and can I choose?
5. How many emails an hour may a domain and a mailbox send? Is outbound mail
   filtered or relayed? Is a dedicated sending address available, and what
   happens when an address is blacklisted?
6. What backs up mail and files, how long is it kept, and can I restore one
   mailbox myself?
7. Are CloudLinux, LiteSpeed and AutoSSL on every account?
8. Can I have my own nameservers, and is your name hidden in cPanel, webmail,
   mail headers and server names?
9. What is the renewal price, the price of an extra account, and is either
   changing because of cPanel's December 2026 increase?
10. Is there a trial or a refund period long enough to test 1 to 3?

### cPanel's prices

- cPanel's list prices since 16 December 2025: Solo $29.99, Admin (5
  accounts) $35.99, Pro (30) $53.99, Premier (100) $69.99 plus $0.49 an
  account beyond that.
- From 16 December 2026, reported by third parties and not confirmed on
  cpanel.net: $32.99, $38.99, $58.99, $76.99, and $0.55.
- Hosts buy at partner rates, so these are not what a reseller host pays.
  No December 2026 notice from any host in the table was found. Per-account
  fees already exist at HostAfrica, domains.co.za, Absolute Hosting and
  MDDHosting.
- For a server of one's own at 5 to 25 accounts, the Pro tier is the one
  needed.

---

## 4. Email beyond cPanel

cPanel mailboxes share the hosting account's disk and the server's sending
reputation. That suits a five-person business. It does not suit a client who
lives in their inbox. The plan puts the server behind an interface so a second
provider can be added without changing the screens. The candidates:

| Provider | How it charges | Wholesale | API to create and manage mailboxes | Webmail under our name | Notes |
|---|---|---|---|---|---|
| OpenSRS Hosted Email | Per mailbox | $0.50 a month per 5 GB, to 100 GB | Yes, full | Yes, per client | **Needs a fixed address** to call its API. Deposit not found. |
| Openprovider Business Email | Per mailbox | $0.70 a month with 15 GB | Yes, the same API as its domains | No | Needs a membership ($49.99 a year at the smallest). 300 sends a day per mailbox. Two-step sign-in, calendar. |
| MXroute reseller | By storage, any number of mailboxes and domains | 75 GB for $30 a quarter | Through DirectAdmin; only an old forum thread confirms it | Yes, on the client's domain | Cheapest for many small mailboxes. |
| Migadu | Per account, any number of mailboxes | $90 or $290 a year | Yes, documented | No | Sending limits are shared across every client on the account. |
| Zoho Mail | Per user | $1 a month, yearly | Yes | No | A partner programme exists. |
| Titan | Per mailbox | From $2 through ResellerClub | Partner API | Yes | No public wholesale price. |
| Google Workspace, Microsoft 365 | Per user | Through a distributor | Not at this size | No | Realistic as a referral with thin margin, not as something created from the portal. |

Rackspace Email raised its price from about $3 to $10 a mailbox in early 2026
and is not worth considering. Fastmail has no API for this.

No measured deliverability figures were found for any of them. Whether each
accepts a Tanzanian card was not confirmed.

**Recommendation:** start on cPanel mailboxes. When a client needs more, add
Openprovider's email (no fixed address needed, and the same account sells
domains) or OpenSRS (the best product under our own name, once the console has
a fixed address).

---

## 5. Domains and DNS

### Registrars with an API

The registry's price for `.com` rose on 1 November 2026; nobody can sell one
below about $11.17 a year.

| Registrar | `.com` a year | To start | Must calls come from a fixed address? | Notes |
|---|---|---|---|---|
| Openprovider | $11.17 to members, $12.17 otherwise | Membership from $49.99 a year | No | Sells `.co.tz` and `.tz`; price reported by a third party as about $110 a year. |
| OpenSRS | Not found; tiered | Prepaid balance | **Yes** | Full reseller API; domains go in the client's name. |
| ResellerClub | About $13 to $14 | $25 deposit | **Yes** | |
| Namecheap | Conflicting | $50 balance or 20 domains | **Yes** | No reseller pricing found. |
| Porkbun | $11.81 | Prepaid | No | No reseller model: every domain sits in one account. |
| Cloudflare Registrar | At cost | None | No | **Not for reselling.** One account, 100 domains, and its terms bar acting for someone else. |

Vercel's ordinary functions have no fixed address. Its Static IPs feature
gives one; its plan and price were not checked.

### `.tz` domains

- TCRA runs the registry. The list of accredited registrars is at
  `karibu.tz/domains/registrars/`.
- The registry's fee for registration or renewal is TZS 25,000. An ordinary
  registrar keeps 25% of it.
- **Becoming accredited** is open to a Tanzanian registered company: an
  application through TCRA's portal, fees in the region of TZS 50,000 and
  TZS 100,000 a year, renewed yearly. The registry is reached over EPP, which
  needs a machine that is always on with a fixed address, not Vercel
  functions.
- **Reselling through an accredited registrar** is the way to start.
  Sakurahost publishes reseller terms (a TZS 97,500 refundable deposit).
  Yatosha publishes a web bridge to the registry, for accredited registrars.
  Neither documents an API for resellers.
- Local retail is TZS 19,500 to 45,000 a year.

### DNS

| Where | Cost | Fit |
|---|---|---|
| The cPanel server's own nameservers | Free | If the server is down, DNS is down, and mail is lost rather than delayed. |
| Cloudflare, free plan | Free | Full API. Its ordinary terms bar managing zones for someone else; its Agency Partner programme covers it. Or each client owns their own account. |
| Route 53 | About $0.50 a zone a month | No ambiguity in the terms. |

**Recommendation:** client domains on Cloudflare, with mail records not
proxied, and the cPanel server's nameservers only where a client has nothing
else. Then a hosting outage delays mail and does not bounce it.

### Recommendation

- **Now:** track every domain in the console (name, registrar, whose name it
  is in, expiry) and renew by hand. This is in the plan.
- **Next:** Openprovider for international names, because it takes a token
  and no fixed address, and carries `.co.tz` as a fallback.
- **`.tz`:** resell through an accredited registrar. Look at accreditation
  once there are enough names to justify a small always-on machine.

---

## 6. Design practice

What products in this field do, by pattern. The plan's design rules are drawn
from these.

**Home**

- Hostinger opens on the most urgent tasks first, then services grouped by
  domain: owned (quick actions), not set up (a prompt), expiring (Renew, at
  the top).
  <https://www.hostinger.com/changelog/business-section-refresh-on-hpanel-homepage>
- Stripe puts what needs action above the charts.
  <https://docs.stripe.com/dashboard/basics>
- Microsoft 365's simplified view opens on "top actions for you".

**Lists**

- Shopify Polaris: a table when people compare values across columns; sort
  and filter; paginate past 50.
  <https://polaris-react.shopify.com/components/tables/index-table>
- IBM Carbon: dividers, not stripes, for a plain table.
  <https://carbondesignsystem.com/components/data-table/usage/>
- Vercel keeps "ownership verified" and "DNS pointing correctly" as separate
  checks, and does not say a domain works until both pass.

**Mailboxes**

- cPanel's own list has one sortable column: used, allocated, percent.
  <https://docs.cpanel.net/cpanel/email/email-accounts/>
- Microsoft 365 generates the password by default and ends on a page to copy
  or print it.
  <https://learn.microsoft.com/microsoft-365/admin/add-users/add-users>
- Google offers to copy the password or send instructions that expire.
- Hostinger keeps a permanent "Connect apps and devices" page, so settings
  are never shown only once.
- Fastmail makes the person type DELETE and says what is lost. Google and
  Microsoft keep a deleted user for 20 and 30 days.
- Proton warns that the user "will not be notified automatically of their new
  password".

**States**

- Vercel Geist: a mark moves only while work is in progress; a fixed list of
  words; a lasting warning goes in the page header, never in an empty state.
  <https://vercel.com/geist/status-dot>
- IBM Carbon: icon, shape, colour and a word together.
  <https://carbondesignsystem.com/patterns/status-indicator-pattern>
- GitHub Primer, when a provider is unreachable: a banner, and the affected
  actions inactive. Keep what was last read, with its time.
  <https://primer.style/ui-patterns/degraded-experiences>
- Railway's suspended banner says what is paused and what brings it back. Its
  forum shows what goes wrong: payment that did not restore service, and no
  way to export while suspended.

**Managed for you**

- Google shows the reseller's name on the subscription and lets the customer
  switch the reseller's access off.
- GoDaddy never lets a delegate touch payment methods, invite others or
  accept transfers.
- Fastmail: "we'll keep all these records up to date for you".

**Signing in to another panel**

- WHMCS's failure message is "Unable to auto-login. Please contact support."
  It is a dead end. No good example was found. The plan's rule (say where the
  button goes, open a new tab, on failure give the address to sign in by
  hand) is our own.

**Staff side**

- WHMCS: counts at the top, each opening the filtered list.
- Microsoft 365 Lighthouse: one table across every customer, with status,
  expiry, search and export.

**Destroying things**

- Vercel Geist: typed confirmation for delete, revoke and disconnect, and not
  for routine confirms, which "reads as melodrama when the stakes are low".
  <https://vercel.com/geist/destructive-action-modal>
- GitHub Primer: focus starts on Cancel; prefer something that can be undone,
  because routine dialogs teach people to click through.
  <https://primer.style/product/scenario-patterns/delete>

**The look**

- Linear's 2026 refresh: calmer, less saturated, density kept.
  <https://linear.app/now/behind-the-latest-design-refresh>
- Vercel's 2026 dashboard: a sidebar in place of tabs, the same links at
  every level. <https://vercel.com/changelog/dashboard-navigation-redesign-rollout>
- Hostinger moved Billing and account sharing into the profile menu.
- Widely criticised as the look of a generated dashboard: a grid of
  equal-size number cards; a big number with a small label and a gradient;
  cards inside cards; a thick accent border on one side; purple gradients;
  large corner radii everywhere; colour that decorates and means nothing.
  <https://impeccable.style/anti-patterns>

Nothing was found that stops a person deleting the records their mail depends
on. Cloudflare warns only afterwards. A warning beforehand would be our own.

---

## 7. cPanel API reference

From cPanel's published API description, version 11.138:
`https://api.docs.cpanel.net/_spec/specifications/whm.openapi.json` and
`.../cpanel.openapi.json`. Function pages are at
`https://api.docs.cpanel.net/openapi/whm/operation/<name>/` and
`.../openapi/cpanel/operation/<name>/`. The samples are assembled from the
description's field examples; they are not captured from a server.

### Calling

```
GET https://<host>:2087/json-api/<function>?api.version=1&<param>=<value>
Authorization: whm <reseller_user>:<TOKEN>
```

- `api.version=1` is required.
- No `cpsess` segment in the address for token calls.
- Port 2087, or 443 through a service name. A wrong port answers "Permission
  denied" or "Function not found".
- Booleans are `1` and `0`.
- Every call is documented as `GET`, except `addzonerecord` and
  `editzonerecord`. The plan sends `POST` with a form body so that passwords
  stay out of addresses; that needs confirming on a live server.

### The answer

```json
{ "data": { }, "metadata": { "command": "listaccts", "reason": "OK", "result": 1, "version": 1 } }
```

- `metadata.result` is `1` or `0`; `metadata.reason` says why. A reason can
  also be a success message ("Account Creation Ok").
- Some calls return no `data` and put text in `metadata.output.raw`
  (`suspendacct`, `removeacct`, `changepackage`, `createacct`).

| Failure | What the sources say |
|---|---|
| The function failed | `result: 0` and a reason, such as "The “user1” account does not exist." |
| A privilege is missing | "Permission denied: You do not have the required privileges to run “myprivs”." The HTTP status is not documented. |
| A session for an account that is not yours | "You do not have permission to create sessions for the user “USER”." |
| A bad, expired or blocked token | **Not documented.** Widely reported as HTTP 403 with a body in a different shape, with no `metadata`. |

No rate limits are documented. Only HTTP 200 is documented for any call.

### Tokens

- Made in WHM, Development, Manage API Tokens. The value is shown once.
- A token can be limited to named privileges and to addresses, and can be
  given an expiry. cPanel calls limiting a token's privileges "experimental".
- cPanel warns that `create-user-session` and `manage-api-tokens` let a token
  get past its limits, and that `passwd` allows signing in with a changed
  password.

### WHM functions

Required parameters in bold.

| Function | Parameters | Privilege | Returns |
|---|---|---|---|
| `myprivs` | none | `basic-whm-functions` | `privileges[0]`: a map of privilege name to 0 or 1 |
| `applist` | none | `basic-whm-functions` | the functions this token may call |
| `listaccts` | `search`, `searchtype` (domain, owner, user, ip, package), `searchmethod`, `want` (comma list of fields) | `list-accts` | `acct[]` |
| `accountsummary` | `user` or `domain` | `acct-summary` | `acct[]` with one item |
| `verify_new_username` | **`user`** | `create-acct` | nothing; a clash is in `reason` |
| `createacct` | **`username`**, `domain`, `plan`, `contactemail`, `password` | `create-acct` | `ip`, `nameserver`…, `package` |
| `suspendacct` | **`user`**, `reason`, `disallowun` | `suspend-acct` | nothing |
| `unsuspendacct` | **`user`** | `suspend-acct` | nothing |
| `removeacct` | **`username`**, `keepdns` | `kill-acct` | nothing |
| `changepackage` | **`user`**, **`pkg`** | `upgrade-account` | nothing |
| `listpkgs` | `want` (all, creatable, editable, viewable) | `list-pkgs` | `pkg[]` with upper-case keys: `name`, `QUOTA`, `BWLIMIT`, `MAXPOP`, `MAX_EMAILACCT_QUOTA` |
| `create_user_session` | **`user`**, **`service`** (`cpaneld`, `webmaild`), `app` | `create-user-session` | `url`, `session`, `expires`, `cp_security_token` |
| `getdomainowner` | **`domain`** | `list-accts` | `user`, or `null` if it is not yours |
| `uapi_cpanel` | **`cpanel.user`**, **`cpanel.module`**, **`cpanel.function`**, then the function's own parameters | `list-accts` in the chart; `cpanel-api` is described as the one that allows it. Grant both. | see below |

An account, from `listaccts`:

```json
{"user":"username","domain":"example.com","plan":"packagename","owner":"root",
 "email":"username@example.com","suspended":0,"suspendreason":"not suspended","suspendtime":1594040856,
 "diskused":"14M","disklimit":"unlimited","startdate":"13 May 22 16:03","unix_startdate":1369256589,
 "maxpop":"unlimited","max_emailacct_quota":"unlimited"}
```

`diskused` is megabytes as text with an `M`. `disklimit` is documented as
`"unlimited"` or a number; real servers are widely seen returning `"1000M"`.

`createacct`: a username is at most 16 characters, lower-case letters and
digits, not starting with a digit or `test`, with its first eight characters
unique. Without a password the server makes one. `metadata.output.raw` holds
the password in clear text.

`create_user_session`:

```json
{"data":{"cp_security_token":"/cpsess1234567890","expires":1401993893,"service":"cpaneld",
 "session":"username:RFw6…","url":"https://example.com:2083/cpsess1234567890/login/?session=username:RFw6…"},
 "metadata":{"command":"create_user_session","reason":"Created session","result":1,"version":1}}
```

The session does nothing until the `url` is fetched, and is destroyed after 15
minutes without use. Useful values of `app`: `Email_Accounts`,
`Email_Forwarders`, `FileManager_Home`, `Backups_Home`. With `webmaild`,
`user` may be a full email address, which signs in to that mailbox; the plan
deliberately does not use this.

### Calling a cPanel function as an account's user

```
/json-api/uapi_cpanel?api.version=1&cpanel.user=<user>&cpanel.module=Email&cpanel.function=list_pops_with_disk
```

```json
{"data":{"uapi":{"data":[ … ],"errors":null,"messages":null,"warnings":null,"status":1}},
 "metadata":{"command":"uapi_cpanel","reason":"OK","result":1,"version":1}}
```

Check both `metadata.result` and `data.uapi.status`. The documentation does
not say whether a failed cPanel function also sets `metadata.result` to 0.

### cPanel functions

What sits at `data.uapi.data`:

| Function | Parameters | Returns |
|---|---|---|
| `Email::list_mail_domains` | none needed | `[{domain}]`, main domain first |
| `Email::list_pops_with_disk` | `domain`, `no_validate` | array, below |
| `Email::add_pop` | **`email`** (before the @), **`password`**, `domain`, `quota` (MB; 0 for none), `send_welcome_email` | text, `"user+example.com"` |
| `Email::passwd_pop` | **`email`**, **`password`**, `domain` | nothing |
| `Email::edit_pop_quota` | **`email`**, **`domain`**, `quota` | nothing |
| `Email::suspend_login`, `unsuspend_login` | `email` (full address) | nothing |
| `Email::delete_pop` | **`email`**, `domain` | nothing |
| `Email::get_client_settings` | `account` | below |
| `Email::count_pops` | none | a number |
| `StatsBar::get_stats` | **`display`**, keys joined with `\|` | array, below |
| `Quota::get_quota_info` | none | `megabyte_limit`, `megabytes_used`; 0 means none |
| `PasswdStrength::get_required_strength` | **`app`** (`pop`) | `{strength}`, 0 to 100 |
| `Email::list_forwarders`, `add_forwarder`, `delete_forwarder` | by domain | for a later build |

A mailbox:

```json
{"email":"user@example.com","login":"user@example.com","user":"user","domain":"example.com",
 "_diskquota":0,"_diskused":483,"diskquota":"unlimited","diskused":0,"diskusedpercent":0,
 "suspended_login":0,"suspended_incoming":0}
```

`_diskquota` and `_diskused` are bytes, and 0 quota means no limit. One row
can be called "Main Account" with the cPanel username as its login; leave it
out.

Mail app settings:

```json
{"account":"username@example.com","inbox_service":"imap","inbox_host":"mail.example.com","inbox_port":993,
 "inbox_insecure_port":143,"inbox_username":"username@example.com","smtp_host":"mail.example.com",
 "smtp_port":465,"smtp_insecure_port":25,"smtp_username":"username@example.com"}
```

Usage, with `display=diskusage|emailaccounts`:

```json
{"id":"diskusage","item":"Disk Space Usage","_count":"1.75","_max":"1024.00","units":"MB","percent":0}
```

`_count` and `_max` are text; `_max` can be `"unlimited"`.

### DNS, for a later build

`dumpzone` is deprecated. Read with `parse_dns_zone` (names and data arrive in
base64, lines numbered from 0) and write with `mass_edit_dns_zone`, which
needs the zone's current serial number and refuses if it has moved. They need
`manage-dns-records` and `edit-dns`.

### Known oddities

- Disk figures can be 15 minutes old; a mailbox's size can lag after mail is
  deleted until the next sign-in.
- The limit on the number of mailboxes only stops new ones.
- `add_pop` is documented as not working with cPanel's own Reset Password
  feature; cPanel suggests `UserManager::create_user`. Worth trying both on
  the first real connection.
- The text of a weak-password refusal is not documented.

---

## 8. Review of the code as it stands

Read-only. All 31 portal actions, 13 portal pages, the file and assistant
routes were read in full; all 118 console actions and 52 console pages and
routes were checked for a session and a permission, about 25 of them in full.

**Found sound:** every portal query is limited by the signed-in contact's
client. Every console action and page has a session and a permission or role
check, except the sign-in request and three redirects. Raw SQL is in tagged
templates only. The one outbound request goes to a fixed address. The
assistant cannot change data from an instruction hidden in a client's text:
the only tool that writes is `propose_plan`, and Confirm checks the person,
the rules and the figures again.

**Found wanting, in order:**

| | Finding | Where | Fix |
|---|---|---|---|
| High | Staff sign in with an emailed link and nothing else; sessions last 7 days. A feature that resets mailboxes makes a mailbox the key to the console. | `admin/sign-in/actions.ts:124-140`, `session.ts:23-28` | A second factor; refuse our own domain. Plan, phase 0 and rule 5. |
| High | The portal has one level of access. Any activated contact can invite another with the same access (`inviteColleague` has no main-contact check, unlike edit and remove). Sessions last 30 days. | `auth.ts:60-69`, `portal/team/actions.ts:39-59` | A per-contact permission, off by default, and the password asked again. Plan, rules 8 and 12. |
| High | No queue, schedule or reconciliation. Clean-up runs by chance inside requests (`Math.random() < 0.02`). Renewal periods are made when someone opens a page. `pauseHosting` claims, calls and rolls back in one request; if the function dies between, the database and Vercel disagree and nothing notices. | `vercel.json`, `session.ts:85`, `services/hosting.ts:215-237` | Claim first, call in `after()`, check again on view and daily. Plan, rule 18 and phase 5. |
| High | The service layer the README describes holds six files. Money does not go through it: `payInvoice`, `sendInvoice`, `recordRefund`, `reversePayment` and `voidInvoice` are private functions in an action file that take a staff member. A payment gateway's webhook cannot call them. | `admin/invoices/actions.ts:148, 505, 936, 1228, 1475` | Move them to `services/payments.ts` with an actor that can be staff, a client or the system. **Before a payment gateway, not before this build.** |
| Medium | Audit writes are best-effort, made after the outside call, with free-form metadata. 61 places log a raw error object. A server client that throws with an address or body would put passwords into logs. | `auth.ts:322-334` | Typed results, no raw errors. Plan, rule 2 and 18. |
| Medium | No script policy. Nine `dangerouslySetInnerHTML` sinks rely on one hand-written renderer. No way in was found. | `next.config.ts:24-27`, `markdown.ts` | A nonce policy on the console and portal. Plan, phase 0. |
| Medium | Session cookies have no `__Host-` prefix, so another site under `ubunifutech.com` can plant one. Upload and sign-out routes do not check the origin. | `session.ts:18-19`, `admin/media/upload/route.ts:20` | Plan, phase 0. |
| Medium | The portal does not check its own host the way the console does. Paths ending `.png`, `.txt`, `.xml` skip the host routing. | `auth.ts:77-82, 221-256`, `proxy.ts:282-292` | Plan, phase 0. |
| Medium | Hosting is gated by `isOwner`, not a permission. | `services/hosting.ts:41` | A `services` permission. Plan, rule 6. |
| Medium | `npm run check` and the build leave out `check:proxy`, `check:billing`, `check:transitions`, `check:renewals` and `check:signatures`. There is no CI. | `package.json` | Plan, phase 0. |
| Low | `allow()` lets a request through when it cannot count. | `rate-limit.ts:124-127` | A refusing variant for anything destructive. Plan, rule 16. |
| Low | Invoice numbering reads every number of the year; `mediaUsage` loads every post body; emails left `queued` are never retried; no error reporter; `/api/health` checks only the database. | `billing.ts:36-62`, `media.ts:160-188`, `mailer.ts:48-56` | Not for this build. |

**Could not be confirmed without the running system:** whether production's
database connection checks its certificate (`DATABASE_CA_CERT`); whether ten
connections per instance fits Railway's limit when chat requests hold an
instance for minutes; what each console navigation costs (the layout runs the
session, the staff member, roles and five counts every time).

**Size, for a sense of where the weight is:** `src/lib/console` is 84 files in
one folder. The largest files are `admin/invoices/actions.ts` (1,579 lines),
`admin/projects/[slug]/page.tsx` (1,291) and `Admin.module.css` (1,614).
Styling is shared well: `src/styles/` is imported by 81 console files and 23
portal files.

**One application for the site, the console and the portal is still right.**
The cost is that the server token shares a process with the public site's
code. A limited token answers that better than a second application.

**Leave alone:** the markdown renderer and signature hashing; private files
streamed through session-checked routes; hashed link tokens used once on
`POST`; the claim-first `updateMany` pattern; money as `BigInt` through
`numbers()`; rate limits kept in the database; add-only migrations; the
plan-and-confirm design; `proxy.ts` as routing with the decisions in
`auth.ts`.

---

## 9. Vercel and Railway for client websites and apps

Read on 14 December 2026 from each company's own documentation and terms,
for section 12 of the plan. Every statement names the page it is from; where
the pages are silent it says so. Nothing here has been tried against either
platform.

### 9.1 What the terms say about hosting other people's work

This is the first thing to settle, and it is not settled.

- **Vercel**, Terms of Service (vercel.com/legal/terms): the licence is "to
  use the Services for your internal business or personal purposes". You
  will not "sublicense, resell, rent, lease, transfer, assign, or otherwise
  commercially exploit or make the Services available to any third party",
  nor "use the Services for timesharing or service bureau purposes or
  otherwise for the benefit of a third-party". The Hobby plan is "for your
  personal or non-commercial use".
- **Railway**, Terms of Service (railway.com/legal/terms): "You will only use
  the Services for your own internal, personal, and/or business use, and not
  on behalf of or for the benefit of any third party". Fair Use
  (railway.com/legal/fair-use) forbids "reselling compute resources" and
  ends "If you are unsure whether your use case is allowed, ask us before
  deploying."
- **Against that**, both publish guidance for exactly this. Vercel's
  Platforms documentation (vercel.com/docs/platforms) describes one project
  per customer in your own team. Railway's pricing questions
  (docs.railway.com/pricing/faqs) answer "I am a freelancer or represent an
  agency" with: create a Pro plan and add the client to the workspace, and
  talk to them when it is time to hand the work over.
- Neither names a partner, agency or reseller programme.

So: common practice and the companies' own guides point one way and the
letter of the terms the other. Ask each in writing, describing what we do:
we build and run a client's app, the client pays us one fee, and the
project sits in our team or workspace.

### 9.2 Vercel: how client projects can be arranged

- **One project per client in our own team** is the arrangement open to us.
  Tenants then share "one team's members, settings, budget, and rate limits"
  (docs/platforms/multi-project-platforms/team-per-tenant).
- **A team per client under an Organization** is not: "Organizations are
  available in Private Beta to Enterprise plans with Flexible Commitment
  (Flex) billing" (same page).
- **Pro plan limits** (docs/limits): projects unlimited; 6,000 deployments a
  day, 450 an hour; 100 domain changes a minute per project; up to 150
  projects for one Git repository. Each extra paid seat is $20 a month
  (docs/pricing).
- **A new project's protection** follows the team's default, and "a new
  project can show a Vercel login page on its *.vercel.app URLs"
  (multi-project-platforms/quickstart). Setting `ssoProtection: null` "also
  makes every preview and older deployment URL of the project public".

### 9.3 Vercel: pausing, rolling back and what they cost

- **Paused** (docs/projects/managing-projects): visitors "will see a 503
  DEPLOYMENT_PAUSED error". "Vercel blocks every new deployment to it, both
  production and preview, including the ones that Git pushes create", and
  "Deployments blocked while the project was paused don't build when you
  resume it." Previews that already exist keep serving and are still billed,
  as is storage. After a resume "Your production deployment will resume
  service within a few minutes. You do not need to redeploy it."
- **Rolling back** (docs/instant-rollback): afterwards "Vercel turns off
  auto-assignment of production domains", so pushes do not go live until a
  deployment is promoted. One roll-back or promote runs per project at a
  time; a second answers 409. It does not apply environment variables
  changed since.
- **Spend Management** (docs/spend-management), on Pro and Enterprise: "A
  team budget pauses every project on the team, and a project budget pauses
  only that project." "Setting a budget does not stop usage on its own":
  pausing has to be turned on, runs "every few minutes", and "Projects won't
  automatically unpause if you increase the budget amount."
- **Cost per project** (docs/rest-api/billing/list-focus-billing-charges):
  `GET /v1/billing/charges` returns one line per charge per day, up to a
  year, and each line's `Tags` are "Charge metadata including the Vercel
  ProjectId and ProjectName information".

### 9.4 Vercel: the calls

From the REST reference (docs/rest-api/...), the page for each:

| What | Call |
|---|---|
| Create a project | `POST /v11/projects`, `name`, `gitRepository: { type, repo }`; a taken name is 409 |
| List, find | `GET /v10/projects` (20 a page, `until`), `GET /v9/projects/{idOrName}` |
| Pause, resume | `POST /v1/projects/{projectId}/pause`, `.../unpause` |
| List deployments | `GET /v7/deployments` with `projectId`, `target`, `state`, `rollbackCandidate`, `limit` |
| One deployment | `GET /v13/deployments/{id}`: `readyState` is `QUEUED`, `INITIALIZING`, `BUILDING`, `READY`, `ERROR`, `CANCELED` or `BLOCKED`; "READY does not show that production serves the deployment", wait for `readySubstate` `PROMOTED` |
| Deploy again | `POST /v13/deployments` with `deploymentId`: "All project settings and environment variables are inherited from the original" |
| Roll back, promote | `POST /v1/projects/{projectId}/rollback/{deploymentId}`, `POST /v10/projects/{projectId}/promote/{deploymentId}` |
| Cancel | `PATCH /v12/deployments/{id}/cancel` |
| Domains | `POST /v10/projects/{idOrName}/domains`, `GET /v9/projects/{idOrName}/domains`, `POST /v9/projects/{idOrName}/domains/{domain}/verify`, `GET /v6/domains/{domain}/config` |
| Build log | `GET /v3/deployments/{idOrUrl}/events` (not used: plan 12.1) |
| Webhooks | `POST /v1/webhooks`; Pro and Enterprise, 20 a team; signed with `x-vercel-signature`, an HMAC-SHA1 of the raw body; retried for up to 24 hours (docs/webhooks) |

Rate limits answer 429 with `Retry-After` (docs/limits). The reference also
has calls to delete a project and to retrieve "the decrypted value of an
environment variable": the token can do both, which is why the plan's rule 2
exists.

### 9.5 Railway

- **The API** (docs.railway.com/integrations/api): GraphQL at
  `https://backboard.railway.com/graphql/v2`, "the same API that powers the
  Railway dashboard", open to introspection. 1,000 requests an hour on
  Hobby, 10,000 on Pro; 429 with `Retry-After`. A refused token answers
  HTTP 200 with an `errors` list: "Always inspect the errors array."
  Mutations: "If you received a 200, the mutation ran — retrying may
  duplicate it."
- **Tokens** (same page): an account token reaches "All your resources and
  workspaces"; a workspace token "cannot be used to access your personal
  resources or other workspaces"; a project token is "scoped to a specific
  environment within a project" and uses the `Project-Access-Token` header.
- **Workspaces** (docs/projects/workspaces, docs/pricing/plans): "new ones
  can be created via the Pro or Enterprise plans". Pro is $20 a month and
  includes $20 of usage; members cost nothing extra. Roles are Admin, Member
  and Deployer. Hobby is for "personal projects".
- **Names of the calls** (docs/integrations/api/manage-projects, -services,
  -deployments, -domains): `projects`, `project`, `projectCreate`,
  `serviceCreate` (from `source: { repo }` or `{ image }`),
  `serviceInstanceDeployV2`, `serviceInstanceRedeploy` ("does not check the
  connected GitHub repo for new commits"), `deployments`, `deployment`,
  `deploymentStop`, `deploymentRemove`, `deploymentRollback` (where
  `canRollback` is true), `deploymentRestart`, `customDomainCreate`,
  `customDomain`, `domains`. Also `projectDelete`, `serviceDelete`,
  `volumeDelete` and the variable calls, which the plan never sends.
- **Deployment states**: `QUEUED`, `WAITING`, `BUILDING`, `DEPLOYING`,
  `SUCCESS`, `FAILED`, `CRASHED`, `REMOVED`, `SLEEPING`, `SKIPPED`.
- **Stopping without deleting** is thinly documented. Removing a deployment
  "will remove the deployment and stop any further project usage"
  (docs/deployments/deployment-actions), and a roll-back restores "the
  previous image, settings, and all variables" only while the image is kept
  (120 hours on Pro). `deploymentStop` is described as "Stop a running
  deployment" and nothing more. What a visitor sees, and whether a redeploy
  brings everything back, is not stated. A volume stays and is billed.
  This is why the plan proves stopping on a throwaway project first.
- **Custom domains** (docs/integrations/api/manage-domains): a routing
  record and a TXT record, "Both are required". For a bare domain,
  "CNAME-flattened, ALIAS, or ANAME"; "Railway does not publish a static IP,
  so A records are not supported."
- **Limits on spending** (docs/pricing/cost-control): set for the workspace,
  with emails at 75%, 90% and 100%. At the hard limit "all your workloads
  will be taken offline". No limit per project or per service is described.
  A CPU and memory limit per replica can be set in a service's settings.
- **Usage per project**: on the workspace's Usage page and from the command
  line (`railway usage projects --project <name>`), with a breakdown by
  service. No API query for it is documented.
- **Webhooks** (docs/observability/webhooks): per project, for deployment
  changes and alerts. "Webhook payloads are not cryptographically signed";
  delivery "is not guaranteed and events are not ordered".

### 9.6 Tokens: what could not be confirmed

Neither platform's pages describe a token limited to named actions. Vercel's
are for a team or the whole account (multi-project-platforms/quickstart);
whether one can be given an expiry or tied to a project is not on the pages
read. Railway's project token is narrower but is for one environment of one
project, so it cannot create or list. Confirm both when the tokens are made.

### 9.7 What this means for the design

1. One project per client in our own Vercel team, on Pro.
2. A Railway workspace only for client apps, with a workspace token, so that
   it cannot reach the workspace our own database is in.
3. Roll-back is for staff: it holds later pushes back, and a client would
   not know.
4. After a resume on Vercel, anything pushed while paused has to be
   published by hand.
5. The public site belongs on Vercel and the API on a subdomain at Railway,
   because a bare domain cannot always point at Railway.
6. Railway's spending limit cannot protect one client from another. Watching
   each project's usage is ours to do.
7. Vercel can report cost per project through its API. For Railway the query
   has to be found at the first connection.
