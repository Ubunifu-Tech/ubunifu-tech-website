import 'server-only';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * A stand-in for Vercel's API, for a laptop and for the checks. Like
 * fake-whm.ts it stands in for fetch, not for the client: it answers each
 * call integrations/vercel.ts makes in the shapes Vercel's REST reference
 * gives (research, section 9.4), so the code that reads a real answer is the
 * code that runs. It knows only the calls vercel.ts makes: find a project,
 * list projects, pause and unpause.
 *
 * It starts with three projects and keeps what is done to it in a file
 * (FAKE_VERCEL_STATE, by default .next/fake-vercel.json), so a project paused
 * before the dev server restarted is still paused after. Delete the file to
 * start again.
 *
 * FAKE_VERCEL_FAULT makes it misbehave, as FAKE_WHM_FAULT does:
 * `unreachable` (no answer at all), `refused` (the token is turned away with
 * a 403), `slow` (every answer takes eight seconds). Several can be given,
 * separated by commas.
 *
 * Chosen by VERCEL_ACCESS_TOKEN="fake". Never in production: vercel.ts
 * refuses it there, and so does this file.
 */

export const FAKE_VERCEL_FAULTS = ['unreachable', 'refused', 'slow'] as const;
export type FakeVercelFault = (typeof FAKE_VERCEL_FAULTS)[number];
const SLOW_MS = 8_000;

/** The faults named in FAKE_VERCEL_FAULT that this stand-in knows. */
export function readVercelFaults(value: string | undefined): FakeVercelFault[] {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part): part is FakeVercelFault => (FAKE_VERCEL_FAULTS as readonly string[]).includes(part));
}

export function defaultVercelStateFile(): string {
  return process.env.FAKE_VERCEL_STATE?.trim() || join(process.cwd(), '.next', 'fake-vercel.json');
}

type FakeProject = { id: string; name: string; paused: boolean; createdAt: number; updatedAt: number };
type FakeState = { version: 1; projects: Record<string, FakeProject> };

/** Mid-December 2026, so dates read sensibly. */
const STARTED = 1_765_000_000_000;

function initialState(): FakeState {
  const project = (id: string, name: string, daysAgo: number): FakeProject => ({
    id,
    name,
    paused: false,
    createdAt: STARTED - daysAgo * 86_400_000,
    updatedAt: STARTED - daysAgo * 86_400_000,
  });
  return {
    version: 1,
    projects: {
      prj_fakeMwangaSite0001: project('prj_fakeMwangaSite0001', 'mwanga-bakery-site', 120),
      prj_fakePwaniLodge0001: project('prj_fakePwaniLodge0001', 'pwani-lodge', 60),
      prj_fakeNjiaShop00001: project('prj_fakeNjiaShop00001', 'njia-shop', 15),
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Vercel's error shape: a code and a message under `error`. */
function error(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

/** A project as GET /v9/projects/{idOrName} writes it, with the fields vercel.ts reads and a few it ignores. */
function projectBody(project: FakeProject) {
  return {
    id: project.id,
    name: project.name,
    accountId: 'team_fakeStandIn0001',
    framework: 'nextjs',
    paused: project.paused,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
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

export function createFakeVercel(options: { stateFile?: string; faults?: FakeVercelFault[]; slowMs?: number } = {}) {
  if (process.env.VERCEL_ENV === 'production') {
    throw new Error('The stand-in for Vercel is never used in production.');
  }
  const stateFile = options.stateFile ?? defaultVercelStateFile();
  const faults = new Set(options.faults ?? []);

  function load(): FakeState {
    try {
      const state = JSON.parse(readFileSync(stateFile, 'utf8')) as FakeState;
      if (state.version === 1 && state.projects) return state;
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

  return async function fakeFetch(input: string, init: RequestInit): Promise<Response> {
    if (faults.has('unreachable')) throw new TypeError('fetch failed');
    if (faults.has('slow')) await sleep(options.slowMs ?? SLOW_MS, init.signal);

    const url = new URL(input);
    const auth = new Headers(init.headers).get('authorization') ?? '';
    if (faults.has('refused') || !/^Bearer \S+$/.test(auth)) {
      return error(403, 'forbidden', 'Not authorized');
    }
    const method = init.method ?? 'GET';
    const state = load();
    const byIdOrName = (key: string) =>
      state.projects[key] ?? Object.values(state.projects).find((project) => project.name === key);
    const path = url.pathname;

    // GET /v10/projects: newest first, a page at a time, `until` for the next.
    if (method === 'GET' && path === '/v10/projects') {
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 20) || 20));
      const until = Number(url.searchParams.get('until') ?? Number.POSITIVE_INFINITY);
      const sorted = Object.values(state.projects)
        .filter((project) => project.updatedAt < until)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const page = sorted.slice(0, limit);
      const more = sorted.length > limit;
      return json({
        projects: page.map(projectBody),
        pagination: { count: page.length, next: more ? page[page.length - 1]!.updatedAt : null, prev: null },
      });
    }

    // GET /v9/projects/{idOrName}
    const one = /^\/v9\/projects\/([^/]+)$/.exec(path);
    if (method === 'GET' && one) {
      const project = byIdOrName(decodeURIComponent(one[1]!));
      return project ? json(projectBody(project)) : error(404, 'not_found', 'Project not found');
    }

    // POST /v1/projects/{id}/pause and /unpause
    const pause = /^\/v1\/projects\/([^/]+)\/(pause|unpause)$/.exec(path);
    if (method === 'POST' && pause) {
      const project = state.projects[decodeURIComponent(pause[1]!)];
      // Vercel answers 400 as well as 404 for an id it does not know.
      if (!project) return error(400, 'bad_request', 'Project not found');
      project.paused = pause[2] === 'pause';
      project.updatedAt = Date.now();
      save(state);
      return json({});
    }

    return error(404, 'not_found', 'The stand-in does not answer this call.');
  };
}
