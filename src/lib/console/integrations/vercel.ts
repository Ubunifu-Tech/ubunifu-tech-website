import 'server-only';
import { createFakeVercel, defaultVercelStateFile, readVercelFaults, type FakeVercelFault } from './fake-vercel';
import type { AppPlatformClient, PlatformProject, ProviderProblem, ProviderResult } from './types';

/**
 * Vercel, through its REST API with an access token: what to send for each
 * AppPlatformClient call and how to read what comes back. Nothing here
 * decides whether a call is allowed; services/service-stop.ts and
 * services/apps.ts do that. Moved here from src/lib/console/hosting.ts, with
 * the same three calls: find a project, pause it, resume it, and the list of
 * projects for linking one.
 *
 * VERCEL_ACCESS_TOKEN is read here and nowhere else. It is made in Vercel
 * (Account Settings, Tokens), scoped to the team that holds the client sites,
 * and goes in one header. VERCEL_TEAM_ID names that team; leave it empty for
 * projects on a personal account. VERCEL_ACCESS_TOKEN="fake" uses the
 * stand-in in fake-vercel.ts, which is refused in production.
 *
 * The token can do far more than this file sends: delete a project, read an
 * environment variable's value. Vercel has no narrower token, so the limit is
 * here: no call below deletes, touches an environment variable or reads a
 * log, and a check fails if one is added (plan 12.5, rule 2).
 */

export const VERCEL_API = 'https://api.vercel.com';
const TIMEOUT_MS = 15_000;
/** How many pages of projects are read for the list to link from, at 20 a page. */
const MAX_PAGES = 10;

/** fetch, or the stand-in for it. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** A project as Vercel writes it: the fields the console reads. */
export type VercelProject = { id: string; name: string; paused: boolean };

export type VercelConnection =
  | { kind: 'none' }
  | { kind: 'fake'; faults: FakeVercelFault[]; stateFile: string }
  | { kind: 'fake_refused' }
  | { kind: 'vercel'; team: string | null };

/** What is set, for the settings page. Never the token: only whether there is one. */
export function vercelConnection(): VercelConnection {
  const token = process.env.VERCEL_ACCESS_TOKEN?.trim() ?? '';
  if (!token) return { kind: 'none' };
  if (token === 'fake') {
    if (process.env.VERCEL_ENV === 'production') return { kind: 'fake_refused' };
    return { kind: 'fake', faults: readVercelFaults(process.env.FAKE_VERCEL_FAULT), stateFile: defaultVercelStateFile() };
  }
  return { kind: 'vercel', team: process.env.VERCEL_TEAM_ID?.trim() || null };
}

export function vercelConfigured(): boolean {
  const connection = vercelConnection();
  return connection.kind === 'vercel' || connection.kind === 'fake';
}

/**
 * The Vercel project this console itself runs on, when Vercel tells us. It
 * must never be linked to a client's project: pausing it would take the
 * console down, and the Resume button with it.
 */
export function ownVercelProjectId(): string | null {
  return process.env.VERCEL_PROJECT_ID?.trim() || null;
}

/**
 * What each problem means, said to staff. The first four are the sentences
 * the console has always used for Vercel.
 */
export const VERCEL_PROBLEM: Record<ProviderProblem, string> = {
  not_configured:
    'The console has no Vercel access token yet. An owner adds VERCEL_ACCESS_TOKEN to the environment settings.',
  not_found: 'Vercel has no project with that id in our team. Check it in the project\'s settings on Vercel.',
  refused: 'Vercel refused the request. The access token may have expired or may not cover that team.',
  unreachable:
    'Vercel could not be reached, so this may not have gone through. Try again in a minute. If the site does not match what is shown here, press the button again.',
  not_allowed: 'The console does not do this on Vercel. A person does it on Vercel itself.',
  conflict: 'Vercel says that is already taken.',
  invalid: 'Vercel did not accept that.',
};

/** One sentence for staff: what the problem means. */
export function vercelProblemSentence(result: { problem: ProviderProblem }): string {
  return VERCEL_PROBLEM[result.problem];
}

let fake: { key: string; fetch: FetchLike } | null = null;

/** The token, the team and the fetch to use, read now; null when there is no token or the stand-in is refused. */
function transport(): { token: string; team: string | null; fetchImpl: FetchLike } | null {
  const connection = vercelConnection();
  if (connection.kind === 'fake') {
    // Made once per process and per fault setting; its state is in a file.
    const key = `${connection.stateFile}|${connection.faults.join(',')}`;
    if (fake?.key !== key) fake = { key, fetch: createFakeVercel({ stateFile: connection.stateFile, faults: connection.faults }) };
    return { token: 'stand-in', team: null, fetchImpl: fake.fetch };
  }
  if (connection.kind !== 'vercel') return null;
  const token = process.env.VERCEL_ACCESS_TOKEN?.trim();
  if (!token) return null;
  // fetch is looked up when the call is made, so a check can stand in for it.
  return { token, team: connection.team, fetchImpl: (input, init) => fetch(input, init) };
}

async function call(path: string, method: 'GET' | 'POST'): Promise<ProviderResult<unknown>> {
  const using = transport();
  if (!using) return { ok: false, problem: 'not_configured' };
  const url = new URL(path, VERCEL_API);
  if (using.team) url.searchParams.set('teamId', using.team);

  let response: Response;
  try {
    response = await using.fetchImpl(url.toString(), {
      method,
      headers: { Authorization: `Bearer ${using.token}`, 'Content-Type': 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, problem: 'unreachable' };
  }
  if (response.status === 401 || response.status === 403) return { ok: false, problem: 'refused' };
  // Vercel answers 400 as well as 404 for a project id it does not know.
  if (response.status === 404 || response.status === 400) return { ok: false, problem: 'not_found' };
  if (!response.ok) return { ok: false, problem: 'unreachable' };
  return { ok: true, value: await response.json().catch(() => null) };
}

function readProject(value: unknown): VercelProject | null {
  const project = value as { id?: unknown; name?: unknown; paused?: unknown } | null;
  if (typeof project?.id !== 'string' || typeof project.name !== 'string') return null;
  return { id: project.id, name: project.name, paused: project.paused === true };
}

/** A project by its id or its name, as Vercel knows it now. */
export async function findVercelProject(idOrName: string): Promise<ProviderResult<VercelProject>> {
  const found = await call(`/v9/projects/${encodeURIComponent(idOrName)}`, 'GET');
  if (!found.ok) return found;
  const project = readProject(found.value);
  if (!project) return { ok: false, problem: 'unreachable' };
  return { ok: true, value: project };
}

/**
 * Pauses or resumes a project. When Vercel refuses the call, the project is
 * read once to see whether it already stands that way: one somebody paused on
 * Vercel itself is paused, whatever the second pause call said.
 */
export async function setVercelPaused(
  projectId: string,
  paused: boolean,
): Promise<ProviderResult<{ paused: boolean }>> {
  const changed = await call(
    `/v1/projects/${encodeURIComponent(projectId)}/${paused ? 'pause' : 'unpause'}`,
    'POST',
  );
  if (changed.ok) return { ok: true, value: { paused } };
  if (changed.problem === 'not_configured' || changed.problem === 'refused') return changed;

  const now = await findVercelProject(projectId);
  if (now.ok && now.value.paused === paused) return { ok: true, value: { paused } };
  return changed;
}

/**
 * Every project the token can see, 20 a page, newest first, for the list to
 * link one from. Stops after MAX_PAGES; a team with more is a team to split.
 */
export async function listVercelProjects(): Promise<ProviderResult<VercelProject[]>> {
  const projects: VercelProject[] = [];
  let until: number | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const read = await call(`/v10/projects?limit=20${until === null ? '' : `&until=${until}`}`, 'GET');
    if (!read.ok) return read;
    const body = read.value as { projects?: unknown; pagination?: { next?: unknown } } | null;
    if (!Array.isArray(body?.projects)) return { ok: false, problem: 'unreachable' };
    for (const row of body.projects) {
      const project = readProject(row);
      if (project) projects.push(project);
    }
    const next = body.pagination?.next;
    if (typeof next !== 'number') break;
    until = next;
  }
  return { ok: true, value: projects };
}

const toPlatform = (project: VercelProject): PlatformProject => ({ id: project.id, name: project.name, stopped: project.paused });

/** A call the console does not make yet (phase 7): nothing is sent. */
const notYet = async () => ({ ok: false as const, problem: 'not_allowed' as const });

/** Vercel as an AppPlatformClient: what services ask of it. */
export function vercelClient(): AppPlatformClient {
  return {
    async whoAmI() {
      // The cheapest call the contract allows: one project, to see the token is taken.
      const read = await call('/v10/projects?limit=1', 'GET');
      if (!read.ok) return read;
      const team = vercelConnection();
      const account = team.kind === 'vercel' ? (team.team ?? 'personal') : 'stand-in';
      return { ok: true, value: { account, name: account === 'personal' ? 'A personal account' : account } };
    },
    async listProjects() {
      const listed = await listVercelProjects();
      return listed.ok ? { ok: true, value: listed.value.map(toPlatform) } : listed;
    },
    async getProject(id) {
      const found = await findVercelProject(id);
      return found.ok ? { ok: true, value: toPlatform(found.value) } : found;
    },
    async setStopped(id, stopped) {
      const set = await setVercelPaused(id, stopped);
      return set.ok ? { ok: true, value: { stopped: set.value.paused } } : set;
    },
    createProject: notYet,
    listDeployments: notYet,
    redeploy: notYet,
    rollBack: notYet,
    listDomains: notYet,
    addDomain: notYet,
    checkDomain: notYet,
    usage: notYet,
  };
}
