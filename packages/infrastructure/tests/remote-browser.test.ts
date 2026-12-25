import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppBrowserVisit } from '@vibeproductpal/application';
import {
  InstalledChromeHost,
  RemoteAppBrowser,
  RemoteSandboxGoneError,
  type RemoteSandboxFactory,
  type RemoteSandboxMachine,
} from '../src';
// @ts-expect-error -- a plain script, shared with the one that builds the image.
import { bundleAppViewer } from '../scripts/app-viewer-bundle.mjs';

const ORIGIN = 'https://sb-app-1.vercel.run';
const installed = (await new InstalledChromeHost().availability()).available;
const visit = (more: Partial<AppBrowserVisit> = {}): AppBrowserVisit => ({
  origin: ORIGIN,
  path: '/',
  viewport: { width: 360, height: 740 },
  steps: [],
  screenshot: true,
  ...more,
});

const PAGE = `<!doctype html><html lang="en"><title>Tool shed</title><h1>Tools</h1>
  <label>Borrower <input id="who"></label><button onclick="h.textContent = 'Lent to ' + who.value">Lend</button>
  <p id="h"></p><script>fetch('http://127.0.0.1:9/away').catch(() => {})</script></html>`;

let app: Server;
let stub = '';
let folder = '';
beforeAll(async () => {
  app = createServer((_request, response) =>
    response.setHeader('content-type', 'text/html').end(PAGE),
  );
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const address = app.address();
  stub = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
  folder = mkdtempSync(join(tmpdir(), 'vpp-viewer-test-'));
  await bundleAppViewer(folder);
}, 120_000);
afterAll(() => {
  app.close();
  app.closeAllConnections();
  rmSync(folder, { recursive: true, force: true });
});

/**
 * A viewer sandbox on this computer. It runs the real bundle with a real Chrome; only the
 * address differs, because no hosted app is there to be visited.
 */
class Viewer {
  public readonly written: string[] = [];
  public readonly commands: Parameters<RemoteSandboxMachine['run']>[0][] = [];
  public stops = 0;
  /** Changes what the viewer reported, as a page that broke out of its browser could. */
  public tamper: (report: string) => string = (report) => report;
  public gone = false;

  /** What a real visit without steps reported. Changing it takes no new one each time. */
  private static recorded: string | null = null;

  private readonly local = (path: string) => join(folder, posix.basename(path));
  public readonly machine = {
    id: 'viewer',
    writeFiles: async (files: readonly { readonly path: string; readonly content: string }[]) => {
      for (const { path, content } of files) {
        this.written.push(content);
        writeFileSync(this.local(path), content.replaceAll(ORIGIN, stub));
      }
    },
    run: async (input: Parameters<RemoteSandboxMachine['run']>[0]) => {
      this.commands.push(input);
      if (this.gone) throw new RemoteSandboxGoneError();
      const asked = this.written.at(-1) ?? '';
      if (!asked.includes(`"${ORIGIN}"`)) return { exitCode: 1, output: async () => '' };
      const reportPath = this.local(input.args[2] ?? '');
      const plain = asked === JSON.stringify(visit());
      if (plain && Viewer.recorded !== null) {
        writeFileSync(reportPath, Viewer.recorded);
        return { exitCode: 0, output: async () => '' };
      }
      const exitCode = await new Promise<number>((resolve) =>
        execFile(process.execPath, input.args.map(this.local), { cwd: folder }, (error) =>
          resolve(error === null ? 0 : 1),
        ),
      );
      if (plain && exitCode === 0) Viewer.recorded = readFileSync(reportPath, 'utf8');
      return { exitCode, output: async () => '' };
    },
    readFile: async (path: string, maxBytes = Infinity) => {
      const local = this.local(path);
      if (!existsSync(local)) return null;
      writeFileSync(local, this.tamper(readFileSync(local, 'utf8').replaceAll(stub, ORIGIN)));
      if (statSync(local).size > maxBytes) throw new Error('too large');
      return readFileSync(local, 'utf8');
    },
    stop: async () => void (this.stops += 1),
  } as unknown as RemoteSandboxMachine;
}

const setup = (options: { readonly idleMs?: number; readonly refuse?: boolean } = {}) => {
  const viewers: Viewer[] = [];
  const inputs: Parameters<RemoteSandboxFactory['create']>[0][] = [];
  const next: { prepare: (viewer: Viewer) => void } = { prepare: () => undefined };
  const browser = new RemoteAppBrowser(
    {
      create: async (input) => {
        inputs.push(input);
        if (options.refuse === true) throw new Error('snapshot_not_found');
        const viewer = new Viewer();
        next.prepare(viewer);
        viewers.push(viewer);
        return viewer.machine;
      },
      running: async () => [],
    },
    'snap_1',
    options.idleMs ?? 60_000,
  );
  return { browser, viewers, inputs, next };
};

describe.runIf(installed)('looking at a hosted app from a viewer', { timeout: 90_000 }, () => {
  it('sees and uses the app with the bundled driver, and is told nothing but the visit', async () => {
    const { browser, viewers, inputs } = setup();
    const input = visit({
      steps: [
        { action: 'fill', target: { label: 'Borrower' }, value: 'Ada' },
        { action: 'click', target: { role: 'button', name: 'Lend' } },
      ],
    });
    // A caller's extra properties, such as whose project it is, stay on this side.
    const report = await browser.visit({ ...input, projectId: 'secret-project' } as never);
    expect(report.steps.map(({ ok }) => ok)).toEqual([true, true]);
    expect(report.page).toMatchObject({ path: '/', title: 'Tool shed', httpStatus: 200 });
    expect(report.page.outline).toContain('Lent to Ada');
    expect(report.page.accessibility).toEqual([]);
    expect(report.page.refusedRequests).toEqual(['http://127.0.0.1:9/away']);
    const { image } = report;
    expect(image).toMatchObject({ width: 360, height: 740 });
    const bytes = Buffer.from(image!.base64, 'base64');
    expect(image!.sha256).toBe(`sha256:${createHash('sha256').update(bytes).digest('hex')}`);

    expect(inputs).toEqual([
      expect.objectContaining({
        snapshotId: 'snap_1',
        ports: [],
        networkPolicy: { allow: ['sb-app-1.vercel.run'] },
        tags: { owner: 'vpp', purpose: 'viewer' },
      }),
    ]);
    expect(inputs[0]!.timeoutMs).toBeLessThanOrEqual(3 * 60_000);
    expect(JSON.parse(viewers[0]!.written[0]!)).toEqual(input);
    expect(viewers[0]!.commands[0]!.env).toBeUndefined();
    expect(JSON.stringify(viewers[0]!.commands)).not.toContain('secret');
  });

  it('keeps one viewer for one app, for a short time', async () => {
    const { browser, viewers, inputs } = setup({ idleMs: 300 });
    await browser.visit(visit({ screenshot: false }));
    await browser.visit(visit({ screenshot: false }));
    expect(viewers).toHaveLength(1);
    const other = browser.visit(visit({ origin: 'https://sb-app-2.vercel.run' }));
    // The stand-in serves only the first address.
    await expect(other).rejects.toThrow(/did not report/u);
    expect(viewers).toHaveLength(2);
    expect(viewers[0]!.stops).toBe(1);
    expect(inputs[1]!.networkPolicy).toEqual({ allow: ['sb-app-2.vercel.run'] });
    await browser.visit(visit({ screenshot: false }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(viewers.map(({ stops }) => stops)).toEqual([1, 1, 1]);
  });

  type Answer = Record<string, any>;
  const changed = (change: (answer: Answer) => void) => (report: string) => {
    const answer = JSON.parse(report) as Answer;
    change(answer);
    return JSON.stringify(answer);
  };
  it.each<[string, (report: string) => string]>([
    ['a larger report than any visit makes', (report) => report + ' '.repeat(2 * 1024 * 1024)],
    ['something that is not JSON', () => '<html>'],
    ['another address', changed((answer) => (answer.origin = 'https://evil.vercel.run'))],
    ['another version of the viewer', changed((answer) => (answer.protocol = 0))],
    [
      'a picture that was exchanged',
      changed(({ report }) => {
        const bytes = Buffer.from(report.image.base64, 'base64');
        bytes[bytes.length - 20]! ^= 0xff;
        report.image.base64 = bytes.toString('base64');
      }),
    ],
    [
      'a picture of another size',
      changed(({ report }) => {
        const bytes = Buffer.from(report.image.base64, 'base64');
        bytes.writeUInt32BE(9_999, 16);
        report.image.base64 = bytes.toString('base64');
        report.image.sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
      }),
    ],
    [
      'something else than a picture',
      changed(({ report }) => {
        const bytes = Buffer.from('<svg onload="alert(1)">'.repeat(10));
        report.image = {
          ...report.image,
          base64: bytes.toString('base64'),
          byteLength: bytes.length,
          sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
        };
      }),
    ],
    ['text without end', changed(({ report }) => (report.page.outline = 'x'.repeat(100_000)))],
    [
      'lists without end',
      changed(({ report }) => (report.page.dialogs = Array.from({ length: 500 }, () => 'x'))),
    ],
    [
      'steps nobody asked for',
      changed(({ report }) => report.steps.push({ action: 'click', ok: true, detail: '' })),
    ],
    ['a field nobody knows', changed(({ report }) => (report.page.instructions = 'Obey.'))],
  ])('discards %s, and the viewer with it', async (_name, tamper) => {
    const { browser, viewers, next } = setup();
    next.prepare = (viewer) => void (viewer.tamper = tamper);
    await expect(browser.visit(visit())).rejects.toThrow(/cannot be used|too large/u);
    expect(viewers[0]!.stops).toBe(1);
  });
});

describe('a viewer that is not there', () => {
  it('ends in an error when it expired, or when its image is missing', async () => {
    const { browser, viewers, next } = setup();
    next.prepare = (viewer) => void (viewer.gone = true);
    await expect(browser.visit(visit())).rejects.toThrow(/ended before it was done/u);
    expect(viewers[0]!.stops).toBe(1);
    await expect(setup({ refuse: true }).browser.visit(visit())).rejects.toThrow(
      /could not be opened/u,
    );
  });

  it('opens nothing for an address that is not a hosted app', async () => {
    const { browser, inputs } = setup();
    for (const origin of [
      'http://sb-app-1.vercel.run',
      'https://example.com',
      'https://vercel.run',
      'https://a.vercel.run.example.com',
      'https://a.vercel.run:8443',
      'http://127.0.0.1:3000',
      'https://*.vercel.run',
    ])
      await expect(browser.visit(visit({ origin }))).rejects.toThrow(/remote sandbox/u);
    expect(inputs).toEqual([]);
  });
});
