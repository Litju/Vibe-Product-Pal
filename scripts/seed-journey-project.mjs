/**
 * Seeds a project that has genuinely been through every arena.
 *
 * Both the responsive/accessibility gate and the product-image capture need the
 * same thing: a project whose arenas hold real content, so what gets measured
 * and photographed is the product doing its job rather than five empty states.
 *
 * Everything here goes through the canonical API a person's clicks go through.
 * No repository is touched directly, no state is fabricated, and no arena is
 * accepted without first being filled -- the same rule the product enforces.
 */

/** The worked example: small enough to read, real enough to exercise a canvas. */
const BRIEF = [
  ['product-direction', 'A shared route log for climbing partners.'],
  ['primary-user', 'Climbers who train together every week.'],
  ['problem', 'Route notes live in scattered chats and get lost before the next session.'],
  ['value-proposition', 'One place both partners trust between sessions.'],
  ['core-use-cases', 'Log a route, review last week, plan the next session.'],
  ['constraints-and-boundaries', 'Two people, one shared log, no accounts to manage.'],
  ['success-signals', 'Both partners open it before every session.'],
  ['open-decisions', 'Whether a session can be shared beyond the pair.'],
];

const PARTS = [
  {
    id: 'route-log-app',
    name: 'Route log app',
    kind: 'Client',
    boundary: 'What a climber opens on the wall.',
    technology: 'React',
    x: 120,
    y: 120,
  },
  {
    id: 'route-log-api',
    name: 'Route log API',
    kind: 'API',
    boundary: 'Reads and writes one shared log.',
    technology: 'HTTP',
    x: 460,
    y: 120,
  },
  {
    id: 'session-service',
    name: 'Session service',
    kind: 'Service',
    boundary: 'Turns logged routes into a session.',
    technology: 'TypeScript',
    x: 460,
    y: 320,
  },
  {
    id: 'route-store',
    name: 'Route store',
    kind: 'Database',
    boundary: 'Holds every logged route.',
    technology: 'SQLite',
    x: 800,
    y: 220,
  },
];

const CONNECTIONS = [
  ['route-log-app', 'route-log-api', 'request', 'logs a route'],
  ['route-log-api', 'session-service', 'request', 'builds the session'],
  ['session-service', 'route-store', 'request', 'reads and writes'],
];

/**
 * Design, expressed against the screen the Design arena derives on start. The
 * derived Home screen already owns "/", so it is renamed rather than shadowed
 * by a second screen on the same route; new items always name their parent.
 */
const HOME_SCREEN_NAME = 'Session log';
const SECOND_SCREEN = { name: 'Last week', route: '/last-week' };
const PRIMARY_ACTION = { id: 'node-primary-action', name: 'Log a route', text: 'Log a route' };
const SECOND_SCREEN_ITEMS = [
  {
    kind: 'text',
    name: 'Session heading',
    text: 'This week',
    frame: { x: 48, y: 48, width: 420, height: 48 },
  },
  {
    kind: 'card',
    name: 'Route entry',
    frame: { x: 48, y: 120, width: 560, height: 160 },
  },
];

/** A failed seed step is a broken fixture, never a quieter one. */
export class SeedError extends Error {
  constructor(step, result) {
    const reason =
      result?.body?.error?.message ??
      result?.body?.error?.code ??
      JSON.stringify(result?.body ?? {});
    super(
      `SEED_FAILED:${step}:${String(result?.status ?? 'no-response')}:${String(reason).slice(0, 200)}`,
    );
    this.name = 'SeedError';
    this.step = step;
    this.status = result?.status;
  }
}

const succeeded = (result) =>
  result.status >= 200 && result.status < 300 && result.body?.success !== false;

export const seedJourneyProject = async (origin, headers) => {
  const api = async (path, init = {}) => {
    const response = await fetch(`${origin}${path}`, { ...init, headers });
    const body = await response.json().catch(() => ({}));
    return { status: response.status, body };
  };
  const must = async (step, pending) => {
    const result = await pending;
    if (!succeeded(result)) throw new SeedError(step, result);
    return result;
  };

  const created = await api('/api/projects', { method: 'POST', body: JSON.stringify({}) });
  const projectId = created.body?.project?.projectId;
  if (typeof projectId !== 'string') throw new SeedError('create-project', created);

  const workspace = async (arena) =>
    (await must(`read-${arena}`, api(`/api/projects/${projectId}/workspace/${arena}`))).body;

  const command = async (step, arena, payload) => {
    const current = await workspace(arena);
    return await must(
      step,
      api(`/api/projects/${projectId}/commands/${arena.toLowerCase()}`, {
        method: 'POST',
        body: JSON.stringify({ ...payload, expectedWorkingRevision: current.workingRevision }),
      }),
    );
  };

  const accept = async (arena) => {
    const current = await workspace(arena);
    return await must(
      `accept-${arena}`,
      api(`/api/projects/${projectId}/checkpoints`, {
        method: 'POST',
        body: JSON.stringify({
          arena,
          advance: true,
          reason: 'accept',
          expectedWorkingRevision: current.workingRevision,
        }),
      }),
    );
  };

  const start = async (arena) => {
    const current = await workspace(arena);
    return await must(
      `start-${arena}`,
      api(`/api/projects/${projectId}/commands/start`, {
        method: 'POST',
        body: JSON.stringify({ arena, expectedWorkingRevision: current.workingRevision }),
      }),
    );
  };

  // Plan: the brief, one field at a time, exactly as the editor writes it.
  for (const [field, value] of BRIEF)
    await command(`brief-${field}`, 'Brainstorm', { field, value });
  await accept('Brainstorm');

  // Structure: real parts and real connections between them.
  await start('System');
  for (const part of PARTS)
    await command(`part-${part.id}`, 'System', { action: 'create', element: part });
  for (const [sourceId, targetId, relationship, label] of CONNECTIONS)
    await command(`connect-${sourceId}-${targetId}`, 'System', {
      action: 'connect',
      sourceId,
      targetId,
      relationship,
      label,
    });
  await accept('System');

  // Design: the derived Home screen, renamed; a second screen with something on
  // it; and the primary action wired to that screen.
  await start('Design');
  const derived = (await workspace('Design')).artifact;
  const home = derived?.screens?.find((screen) => screen.route === '/');
  if (home === undefined)
    throw new SeedError('design-home', {
      status: 200,
      body: { error: { message: 'No derived "/" screen.' } },
    });
  await command('rename-home-screen', 'Design', {
    action: 'patch',
    targetId: home.id,
    changes: { name: HOME_SCREEN_NAME },
  });
  await command('rename-home-root', 'Design', {
    action: 'patch',
    targetId: home.rootNodeId,
    changes: { name: HOME_SCREEN_NAME },
  });
  await command('create-second-screen', 'Design', { action: 'create-screen', ...SECOND_SCREEN });
  const withScreens = (await workspace('Design')).artifact;
  const second = withScreens.screens.find((screen) => screen.route === SECOND_SCREEN.route);
  if (second === undefined)
    throw new SeedError('design-second-screen', {
      status: 200,
      body: { error: { message: 'Created screen is missing.' } },
    });
  for (const item of SECOND_SCREEN_ITEMS)
    await command(`create-${item.name}`, 'Design', {
      action: 'create',
      parentId: second.rootNodeId,
      ...item,
    });
  await command('wire-primary-action', 'Design', {
    action: 'patch',
    targetId: PRIMARY_ACTION.id,
    changes: {
      name: PRIMARY_ACTION.name,
      text: PRIMARY_ACTION.text,
      action: { type: 'navigate', targetScreenId: second.id },
    },
  });
  await accept('Design');

  // Preview: built from the saved design and accepted so Export is reachable.
  await start('Product');
  await accept('Product');

  await assertJourneyFixture(workspace);
  return projectId;
};

/**
 * The fixture is only useful if it is what it claims to be. Every arena is
 * re-read from the canonical API and checked for the content the seed wrote
 * and for structural validity (no orphaned nodes, no duplicate routes).
 */
export const assertJourneyFixture = async (workspace) => {
  const problems = [];
  const expect = (condition, message) => {
    if (!condition) problems.push(message);
  };

  const plan = await workspace('Brainstorm');
  const project = plan.project;
  expect(project?.activeArena === 'Export', `active arena is ${project?.activeArena}, not Export`);
  for (const arena of ['Brainstorm', 'System', 'Design', 'Product'])
    expect(
      project?.arenas?.[arena]?.currentAcceptedSnapshotId !== undefined,
      `${arena} has no accepted snapshot`,
    );
  const decisions = JSON.stringify(plan.artifact ?? plan);
  for (const [, value] of BRIEF) expect(decisions.includes(value), `brief is missing "${value}"`);

  const system = (await workspace('System')).artifact ?? {};
  const components = system.components ?? [];
  const relationships = system.relationships ?? [];
  for (const part of PARTS)
    expect(
      components.some((component) => component.id === part.id),
      `part ${part.id} is missing`,
    );
  expect(
    relationships.length === CONNECTIONS.length,
    `expected ${CONNECTIONS.length} connections, found ${relationships.length}`,
  );

  const design = (await workspace('Design')).artifact ?? {};
  const screens = design.screens ?? [];
  const nodes = design.nodes ?? [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const routes = screens.map((screen) => screen.route);
  expect(new Set(routes).size === routes.length, `duplicate screen routes: ${routes.join(', ')}`);
  expect(
    screens.some((screen) => screen.name === HOME_SCREEN_NAME && screen.route === '/'),
    `no "${HOME_SCREEN_NAME}" screen at /`,
  );
  const second = screens.find((screen) => screen.route === SECOND_SCREEN.route);
  expect(
    second?.name === SECOND_SCREEN.name,
    `no "${SECOND_SCREEN.name}" screen at ${SECOND_SCREEN.route}`,
  );
  for (const screen of screens)
    expect(
      byId.get(screen.rootNodeId)?.kind === 'Screen',
      `screen ${screen.name} has no root node`,
    );
  for (const node of nodes) {
    if (node.parentId === null) continue;
    const parent = byId.get(node.parentId);
    expect(parent !== undefined, `node ${node.id} has a missing parent ${node.parentId}`);
    expect(
      parent === undefined || parent.screenId === node.screenId,
      `node ${node.id} is on a different screen from its parent`,
    );
  }
  for (const item of SECOND_SCREEN_ITEMS)
    expect(
      nodes.some((node) => node.label === item.name && node.screenId === second?.id),
      `"${item.name}" is not on the ${SECOND_SCREEN.name} screen`,
    );
  const primary = byId.get(PRIMARY_ACTION.id);
  expect(primary?.label === PRIMARY_ACTION.name, `primary action is labelled "${primary?.label}"`);
  expect(
    primary?.action?.type === 'navigate' && primary.action.targetScreenId === second?.id,
    'primary action does not navigate to the second screen',
  );

  const product = (await workspace('Product')).artifact ?? {};
  const files = product.source?.files ?? [];
  expect(
    files.some((file) => file.path === 'src/App.tsx'),
    'prototype has no src/App.tsx',
  );
  expect(
    files.some(
      (file) => file.path === 'src/product.ts' && file.content.includes(PRIMARY_ACTION.text),
    ),
    'prototype source does not carry the saved design',
  );

  if (problems.length > 0)
    throw new SeedError('fixture-validation', {
      status: 200,
      body: { error: { message: problems.join('; ') } },
    });
};
