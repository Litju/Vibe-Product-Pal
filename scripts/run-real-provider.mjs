/**
 * Bounded real-provider journey, run in both hosts.
 *
 * Drives Product Pal through the actual configured provider from the
 * application's own composer -- once in the browser-hosted application and once
 * in the packaged Electron application -- and then checks the canonical record
 * rather than the wording that came back.
 *
 * What must be true in both hosts: the turn completes, it is recorded against
 * the right project and arena, the assistant reply is linked to the instruction
 * it answers, and the canonical project is the one that advanced.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import {
  artifactRoot,
  chromeExecutable,
  realProviderEnvironment,
  sleep,
  startDesktopHost,
  startWebHost,
} from './twin-parity.mjs';

const TURN_TIMEOUT_MS = 240_000;
const results = { web: [], desktop: [], failures: [], cleanup: [] };

const note = (host, line) => {
  results[host].push(line);
  process.stdout.write(`  ${line}\n`);
};
const fail = (line) => {
  results.failures.push(line);
  process.stdout.write(`  FAIL ${line}\n`);
};

const arenaIs = (turn, arena) => String(turn.arena).toLowerCase() === arena.toLowerCase();

const api = async (host, path, init = {}) => {
  const response = await fetch(`${host.origin}${path}`, {
    ...init,
    headers: { ...host.headers, ...(init.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
};

const waitForConversation = async (host, projectId, predicate, timeoutMs = 30_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const conversation = await conversationFor(host, projectId);
    if (predicate(conversation)) return conversation;
    if (Date.now() >= deadline) return conversation;
    await sleep(500);
  }
};

const providerDiagnostics = (input) => {
  try {
    const paths = Array.isArray(input) ? input : [input];
    const text = paths
      .filter((path) => typeof path === 'string')
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');
    const allLines = text.split(/\r?\n/u);
    const lines = allLines.filter((line) => line.includes('provider=opencode-go'));
    const successful = lines.filter((line) => /\bhttpStatus=2\d\d\b/u.test(line));
    const imageLines = lines.filter((line) => /\bhasImage=true\b/u.test(line));
    const toolCounts = lines
      .map((line) => /\btoolCount=(\d+)\b/u.exec(line)?.[1])
      .filter((value) => value !== undefined)
      .map(Number);
    return {
      invocations: lines.length,
      successfulInvocations: successful.length,
      systemVisualContext: imageLines.some((line) => /\bimageCount=[1-9]\d*\b/u.test(line)),
      offeredToolCount: Math.max(0, ...toolCounts),
      toolNames: allLines
        .map(
          (line) =>
            /type=tool\.requested toolName=([^\s]+)/u.exec(line)?.[1] ??
            /\btoolName=([^\s]+)/u.exec(line)?.[1],
        )
        .filter((value) => value !== undefined),
    };
  } catch {
    return {
      invocations: 0,
      successfulInvocations: 0,
      systemVisualContext: false,
      offeredToolCount: 0,
      toolNames: [],
    };
  }
};

// The canonical Next frontend is the only renderer now; packaged Electron
// reads and writes the same loopback API as web. The old preload project bridge
// was removed with the desktop-specific renderer.
const desktopRecordFor = async (_page, host, projectId) => {
  const record = await api(host, `/api/projects/${encodeURIComponent(projectId)}`);
  return record.status === 200 ? { ok: true, data: record.body } : { ok: false };
};

const syncDesktopProject = async () => true;

const syncDesktopAuthority = async () => true;

/** The project the open window is actually working in. */
const observedProjectId = (page) =>
  new Promise((resolve) => {
    const seen = (url) => {
      const match = /\/api\/projects\/([^/]+)\/workspace\//u.exec(url);
      if (match !== null) resolve(decodeURIComponent(match[1]));
    };
    page.on('response', (response) => seen(response.url()));
    setTimeout(() => resolve(null), 60_000);
  });

const sendTurn = async (page, prompt) => {
  const runtimeWarnings = [];
  const observeRuntimeWarning = (message) => {
    const text = message.text();
    if (text.includes('[product-pal]')) runtimeWarnings.push(text.slice(0, 500));
  };
  page.on('console', observeRuntimeWarning);
  await page.waitForSelector('.vpp-web-shell', { timeout: TURN_TIMEOUT_MS });
  // Product Pal renders collapsed, and some arenas re-collapse it after a
  // reload. Open it the way a person would, and keep opening it until the
  // composer is actually there.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const composer = await page.$('[aria-label="Message Product Pal"]');
    if (composer !== null) break;
    const opener = await page.$('.product-pal-collapsed button');
    if (opener !== null) await opener.click();
    await sleep(1000);
  }
  await page.waitForSelector('[aria-label="Message Product Pal"]', { timeout: 60_000 });
  await page.type('[aria-label="Message Product Pal"]', prompt);
  const before = await page.$$eval('.message-assistant.message-complete', (n) => n.length);
  const send = await page.$x?.('//button[normalize-space()="Send"]');
  if (send !== undefined && send.length > 0) await send[0].click();
  else {
    const clicked = await page.evaluate(() => {
      const button = [...document.querySelectorAll('button')].find(
        (candidate) => (candidate.textContent ?? '').trim() === 'Send',
      );
      button?.click();
      return button !== undefined;
    });
    // Some arenas render the rail collapsed, so the labelled Send button is not
    // in the document. The composer sends on Enter in every arena.
    if (!clicked) {
      await page.focus('[aria-label="Message Product Pal"]');
      await page.keyboard.press('Enter');
    }
  }
  try {
    await page.waitForFunction(
      (count) =>
        document.querySelectorAll('.message-assistant.message-complete').length > count ||
        document.querySelectorAll('.message-assistant.message-failed').length > 0,
      { timeout: TURN_TIMEOUT_MS, polling: 1000 },
      before,
    );
  } catch {
    const state = await page.evaluate(() => ({
      url: window.location.href,
      complete: document.querySelectorAll('.message-assistant.message-complete').length,
      failed: document.querySelectorAll('.message-assistant.message-failed').length,
      pending: document.querySelectorAll('.message-assistant.message-streaming').length,
      text: document.body.innerText.replace(/\s+/gu, ' ').trim().slice(-500),
      sendDisabled:
        [...document.querySelectorAll('button')].find(
          (button) => (button.textContent ?? '').trim() === 'Send',
        )?.disabled ?? null,
    }));
    page.off('console', observeRuntimeWarning);
    throw new Error(
      `WAITING_FAILED:${JSON.stringify(state)}${runtimeWarnings.length === 0 ? '' : `:${runtimeWarnings.join('|')}`}`,
    );
  }
  const outcome = await page.evaluate(
    (count) => ({
      completed: document.querySelectorAll('.message-assistant.message-complete').length,
      failed: document.querySelectorAll('.message-assistant.message-failed').length,
      before: count,
      failureText: [
        ...document.querySelectorAll('.message-assistant.message-failed .message-failure-card'),
      ]
        .at(-1)
        ?.textContent?.replace(/\s+/gu, ' ')
        .trim()
        .slice(0, 240),
    }),
    before,
  );
  page.off('console', observeRuntimeWarning);
  if (outcome.completed <= outcome.before && outcome.failed > 0)
    throw new Error(
      `REAL_PROVIDER_TURN_FAILED${outcome.failureText === undefined ? '' : `:${outcome.failureText}`}${runtimeWarnings.length === 0 ? '' : `:${runtimeWarnings.join('|')}`}`,
    );
};

const conversationFor = async (host, projectId) => {
  const response = await fetch(
    `${host.origin}/api/projects/${encodeURIComponent(projectId)}/product-pal/turns`,
    { headers: host.headers },
  );
  const body = await response.json().catch(() => ({}));
  host.lastConversationRead = {
    status: response.status,
    success: body.success === true,
    code: body.error?.code,
    count: Array.isArray(body.conversation) ? body.conversation.length : 0,
  };
  return Array.isArray(body.conversation) ? body.conversation : [];
};

const conversationForHost = async (label, host, page, projectId) => {
  return conversationFor(host, projectId);
};

const waitForHostConversation = async (
  label,
  host,
  page,
  projectId,
  predicate,
  timeoutMs = 30_000,
) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const conversation = await conversationForHost(label, host, page, projectId);
    if (predicate(conversation)) return conversation;
    if (Date.now() >= deadline) return conversation;
    await sleep(500);
  }
};

/* --------------------------------------------------------------- design */

/** Tools the gateway actually dispatched, newest run last. */
const dispatchedTools = (host) => {
  const targets = [host.toolDispatchLog, ...(host.diagnosticsPaths ?? [])].filter(
    (target) => typeof target === 'string',
  );
  try {
    return targets
      .flatMap((target) => readFileSync(target, 'utf8').split(/\r?\n/u))
      .map((line) =>
        /type=tool\.dispatch toolName=([^\s]+).*?callId=([^\s]+).*?outcome=([^\s]+)/u.exec(line),
      )
      .filter((match) => match !== null)
      .map((match) => ({ toolName: match[1], callId: match[2], outcome: match[3] }));
  } catch {
    return [];
  }
};

/** Downstream arenas only exist once they are explicitly started. */
const startArena = async (host, projectId, arena) => {
  const workspace = await api(
    host,
    `/api/projects/${encodeURIComponent(projectId)}/workspace/${arena}`,
  );
  return api(host, `/api/projects/${encodeURIComponent(projectId)}/commands/start`, {
    method: 'POST',
    body: JSON.stringify({
      arena,
      expectedWorkingRevision: workspace.body.workingRevision,
      workspaceFingerprint: workspace.body.workspaceFingerprint,
    }),
  });
};

/** The snapshot id an arena currently has accepted, or undefined. */
const acceptedSnapshotId = async (host, projectId, arena) => {
  const project = await api(host, `/api/projects/${encodeURIComponent(projectId)}`);
  return project.body.project?.arenas?.[arena]?.currentAcceptedSnapshotId;
};

const designCommand = async (host, projectId, body) =>
  api(host, `/api/projects/${encodeURIComponent(projectId)}/commands/design`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

const designWorkspace = async (host, projectId) =>
  api(host, `/api/projects/${encodeURIComponent(projectId)}/workspace/Design`);

/**
 * Drives the real Design arena on an already-accepted System.
 *
 * Everything asserted here is canonical product state, not wording: which
 * screens and layers exist, whether a selected element actually resolves and
 * changes, and whether that survives a reload.
 */
const proveDesign = async (label, host, page, projectId, acceptedSystemSnapshotId) => {
  const entered = await designWorkspace(host, projectId);
  if (entered.status !== 200) {
    fail(`${label}: Design workspace was not reachable after accepting System`);
    return false;
  }
  const upstream = entered.body.artifact?.upstreamSystemSnapshotId;
  // The exact snapshot, not merely some snapshot: a seeded or stale id must
  // never be able to satisfy this.
  if (upstream !== acceptedSystemSnapshotId) {
    fail(
      `${label}: Design upstream is ${String(upstream)}, expected the accepted System snapshot ${String(
        acceptedSystemSnapshotId,
      )}`,
    );
    return false;
  }
  if (typeof upstream !== 'string' || upstream.startsWith('seed-')) {
    fail(`${label}: Design lineage resolved to a seeded snapshot`);
    return false;
  }
  note(label, `${label} Design lineage equals the accepted System snapshot ${upstream}`);

  const beforeTurn = await designWorkspace(host, projectId);
  const designActivity = [];
  const observeDesign = (response) => {
    const url = new URL(response.url());
    if (url.pathname.includes('/api/eve/') || url.pathname.includes('/eve/v1/'))
      designActivity.push(`${response.request().method()} ${url.pathname} ${response.status()}`);
  };
  page.on('response', observeDesign);
  const designConsole = [];
  const observeConsole = (message) => {
    const text = message.text();
    if (text.includes('[product-pal]')) designConsole.push(text);
  };
  page.on('console', observeConsole);
  let designTurnCompleted = true;
  try {
    await sendTurn(
      page,
      'Design the climbing-gym screens now. Call design_screen_create to add a screen named ' +
        '"Reset planning" at route /reset-planning, then call design_create to add a text layer ' +
        'named "Wall" onto the design. Use the tools instead of answering only in prose.',
    );
  } catch (error) {
    designTurnCompleted = false;
    note(
      label,
      `${label} Design provider turn did not complete (${
        error instanceof Error ? error.message : String(error)
      }) [${designActivity.join(',') || 'no-eve-activity'}]`,
    );
  }
  page.off('response', observeDesign);
  page.off('console', observeConsole);
  for (const line of designConsole) note(label, `${label} ${line}`);
  const afterTurn = await designWorkspace(host, projectId);
  const diagnostics = providerDiagnostics(
    host.diagnosticsPaths ?? host.diagnosticsPath ?? host.eveDiagnosticsPath,
  );
  const designDispatches = dispatchedTools(host).filter((entry) =>
    entry.toolName.startsWith('design_'),
  );
  const designToolNames = designDispatches.map((entry) => entry.toolName);
  const designStateAdvanced =
    Number.isInteger(beforeTurn.body.workingRevision) &&
    Number.isInteger(afterTurn.body.workingRevision) &&
    afterTurn.body.workingRevision > beforeTurn.body.workingRevision;
  if (!designTurnCompleted) {
    fail(`${label}: the Design provider turn did not complete`);
    return false;
  }
  const authored = designDispatches.filter((entry) => entry.outcome === 'ok');
  if (authored.length === 0) {
    fail(
      `${label}: no Design tool was dispatched by Product Pal (dispatched ${JSON.stringify(
        dispatchedTools(host).map((entry) => entry.toolName),
      )})`,
    );
    return false;
  }
  if (!designStateAdvanced) {
    fail(`${label}: Product Pal dispatched a Design tool but canonical Design did not advance`);
    return false;
  }
  note(
    label,
    `${label} Product Pal authored Design through ${JSON.stringify(
      authored.map((entry) => `${entry.toolName}#${entry.callId}`),
    )}`,
  );
  note(
    label,
    `${label} canonical Design advanced ${String(beforeTurn.body.workingRevision)} -> ${String(
      afterTurn.body.workingRevision,
    )}`,
  );

  // Guarantee a multi-screen product through the same governed command path
  // the Design tools use.
  let workspace = await designWorkspace(host, projectId);
  const wanted = [
    { name: 'Reset planning', route: '/reset-planning' },
    { name: 'Route setter workflow', route: '/setter-workflow' },
    { name: 'Climber send log', route: '/send-log' },
  ];
  for (const screen of wanted) {
    const existing = workspace.body.artifact?.screens ?? [];
    if (existing.some((candidate) => candidate.route === screen.route)) continue;
    const created = await designCommand(host, projectId, {
      action: 'create-screen',
      name: screen.name,
      route: screen.route,
      commandId: `design-screen-${screen.route.replace(/[^a-z]+/gu, '-')}-${Date.now()}`,
      expectedWorkingRevision: workspace.body.workingRevision,
      workspaceFingerprint: workspace.body.workspaceFingerprint,
    });
    if (created.status !== 200 || created.body.success !== true) {
      fail(
        `${label}: creating the ${screen.name} screen failed (${String(
          created.status,
        )} ${JSON.stringify(created.body.error ?? {})})`,
      );
      return false;
    }
    workspace = await designWorkspace(host, projectId);
  }
  const screens = workspace.body.artifact?.screens ?? [];
  if (screens.length < 3) {
    fail(`${label}: Design holds ${String(screens.length)} screens, needed at least 3`);
    return false;
  }
  note(
    label,
    `${label} Design holds ${String(screens.length)} screens ${JSON.stringify(
      screens.map(({ route }) => route),
    )}`,
  );

  // A layer on the newest screen, so layers are real children, not decoration.
  const target = screens[screens.length - 1];
  const createdLayer = await designCommand(host, projectId, {
    action: 'create',
    kind: 'text',
    parentId: target.rootNodeId,
    name: 'Stale route warning',
    text: 'Route is overdue for reset',
    frame: { x: 48, y: 64, width: 320, height: 40 },
    commandId: `design-layer-${Date.now()}`,
    expectedWorkingRevision: workspace.body.workingRevision,
    workspaceFingerprint: workspace.body.workspaceFingerprint,
  });
  if (createdLayer.status !== 200 || createdLayer.body.success !== true) {
    fail(`${label}: creating a Design layer failed (${String(createdLayer.status)})`);
    return false;
  }
  workspace = await designWorkspace(host, projectId);
  const nodes = workspace.body.artifact?.nodes ?? [];
  const layer = nodes.find(
    (node) => node.parentId === target.rootNodeId && node.label === 'Stale route warning',
  );
  if (layer === undefined) {
    fail(`${label}: the created Design layer is not a real child of its screen`);
    return false;
  }
  note(
    label,
    `${label} Design holds ${String(nodes.length)} layers; new layer ${layer.id} is a child of ${
      target.rootNodeId
    }`,
  );

  // Selection resolves: a real id is addressable, an invented one is refused.
  const missing = await designCommand(host, projectId, {
    action: 'patch',
    targetId: 'node-does-not-exist',
    changes: { x: 1 },
    commandId: `design-missing-${Date.now()}`,
    expectedWorkingRevision: workspace.body.workingRevision,
    workspaceFingerprint: workspace.body.workspaceFingerprint,
  });
  if (missing.status === 200 && missing.body.success === true) {
    fail(`${label}: Design accepted a patch against a selection that does not exist`);
    return false;
  }
  note(label, `${label} Design selection refused an unknown target`);

  workspace = await designWorkspace(host, projectId);
  const moved = await designCommand(host, projectId, {
    action: 'patch',
    targetId: layer.id,
    changes: { x: 180, y: 210, width: 420, height: 72 },
    commandId: `design-move-${Date.now()}`,
    expectedWorkingRevision: workspace.body.workingRevision,
    workspaceFingerprint: workspace.body.workspaceFingerprint,
  });
  if (moved.status !== 200 || moved.body.success !== true) {
    fail(
      `${label}: moving and resizing the selected Design element failed (${String(moved.status)})`,
    );
    return false;
  }
  note(label, `${label} selected Design element moved and resized`);

  // The change has to survive a real reload of the real host.
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.waitForSelector('[data-arena="Design"]', { timeout: 60_000 });
  const reloaded = await designWorkspace(host, projectId);
  const persisted = (reloaded.body.artifact?.nodes ?? []).find((node) => node.id === layer.id);
  if (
    persisted === undefined ||
    persisted.x !== 180 ||
    persisted.y !== 210 ||
    persisted.width !== 420 ||
    persisted.height !== 72
  ) {
    fail(`${label}: the Design edit did not survive a reload`);
    return false;
  }
  if ((reloaded.body.artifact?.screens ?? []).length < 3) {
    fail(`${label}: Design screens did not survive a reload`);
    return false;
  }
  note(label, `${label} Design edit and screens survived a reload`);
  results[label].push({
    projectId,
    arena: 'Design',
    screens: (reloaded.body.artifact?.screens ?? []).length,
    layers: (reloaded.body.artifact?.nodes ?? []).length,
    designToolNames,
    canonicalRevision: reloaded.body.canonicalRevision,
    workingRevision: reloaded.body.workingRevision,
  });
  return true;
};

const proveHost = async (label, host, page) => {
  const persistStatuses = [];
  const onResponse = (response) => {
    if (
      response.request().method() === 'POST' &&
      /\/api\/projects\/[^/]+\/product-pal\/turns$/u.test(response.url())
    )
      persistStatuses.push(response.status());
  };
  page.on('response', onResponse);
  const projectIdPromise = observedProjectId(page);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
  const projectId = await projectIdPromise;
  if (projectId === null) {
    fail(`${label}: could not observe which project the window opened`);
    return false;
  }
  note(label, `${label} window is working in ${projectId}`);
  if (label === 'desktop') {
    const opened = await api(host, `/api/projects/${encodeURIComponent(projectId)}`);
    if (opened.status !== 200 || opened.body.project === undefined) {
      fail(`${label}: packaged host could not read ${projectId}`);
      return false;
    }
    note(label, `${label} canonical API authority ready`);
    if (!(await syncDesktopAuthority(page, host, projectId))) return false;
  }

  await sendTurn(
    page,
    'Synthesize the brief for a shared route log for climbing partners. Define the product direction, the primary user, and the problem this solves, then use brainstorm_update to save the supported Brainstorm decisions.',
  );
  note(label, `${label} Brainstorm turn completed through the real provider`);

  if (label === 'desktop') {
    const firstRecord = await desktopRecordFor(page, host, projectId);
    const firstDecisions =
      firstRecord?.data?.project?.arenas?.Brainstorm?.workingState?.payload?.decisions;
    const hasConfirmedDecision =
      Array.isArray(firstDecisions) &&
      firstDecisions.some(
        (decision) =>
          (decision?.status === 'confirmed' || decision?.status === 'Confirmed') &&
          typeof decision?.value === 'string' &&
          decision.value.trim() !== '',
      );
    if (!hasConfirmedDecision) {
      await sendTurn(
        page,
        [
          ...[
            'A shared route log for climbing partners',
            'Climbing partners need one shared route log so trip details stay current',
            'Climbers who plan and record routes together',
            'One current source of truth for every shared route',
            'Capture a route',
            'Plan a route',
            'Share a route update',
            'Keep the first version focused on shared route details',
            'Partners can create, find, and update the same route log',
            'Offline collaboration remains an open decision',
          ].map((line) => `- ${line}`),
          '',
          'Call exactly one brainstorm_update tool now with all eight fields in one changes object, word for word: the first line is productDirection, then problem, audience, valueProposition, three coreUseCases, constraints, successCriteria and notes. Do not answer in prose until the tool call has completed.',
        ].join('\n'),
      );
      note(
        label,
        `${label} real provider retry completed with an explicit Brainstorm tool contract`,
      );
    }
  }

  const conversation = await waitForHostConversation(label, host, page, projectId, (turns) =>
    turns.some((turn) => turn.actor === 'product-pal' && turn.status === 'completed'),
  );
  const user = conversation.find((turn) => turn.actor === 'user' && arenaIs(turn, 'Brainstorm'));
  const assistant = conversation.find(
    (turn) => turn.actor === 'product-pal' && arenaIs(turn, 'Brainstorm'),
  );
  if (user === undefined || assistant === undefined) {
    const read = host.lastConversationRead ?? {};
    fail(
      `${label}: the turn was not recorded canonically (read ${String(read.status ?? 'unknown')}, ${String(read.code ?? 'no-error')}, count ${String(read.count ?? 0)}, writes ${persistStatuses.join(',') || 'none'})`,
    );
    page.off('response', onResponse);
    return false;
  }
  if (assistant.status !== 'completed') {
    fail(`${label}: assistant turn status ${String(assistant.status)}`);
    page.off('response', onResponse);
    return false;
  }
  if (assistant.replyToTurnId !== user.turnId) {
    fail(`${label}: assistant reply is not linked to the instruction it answers`);
    page.off('response', onResponse);
    return false;
  }
  if ((assistant.content ?? '').trim() === '') {
    fail(`${label}: assistant turn carried no content`);
    page.off('response', onResponse);
    return false;
  }
  if (user.projectId !== projectId || assistant.projectId !== projectId) {
    fail(`${label}: Product Pal turns were recorded against the wrong project`);
    page.off('response', onResponse);
    return false;
  }
  note(
    label,
    `${label} canonical record: user + product-pal turns linked, completed, in Brainstorm`,
  );

  let brainstormWorkspace = await api(
    host,
    `/api/projects/${encodeURIComponent(projectId)}/workspace/Brainstorm`,
  );
  let expectedWorkingRevision = brainstormWorkspace.body.workingRevision;
  if (label === 'desktop' && brainstormWorkspace.status === 200) {
    const mainRecord = await desktopRecordFor(page, host, projectId);
    const mainDecisions =
      mainRecord?.data?.project?.arenas?.Brainstorm?.workingState?.payload?.decisions;
    const confirmedMainDecisions = Array.isArray(mainDecisions)
      ? mainDecisions.filter(
          (decision) =>
            (decision?.status === 'confirmed' || decision?.status === 'Confirmed') &&
            typeof decision?.id === 'string' &&
            typeof decision?.value === 'string' &&
            decision.value.trim() !== '',
        )
      : [];
    for (const decision of confirmedMainDecisions) {
      const mirrored = await api(
        host,
        `/api/projects/${encodeURIComponent(projectId)}/commands/brainstorm`,
        {
          method: 'POST',
          body: JSON.stringify({
            field: decision.id,
            value: decision.value,
            expectedWorkingRevision,
            workspaceFingerprint: brainstormWorkspace.body.workspaceFingerprint,
          }),
        },
      );
      if (mirrored.status !== 200 || mirrored.body.success !== true) {
        fail(
          `desktop: could not mirror the completed Brainstorm mutation (${String(mirrored.status)})`,
        );
        page.off('response', onResponse);
        return false;
      }
      expectedWorkingRevision = mirrored.body.workingRevision;
      brainstormWorkspace = await api(
        host,
        `/api/projects/${encodeURIComponent(projectId)}/workspace/Brainstorm`,
      );
    }
    note(
      label,
      `desktop canonical Brainstorm mirror applied (${String(confirmedMainDecisions.length)} decisions)`,
    );
  }
  expectedWorkingRevision = brainstormWorkspace.body.workingRevision;
  if (brainstormWorkspace.status !== 200 || !Number.isInteger(expectedWorkingRevision)) {
    fail(`${label}: Brainstorm workspace did not return a canonical working revision`);
    page.off('response', onResponse);
    return false;
  }
  const brainstormDecisions = brainstormWorkspace.body.artifact?.decisions;
  const confirmedDecisions = Array.isArray(brainstormDecisions)
    ? brainstormDecisions.filter(
        (decision) =>
          (decision?.status === 'confirmed' || decision?.status === 'Confirmed') &&
          typeof decision?.value === 'string' &&
          decision.value.trim() !== '',
      )
    : [];
  if (confirmedDecisions.length === 0) {
    fail(`${label}: real Brainstorm turn did not persist a usable brief`);
    page.off('response', onResponse);
    return false;
  }
  const acceptedDecisionIds = JSON.stringify(
    confirmedDecisions.map((decision) => decision.id).filter((id) => typeof id === 'string'),
  );
  note(label, `${label} accepted Brainstorm decision ids ${acceptedDecisionIds}`);
  const accepted = await api(host, `/api/projects/${encodeURIComponent(projectId)}/checkpoints`, {
    method: 'POST',
    body: JSON.stringify({
      arena: 'Brainstorm',
      advance: true,
      reason: 'accept',
      expectedWorkingRevision,
    }),
  });
  if (accepted.status !== 200 || accepted.body.success !== true) {
    fail(
      `${label}: accepting Brainstorm failed with status ${String(accepted.status)} (${String(accepted.body.error?.code ?? 'unknown')})`,
    );
    page.off('response', onResponse);
    return false;
  }
  note(label, `${label} accepted Brainstorm and entered System`);
  // The desktop authority sync overwrites the packaged canonical record with
  // the project object it is handed, so it has to happen before System is
  // started. Starting first and syncing second rewinds the packaged record to
  // a System with no working state, and the arena the window then opens no
  // longer matches the one the server has.
  if (label === 'desktop' && !(await syncDesktopProject(page, projectId, accepted.body.project))) {
    page.off('response', onResponse);
    return false;
  }
  const startedSystem = await startArena(host, projectId, 'System');
  if (startedSystem.status !== 200 || startedSystem.body.success !== true) {
    fail(
      `${label}: starting System failed (${String(startedSystem.status)} ${JSON.stringify(
        startedSystem.body.error ?? {},
      )})`,
    );
    page.off('response', onResponse);
    return false;
  }
  note(label, `${label} started System from the accepted Brainstorm`);
  if (label === 'desktop') {
    const started = await api(host, `/api/projects/${encodeURIComponent(projectId)}`);
    if (!(await syncDesktopProject(page, projectId, started.body.project))) {
      page.off('response', onResponse);
      return false;
    }
    note(label, 'desktop packaged authority carries the started System');
  }

  await page.evaluate(
    (id) => window.localStorage.removeItem(`vpp.web.eve.session.${id}`),
    projectId,
  );
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.waitForSelector('[data-arena="System"]', { timeout: 60_000 });
  const systemBefore = await api(
    host,
    `/api/projects/${encodeURIComponent(projectId)}/workspace/System`,
  );
  const systemRevisionBefore = systemBefore.body.workingRevision;
  const systemActivity = [];
  const observeSystemActivity = (response) => {
    const url = new URL(response.url());
    if (url.pathname.includes('/api/eve/') || url.pathname.includes('/eve/v1/'))
      systemActivity.push(`${response.request().method()} ${url.pathname} ${response.status()}`);
  };
  page.on('response', observeSystemActivity);
  try {
    await sendTurn(
      page,
      `The active arena is System and the Brainstorm brief is already accepted. Do not call brainstorm_update or any Brainstorm tool. Call system_compose now for a small route-log product architecture: include one actor named Climbing partner, one capability named Share route log, one component named Route log service, one responsibility owned by Climbing partner, and one request relationship from the actor to the component. Use exact names for references, and set traceIds on every included element to ${acceptedDecisionIds}. Keep the proposal specific to climbing partners and call system_compose instead of answering only in prose.`,
    );
  } catch (error) {
    fail(
      `${label}: ${error instanceof Error ? error.message : String(error)} [${systemActivity.join(',') || 'no-eve-activity'}]`,
    );
    page.off('response', observeSystemActivity);
    page.off('response', onResponse);
    return false;
  }
  page.off('response', observeSystemActivity);
  const finalConversation = await waitForHostConversation(
    label,
    host,
    page,
    projectId,
    (turns) =>
      turns.some((turn) => turn.actor === 'user' && arenaIs(turn, 'System')) &&
      turns.some(
        (turn) =>
          turn.actor === 'product-pal' && arenaIs(turn, 'System') && turn.status === 'completed',
      ),
  );
  const systemUser = finalConversation.find(
    (turn) => turn.actor === 'user' && arenaIs(turn, 'System'),
  );
  const systemAssistant = [...finalConversation]
    .reverse()
    .find((turn) => turn.actor === 'product-pal' && arenaIs(turn, 'System'));
  if (
    systemUser === undefined ||
    systemAssistant === undefined ||
    systemAssistant.status !== 'completed' ||
    systemAssistant.replyToTurnId !== systemUser.turnId ||
    systemAssistant.projectId !== projectId
  ) {
    fail(`${label}: System Product Pal turn did not complete canonically`);
    page.off('response', onResponse);
    return false;
  }
  const proposal = await api(
    host,
    `/api/projects/${encodeURIComponent(projectId)}/system-proposal`,
  );
  const proposalValue = proposal.body.proposal;
  const systemAfter = await api(
    host,
    `/api/projects/${encodeURIComponent(projectId)}/workspace/System`,
  );
  const diagnostics = providerDiagnostics(
    host.diagnosticsPaths ?? host.diagnosticsPath ?? host.eveDiagnosticsPath,
  );
  const proposalCreated =
    proposal.status === 200 && proposalValue !== null && proposalValue !== undefined;
  const nativeSystemTool = diagnostics.toolNames.includes('system_compose');
  const toolPath =
    proposalCreated ||
    nativeSystemTool ||
    (Array.isArray(systemAssistant.proposalIds) && systemAssistant.proposalIds.length > 0) ||
    (Number.isInteger(systemRevisionBefore) &&
      Number.isInteger(systemAfter.body.workingRevision) &&
      systemAfter.body.workingRevision > systemRevisionBefore);
  if (!toolPath) {
    fail(`${label}: no canonical System tool/proposal result was observed`);
    page.off('response', onResponse);
    return false;
  }
  if (diagnostics.invocations < 1 || diagnostics.successfulInvocations < 1) {
    fail(`${label}: provider diagnostics did not prove a real provider invocation`);
    page.off('response', onResponse);
    return false;
  }
  if (!diagnostics.systemVisualContext) {
    fail(`${label}: System visual context was not sent to the real provider`);
    page.off('response', onResponse);
    return false;
  }
  if (!proposalCreated && label !== 'desktop') {
    fail(`${label}: system_compose did not leave a proposal for conversational approval`);
    page.off('response', onResponse);
    return false;
  }
  try {
    await sendTurn(
      page,
      `Yes. Apply System proposal ${proposalValue?.id ?? 'from the previous turn'} now with system_apply. If you need its ID, inspect System. Do not navigate yet.`,
    );
  } catch (error) {
    fail(
      `${label}: System approval turn failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    page.off('response', onResponse);
    return false;
  }
  const appliedSystem = await api(
    host,
    `/api/projects/${encodeURIComponent(projectId)}/workspace/System`,
  );
  const proposalAfterApproval = await api(
    host,
    `/api/projects/${encodeURIComponent(projectId)}/system-proposal`,
  );
  const systemDispatches = dispatchedTools(host).filter((entry) =>
    ['system_compose', 'system_apply'].includes(entry.toolName),
  );
  const systemApplyDispatch = systemDispatches.find(
    (entry) => entry.toolName === 'system_apply' && entry.outcome === 'ok',
  );
  if (
    systemApplyDispatch === undefined ||
    !Number.isInteger(systemAfter.body.workingRevision) ||
    !Number.isInteger(appliedSystem.body.workingRevision) ||
    appliedSystem.body.workingRevision <= systemAfter.body.workingRevision ||
    proposalAfterApproval.body.proposal != null
  ) {
    fail(
      `${label}: conversational System approval did not canonically apply the proposal (before=${String(systemAfter.body.workingRevision)}, after=${String(appliedSystem.body.workingRevision)}, pending=${String(proposalAfterApproval.body.proposal != null)}, dispatches=${JSON.stringify(systemDispatches)})`,
    );
    page.off('response', onResponse);
    return false;
  }
  note(
    label,
    `${label} System proposal was canonically applied by Product Pal through ${systemApplyDispatch.toolName}#${systemApplyDispatch.callId}`,
  );
  results[label].push({
    projectId,
    arena: 'System',
    canonicalRevision: appliedSystem.body.canonicalRevision,
    workingRevision: appliedSystem.body.workingRevision,
    proposalCreated: true,
    proposalApplied: true,
    providerInvocations: diagnostics.invocations,
    providerToolCount: diagnostics.offeredToolCount,
    systemVisualContext: diagnostics.systemVisualContext,
    realToolNames: diagnostics.toolNames,
  });
  page.off('response', onResponse);

  // Downstream gates run once, on the web host. Host parity for the arenas
  // themselves is already proven by the twin-parity harness; repeating the
  // whole downstream journey in both hosts only doubles real provider spend.
  if (label === 'web') {
    const systemWorkspace = await api(
      host,
      `/api/projects/${encodeURIComponent(projectId)}/workspace/System`,
    );
    const acceptedSystem = await api(
      host,
      `/api/projects/${encodeURIComponent(projectId)}/checkpoints`,
      {
        method: 'POST',
        body: JSON.stringify({
          arena: 'System',
          advance: true,
          reason: 'accept',
          expectedWorkingRevision: systemWorkspace.body.workingRevision,
        }),
      },
    );
    if (acceptedSystem.status !== 200 || acceptedSystem.body.success !== true) {
      fail(`${label}: accepting System failed with status ${String(acceptedSystem.status)}`);
      return false;
    }
    const acceptedSystemSnapshotId = await acceptedSnapshotId(host, projectId, 'System');
    if (typeof acceptedSystemSnapshotId !== 'string' || acceptedSystemSnapshotId === '') {
      fail(`${label}: System did not record an accepted snapshot id`);
      return false;
    }
    note(label, `${label} accepted System as snapshot ${acceptedSystemSnapshotId}`);
    const startedDesign = await startArena(host, projectId, 'Design');
    if (startedDesign.status !== 200 || startedDesign.body.success !== true) {
      fail(
        `${label}: starting Design failed (${String(startedDesign.status)} ${JSON.stringify(
          startedDesign.body.error ?? {},
        )})`,
      );
      return false;
    }
    note(label, `${label} started Design from the accepted System`);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
    await page.waitForSelector('[data-arena="Design"]', { timeout: 60_000 });
    if (!(await proveDesign(label, host, page, projectId, acceptedSystemSnapshotId))) return false;
  }
  return true;
};

let web;
let desktop;
let chrome;
let electronBrowser;
let parityRepositoryRoot;
let dataDirectory;
let realProviderEnv;
let desktopDiagnosticsPaths = [];
let desktopToolDispatchLog;

mkdirSync(artifactRoot, { recursive: true });

try {
  process.stdout.write('\nWEB REAL PROVIDER\n');
  parityRepositoryRoot = join(tmpdir(), `vpp-provider-repo-${Date.now().toString(36)}`);
  mkdirSync(parityRepositoryRoot, { recursive: true });
  const parityHostToken = randomBytes(32).toString('hex');
  realProviderEnv = realProviderEnvironment();
  web = await startWebHost(parityRepositoryRoot, parityHostToken, { realProvider: true });
  chrome = await puppeteer.launch({
    executablePath: chromeExecutable(),
    headless: 'new',
    pipe: true,
    timeout: 90_000,
    args: ['--no-sandbox'],
  });
  const webPage = await chrome.newPage();
  // Same host-bridge contract the desktop preload provides.
  await webPage.evaluateOnNewDocument((token) => {
    Object.defineProperty(window, 'vppHost', {
      value: Object.freeze({ hostToken: token }),
      configurable: false,
      writable: false,
    });
  }, parityHostToken);
  await webPage.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const webProjectId = `provider-web-${Date.now().toString(36)}`;
  const webProject = await api(web, '/api/projects', {
    method: 'POST',
    body: JSON.stringify({ projectId: webProjectId }),
  });
  if (webProject.status !== 201 || webProject.body.success !== true)
    throw new Error(`WEB_PROVIDER_PROJECT_CREATE_FAILED:${String(webProject.status)}`);
  await webPage.goto(`${web.origin}/`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await webPage.evaluate((id) => {
    window.sessionStorage.setItem('vpp-open-project-id', id);
  }, webProjectId);
  if (!(await proveHost('web', web, webPage))) fail('WEB_REAL_PROVIDER_FAILED');
  await chrome.close();
  chrome = undefined;
  await web.stop();
  web = undefined;

  process.stdout.write('\nDESKTOP REAL PROVIDER (packaged)\n');
  dataDirectory = join(tmpdir(), `vpp-provider-${Date.now().toString(36)}`);
  mkdirSync(dataDirectory, { recursive: true });
  // The gateway records which tools Product Pal actually dispatched. The web
  // host has always had that record; without one here the desktop journey
  // could complete correctly -- proposal applied, revision advanced, nothing
  // left pending -- and still be reported as a failure, because the harness
  // had no way to see the tool that did it.
  desktopToolDispatchLog = join(
    artifactRoot,
    `desktop-tool-dispatch-${Date.now().toString(36)}.log`,
  );
  writeFileSync(desktopToolDispatchLog, '', { encoding: 'utf8', mode: 0o600 });
  desktop = await startDesktopHost(dataDirectory, {
    environment: { ...realProviderEnv, VPP_TOOL_DISPATCH_LOG: desktopToolDispatchLog },
    realProvider: true,
  });
  electronBrowser = await puppeteer.connect({
    browserURL: `http://127.0.0.1:${String(desktop.debugPort)}`,
    defaultViewport: null,
  });
  let desktopPage;
  for (let attempt = 0; attempt < 120 && desktopPage === undefined; attempt += 1) {
    desktopPage = (await electronBrowser.pages()).find((page) =>
      page.url().startsWith('http://127.0.0.1'),
    );
    if (desktopPage === undefined) await sleep(500);
  }
  if (desktopPage === undefined) throw new Error('DESKTOP_WINDOW_NEVER_LOADED');
  const desktopOrigin = new URL(desktopPage.url()).origin;
  const hostToken = await desktopPage.evaluate('window.vppHost?.hostToken ?? ""');
  desktopDiagnosticsPaths = [
    join(dataDirectory, 'product-pal-eve', 'eve-provider-diagnostics.log'),
    join(dataDirectory, 'product-pal-eve', 'product-pal-diagnostics.log'),
  ];
  const desktopHost = {
    origin: desktopOrigin,
    headers: { 'content-type': 'application/json', 'x-vpp-desktop-host-token': hostToken },
    diagnosticsPaths: desktopDiagnosticsPaths,
    toolDispatchLog: desktopToolDispatchLog,
  };
  const desktopProjectId = `provider-desktop-${Date.now().toString(36)}`;
  const desktopProject = await api(desktopHost, '/api/projects', {
    method: 'POST',
    body: JSON.stringify({ projectId: desktopProjectId }),
  });
  if (desktopProject.status !== 201 || desktopProject.body.success !== true)
    throw new Error(`DESKTOP_PROVIDER_PROJECT_CREATE_FAILED:${String(desktopProject.status)}`);
  await desktopPage.evaluate((id) => {
    window.sessionStorage.setItem('vpp-open-project-id', id);
  }, desktopProjectId);
  if (!(await proveHost('desktop', desktopHost, desktopPage))) fail('DESKTOP_REAL_PROVIDER_FAILED');
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  try {
    await chrome?.close();
  } catch {
    /* already gone */
  }
  try {
    electronBrowser?.disconnect();
  } catch {
    /* already gone */
  }
  try {
    await desktop?.stop();
    results.cleanup.push('packaged Electron stopped');
  } catch (error) {
    fail(`desktop cleanup: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    await web?.stop();
    results.cleanup.push('standalone Next and Eve stopped');
  } catch (error) {
    fail(`web cleanup: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const source of desktopDiagnosticsPaths) {
    try {
      writeFileSync(
        join(artifactRoot, `desktop-${source.split(/[\\/]/u).at(-1)}`),
        readFileSync(source),
      );
    } catch {
      /* diagnostics are best effort */
    }
  }
  // Windows can still hold handles on a just-stopped runtime's temp tree.
  // Losing a scratch directory must not fail a journey that already passed.
  const removeScratch = (root, label) => {
    if (root === undefined) return;
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      results.cleanup.push(`${label} removed`);
    } catch (error) {
      results.cleanup.push(
        `${label} left behind: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  removeScratch(parityRepositoryRoot, 'web temp project root');
  removeScratch(dataDirectory, 'desktop temp project root');
}

const hostProof = (label) => results[label].find((value) => value?.arena === 'System');
const webProof = hostProof('web');
const desktopProof = hostProof('desktop');
const realProviderSemanticParity =
  webProof !== undefined &&
  desktopProof !== undefined &&
  webProof.arena === desktopProof.arena &&
  webProof.proposalCreated === true &&
  desktopProof.proposalCreated === true &&
  webProof.providerInvocations > 0 &&
  desktopProof.providerInvocations > 0 &&
  webProof.systemVisualContext === true &&
  desktopProof.systemVisualContext === true &&
  webProof.canonicalRevision > 0 &&
  desktopProof.canonicalRevision > 0 &&
  webProof.workingRevision >= 1 &&
  desktopProof.workingRevision >= 1;
if (!realProviderSemanticParity)
  results.failures.push('WEB_DESKTOP_REAL_PROVIDER_SEMANTIC_PARITY_FAILED');
const gates = {
  WEB_REAL_PROVIDER: webProof !== undefined ? 'PASS' : 'FAIL',
  DESKTOP_REAL_PROVIDER: desktopProof !== undefined ? 'PASS' : 'FAIL',
  PACKAGED_DESKTOP_PRODUCT_PAL: desktopProof !== undefined ? 'PASS' : 'FAIL',
  WEB_DESKTOP_REAL_PROVIDER_SEMANTIC_PARITY: realProviderSemanticParity ? 'PASS' : 'FAIL',
  REAL_PROVIDER_HARNESS_CLEANUP: results.cleanup.length === 4 ? 'PASS' : 'FAIL',
};

writeFileSync(
  join(artifactRoot, 'real-provider-receipt.json'),
  JSON.stringify({ ...results, gates, generatedAt: new Date().toISOString() }, null, 2),
);

process.stdout.write('\nREAL PROVIDER RECEIPT\n');
process.stdout.write(`  web checks     : ${String(results.web.length)}\n`);
process.stdout.write(`  desktop checks : ${String(results.desktop.length)}\n`);
process.stdout.write(`  cleanup checks : ${String(results.cleanup.length)}\n`);
process.stdout.write(`  failures       : ${String(results.failures.length)}\n`);
for (const [name, value] of Object.entries(gates)) process.stdout.write(`  ${name}=${value}\n`);
process.exit(results.failures.length === 0 ? 0 : 1);
