import { randomUUID } from 'node:crypto';
import type {
  AppBrowserAvailability,
  AppBrowserReport,
  AppBrowserVisit,
  RunningAppBrowserPort,
} from '@vibeproductpal/application';
import {
  RemoteSandboxGoneError,
  type RemoteSandboxFactory,
  type RemoteSandboxMachine,
} from '../vercel-sandbox-factory';
import { MAX_VIEWER_REPORT_BYTES, readViewerAnswer } from './viewer-report';

/** Names the saved image of a viewer. Without it the hosted version cannot look at apps. */
export const APP_VIEWER_SNAPSHOT_ENV = 'VPP_APP_VIEWER_SNAPSHOT_ID';
/** Where the image keeps its program. */
export const VIEWER_ROOT = '/vercel/sandbox/viewer';
/** A visit takes at most 45 seconds, a browser some more to start and to leave. */
const VISIT_MS = 75_000;
/** The sandbox ends by itself after this, also when this server is gone. */
const VIEWER_LIFETIME_MS = 3 * 60_000;
/** Checks make several visits to one app in a row. */
const IDLE_MS = 10_000;

/** The address of a Vercel Sandbox, and of nothing else. */
const hostOf = (origin: string): string => {
  const match = /^https:\/\/([a-z0-9-]{1,63}\.vercel\.run)$/u.exec(origin);
  if (match === null) throw new Error('Only an app in a remote sandbox can be looked at.');
  return match[1]!;
};

interface Viewer {
  readonly origin: string;
  readonly machine: RemoteSandboxMachine;
  readonly endsAt: number;
  idle?: ReturnType<typeof setTimeout>;
}

/**
 * Looks at a hosted app from a sandbox of its own: never from the app's, whose owner could
 * change what is seen, and never from this server, which holds credentials. The viewer gets the
 * visit and nothing else, can reach only the app's own host name, and what it answers is
 * checked like any other input from outside.
 */
export class RemoteAppBrowser implements RunningAppBrowserPort {
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private viewer: Viewer | null = null;

  public constructor(
    private readonly factory: RemoteSandboxFactory,
    private readonly snapshotId: string,
    private readonly idleMs = IDLE_MS,
  ) {}

  public async availability(): Promise<AppBrowserAvailability> {
    return { available: true, browser: 'remote-viewer' };
  }

  public async visit(input: AppBrowserVisit): Promise<AppBrowserReport> {
    hostOf(input.origin);
    if (this.waiting >= 4) throw new Error('The browser is busy. Try again in a moment.');
    this.waiting += 1;
    const turn = this.queue.then(() => this.once(input));
    this.queue = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      this.waiting -= 1;
    }
  }

  private async once(input: AppBrowserVisit): Promise<AppBrowserReport> {
    try {
      const viewer = await this.open(input.origin);
      const report = await this.look(viewer.machine, input);
      viewer.idle = setTimeout(() => void this.end().catch(() => undefined), this.idleMs);
      viewer.idle.unref();
      return report;
    } catch (caught) {
      // Whatever went wrong in it, nothing more is asked of this one.
      await this.end().catch(() => undefined);
      throw caught instanceof RemoteSandboxGoneError
        ? new Error('The viewer ended before it was done. Try again.')
        : caught;
    }
  }

  private async open(origin: string): Promise<Viewer> {
    const { viewer } = this;
    if (viewer !== null) clearTimeout(viewer.idle);
    // One viewer sees one app only, so nothing can pass from one project to another.
    if (viewer !== null && viewer.origin === origin && viewer.endsAt - Date.now() > VISIT_MS)
      return viewer;
    await this.end();
    let machine: RemoteSandboxMachine;
    try {
      machine = await this.factory.create({
        name: `vpp-viewer-${randomUUID()}`,
        timeoutMs: VIEWER_LIFETIME_MS,
        ports: [],
        vcpus: 2,
        networkPolicy: { allow: [hostOf(origin)] },
        tags: { owner: 'vpp', purpose: 'viewer' },
        snapshotId: this.snapshotId,
      });
    } catch (caught) {
      throw new Error('The viewer for running apps could not be opened. Its image may be gone.', {
        cause: caught,
      });
    }
    return (this.viewer = { origin, machine, endsAt: Date.now() + VIEWER_LIFETIME_MS });
  }

  private async look(
    machine: RemoteSandboxMachine,
    input: AppBrowserVisit,
  ): Promise<AppBrowserReport> {
    const { origin, path, viewport, steps, screenshot } = input;
    const visit: AppBrowserVisit = { origin, path, viewport, steps, screenshot };
    const id = randomUUID();
    const visitPath = `${VIEWER_ROOT}/${id}.visit.json`;
    const reportPath = `${VIEWER_ROOT}/${id}.report.json`;
    await machine.writeFiles([{ path: visitPath, content: JSON.stringify(visit) }]);
    const done = await machine.run({
      cmd: 'node',
      args: [`${VIEWER_ROOT}/viewer.mjs`, visitPath, reportPath],
      cwd: VIEWER_ROOT,
      timeoutMs: VISIT_MS,
    });
    const written =
      done.exitCode === 0 ? await machine.readFile(reportPath, MAX_VIEWER_REPORT_BYTES) : null;
    if (written === null) throw new Error('The viewer did not report what it saw.');
    return readViewerAnswer(written, visit);
  }

  private async end(): Promise<void> {
    const { viewer } = this;
    if (viewer === null) return;
    clearTimeout(viewer.idle);
    this.viewer = null;
    await viewer.machine.stop();
  }
}
