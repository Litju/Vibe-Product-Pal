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

const SCREENS = [
  { name: 'Session log', route: '/' },
  { name: 'Last week', route: '/last-week' },
];

export const seedJourneyProject = async (origin, headers) => {
  const api = async (path, init = {}) => {
    const response = await fetch(`${origin}${path}`, { ...init, headers });
    const body = await response.json().catch(() => ({}));
    return { status: response.status, body };
  };

  const created = await api('/api/projects', { method: 'POST', body: JSON.stringify({}) });
  const projectId = created.body?.project?.projectId;
  if (typeof projectId !== 'string') throw new Error(`PROJECT_CREATE_FAILED:${created.status}`);

  const command = async (arena, payload) => {
    const workspace = await api(`/api/projects/${projectId}/workspace/${arena}`);
    return await api(`/api/projects/${projectId}/commands/${arena.toLowerCase()}`, {
      method: 'POST',
      body: JSON.stringify({ ...payload, expectedWorkingRevision: workspace.body.workingRevision }),
    });
  };

  const accept = async (arena) => {
    const workspace = await api(`/api/projects/${projectId}/workspace/${arena}`);
    return await api(`/api/projects/${projectId}/checkpoints`, {
      method: 'POST',
      body: JSON.stringify({
        arena,
        advance: true,
        reason: 'accept',
        expectedWorkingRevision: workspace.body.workingRevision,
      }),
    });
  };

  const start = async (arena) => {
    const workspace = await api(`/api/projects/${projectId}/workspace/${arena}`);
    return await api(`/api/projects/${projectId}/commands/start`, {
      method: 'POST',
      body: JSON.stringify({ arena, expectedWorkingRevision: workspace.body.workingRevision }),
    });
  };

  // Plan: the brief, one field at a time, exactly as the editor writes it.
  let revision = 1;
  for (const [field, value] of BRIEF) {
    const written = await api(`/api/projects/${projectId}/commands/brainstorm`, {
      method: 'POST',
      body: JSON.stringify({ field, value, expectedWorkingRevision: revision }),
    });
    if (written.status !== 200) throw new Error(`BRIEF_FAILED:${field}:${written.status}`);
    revision = written.body.workingRevision ?? revision + 1;
  }
  const acceptedPlan = await accept('Brainstorm');
  if (acceptedPlan.status !== 200) throw new Error(`ACCEPT_PLAN_FAILED:${acceptedPlan.status}`);

  // Structure: real parts and real connections between them.
  await start('System');
  for (const part of PARTS) await command('System', { action: 'create', element: part });
  for (const [sourceId, targetId, relationship, label] of CONNECTIONS)
    await command('System', { action: 'connect', sourceId, targetId, relationship, label });
  await accept('System');

  // Design: screens with something on them.
  await start('Design');
  for (const screen of SCREENS) await command('Design', { action: 'create-screen', ...screen });
  await command('Design', {
    action: 'create',
    kind: 'Text',
    name: 'Session heading',
    text: 'This week',
  });
  await command('Design', {
    action: 'create',
    kind: 'Card',
    name: 'Route entry',
  });
  await command('Design', {
    action: 'create',
    kind: 'Button',
    name: 'Log a route',
    text: 'Log a route',
  });
  await accept('Design');

  // Preview: started and accepted so Export is reachable.
  await start('Product');
  await accept('Product');

  return projectId;
};
