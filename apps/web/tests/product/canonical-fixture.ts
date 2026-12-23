import { createProject } from '@vibeproductpal/domain';
import { canonicalProjectFingerprint } from '@vibeproductpal/application';
import type { ArenaSessions, SessionOutcome } from '../../src/product/studio/arena-sessions';

/**
 * One deterministic project fixture.
 *
 * Both the canonical frontend suites and the twin parity harness start from
 * this same state, so a difference between hosts can only come from the hosts.
 */
export const FIXTURE_PROJECT_ID = 'project-twin-parity-fixture';
export const FIXTURE_CREATED_AT = '2026-01-01T00:00:00.000Z';

export const FIXTURE_BRIEF = {
  'product-direction': 'A shared route log for climbing partners.',
  'primary-user': 'Climbers who train together every week.',
  problem: 'Route notes live in scattered chats and get lost before the next session.',
} as const;

export type CanonicalRecord = ReturnType<typeof canonicalFixtureRecord>;

export const canonicalFixtureRecord = (projectId: string = FIXTURE_PROJECT_ID) => ({
  project: createProject(projectId, FIXTURE_CREATED_AT),
  artifacts: { brainstorm: null, system: null, design: null, product: null, export: null },
  history: [],
});

export const ARENAS = ['Brainstorm', 'System', 'Design', 'Product', 'Export'] as const;

export type FixtureArena = (typeof ARENAS)[number];

/** The workspace payload shape the canonical route returns for one arena. */
export const workspaceResponseFor = (record: CanonicalRecord, arena: FixtureArena) => {
  const area = record.project.arenas[arena];
  return {
    success: true,
    project: record.project,
    arena,
    canonicalRevision: record.project.revision,
    workingRevision: area.workingRevision,
    workspaceFingerprint: canonicalProjectFingerprint(record),
    artifact: area.workingState?.payload ?? null,
  };
};

/** The project as the person's own list of projects presents it. */
export const projectSummaryFor = (record: CanonicalRecord) => ({
  projectId: record.project.projectId,
  name: FIXTURE_BRIEF['product-direction'],
  untitled: false,
  description: FIXTURE_BRIEF.problem,
  stage: record.project.activeArena,
  updatedAt: record.project.updatedAt,
  createdAt: record.project.createdAt,
  archivedAt: null,
  role: 'owner' as const,
});

export interface CanonicalRouteStub {
  readonly calls: readonly { readonly method: string; readonly url: string }[];
  readonly restore: () => void;
}

/**
 * Serves the canonical routes the frontend actually calls, from the fixture.
 *
 * This is the same contract both hosts serve, so a suite driving the shell here
 * exercises the real client behaviour without needing a server process.
 */
export const installCanonicalRoutes = (
  record: CanonicalRecord = canonicalFixtureRecord(),
): CanonicalRouteStub => {
  const calls: { method: string; url: string }[] = [];
  const original = globalThis.fetch;

  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({ method, url });

    const workspace = /\/api\/projects\/[^/]+\/workspace\/(\w+)$/u.exec(url);
    if (workspace !== null) return json(workspaceResponseFor(record, workspace[1] as FixtureArena));

    if (/\/product-pal\/turns$/u.test(url) && method === 'GET')
      return json({ success: true, conversation: [] });
    if (/\/product-pal\/turns$/u.test(url)) return json({ success: true });
    if (/\/system-proposal$/u.test(url)) return json({ success: true, proposal: null });
    if (/\/checkpoints$/u.test(url)) return json({ success: true, canonicalRevision: 1 });
    if (/\/commands\//u.test(url))
      return json({ success: true, canonicalRevision: 1, workingRevision: 2 });
    if (/\/api\/projects$/u.test(url) && method === 'POST')
      return json({ success: true, project: record.project, canonicalRevision: 1 }, 201);
    if (/\/api\/projects$/u.test(url))
      return json({
        success: true,
        projects: [record.project.projectId],
        entries: [projectSummaryFor(record)],
      });
    if (/\/api\/projects\/[^/]+$/u.test(url) && (method === 'PATCH' || method === 'DELETE'))
      return json({ success: true, project: projectSummaryFor(record) });

    return json({ success: false, error: { code: 'NOT_STUBBED', message: url } }, 404);
  }) as typeof globalThis.fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
};

const ok = (): SessionOutcome => ({ ok: true });

/**
 * Arena sessions that accept every command, declared as the canonical
 * contract. Component suites use these to render an arena without standing up
 * an application server; if a component ever needs something the real sessions
 * do not offer, this stops compiling.
 */
export const acceptingSessions = (): ArenaSessions => {
  const project = canonicalFixtureRecord().project;
  const base = {
    subscribe: () => () => undefined,
    getProject: () => project,
    initialize: () => undefined,
    refreshFromAuthority: () => undefined,
    ensureArenaEditable: () => true,
    acceptSnapshot: ok,
    recordInstruction: () => undefined,
    explain: () => undefined,
    applyManual: ok,
    applyUserDirected: ok,
    apply: ok,
  } as const;
  const snapshot = {
    project,
    lastOutcome: 'Ready.',
    lastError: null,
  } as const;

  // useSyncExternalStore compares snapshots by identity, so each arena's
  // snapshot must be one stable object rather than a fresh one per read.
  const stable = <T>(value: T): (() => T) => {
    const frozen = Object.freeze(value);
    return () => frozen;
  };
  return {
    brainstorm: {
      ...base,
      arena: 'Brainstorm',
      getSnapshot: stable({
        ...snapshot,
        payload: { decisions: [], directions: [], unresolvedItems: [], contradictions: [] },
        acceptedSnapshot: null,
        pendingConfirmation: null,
      }),
      applyBrainstorm: ok,
      applyDiscovery: ok,
      continueToSystem: () => true,
    },
    system: {
      ...base,
      arena: 'System',
      getSnapshot: stable({ ...snapshot, payload: null, suggestions: [], acceptedSnapshot: null }),
      reopenBrainstorm: ok,
      keepParts: ok,
      continueToDesign: () => true,
    },
    design: {
      ...base,
      arena: 'Design',
      getSnapshot: stable({ ...snapshot, artifact: null, acceptedSnapshot: null }),
      continueToProduct: () => true,
    },
    product: {
      ...base,
      arena: 'Product',
      getSnapshot: stable({
        ...snapshot,
        artifact: null,
        runtime: null,
        acceptedSnapshot: null,
        diagnostics: [],
        verification: 'not-checked',
        canAccept: true,
        accepting: false,
        sourceDrafts: new Map(),
        sourceSaveError: null,
        checkProfile: 'types',
        checkSteps: [],
        appPreview: { status: 'idle', url: null, error: null, outOfDate: false },
        regeneration: null,
      }),
      continueToExport: () => true,
      stageSourceEdit: () => undefined,
      flushSourceEdits: async () => true,
      runChecks: ok,
      startAppPreview: ok,
      setUpComputer: ok,
      checkAppPreview: async () => undefined,
      findRunningApp: async () => undefined,
      regenerateProduct: async () => ok(),
      promoteSourceChange: async () => ok(),
      applyUserDirectedSourceSet: async () => ok(),
      applyUserDirectedSourceChange: async () => ok(),
    },
    exportSession: {
      ...base,
      arena: 'Export',
      getSnapshot: stable({ ...snapshot, package: null }),
      prepare: ok,
      materialize: async () => true,
    },
  };
};
