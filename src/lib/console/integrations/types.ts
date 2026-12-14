/**
 * What the console asks of an outside system that runs something for a
 * client: HostingProvider for a hosting server, AppPlatformClient (at the
 * end) for a platform that runs websites and apps.
 *
 * What the console asks of a hosting server, whichever server it is. The
 * screens and services speak this; integrations/whm.ts turns it into cPanel's
 * calls. A second server, or a dedicated email provider for a premium tier,
 * is a new implementation of HostingProvider and not a rewrite of the screens.
 *
 * Every call answers with a result and never throws. A failure carries one of
 * a few problems, each with its own sentence (PROVIDER_PROBLEM in index.ts),
 * and the server's own sentence as `detail` when it gave one.
 *
 * There is deliberately no call that signs someone in to a mailbox. The
 * server can do it, and it would let anyone who manages services read a
 * colleague's mail without a trace. A password reset at least locks the owner
 * out and is noticed.
 */

export type ProviderProblem =
  | 'not_configured'
  | 'refused'
  | 'not_allowed'
  | 'not_found'
  | 'conflict'
  | 'invalid'
  | 'unreachable';

export type ProviderResult<Value> =
  | { ok: true; value: Value }
  | { ok: false; problem: ProviderProblem; detail?: string };

/** What this token may do, read from the server. */
export type Capabilities = {
  /** The privileges the server says are granted, by name. */
  privileges: string[];
};

/** A plan (cPanel calls it a package) an account can be put on. Sizes in MB; null is unlimited. */
export type Plan = {
  name: string;
  diskMb: number | null;
  bandwidthMb: number | null;
  mailboxLimit: number | null;
  mailboxQuotaMb: number | null;
};

export type Account = {
  username: string;
  domain: string;
  plan: string | null;
  contactEmail: string | null;
  suspended: boolean;
  suspendedReason: string | null;
  /** Up to 15 minutes old, as the server says. */
  diskUsedMb: number | null;
  /** Null is unlimited or not stated. */
  diskLimitMb: number | null;
  mailboxLimit: number | null;
  createdAt: Date | null;
};

export type Mailbox = {
  address: string;
  /** Bytes. A size can lag after mail is deleted, until the owner next signs in. */
  usedBytes: number | null;
  /** Bytes; null is no limit. */
  quotaBytes: number | null;
  signInStopped: boolean;
  incomingStopped: boolean;
};

/** What a person types into a mail app. */
export type MailSettings = {
  username: string;
  incoming: { protocol: string; host: string; port: number | null; insecurePort: number | null };
  outgoing: { host: string; port: number | null; insecurePort: number | null };
};

export type Usage = {
  diskUsedMb: number | null;
  diskLimitMb: number | null;
  mailboxes: number | null;
  mailboxLimit: number | null;
};

export interface HostingProvider {
  /** What this token may do, read from the server: for the settings page, and to hide what is not granted. */
  capabilities(): Promise<ProviderResult<Capabilities>>;
  listPlans(): Promise<ProviderResult<Plan[]>>;
  listAccounts(): Promise<ProviderResult<Account[]>>;
  getAccount(username: string): Promise<ProviderResult<Account>>;
  createAccount(input: {
    username: string;
    domain: string;
    plan: string;
    contactEmail: string;
  }): Promise<ProviderResult<Account>>;
  setSuspended(username: string, suspended: boolean, reason?: string): Promise<ProviderResult<{ suspended: boolean }>>;
  changePlan(username: string, plan: string): Promise<ProviderResult<Account>>;
  removeAccount(username: string): Promise<ProviderResult<null>>;

  listMailDomains(username: string): Promise<ProviderResult<string[]>>;
  listMailboxes(username: string): Promise<ProviderResult<Mailbox[]>>;
  createMailbox(
    username: string,
    input: { address: string; password: string; quotaMb: number },
  ): Promise<ProviderResult<null>>;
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

// ── Websites and apps ───────────────────────────────────────────────────────

/** Where a website or app runs. The same names as the AppPlatform enum. */
export type AppPlatformName = 'vercel' | 'railway';

/** A project on a platform, as the console reads it. Staff only: a client never sees any of it. */
export type PlatformProject = {
  /** The platform's own id. */
  id: string;
  name: string;
  /** Stopped by us (paused on Vercel). */
  stopped: boolean;
};

/** One deployment of a project. Phase 7. */
export type PlatformDeployment = {
  id: string;
  /** The platform's word for it (READY, BUILDING, ...); app-rules.ts says it in ours. */
  state: string;
  serving: boolean;
  createdAt: Date | null;
};

/** A domain on a project, and whether it is working yet. Phase 7. */
export type PlatformDomain = {
  name: string;
  verified: boolean;
  /** The records still to be set at the client's DNS company, when the platform says. */
  records: { type: string; name: string; value: string }[];
};

/**
 * What the console asks of a platform that runs websites and apps, whichever
 * it is: integrations/vercel.ts today, Railway later. The same result and
 * problems as a hosting server, so "not connected", "turned away" and "did
 * not answer" read the same everywhere.
 *
 * There is no call that deletes, none that reads or writes an environment
 * variable, and none that returns a log (plan 12.5, rule 2). A call a
 * platform cannot do, or that the console does not make yet, answers
 * not_allowed and sends nothing.
 */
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
