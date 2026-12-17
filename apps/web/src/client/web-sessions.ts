'use client';

import type { ExportPackage } from '@vibeproductpal/application';
import type {
  Arena,
  JsonValue,
  ProductPalSuggestion,
  ProductProject,
} from '@vibeproductpal/domain';
import type { ProductPalConversationTurnV1 } from '@vibeproductpal/contracts';
import { canonicalRequestHeaders } from '../product/platform/canonical-request';
import type {
  ArenaSessions,
  BrainstormPayload,
  BrainstormSessionSnapshot,
  DesignSessionSnapshot,
  ExportSessionSnapshot,
  ProductSessionSnapshot,
  SourceDiagnostic,
  SystemSessionSnapshot,
} from '../product/studio/arena-sessions';

export interface WebWorkspaceRecord {
  readonly project: ProductProject;
  readonly arena: Arena;
  readonly canonicalRevision: number;
  readonly workingRevision: number;
  readonly workspaceFingerprint: string;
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
        this.records.set(arena, body as unknown as WebWorkspaceRecord);
        this.notify();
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

  public applyUserDirectedSourceSet = (
    changes: readonly unknown[],
    _expectedWorkingRevision?: number,
  ): { ok: boolean } => {
    const files = changes.flatMap((change) =>
      this.isRecord(change) && typeof change.path === 'string' && typeof change.content === 'string'
        ? [{ path: change.path, patch: change.content }]
        : [],
    );
    if (files.length !== changes.length || files.length === 0)
      return this.reject('The app file changes were not understood.');
    void this.track(this.replaceSources(files));
    return this.pending('Saving app files…');
  };

  public applyUserDirectedSourceChange = (
    path?: string,
    content?: string,
    _expectedWorkingRevision?: number,
  ): { ok: boolean } => this.editSource(path, content);

  public acceptSnapshot = (): { ok: boolean } => {
    const step = stepLabel(this.arena);
    void Promise.allSettled([...this.inflight])
      .then(() => this.controller.checkpoint(this.arena))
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
      .catch((error: unknown) => this.captureError(error));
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

  public editSource = (path?: string, content?: string): { ok: boolean } => {
    if (typeof path !== 'string' || path.trim() === '' || typeof content !== 'string')
      return this.reject('Choose an app file to change.');
    void this.track(this.replaceSources([{ path, patch: content }]));
    return this.pending('Saving app file…');
  };
  public runChecks = (): { ok: boolean } => {
    void this.runProductChecks();
    return this.pending('Running app checks…');
  };

  /**
   * Promotes a change Product Pal already prepared in the working sandbox.
   *
   * The promotion is the one the canonical server handed back when it patched
   * the working tree, so nothing about which change is being applied comes
   * from the page.
   */
  public promoteSourceChange = async (promotion: unknown): Promise<{ ok: boolean }> => {
    try {
      const promoted = await this.controller.mutateResult('Product', '/commands/prototype', {
        action: 'promote',
        promotion,
      });
      this.error = promoted.ok ? null : 'The change could not be applied.';
      this.outcome = promoted.ok ? 'Change applied.' : 'Nothing changed.';
      this.refreshFromAuthority();
      return { ok: promoted.ok };
    } catch (error) {
      this.captureError(error);
      return { ok: false };
    }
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
        for (const file of this.packageValue.files)
          await this.writeExportFile(target, file.path, file.content, _overwrite === true);
      }
      this.error = null;
      this.outcome = 'Export saved.';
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

  /** Saves still on their way; saving a step waits for them (they are the person's own). */
  private readonly inflight = new Set<Promise<unknown>>();

  private track = (work: Promise<unknown>): Promise<unknown> => {
    this.inflight.add(work);
    const settle = () => this.inflight.delete(work);
    work.then(settle, settle);
    return work;
  };

  private readonly listeners = new Set<() => void>();

  private send = async (
    arena: Arena,
    path: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<void> => {
    try {
      const ok = await this.controller.mutate(arena, path, body);
      if (!ok) {
        this.error = 'That change could not be saved.';
        this.outcome = 'Nothing changed.';
      } else {
        this.error = null;
        this.outcome = 'Change saved.';
      }
      this.refreshFromAuthority();
    } catch (error) {
      this.captureError(error);
    }
  };

  private replaceSources = async (
    files: readonly { readonly path: string; readonly patch: string }[],
  ): Promise<void> => {
    try {
      const patched = await this.controller.mutateResult('Product', '/commands/prototype', {
        action: 'patch',
        files,
      });
      const data = this.isRecord(patched.body.data) ? patched.body.data : null;
      if (!patched.ok || data === null || !this.isRecord(data.promotion)) {
        this.error = 'The app file could not be saved.';
        this.outcome = 'Nothing changed.';
        this.refreshFromAuthority();
        return;
      }
      const promoted = await this.controller.mutateResult('Product', '/commands/prototype', {
        action: 'promote',
        promotion: data.promotion,
      });
      this.error = promoted.ok ? null : 'The app file could not be saved.';
      this.outcome = promoted.ok ? 'App file saved.' : 'Nothing changed.';
      this.refreshFromAuthority();
    } catch {
      this.error = 'The app file could not be saved.';
      this.outcome = 'Nothing changed.';
      this.refreshFromAuthority();
    }
  };

  private runProductChecks = async (): Promise<void> => {
    try {
      // Checks run on what was saved, including saves still on their way.
      await Promise.allSettled([...this.inflight]);
      // A prototype is generated without a lockfile, and dependencies are
      // installed frozen so an install can never quietly resolve to something
      // other than what was locked. Writing the lockfile first is what makes
      // that pairing work from nothing; on a prototype that already has one it
      // is a no-op.
      const locked = await this.controller.mutateResult('Product', '/commands/prototype', {
        action: 'execute',
        task: 'lock_dependencies',
      });
      const lockData = this.isRecord(locked.body.data) ? locked.body.data : {};
      const lockExitCode =
        typeof lockData.exitCode === 'number' ? lockData.exitCode : locked.ok ? 0 : 1;
      if (!locked.ok || lockExitCode !== 0) {
        const message =
          typeof lockData.output === 'string' && lockData.output.trim() !== ''
            ? lockData.output.trim()
            : 'The app dependencies could not be resolved.';
        this.diagnosticsValue = [{ severity: 'error', file: 'Project', message }];
        this.error = message;
        this.outcome = 'App checks found issues.';
        this.refreshFromAuthority();
        return;
      }
      const installation = await this.controller.mutateResult('Product', '/commands/prototype', {
        action: 'execute',
        task: 'install_dependencies',
      });
      const installationData = this.isRecord(installation.body.data) ? installation.body.data : {};
      const installationExitCode =
        typeof installationData.exitCode === 'number'
          ? installationData.exitCode
          : installation.ok
            ? 0
            : 1;
      if (!installation.ok || installationExitCode !== 0) {
        const message =
          typeof installationData.output === 'string' && installationData.output.trim() !== ''
            ? installationData.output.trim()
            : 'The app dependencies could not be prepared.';
        this.diagnosticsValue = [{ severity: 'error', file: 'Project', message }];
        this.error = message;
        this.outcome = 'App checks found issues.';
        this.refreshFromAuthority();
        return;
      }
      const result = await this.controller.mutateResult('Product', '/commands/prototype', {
        action: 'execute',
        task: 'typecheck',
      });
      const data = this.isRecord(result.body.data) ? result.body.data : {};
      const exitCode = typeof data.exitCode === 'number' ? data.exitCode : result.ok ? 0 : 1;
      const message =
        typeof data.output === 'string' && data.output.trim() !== ''
          ? data.output.trim()
          : typeof data.stderr === 'string' && data.stderr.trim() !== ''
            ? data.stderr.trim()
            : typeof data.stdout === 'string' && data.stdout.trim() !== ''
              ? data.stdout.trim()
              : 'The app checks did not finish.';
      this.diagnosticsValue = exitCode === 0 ? [] : typecheckDiagnostics(message);
      this.error = result.ok && exitCode === 0 ? null : message;
      this.outcome =
        result.ok && exitCode === 0 ? 'App checks passed.' : 'App checks found issues.';
      this.refreshFromAuthority();
    } catch {
      this.error = 'The app checks could not run.';
      this.outcome = 'Nothing changed.';
      this.refreshFromAuthority();
    }
  };

  private safeDirectoryName = (value: string): string =>
    value.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'VibeProductPal-Export';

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
      return {
        project,
        artifact,
        runtime: null,
        acceptedSnapshot,
        diagnostics: this.diagnosticsValue,
        lastOutcome: this.outcome,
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
export const makeWebSessions = (controller: WebWorkspaceController): ArenaSessions => ({
  brainstorm: new WebArenaSessionFacade<BrainstormSessionSnapshot>('Brainstorm', controller),
  system: new WebArenaSessionFacade<SystemSessionSnapshot>('System', controller),
  design: new WebArenaSessionFacade<DesignSessionSnapshot>('Design', controller),
  product: new WebArenaSessionFacade<ProductSessionSnapshot>('Product', controller),
  exportSession: new WebArenaSessionFacade<ExportSessionSnapshot>('Export', controller),
});
