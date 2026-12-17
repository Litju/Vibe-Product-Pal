/**
 * Self-tests for the verification scripts themselves.
 *
 *   node --test scripts/verification-gates.test.mjs
 *
 * A gate that can pass without measuring, or a seed that can succeed without
 * writing what it claims, proves nothing. These tests pin both failure modes
 * without a running server: the responsive/accessibility gate's surface and
 * coverage rules, and the journey seed's command checking and fixture
 * validation (against a stubbed canonical API).
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  ARENA_SURFACES,
  REQUIRED_SURFACES,
  VIEWPORTS,
  coverageFailures,
  failuresFor,
  surfaceMismatch,
} from './responsive-accessibility.mjs';
import { SeedError, assertJourneyFixture, seedJourneyProject } from './seed-journey-project.mjs';

const probeFor = (entry) => ({
  projectsHome: false,
  shellArena: entry.arena,
  mainArena: entry.arena,
  currentStep: entry.label,
  heading: entry.title,
  palOpen: true,
  palDrawer: false,
  dialog: null,
});

describe('responsive/accessibility gate: surfaces', () => {
  it('accepts each arena only when shell, workspace, journey and heading agree', () => {
    for (const entry of ARENA_SURFACES)
      assert.deepEqual(surfaceMismatch(entry.surface, probeFor(entry)), []);
  });

  it('rejects an arena that was clicked but not selected', () => {
    const plan = ARENA_SURFACES.find((entry) => entry.surface === 'Plan');
    const reasons = surfaceMismatch('Structure', probeFor(plan));
    assert.ok(reasons.some((reason) => /shell shows Brainstorm/u.test(reason)));
    assert.ok(reasons.some((reason) => /heading/u.test(reason)));
  });

  it('rejects a surface whose label matches but whose arena does not', () => {
    const preview = ARENA_SURFACES.find((entry) => entry.surface === 'Preview');
    const reasons = surfaceMismatch('Preview', { ...probeFor(preview), shellArena: 'Export' });
    assert.ok(reasons.length > 0);
  });

  it('rejects Product Pal and the account dialog when they are not open', () => {
    assert.ok(surfaceMismatch('Product Pal', { palOpen: false }).length > 0);
    assert.ok(surfaceMismatch('Account/Security', { dialog: null }).length > 0);
    assert.ok(surfaceMismatch('Account/Security', { dialog: 'Rename project' }).length > 0);
    assert.deepEqual(
      surfaceMismatch('Account/Security', { dialog: 'Account Security Add a passkey' }),
      [],
    );
  });

  it('has no answer for a missing probe or an unknown surface', () => {
    assert.ok(surfaceMismatch('Plan', null).length > 0);
    assert.ok(surfaceMismatch('Somewhere', probeFor(ARENA_SURFACES[0])).length > 0);
  });
});

describe('responsive/accessibility gate: coverage', () => {
  const full = VIEWPORTS.flatMap((viewport) =>
    REQUIRED_SURFACES.map((surface) => ({ viewport: viewport.name, surface })),
  );

  it('passes only with every required surface measured once at every viewport', () => {
    assert.deepEqual(coverageFailures(VIEWPORTS, full), []);
  });

  it('fails a skipped surface', () => {
    const missing = full.filter(
      (reading) => !(reading.viewport === '390x844' && reading.surface === 'Design'),
    );
    assert.deepEqual(coverageFailures(VIEWPORTS, missing), [
      'Design @ 390x844: SURFACE_NOT_MEASURED',
    ]);
  });

  it('fails a surface measured twice (a mis-selected arena counted as another)', () => {
    const doubled = [...full, { viewport: '1440x900', surface: 'Plan' }];
    assert.equal(coverageFailures(VIEWPORTS, doubled).length, 1);
  });

  it('fails an empty run', () => {
    assert.equal(
      coverageFailures(VIEWPORTS, []).length,
      VIEWPORTS.length * REQUIRED_SURFACES.length,
    );
  });

  it('treats a reading without measurements as not measured', () => {
    assert.deepEqual(failuresFor('Plan', '1440x900', undefined, undefined), [
      'Plan @ 1440x900: SURFACE_NOT_MEASURED',
    ]);
  });

  it('fails text cut by its container, with what was cut and by what', () => {
    const layout = {
      horizontalOverflow: 0,
      overflowing: [],
      clippedPrimaryActions: [],
      productPalOffscreen: false,
      occluded: [],
      clippedTexts: [{ text: 'working revision 6', cut: '5px wide', by: 'p.pal-context-line' }],
      modalCollisions: 0,
      mains: 1,
      headings: 1,
    };
    assert.deepEqual(failuresFor('Product Pal', '390x844', layout, { serious: 0, critical: 0 }), [
      'Product Pal @ 390x844: TEXT_CLIPPED ("working revision 6" loses 5px wide to p.pal-context-line)',
    ]);
  });
});

/* ------------------------------------------------------------ journey seed */

/** A small stand-in for the canonical API: just enough state to seed. */
const fakeCanonicalApi = ({ failWhen = () => false } = {}) => {
  let revision = 1;
  const screens = [{ id: 'screen-home', name: 'Home', route: '/', rootNodeId: 'node-home-root' }];
  const nodes = [
    {
      id: 'node-home-root',
      screenId: 'screen-home',
      parentId: null,
      kind: 'Screen',
      label: 'Home screen',
    },
    {
      id: 'node-content',
      screenId: 'screen-home',
      parentId: 'node-home-root',
      kind: 'Container',
      label: 'Main content',
    },
    {
      id: 'node-primary-action',
      screenId: 'screen-home',
      parentId: 'node-content',
      kind: 'Button',
      label: 'Primary action',
    },
  ];
  const calls = [];
  const respond = (status, body) => ({ status, json: async () => body });
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const body = init.body === undefined ? {} : JSON.parse(init.body);
    calls.push({ method: init.method ?? 'GET', path, body });
    const failure = failWhen(path, body);
    if (failure)
      return respond(failure, {
        success: false,
        error: { code: 'REJECTED', message: 'stub said no' },
      });
    if (path === '/api/projects' && init.method === 'POST')
      return respond(200, { success: true, project: { projectId: 'project-stub' } });
    if (path.includes('/workspace/'))
      return respond(200, {
        success: true,
        workingRevision: revision,
        artifact: { screens, nodes },
      });
    revision += 1;
    if (path.endsWith('/commands/design') && body.action === 'create-screen')
      screens.push({
        id: 'screen-2',
        name: body.name,
        route: body.route,
        rootNodeId: 'node-2-root',
      });
    return respond(200, { success: true, workingRevision: revision });
  };
  return { fetch, calls };
};

describe('journey seed: failed commands', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('stops on a rejected Design creation instead of seeding a quieter fixture', async () => {
    const stub = fakeCanonicalApi({
      failWhen: (path, body) =>
        path.endsWith('/commands/design') && body.action === 'create' && 400,
    });
    globalThis.fetch = stub.fetch;
    await assert.rejects(seedJourneyProject('http://stub.invalid', {}), (error) => {
      assert.ok(error instanceof SeedError);
      assert.match(error.message, /^SEED_FAILED:create-Session heading:400:stub said no/u);
      return true;
    });
    // Nothing after the failure was attempted: Design was never accepted.
    assert.ok(
      !stub.calls.some(
        (call) => call.path.endsWith('/checkpoints') && call.body.arena === 'Design',
      ),
    );
  });

  it('stops on a route conflict for the second screen', async () => {
    const stub = fakeCanonicalApi({
      failWhen: (path, body) => body.action === 'create-screen' && 409,
    });
    globalThis.fetch = stub.fetch;
    await assert.rejects(
      seedJourneyProject('http://stub.invalid', {}),
      /SEED_FAILED:create-second-screen:409/u,
    );
  });

  it('stops on a failed acceptance', async () => {
    const stub = fakeCanonicalApi({
      failWhen: (path, body) => path.endsWith('/checkpoints') && body.arena === 'System' && 409,
    });
    globalThis.fetch = stub.fetch;
    await assert.rejects(
      seedJourneyProject('http://stub.invalid', {}),
      /SEED_FAILED:accept-System:409/u,
    );
  });

  it('sends Design kinds the API accepts and always names a parent', async () => {
    const stub = fakeCanonicalApi();
    globalThis.fetch = stub.fetch;
    // The stub holds no real fixture, so validation is expected to fail last.
    await assert.rejects(seedJourneyProject('http://stub.invalid', {}), /fixture-validation/u);
    const creations = stub.calls.filter(
      (call) => call.path.endsWith('/commands/design') && call.body.action === 'create',
    );
    assert.ok(creations.length > 0);
    for (const call of creations) {
      assert.match(call.body.kind, /^[a-z-]+$/u);
      assert.equal(typeof call.body.parentId, 'string');
    }
  });
});

describe('journey seed: fixture validation', () => {
  const BRIEF_VALUES = [
    'A shared route log for climbing partners.',
    'Climbers who train together every week.',
    'Route notes live in scattered chats and get lost before the next session.',
    'One place both partners trust between sessions.',
    'Log a route, review last week, plan the next session.',
    'Two people, one shared log, no accounts to manage.',
    'Both partners open it before every session.',
    'Whether a session can be shared beyond the pair.',
  ];
  const valid = () => ({
    Brainstorm: {
      project: {
        activeArena: 'Export',
        arenas: Object.fromEntries(
          ['Brainstorm', 'System', 'Design', 'Product', 'Export'].map((arena) => [
            arena,
            { currentAcceptedSnapshotId: `${arena}-1` },
          ]),
        ),
      },
      artifact: { decisions: BRIEF_VALUES.map((value) => ({ value })) },
    },
    System: {
      artifact: {
        components: ['route-log-app', 'route-log-api', 'session-service', 'route-store'].map(
          (id) => ({ id }),
        ),
        relationships: [{}, {}, {}],
      },
    },
    Design: {
      artifact: {
        screens: [
          { id: 'screen-home', name: 'Session log', route: '/', rootNodeId: 'root-1' },
          { id: 'screen-2', name: 'Last week', route: '/last-week', rootNodeId: 'root-2' },
        ],
        nodes: [
          { id: 'root-1', screenId: 'screen-home', parentId: null, kind: 'Screen' },
          { id: 'root-2', screenId: 'screen-2', parentId: null, kind: 'Screen' },
          {
            id: 'node-primary-action',
            screenId: 'screen-home',
            parentId: 'root-1',
            kind: 'Button',
            label: 'Log a route',
            action: { type: 'navigate', targetScreenId: 'screen-2' },
          },
          {
            id: 'heading',
            screenId: 'screen-2',
            parentId: 'root-2',
            kind: 'Text',
            label: 'Session heading',
          },
          {
            id: 'card',
            screenId: 'screen-2',
            parentId: 'root-2',
            kind: 'Card',
            label: 'Route entry',
          },
        ],
      },
    },
    Product: {
      artifact: {
        source: {
          files: [
            { path: 'src/App.tsx', content: '' },
            { path: 'src/product.ts', content: '"text": "Log a route"' },
          ],
        },
      },
    },
  });
  const check = (state) => assertJourneyFixture(async (arena) => state[arena]);

  it('accepts a fixture that holds what the seed wrote', async () => {
    await check(valid());
  });

  it('rejects two screens on one route', async () => {
    const state = valid();
    state.Design.artifact.screens[1].route = '/';
    await assert.rejects(check(state), /duplicate screen routes/u);
  });

  it('rejects an orphaned node', async () => {
    const state = valid();
    state.Design.artifact.nodes.push({
      id: 'lost',
      screenId: 'screen-2',
      parentId: 'nowhere',
      kind: 'Text',
    });
    await assert.rejects(check(state), /missing parent/u);
  });

  it('rejects a design item missing from its screen', async () => {
    const state = valid();
    state.Design.artifact.nodes = state.Design.artifact.nodes.filter((node) => node.id !== 'card');
    await assert.rejects(check(state), /"Route entry" is not on the Last week screen/u);
  });

  it('rejects an arena that was never accepted', async () => {
    const state = valid();
    delete state.Brainstorm.project.arenas.Design.currentAcceptedSnapshotId;
    await assert.rejects(check(state), /Design has no accepted snapshot/u);
  });

  it('rejects a prototype that does not carry the saved design', async () => {
    const state = valid();
    state.Product.artifact.source.files[1].content = '';
    await assert.rejects(check(state), /does not carry the saved design/u);
  });
});
