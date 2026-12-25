'use client';

import type { AppObservation, ExportPackage } from '@vibeproductpal/application';
import type {
  Arena,
  JsonValue,
  ProductPalSuggestion,
  ProductProject,
  RequirementCoverage,
  WorkspaceOperation,
} from '@vibeproductpal/domain';
import type { ProductPalConversationTurnV1 } from '@vibeproductpal/contracts';
import { canonicalRequestHeaders } from '../product/platform/canonical-request';
import type {
  ArenaSessions,
  BrainstormPayload,
  BrainstormSessionSnapshot,
  DesignSessionSnapshot,
  ExportSessionSnapshot,
  AppPreviewStatus,
  ProductSessionSnapshot,
  PrototypeVerification,
  RegenerationOutcome,
  SourceDiagnostic,
  SystemSessionSnapshot,
} from '../product/studio/arena-sessions';
import {
  appPreviewUrl,
  checkPlanFor,
  isFullStackProduct,
  type CheckProfile,
  type CheckStep,
  type CheckStepStatus,
  type CheckTask,
} from '../product/studio/app-status';

/** What a failed check step says when its own output is empty. */
const CHECK_FALLBACKS: Readonly<Record<CheckTask, string>> = {
  lock_dependencies: 'The app dependencies could not be resolved.',
  install_dependencies: 'The app dependencies could not be prepared.',
  typecheck: 'The app checks did not finish.',
  test: 'The app tests did not finish.',
  build: 'The app could not be built.',
  requirements: 'The app could not be observed.',
};

const errorMessageOf = (body: Readonly<Record<string, unknown>>): string | null => {
  const error = body.error;
  if (error === null || typeof error !== 'object') return null;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' ? message : null;
};

interface StoredCheck {
  readonly task: string;
  readonly ok: boolean;
  readonly exitCode?: number;
  readonly sourceFingerprint: string;
  readonly specFingerprint?: string | null;
  readonly requirements?: RequirementCoverage;
}

export interface WebWorkspaceRecord {
  readonly project: ProductProject;
  readonly arena: Arena;
  readonly canonicalRevision: number;
  readonly workingRevision: number;
  readonly workspaceFingerprint: string;
  readonly sourceFingerprint?: string;
  /** Results stored with the project: they outlive this page. */
  readonly checkReceipts?: readonly StoredCheck[];
  readonly artifact: JsonValue | null;
}

const requestHeaders = canonicalRequestHeaders;

const fieldForDecision: Readonly<Record<string, string>> = {
  'product-direction': 'product-direction',
  'primary-user': 'primary-user',
  problem: 'problem',
  'value-proposition': 'value-proposition',
  'core-use-cases': 'core-use-cases',
  'constraints-and-boundaries': 'constraints-and-boundaries',
  'success-signals': 'success-signals',
  'open-decisions': 'open-decisions',
};

const stepLabel = (arena: Arena): string =>
  ({
    Brainstorm: 'plan',
    System: 'structure',
    Design: 'design',
    Product: 'preview',
    Export: 'export',
  })[arena];

const json = async (response: Response): Promise<Record<string, unknown>> => {
  const value: unknown = await response.json();
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
};

const acceptedSnapshotFor = (record: WebWorkspaceRecord) => {
  const arena = record.project.arenas[record.arena];
  return (
    arena.acceptedSnapshots.find((snapshot) => snapshot.id === arena.currentAcceptedSnapshotId) ??
    null
  );
};

const success = () => ({ ok: true as const });
const failure = (message: string) => ({ ok: false as const, error: { message } });

/**
 * The typecheck's own report, one problem per line it names: "src/App.tsx
 * (38,14): error TS2322: ..." becomes a problem on src/App.tsx, so the
 * Problems panel can list it and open the file. Output that names no file is
 * kept whole, as one problem on the project.
 */
export const typecheckDiagnostics = (output: string): SourceDiagnostic[] => {
  const problems = output.split(/\r?\n/u).flatMap((line): SourceDiagnostic[] => {
    const match = /^\s*(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.+)$/u.exec(line);
    if (match === null) return [];
    const [, file = '', row = '', column = '', severity = 'error', code = '', text = ''] = match;
    return [
      {
        severity: severity === 'warning' ? 'warning' : 'error',
        file: file.trim(),
        message: `${text.trim()} (${code}, line ${row}:${column})`,
      },
    ];
  });
  return problems.length > 0 ? problems : [{ severity: 'error', file: 'Project', message: output }];
};

export class WebWorkspaceController {
  private readonly records = new Map<Arena, WebWorkspaceRecord>();
  private readonly listeners = new Set<() => void>();
  private readonly mutationQueues = new Map<Arena, Promise<void>>();

  public constructor(public readonly projectId: string) {}

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  public get = (arena: Arena): WebWorkspaceRecord | null => this.records.get(arena) ?? null;

  public currentProject = (): WebWorkspaceRecord['project'] | undefined =>
    [...this.records.values()].reduce<WebWorkspaceRecord | undefined>(
      (latest, record) =>
        latest === undefined || record.canonicalRevision > latest.canonicalRevision
          ? record
          : latest,
      undefined,
    )?.project;

  public load = async (): Promise<void> => {
    // Keep the first authority handshake deterministic during cold Next route compilation.
    for (const arena of ['Brainstorm', 'System', 'Design', 'Product', 'Export'] as const)
      await this.loadArena(arena);
    this.notify();
  };

  public loadArena = async (arena: Arena): Promise<void> => {
    let lastError = new Error(`The ${stepLabel(arena)} step could not be loaded.`);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let retryable = true;
      try {
        const response = await fetch(
          `/api/projects/${encodeURIComponent(this.projectId)}/workspace/${arena}`,
          { headers: requestHeaders(), cache: 'no-store' },
        );
        // A 404 here means the workspace route did not answer for this
        // project yet, not that the project is gone -- the person is already
        // in it. Both that and a server error are worth another attempt.
        retryable = response.status >= 500 || response.status === 404;
        const body = await json(response);
        if (!response.ok || body.success !== true)
          throw new Error(
            this.errorMessage(body, `The ${stepLabel(arena)} step could not be loaded.`),
          );
        const record = body as unknown as WebWorkspaceRecord;
        const latest = this.records.get(arena);
        if (latest === undefined || latest.canonicalRevision <= record.canonicalRevision) {
          this.records.set(arena, record);
          this.notify();
        }
        return;
      } catch (error: unknown) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (!retryable || attempt === 2) throw lastError;
        await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
    throw lastError;
  };

  public loadConversation = async (): Promise<readonly ProductPalConversationTurnV1[]> => {
    let lastError = new Error('Assistant conversation could not be loaded.');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let retryable = true;
      try {
        const response = await fetch(
          `/api/projects/${encodeURIComponent(this.projectId)}/product-pal/turns`,
          { headers: requestHeaders(), cache: 'no-store' },
        );
        retryable = response.status >= 500;
        const body = await json(response);
        if (!response.ok || body.success !== true || !Array.isArray(body.conversation))
          throw new Error(this.errorMessage(body, 'Assistant conversation could not be loaded.'));
        return body.conversation as ProductPalConversationTurnV1[];
      } catch (error: unknown) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (!retryable || attempt === 2) throw lastError;
        await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
    throw lastError;
  };

  public mutate = async (
    arena: Arena,
    path: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<boolean> => {
    const result = await this.mutateResult(arena, path, body);
    return result.ok;
  };

  public mutateResult = async (
    arena: Arena,
    path: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly ok: boolean; readonly body: Record<string, unknown> }> => {
    const run = async () => {
      const current = this.get(arena);
      const response = await fetch(`/api/projects/${encodeURIComponent(this.projectId)}${path}`, {
        method: 'POST',
        headers: requestHeaders(),
        body: JSON.stringify({
          ...body,
          expectedWorkingRevision: body.expectedWorkingRevision ?? current?.workingRevision ?? 0,
          workspaceFingerprint: body.workspaceFingerprint ?? current?.workspaceFingerprint,
        }),
        redirect: 'error',
      });
      const result = await json(response);
      await this.loadArena(arena).catch(() => undefined);
      return { ok: response.ok && result.success === true, body: result };
    };
    const queued = (this.mutationQueues.get(arena) ?? Promise.resolve()).then(run, run);
    this.mutationQueues.set(
      arena,
      queued.then(
        () => undefined,
        () => undefined,
      ),
    );
    return queued;
  };

  /** Reads through a command route without queueing behind saves or reloading the arena. */
  public queryResult = async (
    arena: Arena,
    path: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly ok: boolean; readonly body: Record<string, unknown> }> => {
    const response = await fetch(`/api/projects/${encodeURIComponent(this.projectId)}${path}`, {
      method: 'POST',
      headers: requestHeaders(),
      body: JSON.stringify({
        ...body,
        expectedWorkingRevision: this.get(arena)?.workingRevision ?? 0,
      }),
      redirect: 'error',
    });
    const result = await json(response);
    return { ok: response.ok && result.success === true, body: result };
  };

  /** What a browser on the server's side sees of the running app. */
  public observeRunningApp = async (): Promise<AppObservation | null> => {
    const { ok, body } = await this.queryResult('Product', '/commands/prototype', {
      action: 'observe',
    });
    return ok ? (body.data as unknown as AppObservation) : null;
  };

  public checkpoint = async (
    arena: Arena,
    advance = false,
    action: 'accept' | 'reopen' = 'accept',
    targetArena?: Arena,
    expectedWorkingRevision?: number,
  ): Promise<boolean> => {
    const current = this.get(arena);
    const body = {
      arena,
      action,
      advance,
      expectedWorkingRevision: expectedWorkingRevision ?? current?.workingRevision ?? 0,
      ...(targetArena === undefined ? {} : { targetArena }),
    };
    const response = await fetch(
      `/api/projects/${encodeURIComponent(this.projectId)}/checkpoints`,
      { method: 'POST', headers: requestHeaders(), body: JSON.stringify(body), redirect: 'error' },
    );
    const result = await json(response);
    if (response.ok && result.success === true) await this.load();
    return response.ok && result.success === true;
  };

  private notify = (): void => {
    for (const listener of this.listeners) listener();
  };

  private errorMessage = (body: Record<string, unknown>, fallback: string): string => {
    const error = body.error;
    return error !== null &&
      typeof error === 'object' &&
      !Array.isArray(error) &&
      typeof (error as { readonly message?: unknown }).message === 'string'
      ? (error as { readonly message: string }).message
      : fallback;
  };
}

/**
 * The snapshot shapes this facade produces, one per arena.
 *
 * The canonical server validates every payload before returning it, so this
 * boundary's job is to present that validated JSON under the arena contract the
 * components render against.
 */
type WebSnapshot =
  | BrainstormSessionSnapshot
  | SystemSessionSnapshot
  | DesignSessionSnapshot
  | ProductSessionSnapshot
  | ExportSessionSnapshot;

interface WebFileHandle {
  readonly createWritable: () => Promise<{
    readonly write: (content: string) => Promise<void>;
    readonly close: () => Promise<void>;
  }>;
}

interface WebDirectoryHandle {
  readonly getDirectoryHandle: (
    name: string,
    options?: { readonly create?: boolean },
  ) => Promise<WebDirectoryHandle>;
  readonly getFileHandle: (
    name: string,
    options?: { readonly create?: boolean },
  ) => Promise<WebFileHandle>;
  /** What the folder holds. Absent in browsers that cannot list one. */
  readonly entries?: () => AsyncIterable<[string, WebDirectoryHandle & { readonly kind: string }]>;
}

/**
 * Presentation facade for the desktop arena components. It has no authority of its own:
 * it only holds the latest server response and forwards commands to WebWorkspaceController.
 */
export class WebArenaSessionFacade<TSnapshot extends WebSnapshot = WebSnapshot> {
  private snapshotValue: TSnapshot;
  private outcome = 'Ready.';
  private error: string | null = null;
  private packageValue: ExportPackage | null = null;
  private diagnosticsValue: ProductSessionSnapshot['diagnostics'] = [];
  private sourceDrafts = new Map<string, { readonly content: string; readonly base: string }>();
  private sourceTimer: ReturnType<typeof setTimeout> | undefined;
  private sourceFlush: Promise<boolean> | undefined;
  private sourceSaveError: string | null = null;
  private sourceGeneration = 0;
  private verification: PrototypeVerification = 'not-checked';
  private checkedSource: { readonly generation: number; readonly fingerprint: string } | null =
    null;
  private accepting = false;
  private checkProfile: CheckProfile = 'types';
  private checkSteps: readonly CheckStep[] = [];
  private requirements: RequirementCoverage | null = null;
  private previewRequest = 0;
  private appPreviewStatus: AppPreviewStatus = 'idle';
  private previewAddress: string | null = null;
  private previewError: string | null = null;
  private previewFingerprint: string | null = null;
  private regenerationValue: RegenerationOutcome | null = null;

  public constructor(
    public readonly arena: Arena,
    private readonly controller: WebWorkspaceController,
  ) {
    const empty = controller.get(arena);
    this.snapshotValue = this.buildSnapshot(empty);
    controller.subscribe(this.refreshFromAuthority);
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  public getSnapshot = (): TSnapshot => this.snapshotValue;

  public initialize = (): void => {
    // Starting an arena is a real canonical mutation the server owns: it
    // derives this arena's opening work from whatever the person accepted
    // upstream. Brainstorm has no predecessor, so it only reloads.
    if (this.arena !== 'System' && this.arena !== 'Design' && this.arena !== 'Product') {
      void this.controller
        .loadArena(this.arena)
        .catch((error: unknown) => this.captureError(error));
      return;
    }
    void this.controller
      .mutateResult(this.arena, '/commands/start', { arena: this.arena })
      .then((result) => {
        if (!result.ok)
          this.captureError(
            new Error(
              typeof result.body.error === 'object' &&
              result.body.error !== null &&
              'message' in result.body.error
                ? String((result.body.error as { message: unknown }).message)
                : `The ${stepLabel(this.arena)} step could not be started.`,
            ),
          );
      })
      .catch((error: unknown) => this.captureError(error));
  };

  /**
   * Desktop Product Pal seeds an in-memory instruction record before starting a turn.
   * The web flow persists that instruction through the Product Pal turns route, so this
   * compatibility hook intentionally has no second write side effect.
   */
  public recordInstruction = (_messageId: string, _text: string): void => undefined;

  public getProject = (): ProductProject => {
    const project = this.controller.get(this.arena)?.project;
    if (project === undefined) throw new Error('Your workspace is still loading.');
    return project;
  };

  public ensureArenaEditable = (arena: Arena): boolean =>
    this.controller.get(arena)?.project.activeArena === arena;

  public refreshFromAuthority = (): void => {
    this.snapshotValue = this.buildSnapshot(this.controller.get(this.arena));
    for (const listener of this.listeners) listener();
  };

  public applyManual = (
    command: Readonly<Record<string, unknown>> | string,
    value?: string,
    status?: string,
  ): { ok: boolean } => {
    if (this.arena === 'Brainstorm' && typeof command === 'string') {
      if (
        status !== undefined &&
        status !== 'Confirmed' &&
        status !== 'Rejected' &&
        status !== 'Unresolved'
      )
        return this.reject('That plan state is not available.');
      return this.applyBrainstorm(command, value ?? '', status);
    }
    if (!this.isRecord(command)) return this.reject('That change is not available here.');
    if (this.arena === 'System') {
      const type = command.type;
      if (type === 'update-system-element' && typeof command.elementId === 'string') {
        void this.track(
          this.send('System', '/commands/system', {
            action: 'patch',
            targetId: command.elementId,
            changes: command.element,
          }),
        );
        return this.pending('Saving the structure…');
      }
      if (type === 'relate-system-elements' && this.isRecord(command.relationship)) {
        const relationship = command.relationship;
        const from = this.isRecord(relationship.from) ? relationship.from.id : undefined;
        const to = this.isRecord(relationship.to) ? relationship.to.id : undefined;
        if (typeof from === 'string' && typeof to === 'string') {
          void this.track(
            this.send('System', '/commands/system', {
              action: 'connect',
              sourceId: from,
              targetId: to,
              relationship: relationship.relationshipType,
              label: relationship.name,
            }),
          );
          return this.pending('Saving the connection…');
        }
      }
      if (type === 'remove-system-element' && typeof command.elementId === 'string') {
        void this.track(
          this.send('System', '/commands/system', {
            action: 'remove',
            targetId: command.elementId,
          }),
        );
        return this.pending('Removing the part…');
      }
      if (type === 'create-system-element') {
        if (!this.isRecord(command.element)) return this.reject('Choose a valid part to add.');
        void this.track(
          this.send('System', '/commands/system', {
            action: 'create',
            element: command.element,
          }),
        );
        return this.pending('Adding the part…');
      }
    }
    if (this.arena === 'Design') {
      const type = command.type;
      if (type === 'add-node' && this.isRecord(command.node)) {
        const nodeStyle = this.designStyleFor(command.node);
        void this.track(
          this.send('Design', '/commands/design', {
            action: 'create',
            kind: this.designKind(command.node.kind),
            parentId: command.node.parentId ?? undefined,
            name: command.node.label,
            text: command.node.text,
            frame: {
              x: command.node.x,
              y: command.node.y,
              width: command.node.width,
              height: command.node.height,
            },
            ...(Object.keys(nodeStyle).length === 0 ? {} : { style: nodeStyle }),
          }),
        );
        return this.pending('Saving the screen change…');
      }
      if (type === 'update-node' || type === 'move-node' || type === 'resize-node') {
        if (typeof command.nodeId !== 'string') return this.reject('Choose something to change.');
        const changes = { ...command };
        delete changes.type;
        delete changes.nodeId;
        void this.track(
          this.send('Design', '/commands/design', {
            action: 'patch',
            targetId: command.nodeId,
            changes: this.designChangesFor(command.patch ?? changes),
          }),
        );
        return this.pending('Saving the screen change…');
      }
      if (type === 'remove-node' && typeof command.nodeId === 'string') {
        void this.track(
          this.send('Design', '/commands/design', {
            action: 'remove',
            targetId: command.nodeId,
          }),
        );
        return this.pending('Removing the screen item…');
      }
      if (type === 'add-screen' && this.isRecord(command.screen)) {
        const name = command.screen.name;
        const route = command.screen.route;
        if (typeof name !== 'string' || typeof route !== 'string')
          return this.reject('Give the screen a name and route.');
        void this.track(
          this.send('Design', '/commands/design', { action: 'create-screen', name, route }),
        );
        return this.pending('Adding the screen…');
      }
    }
    return this.reject('That change is not available here.');
  };

  public apply = (command: Readonly<Record<string, unknown>>): { ok: boolean } =>
    this.applyManual(command);

  public applyBrainstorm = (
    decisionId: string,
    value: string,
    status?: 'Confirmed' | 'Rejected' | 'Unresolved',
  ): { ok: boolean } => {
    const field = fieldForDecision[decisionId];
    if (field === undefined) return this.reject('That plan item is not available.');
    void this.track(
      this.send('Brainstorm', '/commands/brainstorm', {
        action: 'update',
        field,
        value,
        ...(status === undefined ? {} : { status }),
      }),
    );
    return this.pending('Saving the plan change…');
  };

  public applyDiscovery = (request: Readonly<Record<string, unknown>>): { ok: boolean } => {
    if (this.arena !== 'Brainstorm') return this.reject('That change is not available here.');
    void this.track(
      this.controller
        .mutateResult('Brainstorm', '/commands/brainstorm', { ...request, action: 'discovery' })
        .then(({ ok, body }) => {
          // The server says what is wrong in words the person can act on, so pass them on.
          const message = this.isRecord(body.error) ? body.error.message : undefined;
          this.error = ok
            ? null
            : typeof message === 'string'
              ? message
              : 'That change could not be saved.';
          this.outcome = ok ? 'Change saved.' : 'Nothing changed.';
          return ok;
        })
        .catch((error: unknown) => {
          this.captureError(error);
          return false;
        }),
    );
    return this.pending('Saving the plan change…');
  };

  public keepParts = (partIds: readonly string[]): { ok: boolean } => {
    if (this.arena !== 'System') return this.reject('That change is not available here.');
    void this.track(this.send('System', '/commands/system', { action: 'review', partIds }));
    return this.pending('Saving the structure…');
  };

  /**
   * Product Pal's desktop component calls this method for user-directed tool actions.
   * Keep the web adapter on the same command boundary while retaining the server as
   * the source of truth for revisions and persistence.
   */
  public applyUserDirected = (...args: readonly unknown[]): { ok: boolean } => {
    if (this.arena === 'Brainstorm') {
      const decisionId = args[1];
      const value = args[2];
      if (typeof decisionId !== 'string' || typeof value !== 'string')
        return this.reject('That plan change was not understood.');
      return this.applyBrainstorm(decisionId, value);
    }
    const operation = this.arena === 'System' ? args[1] : args[0];
    return this.isRecord(operation)
      ? this.applyManual(operation)
      : this.reject('That change was not understood.');
  };

  /**
   * Creates, renames or deletes app files through the save command. The
   * operations name the bytes they replace, so a stale tree is refused, and
   * unsaved editor text is flushed first so that each base names what is shown.
   */
  public applyWorkspaceOperations = async (
    operations: readonly WorkspaceOperation[],
  ): Promise<{ ok: boolean }> => {
    if (operations.length === 0) return this.reject('Choose a file change to save.');
    if (!this.canCheckpoint()) return this.reject('Wait for the current preview save.');
    this.sourceGeneration += 1;
    this.pending('Saving app files…');
    const work = async (): Promise<boolean> => {
      try {
        if (this.hasSourceDrafts() && !(await this.flushSourceEdits())) return false;
        const result = await this.controller.mutateResult('Product', '/commands/prototype', {
          action: 'save',
          operations,
        });
        if (!result.ok) {
          const error = this.isRecord(result.body.error) ? result.body.error : null;
          this.error =
            typeof error?.message === 'string' ? error.message : 'The file change was refused.';
          this.outcome = 'Nothing changed.';
          this.refreshFromAuthority();
          return false;
        }
        for (const operation of operations) {
          this.sourceDrafts.delete(operation.path);
          if (operation.type === 'rename') this.sourceDrafts.delete(operation.to);
        }
        if (!this.operationsMatch(operations))
          throw new Error('Source readback did not confirm the change.');
        this.error = null;
        this.outcome = 'App files saved.';
        this.refreshFromAuthority();
        return true;
      } catch (error) {
        this.captureError(error);
        return false;
      }
    };
    return { ok: await this.track(work()) };
  };

  /** Whether the canonical tree already shows every operation's outcome. */
  private operationsMatch = (operations: readonly WorkspaceOperation[]): boolean => {
    const source = new Map(this.canonicalSource().map(({ path, content }) => [path, content]));
    return operations.every((operation) => {
      if (operation.type === 'delete') return !source.has(operation.path);
      if (operation.type === 'rename')
        return (
          !source.has(operation.path) &&
          source.has(operation.to) &&
          (operation.content === undefined || source.get(operation.to) === operation.content)
        );
      return source.get(operation.path) === operation.content;
    });
  };

  public applyUserDirectedSourceSet = async (
    changes: readonly unknown[],
    expectedWorkingRevision?: number,
  ): Promise<{ ok: boolean }> => {
    const files = changes.flatMap((change) =>
      this.isRecord(change) && typeof change.path === 'string' && typeof change.content === 'string'
        ? [{ path: change.path, patch: change.content }]
        : [],
    );
    if (files.length !== changes.length || files.length === 0)
      return this.reject('The app file changes were not understood.');
    if (!this.canCheckpoint()) return this.reject('Wait for the current preview save.');
    this.sourceGeneration += 1;
    this.pending('Saving app files…');
    return { ok: await this.track(this.replaceSources(files, expectedWorkingRevision)) };
  };

  public applyUserDirectedSourceChange = (
    path?: string,
    content?: string,
    expectedWorkingRevision?: number,
  ): Promise<{ ok: boolean }> =>
    this.applyUserDirectedSourceSet([{ path, content }], expectedWorkingRevision);

  public hasUnsavedSource = (): boolean =>
    this.sourceDrafts.size > 0 || this.sourceFlush !== undefined || this.inflight.size > 0;

  private hasSourceDrafts = (): boolean => this.sourceDrafts.size > 0;

  public canCheckpoint = (): boolean => !this.hasUnsavedSource() && !this.accepting;

  public checkpointProduct = async (revision: number, advance: boolean): Promise<boolean> => {
    if (!this.canCheckpoint()) return false;
    this.accepting = true;
    this.refreshFromAuthority();
    try {
      return await this.controller.checkpoint('Product', advance, 'accept', undefined, revision);
    } finally {
      this.accepting = false;
      this.refreshFromAuthority();
    }
  };

  public acceptSnapshot = (): { ok: boolean } => {
    const revision = this.controller.get(this.arena)?.workingRevision;
    const step = stepLabel(this.arena);
    if (revision === undefined || this.accepting)
      return failure(`The ${step} is not ready to save.`);
    if (this.arena === 'Product' && this.hasUnsavedSource())
      return this.reject('Wait for the app files to save, then review and save the preview.');
    this.accepting = true;
    void Promise.all([...this.inflight])
      .then((results) =>
        results.every(Boolean)
          ? this.controller.checkpoint(this.arena, false, 'accept', undefined, revision)
          : false,
      )
      .then(async (ok) => {
        if (ok) {
          this.error = null;
          // Confirming the export files is not writing them ("Export saved.").
          this.outcome =
            this.arena === 'Export'
              ? 'Export files confirmed.'
              : `${step.charAt(0).toUpperCase()}${step.slice(1)} saved.`;
        } else {
          // Only what the person has seen is ever saved: a step that moved
          // underneath (an edit still landing, Product Pal's change) is
          // reloaded and shown, never accepted sight unseen.
          await this.controller.loadArena(this.arena).catch(() => undefined);
          this.error = `The ${step} changed while it was being saved, so nothing was saved. Look it over and save again.`;
          this.outcome = 'Nothing changed.';
        }
        this.refreshFromAuthority();
      })
      .catch((error: unknown) => this.captureError(error))
      .finally(() => {
        this.accepting = false;
        this.refreshFromAuthority();
      });
    return this.pending(`Saving the ${step}…`);
  };

  /**
   * SystemWorkspace is shared with the desktop renderer and calls this hook
   * before the shell performs the canonical web checkpoint. Keep the hook
   * side-effect free here so the web path cannot double-commit the reopen.
   */
  public reopenBrainstorm = (): { ok: boolean } =>
    this.arena === 'System'
      ? this.pending('Reopening the plan…')
      : this.reject('The plan can only be reopened from the structure step.');

  public continueToSystem = (): boolean => this.continueFrom('Brainstorm', 'System');
  public continueToDesign = (): boolean => this.continueFrom('System', 'Design');
  public continueToProduct = (): boolean => this.continueFrom('Design', 'Product');
  public continueToExport = (): boolean => this.continueFrom('Product', 'Export');

  public stageSourceEdit = (path: string, content: string): void => {
    const draft = this.sourceDrafts.get(path);
    const base = draft?.base ?? this.canonicalSource().find((file) => file.path === path)?.content;
    if (base === undefined || content === (draft?.content ?? base)) return;
    this.sourceGeneration += 1;
    if (content === base && this.sourceFlush === undefined) this.sourceDrafts.delete(path);
    else this.sourceDrafts.set(path, { content, base });
    clearTimeout(this.sourceTimer);
    this.sourceTimer = this.hasSourceDrafts()
      ? setTimeout(() => {
          this.sourceTimer = undefined;
          void this.flushSourceEdits();
        }, 450)
      : undefined;
    if (!this.hasSourceDrafts()) this.sourceSaveError = null;
    this.refreshFromAuthority();
  };

  public flushSourceEdits = (): Promise<boolean> => {
    clearTimeout(this.sourceTimer);
    this.sourceTimer = undefined;
    if (this.sourceFlush !== undefined) return this.sourceFlush;
    if (!this.hasSourceDrafts()) return Promise.resolve(true);
    const work = this.saveDrafts().finally(() => {
      this.sourceFlush = undefined;
      this.refreshFromAuthority();
    });
    this.sourceFlush = work;
    this.refreshFromAuthority();
    return work;
  };

  public runChecks = (): { ok: boolean } => {
    if (this.accepting) return failure('Wait for the current preview save.');
    if (this.verification === 'running') return failure('App checks are already running.');
    // Run checks flushes queued drafts. A failed save stays visible and must be retried explicitly.
    if (this.sourceSaveError !== null)
      return this.reject('Save the app files before running checks.');
    this.verification = 'running';
    this.requirements = null;
    this.diagnosticsValue = [];
    const plan = this.planChecks(this.controller.get('Product'));
    this.checkProfile = plan.checkProfile;
    this.checkSteps = plan.steps;
    this.pending('Running app checks…');
    void this.runProductChecks();
    return success();
  };

  /**
   * Promotes a change Product Pal already prepared in the working sandbox.
   *
   * The promotion is the one the canonical server handed back when it patched
   * the working tree, so nothing about which change is being applied comes
   * from the page.
   */
  public promoteSourceChange = async (promotion: unknown): Promise<{ ok: boolean }> => {
    if (!this.canCheckpoint()) return this.reject('Wait for the current preview save.');
    this.sourceGeneration += 1;
    const work = async () => {
      try {
        const promoted = await this.controller.mutateResult('Product', '/commands/prototype', {
          action: 'promote',
          promotion,
        });
        this.error = promoted.ok ? null : 'The change could not be applied.';
        this.outcome = promoted.ok ? 'Change applied.' : 'Nothing changed.';
        this.refreshFromAuthority();
        return promoted.ok;
      } catch (error) {
        this.captureError(error);
        return false;
      }
    };
    return { ok: await this.track(work()) };
  };
  /**
   * Starts, restarts or stops the running app. The server installs, builds and
   * waits for the app to answer, so a start can take minutes. A stop supersedes
   * a start that is still waiting: the start's late answer is then ignored.
   */
  public startAppPreview = (action: 'start' | 'restart' | 'stop'): { ok: boolean } => {
    const busy = this.appPreviewStatus === 'starting' || this.appPreviewStatus === 'stopping';
    if (action !== 'stop' && busy) return this.reject('The app is already starting.');
    if (
      action === 'stop' &&
      (this.appPreviewStatus === 'idle' || this.appPreviewStatus === 'ended')
    )
      return this.reject('The app is not running.');
    if (action !== 'stop' && this.hasUnsavedSource())
      return this.reject('Save the app files before starting the app.');
    const request = ++this.previewRequest;
    const before = this.appPreviewStatus;
    this.appPreviewStatus = action === 'stop' ? 'stopping' : 'starting';
    this.previewError = null;
    if (action === 'stop') {
      this.stopApp(request, before === 'unknown' ? before : 'failed');
      return success();
    }
    this.previewFingerprint = this.controller.get('Product')?.sourceFingerprint ?? null;
    this.refreshFromAuthority();
    const ask = () =>
      this.controller.mutateResult('Product', '/commands/prototype', {
        action: 'preview',
        previewAction: action,
      });
    void ask()
      .then((result) => {
        // Refused because this page was behind: something else saved source. The refusal brought
        // the page up to date, and starting an app changes nothing, so ask once more.
        const error = this.isRecord(result.body.error) ? result.body.error : {};
        if (
          result.ok ||
          request !== this.previewRequest ||
          !String(error.code).startsWith('STALE_')
        )
          return result;
        this.previewFingerprint = this.controller.get('Product')?.sourceFingerprint ?? null;
        return ask();
      })
      .then((result) => {
        if (request !== this.previewRequest) {
          // It was stopped meanwhile. A start that finished all the same must not be hidden.
          if (result.ok && this.appPreviewStatus === 'idle') void this.findRunningApp();
          return;
        }
        const data = this.isRecord(result.body.data) ? result.body.data : {};
        const address = result.ok ? appPreviewUrl(data.url) : null;
        if (address === null || data.ready === false) {
          this.appPreviewStatus = 'failed';
          this.previewAddress = null;
          this.previewError =
            (result.ok ? null : errorMessageOf(result.body)) ??
            'The app started but did not answer. Check the app source and try again.';
          this.outcome = 'The app did not start.';
          return;
        }
        this.appPreviewStatus = 'running';
        this.previewAddress = address;
        this.outcome = 'App running.';
      })
      .catch(() => {
        if (request !== this.previewRequest) return;
        this.appPreviewStatus = 'failed';
        this.previewError = 'The app could not be reached. Try again.';
        this.outcome = 'The app did not start.';
      })
      .finally(() => this.refreshFromAuthority());
    return success();
  };

  /**
   * Stopping changes nothing in the project, so it is not queued behind saves or behind the
   * start it may be cancelling, and it works from Export and from a page that is behind.
   */
  private stopApp = (request: number, otherwise: 'unknown' | 'failed'): void => {
    this.refreshFromAuthority();
    const notStopped = (reason: string | null) => {
      // It may well still run, so the page goes on offering to stop it.
      this.appPreviewStatus = this.previewAddress === null ? otherwise : 'running';
      this.previewError = reason ?? 'The app did not stop. Try again.';
      this.outcome = 'The app did not stop.';
    };
    void this.controller
      .queryResult('Product', '/commands/prototype', { action: 'preview', previewAction: 'stop' })
      .then((result) => {
        if (request !== this.previewRequest) return;
        if (!result.ok) {
          notStopped(errorMessageOf(result.body));
          return;
        }
        this.appPreviewStatus = 'idle';
        this.previewAddress = null;
        const data = this.isRecord(result.body.data) ? result.body.data : {};
        this.previewError = typeof data.note === 'string' ? data.note : null;
        this.outcome = 'App stopped.';
      })
      .catch(() => {
        if (request === this.previewRequest) notStopped(null);
      })
      .finally(() => this.refreshFromAuthority());
  };

  /**
   * An app outlives the page that started it. A page that is reloaded, or that is on a later
   * step, asks what runs, so the person can still stop it. When the server cannot say, a page
   * that shows an app goes on showing it, and one that does not offers to stop it all the same.
   */
  public findRunningApp = async (): Promise<void> => {
    const status = this.appPreviewStatus;
    if (status === 'starting' || status === 'stopping' || status === 'preparing') return;
    const request = this.previewRequest;
    const result = await this.controller
      .queryResult('Product', '/commands/prototype', { action: 'preview', previewAction: 'status' })
      .catch(() => null);
    if (result?.ok !== true || request !== this.previewRequest) return;
    const data = this.isRecord(result.body.data) ? result.body.data : {};
    const address = data.status === 'running' ? appPreviewUrl(data.url) : null;
    if (address !== null) {
      this.appPreviewStatus = 'running';
      this.previewAddress = address;
      this.previewFingerprint =
        typeof data.sourceFingerprint === 'string' ? data.sourceFingerprint : null;
    } else if (data.status === 'unknown') {
      if (status === 'running') return;
      this.appPreviewStatus = 'unknown';
      this.previewError = typeof data.reason === 'string' ? data.reason : null;
    } else if (data.status === 'stopped' && this.appPreviewStatus === 'unknown') {
      this.appPreviewStatus = 'idle';
      this.previewError = null;
    } else if (data.status === 'stopped' && this.appPreviewStatus === 'running') {
      this.appPreviewStatus = 'ended';
      this.previewAddress = null;
      this.previewError = 'The app is no longer running. Start it again to keep trying it.';
    } else return;
    this.refreshFromAuthority();
  };

  /** Sets this computer up to run apps, because the person asked, then starts the app. */
  public setUpComputer = (): { ok: boolean } => {
    if (this.appPreviewStatus === 'preparing') return this.reject('The setup is already running.');
    const request = ++this.previewRequest;
    this.appPreviewStatus = 'preparing';
    this.previewError = null;
    this.refreshFromAuthority();
    void this.controller
      .queryResult('Product', '/commands/prototype', { action: 'prepare-computer' })
      .then((result) => {
        if (request !== this.previewRequest) return;
        this.appPreviewStatus = result.ok ? 'idle' : 'failed';
        this.previewError = result.ok
          ? null
          : (errorMessageOf(result.body) ?? 'The setup did not finish. Try again.');
        this.outcome = result.ok ? 'This computer is ready to run apps.' : 'Setup did not finish.';
        if (result.ok) this.startAppPreview('start');
      })
      .catch(() => {
        if (request !== this.previewRequest) return;
        this.appPreviewStatus = 'failed';
        this.previewError = 'The setup did not finish. Try again.';
      })
      .finally(() => this.refreshFromAuthority());
    return success();
  };

  private previewCheck: Promise<void> | undefined;

  /**
   * The app can end without this page asking: saving source replaces the sandbox it ran
   * in, it can crash, and it has a time limit. The page must not go on calling it running.
   * No answer, or one that cannot say, changes nothing. Asking opens no sandbox.
   */
  public checkAppPreview = (): Promise<void> => {
    if (this.appPreviewStatus !== 'running') return Promise.resolve();
    const request = this.previewRequest;
    const superseded = () => request !== this.previewRequest || this.appPreviewStatus !== 'running';
    this.previewCheck ??= this.controller
      .queryResult('Product', '/commands/prototype', { action: 'preview', previewAction: 'status' })
      .then(async (result) => {
        const data = this.isRecord(result.body.data) ? result.body.data : {};
        if (!result.ok || data.status !== 'stopped' || superseded()) return;
        // This page can be behind: something else may have saved source, which ends the app.
        await this.controller.loadArena('Product').catch(() => undefined);
        if (superseded()) return;
        const changed =
          this.previewFingerprint !== (this.controller.get('Product')?.sourceFingerprint ?? null);
        this.appPreviewStatus = 'ended';
        this.previewAddress = null;
        this.previewError = changed
          ? 'The source changed, so the app that was running was stopped. Start it again to see the change.'
          : data.crashed === true
            ? 'The app stopped because of an error. Start it again, or run checks to find the problem.'
            : 'The app is no longer running. Start it again to keep trying it.';
        this.outcome = 'The app stopped.';
        this.refreshFromAuthority();
      })
      .catch(() => undefined)
      .finally(() => {
        this.previewCheck = undefined;
      });
    return this.previewCheck;
  };

  /** Rebuilds the app from the approved System and Design, keeping hand edits that conflict. */
  public regenerateProduct = async (): Promise<{ ok: boolean }> => {
    if (!this.canCheckpoint()) return this.reject('Wait for the current preview save.');
    this.pending('Rebuilding the app from the approved plan…');
    const work = async (): Promise<boolean> => {
      try {
        const result = await this.controller.mutateResult('Product', '/commands/prototype', {
          action: 'regenerate',
        });
        if (!result.ok) {
          this.error =
            errorMessageOf(result.body) ?? 'The app could not be rebuilt from the approved plan.';
          this.outcome = 'Nothing changed.';
          this.refreshFromAuthority();
          return false;
        }
        const data = this.isRecord(result.body.data) ? result.body.data : {};
        const conflicts = Array.isArray(data.conflicts)
          ? data.conflicts.filter((item): item is string => typeof item === 'string')
          : [];
        const entries = Array.isArray(data.entries) ? data.entries.length : 0;
        this.regenerationValue = { conflicts, entries };
        await this.controller.loadArena('Product');
        this.error = null;
        this.outcome = 'App rebuilt from the approved plan.';
        this.refreshFromAuthority();
        return true;
      } catch (error) {
        this.captureError(error);
        return false;
      }
    };
    return { ok: await this.track(work()) };
  };

  public noop = (): void => undefined;

  public prepare = (
    _expectedRevision?: number,
    profile: 'complete-project' | 'clean-source' = 'complete-project',
  ): { ok: boolean } => {
    void this.controller
      .mutateResult('Export', '/commands/export', {
        action: 'prepare',
        materializationProfile: profile,
      })
      .then((result) => {
        if (!result.ok) {
          this.error = 'The files could not be prepared.';
          this.refreshFromAuthority();
          return;
        }
        const data = result.body.data;
        if (this.isRecord(data)) this.packageValue = data as unknown as ExportPackage;
        this.outcome = 'Files are ready to save.';
        this.error = null;
        this.refreshFromAuthority();
      })
      .catch((error: unknown) => this.captureError(error));
    return this.pending('Preparing the files…');
  };

  public materialize = async (_destination?: string, _overwrite?: boolean): Promise<boolean> => {
    if (this.packageValue === null) {
      this.error = 'Check the export files before saving them.';
      this.refreshFromAuthority();
      return false;
    }
    const destination = _destination?.trim() ?? '';
    if (destination === '') {
      this.error = 'Choose a folder name for the export.';
      this.refreshFromAuthority();
      return false;
    }
    let leftOver: readonly string[] = [];
    try {
      const picker = (
        window as Window & {
          showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<WebDirectoryHandle>;
        }
      ).showDirectoryPicker;
      if (picker === undefined) {
        const blob = new Blob([JSON.stringify(this.packageValue, null, 2)], {
          type: 'application/json',
        });
        const anchor = document.createElement('a');
        anchor.href = URL.createObjectURL(blob);
        anchor.download = `${this.safeDirectoryName(destination)}.vpp-export.json`;
        anchor.click();
        URL.revokeObjectURL(anchor.href);
      } else {
        const root = await picker({ mode: 'readwrite' });
        const target = await root.getDirectoryHandle(this.safeDirectoryName(destination), {
          create: true,
        });
        await this.writeExportFolder(target, this.packageValue.files, _overwrite === true);
        if (_overwrite === true)
          leftOver = await this.filesNotIn(
            target,
            new Set(this.packageValue.files.map(({ path }) => path)),
          );
      }
      this.error = null;
      // Files from an earlier export are the person's now, so they are named and never deleted.
      this.outcome =
        leftOver.length === 0
          ? 'Export saved.'
          : `Export saved. The folder also holds ${leftOver.length} file${leftOver.length === 1 ? '' : 's'} that ${leftOver.length === 1 ? 'is' : 'are'} not part of this app: ${leftOver.slice(0, 5).join(', ')}${leftOver.length > 5 ? ', …' : ''}. Delete ${leftOver.length === 1 ? 'it' : 'them'} if you do not need ${leftOver.length === 1 ? 'it' : 'them'}.`;
      this.refreshFromAuthority();
      return true;
    } catch (error) {
      this.error =
        error instanceof DOMException && error.name === 'AbortError'
          ? 'Export cancelled.'
          : error instanceof Error
            ? error.message
            : 'The export could not be saved.';
      this.refreshFromAuthority();
      return false;
    }
  };

  private readonly inflight = new Set<Promise<boolean>>();

  private track = (work: Promise<boolean>): Promise<boolean> => {
    this.inflight.add(work);
    const settle = () => {
      this.inflight.delete(work);
      this.refreshFromAuthority();
    };
    work.then(settle, settle);
    return work;
  };

  private readonly listeners = new Set<() => void>();

  private send = async (
    arena: Arena,
    path: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<boolean> => {
    try {
      const ok = await this.controller.mutate(arena, path, body);
      this.error = ok ? null : 'That change could not be saved.';
      this.outcome = ok ? 'Change saved.' : 'Nothing changed.';
      this.refreshFromAuthority();
      return ok;
    } catch (error) {
      this.captureError(error);
      return false;
    }
  };

  private canonicalSource = () =>
    (this.controller.get('Product')?.artifact as unknown as ProductSessionSnapshot['artifact'])
      ?.source?.files ?? [];

  private saveDrafts = async (): Promise<boolean> => {
    this.sourceSaveError = null;
    while (this.hasSourceDrafts()) {
      const current = this.controller.get('Product');
      const canonical = new Map(this.canonicalSource().map(({ path, content }) => [path, content]));
      const batch = [...this.sourceDrafts.entries()].slice(0, 20);
      // A lost response may still have committed. Reconcile each file before retrying.
      for (const [path, draft] of batch) {
        if (canonical.get(path) === draft.content) this.sourceDrafts.delete(path);
      }
      const pending = batch.filter(([path]) => this.sourceDrafts.has(path));
      if (pending.length === 0) continue;
      if (current === null || pending.some(([path, draft]) => canonical.get(path) !== draft.base)) {
        this.sourceSaveError = 'An app file changed elsewhere. Your edits are still in the editor.';
        return false;
      }
      const files = pending.map(([path, draft]) => ({ path, patch: draft.content }));
      const saved = await this.replaceSources(files, current.workingRevision);
      if (!saved && !this.sourceMatches(files)) {
        this.sourceSaveError = 'App files could not be saved. Press Ctrl+S or Cmd+S to retry.';
        return false;
      }
      this.error = null;
      this.outcome = 'App file saved.';
      for (const [path, saved] of pending) {
        const draft = this.sourceDrafts.get(path);
        if (draft === undefined || draft.content === saved.content) this.sourceDrafts.delete(path);
        else this.sourceDrafts.set(path, { content: draft.content, base: saved.content });
      }
    }
    return true;
  };

  private sourceMatches = (files: readonly { readonly path: string; readonly patch: string }[]) => {
    const source = this.canonicalSource();
    return files.every(({ path, patch }) =>
      source.some((file) => file.path === path && file.content === patch),
    );
  };

  private replaceSources = async (
    files: readonly { readonly path: string; readonly patch: string }[],
    expectedWorkingRevision?: number,
  ): Promise<boolean> => {
    try {
      const result = await this.controller.mutateResult('Product', '/commands/prototype', {
        action: 'save',
        files,
        ...(expectedWorkingRevision === undefined ? {} : { expectedWorkingRevision }),
      });
      if (!result.ok) throw new Error('Source edit was rejected.');
      // The editor only releases a draft once the authoritative readback contains it.
      if (!this.sourceMatches(files)) throw new Error('Source readback did not confirm the edit.');
      this.error = null;
      this.outcome = 'App file saved.';
      this.refreshFromAuthority();
      return true;
    } catch {
      await this.controller.loadArena('Product').catch(() => undefined);
      this.error = 'The app file could not be saved.';
      this.outcome = 'Source save could not be confirmed.';
      this.refreshFromAuthority();
      return false;
    }
  };

  /** The checks for this product: a full-stack app gets its tests and build too. */
  private planChecks = (record: WebWorkspaceRecord | null) => {
    const artifact = (record?.artifact ?? null) as unknown as ProductSessionSnapshot['artifact'];
    const paths = (artifact?.source?.files ?? []).map((file) => file.path);
    return checkPlanFor(isFullStackProduct(artifact) ? 'app' : 'v1', paths);
  };

  /**
   * What the stored results say about the source on screen, when this page has run nothing
   * itself. Every check of the plan must have an answer for exactly this source.
   */
  private storedChecks = (record: WebWorkspaceRecord | null) => {
    const planFingerprint = (record?.artifact as unknown as ProductSessionSnapshot['artifact'])
      ?.implementation?.specFingerprint;
    const receipts = (record?.checkReceipts ?? []).filter(
      ({ sourceFingerprint, specFingerprint }) =>
        sourceFingerprint === record?.sourceFingerprint &&
        (specFingerprint ?? null) === (planFingerprint ?? null),
    );
    if (receipts.length === 0) return null;
    const plan = this.planChecks(record);
    const steps = plan.steps
      .filter(({ task }) => task !== 'lock_dependencies' && task !== 'install_dependencies')
      .map((step): CheckStep => {
        const receipt = receipts.find(({ task }) => task === step.task);
        return receipt === undefined || (step.task === 'requirements' && receipt.exitCode === 2)
          ? step
          : { ...step, status: receipt.ok ? 'passed' : 'failed' };
      });
    const verification: PrototypeVerification = steps.some(({ status }) => status === 'failed')
      ? 'failed'
      : steps.every(({ status }) => status === 'passed')
        ? 'passed'
        : 'not-checked';
    return {
      verification,
      steps,
      checkProfile: plan.checkProfile,
      requirements: receipts.find(({ task }) => task === 'requirements')?.requirements ?? null,
    };
  };

  private setCheckStatus = (task: CheckTask, status: CheckStepStatus): void => {
    this.checkSteps = this.checkSteps.map((step) =>
      step.task === task ? { ...step, status } : step,
    );
    this.refreshFromAuthority();
  };

  private runProductChecks = async (): Promise<void> => {
    let generation = this.sourceGeneration;
    let record: WebWorkspaceRecord | null = null;
    try {
      const inflight = [...this.inflight];
      const saved = await this.flushSourceEdits();
      if (!saved || !(await Promise.all(inflight)).every(Boolean) || this.hasUnsavedSource())
        throw new Error('Save the app files before running checks.');
      generation = this.sourceGeneration;
      record = this.controller.get('Product');
      if (record?.sourceFingerprint === undefined)
        throw new Error('The app source is unavailable.');
      // The plan is read again after the save, so it names the files that will be checked.
      const plan = this.planChecks(record);
      this.checkProfile = plan.checkProfile;
      this.checkSteps = plan.steps;
      for (const step of plan.steps) {
        this.setCheckStatus(step.task, 'running');
        const result = await this.controller.mutateResult('Product', '/commands/prototype', {
          action: 'execute',
          task: step.task,
          requireCanonicalSource: true,
          expectedWorkingRevision: record.workingRevision,
          expectedSourceFingerprint: record.sourceFingerprint,
        });
        if (step.task === 'typecheck' && result.ok) await this.controller.loadArena('Product');
        if (
          generation !== this.sourceGeneration ||
          this.controller.get('Product')?.sourceFingerprint !== record.sourceFingerprint
        ) {
          this.setCheckStatus(step.task, 'not-run');
          this.verification = 'stale';
          this.outcome = 'Source changed. Run checks again.';
          return;
        }
        const data = this.isRecord(result.body.data) ? result.body.data : {};
        // The observation says with this code that it could not be made. Nothing is wrong with the app.
        if (result.ok && step.task === 'requirements' && data.exitCode === 2) {
          this.setCheckStatus(step.task, 'not-run');
          this.verification = 'not-checked';
          const reason = typeof data.output === 'string' ? data.output : '';
          this.outcome =
            `The requirements could not be checked here, which says nothing against the app. ${reason}`
              .trim()
              .slice(0, 600);
          return;
        }
        if (!result.ok || data.exitCode !== 0 || data.ok === false || data.timedOut === true) {
          const error = this.isRecord(result.body.error) ? result.body.error : {};
          const message =
            [data.output, error.message]
              .find((value): value is string => typeof value === 'string' && value.trim() !== '')
              ?.trim() ?? CHECK_FALLBACKS[step.task];
          this.setCheckStatus(step.task, 'failed');
          this.diagnosticsValue =
            step.task === 'typecheck'
              ? typecheckDiagnostics(message)
              : [{ severity: 'error', file: 'Project', message }];
          this.verification = 'failed';
          this.outcome = 'App checks found issues.';
          return;
        }
        if (step.task === 'requirements')
          this.requirements = (data.requirements as RequirementCoverage | undefined) ?? null;
        this.setCheckStatus(step.task, 'passed');
      }
      this.verification = 'passed';
      this.error = null;
      this.outcome = 'App checks passed.';
    } catch {
      this.verification = 'failed';
      this.outcome =
        record === null && this.hasUnsavedSource()
          ? 'Save the app files before running checks.'
          : 'The app checks could not run.';
    } finally {
      this.checkedSource =
        record?.sourceFingerprint === undefined
          ? null
          : { generation, fingerprint: record.sourceFingerprint };
      this.refreshFromAuthority();
    }
  };

  private safeDirectoryName = (value: string): string =>
    value.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'VibeProductPal-Export';

  /**
   * Writes a whole export. Without replacement, every clash is found before the
   * first byte is written, so a refused export leaves the folder as it was. A
   * failure after writing has started is reported with how far it got.
   */
  private writeExportFolder = async (
    root: WebDirectoryHandle,
    files: readonly { readonly path: string; readonly content: string }[],
    overwrite: boolean,
  ): Promise<void> => {
    if (!overwrite) {
      const clashes: string[] = [];
      for (const file of files)
        if (await this.exportFileExists(root, file.path)) clashes.push(file.path);
      if (clashes.length > 0)
        throw new Error(
          `The folder already holds ${clashes.length} file${clashes.length === 1 ? '' : 's'} the export would replace, starting with ${clashes[0]}. Nothing was written. Enable replacement or choose another folder.`,
        );
    }
    let written = 0;
    for (const file of files) {
      try {
        await this.writeExportFile(root, file.path, file.content, overwrite);
        written += 1;
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'the file could not be written';
        throw new Error(
          `The export stopped at ${file.path} after writing ${written} of ${files.length} files: ${reason}. The folder is incomplete; save again to finish it.`,
        );
      }
    }
  };

  /** Source files in the folder that this export did not write. Installed and built files are skipped. */
  private filesNotIn = async (
    root: WebDirectoryHandle,
    written: ReadonlySet<string>,
    prefix = '',
  ): Promise<string[]> => {
    if (root.entries === undefined) return [];
    const found: string[] = [];
    for await (const [name, handle] of root.entries()) {
      const path = prefix + name;
      if (handle.kind !== 'directory') {
        if (!written.has(path)) found.push(path);
      } else if (!['node_modules', 'dist', '.git', 'data'].includes(name))
        found.push(...(await this.filesNotIn(handle, written, `${path}/`)));
    }
    return found.sort();
  };

  private exportFileExists = async (root: WebDirectoryHandle, path: string): Promise<boolean> => {
    const parts = path.split('/').filter((part) => part !== '' && part !== '.' && part !== '..');
    const name = parts.pop();
    if (name === undefined) return false;
    let directory = root;
    try {
      for (const part of parts) directory = await directory.getDirectoryHandle(part);
      await directory.getFileHandle(name);
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') return false;
      throw error;
    }
  };

  private writeExportFile = async (
    root: WebDirectoryHandle,
    path: string,
    content: string,
    overwrite: boolean,
  ): Promise<void> => {
    const parts = path.split('/').filter((part) => part !== '' && part !== '.' && part !== '..');
    const name = parts.pop();
    if (name === undefined) throw new Error('The export contains an invalid file path.');
    let directory = root;
    for (const part of parts)
      directory = await directory.getDirectoryHandle(part, { create: true });
    if (!overwrite) {
      try {
        await directory.getFileHandle(name);
        throw new Error(`The export already contains ${path}. Enable replacement to continue.`);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
      }
    }
    const handle = await directory.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(content);
    await writable.close();
  };

  private continueFrom = (arena: Arena, next: Arena): boolean => {
    const current = this.controller.get(arena);
    const state = current?.project.arenas[arena];
    const accepted = state?.acceptedSnapshots.find(
      (snapshot) => snapshot.id === state.currentAcceptedSnapshotId,
    );
    if (
      current === null ||
      state === undefined ||
      current.project.activeArena !== arena ||
      accepted === undefined ||
      accepted.sourceWorkingRevision !== state.workingRevision
    ) {
      this.reject(`Save the ${stepLabel(arena)} before continuing to the ${stepLabel(next)}.`);
      return false;
    }
    return this.pending(`Saving the ${stepLabel(arena)} before opening the ${stepLabel(next)}…`).ok;
  };

  private pending = (message: string): { ok: boolean } => {
    this.outcome = message;
    this.error = null;
    this.refreshFromAuthority();
    return success();
  };

  private acknowledge = (message: string): { ok: boolean } => {
    this.outcome = message;
    this.error = null;
    this.refreshFromAuthority();
    return success();
  };

  private reject = (message: string): { ok: boolean } => {
    this.error = message;
    this.outcome = 'Nothing changed.';
    this.refreshFromAuthority();
    return failure(message);
  };

  private captureError = (_error: unknown): void => {
    this.error = 'The change could not be saved.';
    this.refreshFromAuthority();
  };

  private buildSnapshot = (record: WebWorkspaceRecord | null): TSnapshot => {
    const project = record?.project ?? ({} as ProductProject);
    const artifact = record?.artifact ?? null;
    const acceptedSnapshot = record === null ? null : acceptedSnapshotFor(record);
    if (this.arena === 'Brainstorm') {
      return {
        project,
        payload: (artifact ?? {
          decisions: [],
          directions: [],
          unresolvedItems: [],
          contradictions: [],
        }) as unknown as BrainstormPayload,
        acceptedSnapshot,
        lastOutcome: this.outcome,
        lastError: this.error,
        pendingConfirmation: null,
      } as unknown as TSnapshot;
    }
    if (this.arena === 'System') {
      return {
        project,
        payload: artifact,
        acceptedSnapshot,
        lastOutcome: this.outcome,
        lastError: this.error,
      } as unknown as TSnapshot;
    }
    if (this.arena === 'Design') {
      return {
        project,
        artifact,
        acceptedSnapshot,
        lastOutcome: this.outcome,
        lastError: this.error,
      } as unknown as TSnapshot;
    }
    if (this.arena === 'Product') {
      const checked = this.checkedSource;
      const verification =
        this.verification !== 'running' &&
        checked !== null &&
        (checked.generation !== this.sourceGeneration ||
          checked.fingerprint !== record?.sourceFingerprint)
          ? 'stale'
          : this.verification;
      // Results for this exact source, from before a reload or from Product Pal, beat "unknown".
      const stored =
        verification === 'not-checked' || verification === 'stale'
          ? this.sourceDrafts.size === 0
            ? this.storedChecks(record)
            : null
          : null;
      const known = stored !== null && stored.verification !== 'not-checked' ? stored : null;
      return {
        project,
        artifact,
        runtime: null,
        acceptedSnapshot,
        diagnostics: verification === 'failed' ? this.diagnosticsValue : [],
        verification: known?.verification ?? verification,
        requirements: known === null ? this.requirements : known.requirements,
        canAccept: record !== null && this.canCheckpoint(),
        accepting: this.accepting,
        sourceDrafts: new Map([...this.sourceDrafts].map(([path, draft]) => [path, draft.content])),
        sourceSaveError: this.sourceSaveError,
        checkProfile: known?.checkProfile ?? this.checkProfile,
        checkSteps: known?.steps ?? this.checkSteps,
        appPreview: {
          status: this.appPreviewStatus,
          url: this.previewAddress,
          error: this.previewError,
          outOfDate:
            this.appPreviewStatus === 'running' &&
            this.previewFingerprint !== (record?.sourceFingerprint ?? null),
        },
        regeneration: this.regenerationValue,
        lastOutcome:
          verification === 'stale' && this.outcome.startsWith('App checks')
            ? 'Source changed. Run checks again.'
            : this.outcome,
        lastError: this.error,
      } as unknown as TSnapshot;
    }
    return {
      project,
      package: this.packageValue,
      lastOutcome: this.outcome,
      lastError: this.error,
    } as unknown as TSnapshot;
  };

  private designKind = (kind: unknown): string => {
    if (kind === 'Frame') return 'frame';
    if (kind === 'Text') return 'text';
    if (kind === 'Image') return 'image-placeholder';
    if (kind === 'Button') return 'button';
    if (kind === 'Input') return 'input';
    if (kind === 'Card') return 'card';
    if (kind === 'Navigation') return 'navigation';
    return 'component';
  };

  private designStyleFor = (source: Readonly<Record<string, unknown>>): Record<string, unknown> =>
    Object.fromEntries(
      [
        'color',
        'backgroundColor',
        'fontSize',
        'fontWeight',
        'textAlign',
        'opacity',
        'borderRadius',
        'layout',
        'gap',
        'padding',
        'componentKey',
        'locked',
        'visible',
      ].flatMap((key) => (key in source ? [[key, source[key]]] : [])),
    );

  private designChangesFor = (value: unknown): Readonly<Record<string, unknown>> => {
    const source = this.isRecord(value) ? value : {};
    const styleKeys = [
      'color',
      'backgroundColor',
      'fontSize',
      'fontWeight',
      'textAlign',
      'borderRadius',
      'layout',
      'gap',
      'padding',
      'componentKey',
      'locked',
      'visible',
    ];
    return {
      ...(typeof source.name === 'string'
        ? { name: source.name }
        : typeof source.label === 'string'
          ? { name: source.label }
          : {}),
      ...(typeof source.text === 'string' ? { text: source.text } : {}),
      ...Object.fromEntries(
        ['x', 'y', 'width', 'height', 'opacity', 'visible'].flatMap((key) =>
          key in source ? [[key, source[key]]] : [],
        ),
      ),
      ...Object.fromEntries(
        styleKeys.flatMap((key) => (key in source ? [[key, source[key]]] : [])),
      ),
      ...(this.isRecord(source.action) ? { action: source.action } : {}),
    };
  };

  private isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The canonical arena sessions.
 *
 * One implementation serves every arena in both hosts. Each facade is declared
 * as the arena contract it satisfies, so the shell hands components a typed
 * session rather than casting one into place.
 */
export const makeWebSessions = (controller: WebWorkspaceController) =>
  ({
    brainstorm: new WebArenaSessionFacade<BrainstormSessionSnapshot>('Brainstorm', controller),
    system: new WebArenaSessionFacade<SystemSessionSnapshot>('System', controller),
    design: new WebArenaSessionFacade<DesignSessionSnapshot>('Design', controller),
    product: new WebArenaSessionFacade<ProductSessionSnapshot>('Product', controller),
    exportSession: new WebArenaSessionFacade<ExportSessionSnapshot>('Export', controller),
  }) satisfies ArenaSessions;
