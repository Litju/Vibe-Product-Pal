/**
 * Seeded project states, written through the canonical API exactly as a
 * person (or the repository's journey seed) would write them.
 *
 * Every write is checked: a rejected command throws with the step that failed,
 * so a scenario can never run against a quieter project than it claims. The
 * "story" seeds reproduce the worked example the boards draw (the climbing
 * route log) at the step each board shows, so a comparison measures the UI
 * rather than the difference in content.
 */
import { api, createProject, seedRouteLog, workspace, writeBrief } from './lib.mjs';

const must = async (step, pending) => {
  const result = await pending;
  if (result.status < 200 || result.status >= 300 || result.body?.success === false)
    throw new Error(`SEED_FAILED:${step}:${result.status}:${JSON.stringify(result.body?.error ?? result.body).slice(0, 200)}`);
  return result;
};

export const resetProjects = async () => {
  const listed = await api('/api/projects');
  for (const entry of listed.body.entries ?? [])
    await must(`delete-${entry.projectId}`, api(`/api/projects/${entry.projectId}`, { method: 'DELETE' }));
};

export const accept = async (id, arena, { advance = true } = {}) => {
  const current = await workspace(id, arena);
  return must(
    `accept-${arena}`,
    api(`/api/projects/${id}/checkpoints`, {
      method: 'POST',
      body: JSON.stringify({ arena, advance, reason: 'accept', expectedWorkingRevision: current.workingRevision }),
    }),
  );
};

export const command = async (id, arena, payload, step = `${arena}-${payload.action ?? 'command'}`, route = arena.toLowerCase()) => {
  const current = await workspace(id, arena);
  return must(
    step,
    api(`/api/projects/${id}/commands/${route}`, {
      method: 'POST',
      body: JSON.stringify({ ...payload, expectedWorkingRevision: current.workingRevision }),
    }),
  );
};

export const start = async (id, arena) => {
  const current = await workspace(id, arena);
  return must(
    `start-${arena}`,
    api(`/api/projects/${id}/commands/start`, {
      method: 'POST',
      body: JSON.stringify({ arena, expectedWorkingRevision: current.workingRevision }),
    }),
  );
};

/** Conversation turns, recorded the way the product records finished turns. */
export const seedTurns = async (id, arena, turns) => {
  let previous;
  for (const [index, [actor, content]] of turns.entries()) {
    const turnId = `seed-${arena}-${index}-${Date.now().toString(36)}`;
    await must(
      `turn-${index}`,
      api(`/api/projects/${id}/product-pal/turns`, {
        method: 'POST',
        body: JSON.stringify({
          turnId,
          arena,
          actor,
          content,
          status: 'completed',
          ...(actor === 'product-pal' && previous !== undefined ? { replyToTurnId: previous } : {}),
        }),
      }),
    );
    previous = turnId;
  }
};

export const seedGarden = async () => {
  const id = await createProject();
  await writeBrief(id, 'product-direction', 'A calm journal for home gardeners.');
  await writeBrief(id, 'primary-user', 'People who grow vegetables at home, on a balcony or a small plot.');
  await writeBrief(id, 'problem', 'What was planted, where and when lives in memory and old photos.');
  await writeBrief(id, 'constraints-and-boundaries', 'Must sync with a smart irrigation system.', 'Rejected');
  await writeBrief(id, 'open-decisions', 'Whether one garden can be shared by two gardeners.', 'Unresolved');
  return id;
};

export const ROUTE_BRIEF = [
  ['product-direction', 'A shared route log for climbing partners.'],
  ['primary-user', 'Climbers who train together every week.'],
  ['problem', 'Route notes live in scattered chats and get lost before the next session.'],
  ['value-proposition', 'One place both partners trust between sessions.'],
  ['core-use-cases', 'Log a route, review last week, plan the next session.'],
  ['constraints-and-boundaries', 'Two people, one shared log, no accounts to manage.'],
  ['success-signals', 'Both partners open it before every session.'],
  ['open-decisions', 'Whether a session can be shared beyond the pair.'],
];

export const seedFullBrief = async ({ save = false } = {}) => {
  const id = await createProject();
  for (const [field, value] of ROUTE_BRIEF) await writeBrief(id, field, value);
  if (save) await accept(id, 'Brainstorm');
  return id;
};

/** A project whose plan is saved and whose structure is not started. */
export const seedPlanSaved = async () => seedFullBrief({ save: true });

export const seedProjectsHome = async () => {
  await resetProjects();
  const untitled = await createProject();
  void untitled;
  const garden = await createProject();
  await writeBrief(garden, 'product-direction', 'A calm journal for home gardeners.');
  await writeBrief(garden, 'problem', 'What was planted, where, and what to do this week — without a spreadsheet.');
  const bakery = await createProject();
  await writeBrief(bakery, 'product-direction', 'Shift swaps for a small bakery team.');
  await writeBrief(bakery, 'problem', 'Six bakers trade early shifts over text messages and nobody knows who is on.');
  for (const [field] of ROUTE_BRIEF.slice(1).filter(([f]) => f !== 'problem')) await writeBrief(bakery, field, 'Written.');
  await accept(bakery, 'Brainstorm');
  await seedRouteLog();
};

/** The archived project board 34 shows: a reading list, put away at Design. */
export const seedReadingList = async () => {
  const id = await createProject();
  await writeBrief(id, 'product-direction', 'A reading list for a two-person book club.');
  await writeBrief(id, 'problem', 'Two friends, one list, and a reminder before each meeting.');
  for (const [field] of ROUTE_BRIEF.filter(([f]) => f !== 'product-direction' && f !== 'problem')) await writeBrief(id, field, 'Written.');
  await accept(id, 'Brainstorm');
  await start(id, 'System');
  await command(id, 'System', { action: 'create', element: { id: 'list-app', name: 'List app', kind: 'Client', boundary: 'The shared list.', technology: 'React', x: 48, y: 120 } });
  await accept(id, 'System');
  return id;
};

/* ------------------------------------------------ the route log, by step */
/** Parts where board 52 draws them: two columns, two rows. */
export const PARTS = [
  { id: 'route-log-app', name: 'Route log app', kind: 'Client', boundary: 'What a climber opens on the wall.', technology: 'React', x: 48, y: 120 },
  { id: 'route-log-api', name: 'Route log API', kind: 'API', boundary: 'Reads and writes one shared log.', technology: 'HTTP', x: 392, y: 120 },
  { id: 'session-service', name: 'Session service', kind: 'Service', boundary: 'Turns logged routes into a session.', technology: 'TypeScript', x: 392, y: 340 },
  { id: 'route-store', name: 'Route store', kind: 'Database', boundary: 'Holds every logged route.', technology: 'SQLite', x: 48, y: 340 },
];
export const CONNECTIONS = [
  ['route-log-app', 'route-log-api', 'request', 'logs a route'],
  ['route-log-api', 'session-service', 'request', 'builds the session'],
  ['session-service', 'route-store', 'request', 'reads and writes'],
];

/** Structure in progress: parts and connections written, not yet saved. */
export const seedStructureStory = async () => {
  const id = await seedFullBrief({ save: true });
  await start(id, 'System');
  for (const part of PARTS) await command(id, 'System', { action: 'create', element: part }, `part-${part.id}`);
  for (const [sourceId, targetId, relationship, label] of CONNECTIONS)
    await command(id, 'System', { action: 'connect', sourceId, targetId, relationship, label }, `connect-${sourceId}`);
  return id;
};

/**
 * Design in progress, named as the boards name it: the derived Home screen is
 * the session log, its navigation lists routes, the primary action logs a
 * route and opens Last week, and the status card is the last session.
 */
export const seedDesignStory = async () => {
  const id = await seedStructureStory();
  await accept(id, 'System');
  await start(id, 'Design');
  const patch = (targetId, changes) => command(id, 'Design', { action: 'patch', targetId, changes }, `patch-${targetId}`);
  await patch('screen-home', { name: 'Session log' });
  await patch('node-home-root', { name: 'Session log' });
  await command(id, 'Design', { action: 'create-screen', name: 'Last week', route: '/last-week' }, 'screen-last-week');
  const lastWeek = (await workspace(id, 'Design')).artifact.screens.find((screen) => screen.route === '/last-week');
  await patch('node-navigation', { name: 'Navigation' });
  await patch('node-nav-label', { name: 'Routes', text: 'Routes' });
  await patch('node-summary', { text: 'Log a route, review last week, plan the next session.' });
  await patch('node-primary-action', {
    name: 'Log a route',
    text: 'Log a route',
    width: 180,
    backgroundColor: '#e7e9ea',
    action: { type: 'navigate', targetScreenId: lastWeek.id },
  });
  await patch('node-status-card', { name: 'Last session' });
  await patch('node-status-copy', { name: 'Route entry', locked: true });
  return id;
};

/** Design saved, Preview not started. */
export const seedPreviewReady = async () => {
  const id = await seedDesignStory();
  await accept(id, 'Design');
  return id;
};

/** Preview built and in progress. */
export const seedPreviewStory = async () => {
  const id = await seedPreviewReady();
  await start(id, 'Product');
  return id;
};

/** Older helper, kept for the interaction checks: stop at Design or Product, not started. */
export const seedUntil = async (until) => {
  const id = await seedStructureStory();
  await accept(id, 'System');
  if (until === 'Design') return id;
  await start(id, 'Design');
  await command(id, 'Design', { action: 'create-screen', name: 'Last week', route: '/last-week' }, 'screen-last-week');
  await accept(id, 'Design');
  return id;
};

/** A prospective structure, as Product Pal's compose tool would hold it. */
export const PROSPECTIVE = {
  components: PARTS,
  actors: [{ id: 'climber', name: 'Climber' }, { id: 'partner', name: 'Climbing partner' }],
  relationships: CONNECTIONS.map(([from, to, type, name]) => ({ id: `${from}-${to}`, name, relationshipType: type, from: { id: from }, to: { id: to } })),
  rules: [{ id: 'one-pair', name: 'A session belongs to exactly one pair' }],
  failureModes: [{ id: 'concurrent', name: 'Two partners edit the same route at once' }],
};
