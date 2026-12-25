import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { APP_BROWSER_CHANNEL } from '@vibeproductpal/contracts/app-browser-channel';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {} }));
import {
  AppBrowserWindows,
  isRunningAppOrigin,
  isRunningAppRequest,
} from '../../src/main/app-browser-window';

describe('what a hidden window may open', () => {
  const own = ['http://127.0.0.1:5000', 'http://127.0.0.1:4274'];
  it('is an app on this computer, never this product’s own servers', () => {
    expect(isRunningAppOrigin('http://127.0.0.1:41234', own)).toBe(true);
    for (const origin of [
      ...own,
      'http://localhost:5000',
      'http://127.0.0.1',
      'http://127.0.0.1:41234/path',
      'http://user@127.0.0.1:41234',
      'https://example.com',
      'file:///C:/',
      '',
    ])
      expect([origin, isRunningAppOrigin(origin, own)]).toEqual([origin, false]);
  });

  it('loads only from that app', () => {
    const origin = 'http://127.0.0.1:41234';
    for (const url of [`${origin}/api`, 'ws://127.0.0.1:41234/live', 'data:,x', 'blob:x'])
      expect([url, isRunningAppRequest(url, origin)]).toEqual([url, true]);
    for (const url of [
      'http://127.0.0.1:5000/api',
      'ws://127.0.0.1:5000/',
      'http://localhost:41234/',
      'https://example.com/',
      'file:///C:/Windows/win.ini',
      'chrome://settings',
    ])
      expect([url, isRunningAppRequest(url, origin)]).toEqual([url, false]);
  });
});

describe('hidden windows once the program closes', () => {
  it('are not opened any more', async () => {
    let ask: (message: unknown) => void = () => undefined;
    const replies: unknown[] = [];
    const windows = new AppBrowserWindows(
      { post: (message) => void replies.push(message), onMessage: (listener) => (ask = listener) },
      [],
    );
    windows.closeAll();
    ask({
      channel: APP_BROWSER_CHANNEL,
      id: 1,
      type: 'open',
      origin: 'http://127.0.0.1:41234',
      width: 360,
      height: 740,
    });
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toMatchObject({
      type: 'refused',
      message: expect.stringMatching(/closing/u),
    });
  });
});

/** Real windows. Linux needs a display server for this, so it runs where the product ships. */
const electron = resolve(__dirname, '../../../../node_modules/electron/dist/electron.exe');
const modules = resolve(__dirname, '../../node_modules');
describe.runIf(existsSync(electron))('a hidden window', { timeout: 120_000 }, () => {
  let folder = '';
  let report: Record<string, any> = {};
  beforeAll(async () => {
    // Inside the repository, so that what is not bundled is found in its node_modules.
    await mkdir(modules, { recursive: true });
    folder = await mkdtemp(join(modules, '.vpp-electron-'));
    await build({
      logLevel: 'error',
      configFile: false,
      build: {
        ssr: resolve(__dirname, '../electron/app-browser-main.ts'),
        outDir: folder,
        minify: false,
        rollupOptions: { external: ['electron'], output: { entryFileNames: 'main.mjs' } },
      },
      ssr: { noExternal: true, external: ['electron', 'axe-core'] },
    });
    const path = join(folder, 'report.json');
    const { ELECTRON_RUN_AS_NODE: _asNode, ...environment } = process.env;
    const child = spawn(electron, [join(folder, 'main.mjs'), `--user-data-dir=${folder}/profile`], {
      env: { ...environment, VPP_REPORT: path },
      stdio: 'inherit',
    });
    await new Promise((done) => child.once('exit', done));
    report = JSON.parse(await readFile(path, 'utf8')) as Record<string, any>;
    expect(report.failed).toBeUndefined();
  }, 120_000);
  afterAll(() => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  it('shows real pixels, and is used with real input', () => {
    expect(report.used.steps.map(({ ok }: { ok: boolean }) => ok)).toEqual([true, true]);
    expect(report.used.page.outline).toContain('Saw true');
    expect(report.used.blank).toBeUndefined();
    expect(report.used.image).toMatchObject({ mediaType: 'image/png', width: 360, height: 740 });
    expect(report.used.page.consoleErrors).toEqual(['shelf missing']);
    expect(report.used.page.horizontalOverflow).toMatchObject({
      overflowing: true,
      viewportWidth: 360,
    });
    expect(report.used.page.accessibility.join()).toMatch(/button-name/u);
    expect(report.blank.blank.kind).toBe('empty-page');
  });

  it('holds a hostile page inside its own origin', () => {
    expect(report.elsewhere).toEqual([]);
    expect(report.contained.page.path).toBe('/');
    expect(report.contained.page.outline).toContain('node undefined undefined host undefined');
    expect(report.contained.page.outline).toContain('geo denied');
    expect(report.contained.page.dialogs).toEqual(['alert: stop']);
    expect(report.refused).toEqual({
      ownServer: expect.stringMatching(/running on this computer/u),
      internet: expect.stringMatching(/running on this computer/u),
      command: [expect.stringMatching(/outside/u), expect.stringMatching(/outside/u)],
    });
  });

  it('starts empty, carries no credential, and is gone afterwards', () => {
    expect(new Set(report.cookies)).toEqual(new Set([null]));
    expect(report.tokenHeaders).toEqual([]);
    expect(report.again.page.outline).toContain('stored 0');
    expect(report.afterCloseAll).toMatch(/closed/u);
    expect(report.windowsLeft).toBe(0);
  });
});
