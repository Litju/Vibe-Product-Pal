import { parseProductPrototypeArtifact } from '@vibeproductpal/contracts';
import {
  APP_VIEWPORTS,
  appPathWithin,
  type AppBrowserStep,
  type AppBrowserStepResult,
  type AppPageReport,
  type AppViewportWidth,
  type RunningAppBrowserPort,
} from './app-browser';
import {
  canonicalProjectFingerprint,
  type CanonicalProjectService,
} from './canonical-project-service';
import {
  workspaceFingerprintFor,
  type ExecutionSandboxPort,
  type RunningApp,
} from './execution-sandbox-port';
import type { BlankFrame, RunningAppBinding, VisualContext } from './visual-context';

export interface RunningAppFailure {
  readonly success: false;
  readonly error: {
    readonly code:
      | 'PROJECT_NOT_FOUND'
      | 'PERSISTENCE_FAILED'
      | 'INVALID_OPERATION'
      | 'SANDBOX_UNAVAILABLE'
      | 'BROWSER_FAILED'
      | 'APP_CHANGED';
    readonly message: string;
  };
}

export type RunningAppResult<T> = { readonly success: true; readonly data: T } | RunningAppFailure;

export type RunningAppStatus =
  | {
      readonly status: 'stopped';
      /** Set when it ended by itself. */
      readonly crashed?: true;
    }
  /** Nobody can say now. An app may well run, so it can still be stopped. */
  | { readonly status: 'unknown'; readonly reason: string }
  | {
      readonly status: 'running';
      readonly url: string;
      readonly sourceFingerprint: string;
      readonly source: RunningAppBinding['source'];
    };

export interface StoppedApps {
  readonly status: 'stopped';
  readonly stopped: number;
  /** What the person has to know about it, when it cost more than the app. */
  readonly note?: string;
}

const DISCARDED =
  'The app did not end by itself, so its whole sandbox was ended. A change that was prepared and not approved yet is gone with it. The saved source is untouched.';

export interface ObserveRunningAppCommand {
  readonly projectId: string;
  /** Whose app to look at when the project runs more than one; otherwise the newest. */
  readonly sessionId?: string;
  readonly viewport?: AppViewportWidth;
  readonly path?: string;
  readonly steps?: readonly AppBrowserStep[];
  /** Leaves the picture out when only the report is needed. */
  readonly screenshot?: boolean;
}

export type AppObservation =
  | { readonly available: false; readonly reason: string }
  | {
      readonly available: true;
      readonly app: RunningAppBinding;
      readonly viewport: { readonly width: number; readonly height: number };
      readonly steps: readonly AppBrowserStepResult[];
      readonly page: AppPageReport;
      readonly blank?: BlankFrame;
      readonly context?: VisualContext;
    };

const failure = (code: RunningAppFailure['error']['code'], message: string): RunningAppFailure => ({
  success: false,
  error: { code, message },
});
const messageOf = (caught: unknown, fallback: string): string =>
  caught instanceof Error && caught.message !== '' ? caught.message : fallback;

interface SavedState {
  readonly canonicalRevision: number;
  readonly workingRevision: number;
  readonly workspaceFingerprint: string;
  readonly sourceFingerprint: string | null;
}

/**
 * What can be asked of an app that already runs. None of it needs the Product step to be
 * active or the caller to be at the current revision, and none of it opens a sandbox.
 */
export class RunningAppService {
  public constructor(
    private readonly canonical: CanonicalProjectService,
    private readonly execution: ExecutionSandboxPort,
    private readonly browser?: RunningAppBrowserPort,
  ) {}

  public async stop(projectId: string): Promise<RunningAppResult<StoppedApps>> {
    try {
      const stopped = await this.execution.stopApps(projectId);
      const discarded = await this.execution.discardedChanges?.(projectId);
      return {
        success: true,
        data: { status: 'stopped', stopped, ...(discarded === true ? { note: DISCARDED } : {}) },
      };
    } catch (caught) {
      return failure('SANDBOX_UNAVAILABLE', messageOf(caught, 'The app did not stop.'));
    }
  }

  public async status(
    projectId: string,
    sessionId?: string,
  ): Promise<RunningAppResult<RunningAppStatus>> {
    const found = await this.find(projectId, sessionId);
    if ('success' in found)
      return found.error.code === 'SANDBOX_UNAVAILABLE'
        ? { success: true, data: { status: 'unknown', reason: found.error.message } }
        : found;
    if (found.app === null) {
      const crashed = await this.execution.appCrashed?.(projectId).catch(() => false);
      return {
        success: true,
        data: { status: 'stopped', ...(crashed === true ? { crashed } : {}) },
      };
    }
    const { url, sourceFingerprint } = found.app;
    return {
      success: true,
      data: {
        status: 'running',
        url,
        sourceFingerprint,
        source: sourceFingerprint === found.saved.sourceFingerprint ? 'saved' : 'other',
      },
    };
  }

  public async observe(input: ObserveRunningAppCommand): Promise<RunningAppResult<AppObservation>> {
    const unavailable = (reason: string) => ({
      success: true as const,
      data: { available: false as const, reason },
    });
    const availability = await (this.browser?.availability().catch((caught: unknown) => ({
      available: false as const,
      reason: messageOf(caught, 'The browser could not be checked.'),
    })) ?? { available: false as const, reason: 'This host has no browser to look at apps with.' });
    if (!availability.available || this.browser === undefined)
      return unavailable('reason' in availability ? availability.reason : 'No browser.');
    const before = await this.find(input.projectId, input.sessionId);
    if ('success' in before) return before;
    const { app, saved } = before;
    if (app === null)
      return unavailable('No app is running for this project. Start it first, then look again.');
    const origin = new URL(app.url).origin;
    const path = appPathWithin(origin, input.path ?? '/');
    if (path === null)
      return failure('INVALID_OPERATION', 'The path must stay inside the app, such as "/rooms".');
    const viewport = APP_VIEWPORTS[input.viewport ?? 1280];
    const screenshot = input.screenshot ?? true;
    let report;
    try {
      report = await this.browser.visit({
        origin,
        path,
        viewport,
        steps: input.steps ?? [],
        screenshot,
      });
    } catch (caught) {
      return failure('BROWSER_FAILED', messageOf(caught, 'The app could not be opened.'));
    }
    // What was seen counts only if it is still the same app, made from the same source.
    const after = await this.find(input.projectId, input.sessionId);
    if ('success' in after) return after;
    if (
      after.app === null ||
      after.app.runId !== app.runId ||
      after.app.sandboxId !== app.sandboxId ||
      after.app.url !== app.url ||
      after.app.sourceFingerprint !== app.sourceFingerprint ||
      after.saved.canonicalRevision !== saved.canonicalRevision ||
      after.saved.sourceFingerprint !== saved.sourceFingerprint
    )
      return failure(
        'APP_CHANGED',
        'The app or its source changed while it was being looked at, so what was seen was discarded. Look again.',
      );
    const binding: RunningAppBinding = {
      origin,
      sandboxId: app.sandboxId,
      runId: app.runId,
      sourceFingerprint: app.sourceFingerprint,
      source: app.sourceFingerprint === saved.sourceFingerprint ? 'saved' : 'other',
    };
    const { image, blank } = report;
    const context: VisualContext | undefined =
      image === undefined
        ? undefined
        : {
            projectId: input.projectId,
            arena: 'Product',
            canonicalRevision: saved.canonicalRevision,
            workingRevision: saved.workingRevision,
            workspaceFingerprint: saved.workspaceFingerprint,
            captureId: `capture-${globalThis.crypto.randomUUID()}`,
            imageHash: image.sha256,
            imageBase64: image.base64,
            mediaType: image.mediaType,
            width: image.width,
            height: image.height,
            byteLength: image.byteLength,
            source: 'running-app',
            evidenceReference: `${input.projectId}:Product:${app.runId}:${image.sha256}`,
            app: binding,
            ...(blank === undefined ? {} : { blank }),
          };
    return {
      success: true,
      data: {
        available: true,
        app: binding,
        viewport,
        steps: report.steps,
        page: report.page,
        ...(blank === undefined ? {} : { blank }),
        ...(context === undefined ? {} : { context }),
      },
    };
  }

  private async find(
    projectId: string,
    sessionId: string | undefined,
  ): Promise<{ readonly app: RunningApp | null; readonly saved: SavedState } | RunningAppFailure> {
    const loaded = await this.canonical.read(projectId);
    if (!loaded.ok) return failure('PERSISTENCE_FAILED', loaded.error.message);
    if (loaded.value === null) return failure('PROJECT_NOT_FOUND', 'The project does not exist.');
    const product = loaded.value.project.arenas.Product;
    const parsed = parseProductPrototypeArtifact(product.workingState?.payload);
    const files = parsed.ok ? parsed.value.source?.files : undefined;
    let apps: readonly RunningApp[];
    try {
      apps = await this.execution.runningApps(projectId);
    } catch (caught) {
      return failure('SANDBOX_UNAVAILABLE', messageOf(caught, 'The sandbox did not answer.'));
    }
    const newest = [...apps].sort((left, right) => (left.startedAt < right.startedAt ? 1 : -1));
    return {
      app: newest.find((app) => app.sessionId === sessionId) ?? newest[0] ?? null,
      saved: {
        canonicalRevision: loaded.value.project.revision,
        workingRevision: product.workingRevision,
        workspaceFingerprint: canonicalProjectFingerprint(loaded.value),
        sourceFingerprint: files === undefined ? null : workspaceFingerprintFor(files),
      },
    };
  }
}
