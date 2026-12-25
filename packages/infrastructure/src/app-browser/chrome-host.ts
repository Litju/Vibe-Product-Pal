import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { AppBrowserAvailability } from '@vibeproductpal/application';
import { killProcessTree } from '../bounded-local-execution-sandbox';
import type { AppBrowserHost, AppBrowserTab } from './host';
import { openOriginGate } from './origin-gate';

/** Names a browser to use, for a computer that keeps it somewhere else. */
export const APP_BROWSER_PATH_ENV = 'VPP_APP_BROWSER_PATH';
const LAUNCH_TIMEOUT_MS = 20_000;
const PROFILE_PREFIX = 'vpp-app-browser-';
const ABANDONED_AFTER_MS = 60 * 60_000;

const installedAt = (environment: NodeJS.ProcessEnv): readonly string[] => {
  const windows = [
    environment.ProgramFiles,
    environment['ProgramFiles(x86)'],
    environment.LOCALAPPDATA,
  ].filter((root): root is string => root !== undefined && root !== '');
  return [
    ...windows.map((root) => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    ...windows.map((root) => join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ];
};

/** What a browser needs to start, and none of this server's credentials. */
const browserEnvironment = (environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const kept: Record<string, string> = {};
  for (const key of [
    'PATH',
    'SystemRoot',
    'SYSTEMROOT',
    'windir',
    'TEMP',
    'TMP',
    'TMPDIR',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramData',
    'HOME',
    'LANG',
    'FONTCONFIG_PATH',
  ]) {
    const value = environment[key];
    if (value !== undefined) kept[key] = value;
  }
  return kept as NodeJS.ProcessEnv;
};

interface Reply {
  readonly id?: number;
  readonly result?: unknown;
  readonly error?: { readonly message?: string };
  readonly method?: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly sessionId?: string;
}

const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

/** DevTools messages over two pipes the browser inherits, so no debugging port is opened. */
class Pipe {
  private readonly waiting = new Map<
    number,
    { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void }
  >();
  private readonly listeners = new Set<(reply: Reply) => void>();
  private buffered: Buffer[] = [];
  private bufferedBytes = 0;
  private nextId = 0;
  private ended = false;

  public constructor(
    private readonly output: Writable,
    private readonly input: Readable,
  ) {
    input.on('data', (chunk: Buffer) => this.take(chunk));
    input.once('close', () => this.end());
    input.on('error', () => this.end());
    output.on('error', () => this.end());
  }

  public send(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
    sessionId?: string,
  ): Promise<unknown> {
    if (this.ended) return Promise.reject(new Error('The browser has closed.'));
    const id = (this.nextId += 1);
    const target = sessionId === undefined ? {} : { sessionId };
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.output.write(`${JSON.stringify({ id, method, params, ...target })}\0`);
    });
  }

  public listen(listener: (reply: Reply) => void): void {
    this.listeners.add(listener);
  }

  public end(): void {
    this.ended = true;
    for (const { reject } of this.waiting.values()) reject(new Error('The browser has closed.'));
    this.waiting.clear();
  }

  /** The page decides how much it logs, so one message may not use up the server's memory. */
  private take(chunk: Buffer): void {
    if (this.ended) return;
    try {
      this.read(chunk);
    } catch {
      this.buffered = [];
      this.end();
      // Without its pipe the browser ends itself, and the visit fails at once.
      this.input.destroy();
      this.output.destroy();
    }
  }

  private read(chunk: Buffer): void {
    let rest = chunk;
    for (let end = rest.indexOf(0); end >= 0; end = rest.indexOf(0)) {
      const message = Buffer.concat([...this.buffered, rest.subarray(0, end)]).toString('utf8');
      this.buffered = [];
      this.bufferedBytes = 0;
      rest = rest.subarray(end + 1);
      const reply = JSON.parse(message) as Reply;
      if (reply.id === undefined) {
        for (const listener of this.listeners) listener(reply);
        continue;
      }
      const waiting = this.waiting.get(reply.id);
      this.waiting.delete(reply.id);
      if (reply.error === undefined) waiting?.resolve(reply.result);
      else waiting?.reject(new Error(reply.error.message ?? 'The browser refused a command.'));
    }
    if (rest.length === 0) return;
    this.bufferedBytes += rest.length;
    if (this.bufferedBytes > MAX_MESSAGE_BYTES) throw new Error('The page sent too much.');
    this.buffered.push(rest);
  }
}

const exited = (child: ChildProcess): Promise<void> =>
  child.exitCode !== null || child.signalCode !== null || child.pid === undefined
    ? Promise.resolve()
    : new Promise((resolve) => child.once('exit', () => resolve()));

/**
 * A Chrome or Edge that is already installed on this computer, started hidden with an empty
 * profile for one visit. Nothing is downloaded, and the person's own browser is not touched.
 */
export class InstalledChromeHost implements AppBrowserHost {
  private readonly ending = new Set<Promise<void>>();

  public constructor(private readonly environment: NodeJS.ProcessEnv = process.env) {}

  private executable(): string | null {
    const named = this.environment[APP_BROWSER_PATH_ENV]?.trim() ?? '';
    if (named !== '') return existsSync(named) ? named : null;
    return installedAt(this.environment).find((path) => existsSync(path)) ?? null;
  }

  public async availability(): Promise<AppBrowserAvailability> {
    return this.executable() === null
      ? {
          available: false,
          reason: `No Chrome or Edge was found on the computer that runs this server. Install one, or set ${APP_BROWSER_PATH_ENV}.`,
        }
      : { available: true, browser: 'installed-chrome' };
  }

  public async open(input: {
    readonly origin: string;
    readonly viewport: { readonly width: number; readonly height: number };
  }): Promise<AppBrowserTab> {
    const executable = this.executable();
    if (executable === null) throw new Error('No browser is installed on this computer.');
    void this.removeAbandonedProfiles();
    const gate = await openOriginGate(input.origin);
    const profile = await mkdtemp(join(tmpdir(), PROFILE_PREFIX));
    let child: ChildProcess | null = null;
    let pipe: Pipe | null = null;
    const end = async (): Promise<void> => {
      if (child !== null) {
        const gone = exited(child);
        const wait = (ms: number) =>
          Promise.race([
            gone.then(() => true),
            new Promise<false>((resolve) => setTimeout(() => resolve(false), ms)),
          ]);
        // Asked to close, it releases its profile at once. One that hangs is ended by force.
        pipe?.send('Browser.close').catch(() => undefined);
        if (!(await wait(2_000))) {
          killProcessTree(child);
          await wait(5_000);
        }
      }
      pipe?.end();
      gate.close();
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(
        () => undefined,
      );
    };
    // A browser needs seconds to leave a profile. Its report does not have to wait for that.
    const close = async (): Promise<void> => {
      const ending = end();
      this.ending.add(ending);
      void ending.finally(() => this.ending.delete(ending));
    };
    try {
      const started = spawn(
        executable,
        [
          '--headless=new',
          '--remote-debugging-pipe',
          `--user-data-dir=${profile}`,
          `--window-size=${input.viewport.width},${input.viewport.height}`,
          // Every connection goes through the gate, loopback included.
          `--proxy-server=http://127.0.0.1:${gate.port}`,
          '--proxy-bypass-list=<-loopback>',
          '--webrtc-ip-handling-policy=disable_non_proxied_udp',
          '--force-webrtc-ip-handling-policy',
          '--block-new-web-contents',
          '--deny-permission-prompts',
          '--disable-background-networking',
          '--disable-breakpad',
          '--disable-component-update',
          '--disable-default-apps',
          '--disable-extensions',
          '--disable-sync',
          '--hide-scrollbars',
          '--mute-audio',
          '--no-default-browser-check',
          '--no-first-run',
          'about:blank',
        ],
        {
          shell: false,
          windowsHide: true,
          detached: process.platform !== 'win32',
          env: browserEnvironment(this.environment),
          stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
        },
      );
      child = started;
      const failed = new Promise<never>((_resolve, reject) => {
        started.once('error', () => reject(new Error('The browser could not be started.')));
        started.once('exit', () => reject(new Error('The browser ended before it was ready.')));
        setTimeout(
          () => reject(new Error('The browser did not start in time.')),
          LAUNCH_TIMEOUT_MS,
        ).unref();
      });
      failed.catch(() => undefined);
      const channel = new Pipe(started.stdio[3] as Writable, started.stdio[4] as Readable);
      pipe = channel;
      const sessionId = await Promise.race([this.attach(channel), failed]);
      return {
        send: (method, params) => channel.send(method, params, sessionId),
        onEvent: (listener) =>
          channel.listen((reply) => {
            if (reply.sessionId === sessionId && reply.method !== undefined)
              listener(reply.method, reply.params ?? {});
          }),
        close,
      };
    } catch (caught) {
      await close();
      throw caught;
    }
  }

  /** Resolves once every browser that was closed is gone, with its profile. */
  public async idle(): Promise<void> {
    await Promise.all(this.ending);
  }

  /** What a server that ended in the middle of a visit left behind. */
  private async removeAbandonedProfiles(): Promise<void> {
    const names = await readdir(tmpdir()).catch(() => []);
    for (const name of names.filter((candidate) => candidate.startsWith(PROFILE_PREFIX))) {
      const path = join(tmpdir(), name);
      const stats = await stat(path).catch(() => null);
      if (stats !== null && Date.now() - stats.mtimeMs > ABANDONED_AFTER_MS)
        await rm(path, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async attach(channel: Pipe): Promise<string> {
    await channel.send('Browser.setDownloadBehavior', { behavior: 'deny' });
    for (;;) {
      const { targetInfos } = (await channel.send('Target.getTargets')) as {
        readonly targetInfos: readonly { readonly targetId: string; readonly type: string }[];
      };
      const page = targetInfos.find(({ type }) => type === 'page');
      if (page !== undefined) {
        const { sessionId } = (await channel.send('Target.attachToTarget', {
          targetId: page.targetId,
          flatten: true,
        })) as { readonly sessionId: string };
        return sessionId;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}
