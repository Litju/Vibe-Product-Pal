import { describe, expect, it, vi } from 'vitest';
import {
  APP_BROWSER_LIMITS,
  appPathWithin,
  parseAppBrowserSteps,
  type AppBrowserReport,
  type AppBrowserVisit,
  type RunningAppBrowserPort,
} from '../src';
import { context, createFixture, projectId } from './running-app-fixture';

const report: AppBrowserReport = {
  steps: [],
  page: {
    path: '/',
    title: 'Tool shed',
    httpStatus: 200,
    outline: 'heading "Tools"',
    outlineTruncated: false,
    pageHeight: 800,
    consoleErrors: [],
    failedRequests: [],
    refusedRequests: [],
    dialogs: [],
    horizontalOverflow: { overflowing: false, pageWidth: 360, viewportWidth: 360, widest: [] },
    accessibility: [],
  },
  image: {
    base64: 'cGl4ZWxz',
    mediaType: 'image/png',
    width: 360,
    height: 740,
    byteLength: 6,
    sha256: 'sha256:pixels',
  },
};

const setup = async (during: () => void | Promise<void> = () => undefined) => {
  const visits: AppBrowserVisit[] = [];
  const browser: RunningAppBrowserPort = {
    availability: async () => ({ available: true, browser: 'test' }),
    visit: async (input) => {
      visits.push(input);
      await during();
      return report;
    },
  };
  const fixture = await createFixture(browser);
  await fixture.service.previewPrototype({ ...context('start'), action: 'start' });
  return { ...fixture, browser, visits };
};

describe('looking at the running app', () => {
  it('binds what was seen to the project, the address, the run and the source', async () => {
    const { service, sandbox, visits, moveTo } = await setup();
    moveTo('Export');
    sandbox.calls.length = 0;
    const seen = await service.observeRunningApp({ projectId, viewport: 360 });
    if (!seen.success || !seen.data.available) throw new Error('nothing was seen');
    const app = sandbox.apps[0]!;
    expect(visits).toEqual([
      {
        origin: app.url,
        path: '/',
        viewport: { width: 360, height: 740 },
        steps: [],
        screenshot: true,
      },
    ]);
    const binding = {
      origin: app.url,
      sandboxId: app.sandboxId,
      runId: app.runId,
      sourceFingerprint: app.sourceFingerprint,
      source: 'saved',
    };
    expect(seen.data.app).toEqual(binding);
    expect(seen.data.context).toMatchObject({
      projectId,
      arena: 'Product',
      source: 'running-app',
      app: binding,
      imageHash: 'sha256:pixels',
      workspaceFingerprint: expect.any(String),
    });
    // Looking opens no sandbox and syncs none, which would have stopped the app.
    expect(new Set(sandbox.calls)).toEqual(new Set(['running']));
  });

  it.each([
    ['another run on the same address', { runId: 'run-other' }],
    ['another address', { url: 'http://127.0.0.1:1' }],
    ['another sandbox', { sandboxId: 'sandbox-other' }],
    ['other source', { sourceFingerprint: 'sha256:other' }],
  ])('discards what it saw when it turned out to be %s', async (_name, change) => {
    const fixture = await setup(() => {
      fixture.sandbox.apps = fixture.sandbox.apps.map((app) => ({ ...app, ...change }));
    });
    const seen = await fixture.service.observeRunningApp({ projectId });
    expect(seen).toMatchObject({ success: false, error: { code: 'APP_CHANGED' } });
    expect(JSON.stringify(seen)).not.toContain('cGl4ZWxz');
  });

  it('discards what it saw when the app stopped or the saved source changed meanwhile', async () => {
    const stopped = await setup(() => {
      stopped.sandbox.apps = [];
    });
    expect(await stopped.service.observeRunningApp({ projectId })).toMatchObject({
      error: { code: 'APP_CHANGED' },
    });
    const edited = await setup(async () => {
      const saved = await edited.service.savePrototypeSource({
        ...context('save'),
        files: [{ path: 'src/App.tsx', patch: 'export default 2;\n' }],
      });
      expect(saved.success).toBe(true);
    });
    expect(await edited.service.observeRunningApp({ projectId })).toMatchObject({
      error: { code: 'APP_CHANGED' },
    });
  });

  it('says when the app was not started from the saved source', async () => {
    const { service } = await setup();
    await service.patchPrototypeWorkingTree({
      ...context('draft', 1, 'agent'),
      files: [{ path: 'src/App.tsx', patch: 'export default 3;\n' }],
    });
    await service.previewPrototype({ ...context('agent-start', 1, 'agent'), action: 'start' });
    const own = await service.observeRunningApp({ projectId, sessionId: 'agent' });
    const persons = await service.observeRunningApp({ projectId, sessionId: 'session-1' });
    expect(own).toMatchObject({ data: { app: { source: 'other', sandboxId: 'sandbox-agent' } } });
    expect(persons).toMatchObject({ data: { app: { source: 'saved' } } });
  });

  it('is honest where there is no browser, no app, or a browser that failed', async () => {
    const none = await createFixture();
    await none.service.previewPrototype({ ...context('start'), action: 'start' });
    expect(await none.service.observeRunningApp({ projectId })).toEqual({
      success: true,
      data: { available: false, reason: expect.stringMatching(/no browser/u) },
    });
    const { service, browser } = await setup();
    vi.spyOn(browser, 'availability').mockResolvedValueOnce({
      available: false,
      reason: 'Servers without a browser.',
    });
    expect(await service.observeRunningApp({ projectId })).toMatchObject({
      data: { available: false, reason: 'Servers without a browser.' },
    });
    vi.spyOn(browser, 'visit').mockRejectedValueOnce(new Error('The browser did not start.'));
    expect(await service.observeRunningApp({ projectId })).toMatchObject({
      success: false,
      error: { code: 'BROWSER_FAILED', message: 'The browser did not start.' },
    });
    await service.stopRunningApps(projectId);
    expect(await service.observeRunningApp({ projectId })).toMatchObject({
      data: { available: false, reason: expect.stringMatching(/No app is running/u) },
    });
  });
});

describe('what a browser may be asked to do', () => {
  it('keeps every path inside the app', () => {
    const origin = 'http://127.0.0.1:4000';
    expect(appPathWithin(origin, '/rooms?day=1#top')).toBe('/rooms?day=1#top');
    for (const path of [
      'rooms',
      '//evil.example',
      '/\\evil.example',
      'http://evil.example/',
      'javascript:alert(1)',
      `/${'x'.repeat(APP_BROWSER_LIMITS.maxPathCharacters)}`,
    ])
      expect([path, appPathWithin(origin, path)]).toEqual([path, null]);
  });

  it('accepts bounded steps and names the one that is wrong', () => {
    const click = { action: 'click', role: 'Button', name: ' Save ' };
    expect(parseAppBrowserSteps([click, { action: 'press', key: 'Enter' }])).toEqual({
      ok: true,
      steps: [
        { action: 'click', target: { role: 'button', name: 'Save' } },
        { action: 'press', key: 'Enter' },
      ],
    });
    for (const [wrong, why] of [
      [[], /between 1 and 12/u],
      [Array(13).fill(click), /between 1 and 12/u],
      [[click, { action: 'evaluate', script: 'alert(1)' }], /step 2: use navigate/u],
      [[{ action: 'navigate', path: 'https://evil.example' }], /inside the app/u],
      [[{ action: 'click', name: 'Save' }], /role and name/u],
      [[{ action: 'click', role: 'button', name: 'Save', label: 'x' }], /role and name/u],
      [[{ action: 'click', role: 'button', name: 'Save', nth: 0 }], /role and name/u],
      [[{ action: 'press', key: 'F12' }], /press takes/u],
      [[{ action: 'fill', label: 'Name', value: 'x'.repeat(1_001) }], /up to 1000/u],
    ] as const) {
      const parsed = parseAppBrowserSteps(wrong);
      expect(parsed).toMatchObject({ ok: false, message: expect.stringMatching(why) });
    }
  });
});
