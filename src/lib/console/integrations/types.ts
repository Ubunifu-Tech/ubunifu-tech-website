/**
 * What the console asks of an outside system that runs something for a
 * client: AppPlatformClient for a platform that runs websites and apps. The
 * registrar (godaddy.ts) answers in the same shape.
 *
 * Every call answers with a result and never throws. A failure carries one of
 * a few problems, each with its own sentence, and the outside system's own
 * sentence as `detail` when it gave one.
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
  | { ok: false; problem: ProviderProblem; detail?: string; /** The outside system's own name for the error, when it gave one. */ code?: string };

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
 * problems everywhere, so "not connected", "turned away" and "did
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
