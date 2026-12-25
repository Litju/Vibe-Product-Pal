import {
  parseDesignSceneArtifact,
  parseProductPrototypeArtifact,
  type ProductPrototypeArtifactV1,
} from '@vibeproductpal/contracts';
import {
  applyWorkspaceOperations,
  editArenaWorking,
  parseWorkspaceOperations,
  sha256Text,
  validateProductPrototype,
  WORKSPACE_LIMITS,
  workspaceChangesToDiff,
  workspaceLanguageFor,
  type AcceptanceEvidence,
  type ImplementationSpecV1,
  type PredicateObservation,
  type JsonValue,
  type ProductSourceFileV1,
  claimedCoverageFrom,
  provenCoverageFrom,
  checkChangedFile,
  checkChangedOlderTree,
  validateWorkspaceTree,
  type WorkspaceChange,
  type WorkspaceError,
  type WorkspaceErrorCode,
  type WorkspaceOperation,
} from '@vibeproductpal/domain';
import { signUpAccount } from './acceptance/auth-checks.mjs';
import { observeRequirements } from './acceptance/observe.mjs';
import { observeScreens } from './acceptance/observe-screens';
import { sha256FileContent } from './export-service';
import {
  canonicalProjectFingerprint,
  type CanonicalProjectRecord,
  type CanonicalProjectService,
} from './canonical-project-service';
import {
  type AcceptanceTarget,
  type CanonicalSourceFile,
  type ExecutionSandboxPort,
  type SandboxDiagnostics,
  type SandboxInspectionRequest,
  type SandboxInspectionResult,
  type SandboxTask,
  type SandboxTaskResult,
  type SandboxWorkingTreeDiff,
  DIFF_ENTRY_LIMIT,
  normalizeSandboxPath,
  validateSandboxDiffPromotion,
  workspaceFingerprintFor,
} from './execution-sandbox-port';
import type { RunningAppBrowserPort } from './app-browser';
import {
  RunningAppService,
  type AppObservation,
  type ObserveRunningAppCommand,
  type RunningAppFailure,
  type RunningAppResult,
  type RunningAppStatus,
  type StoppedApps,
} from './running-app-service';

export const PROTOTYPE_RUN_COMPATIBILITY = Object.freeze({
  status: 'LEGACY_COMPATIBILITY',
  deletionTrigger:
    'Delete after prototype_execute/prototype_preview parity is proven and all runtime callers are migrated.',
});

export type PrototypeApplicationErrorCode =
  | 'PROJECT_NOT_FOUND'
  | 'STALE_REVISION'
  | 'STALE_FINGERPRINT'
  | 'INVALID_OPERATION'
  | 'TARGET_NOT_FOUND'
  | 'SANDBOX_UNAVAILABLE'
  | 'PERSISTENCE_FAILED'
  | 'AUTHORITY_REJECTED'
  | 'CONFLICT';

export interface PrototypeApplicationFailure {
  readonly success: false;
  readonly error: {
    readonly code: PrototypeApplicationErrorCode;
    readonly message: string;
    /** The precise WorkspaceTree rejection, when the batch was refused by the protocol. */
    readonly workspaceCode?: WorkspaceErrorCode;
    readonly path?: string;
  };
}

export interface PrototypeApplicationSuccess<T> {
  readonly success: true;
  readonly canonicalRevision: number;
  readonly workingRevision: number;
  readonly workspaceFingerprint: string;
  readonly data: T;
}

export type PrototypeApplicationResult<T> =
  | PrototypeApplicationSuccess<T>
  | PrototypeApplicationFailure;

export interface PrototypeCommandContext {
  readonly projectId: string;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly sessionId: string;
  readonly expectedWorkingRevision: number;
  readonly authority: {
    readonly classification: 'user-directed' | 'agent-initiated';
    readonly sourceUserInstructionId?: string;
  };
}

/**
 * Either the legacy whole-file `files` form (modifies existing files only) or the
 * WorkspaceTree `operations` batch (create, modify, delete, rename). Exactly one.
 */
export interface PrototypePatchWorkingTreeCommand extends PrototypeCommandContext {
  readonly files?: readonly { readonly path: string; readonly patch: string }[];
  readonly operations?: readonly WorkspaceOperation[];
}

export interface PrototypeInspectCommand extends PrototypeCommandContext {
  readonly request:
    | SandboxInspectionRequest
    | { readonly operation: 'runtime'; readonly focus?: 'diagnostics' | 'preview' | 'runtime' };
}

export interface PrototypeExecuteCommand extends PrototypeCommandContext {
  readonly task: SandboxTask;
  readonly expectedSourceFingerprint?: string;
}

export interface PrototypePreviewCommand extends PrototypeCommandContext {
  readonly action: 'start' | 'restart' | 'stop';
}

export interface PrototypePromotionRequest {
  readonly projectId: string;
  readonly sandboxSessionId: string;
  readonly baseCanonicalRevision: number;
  readonly baseWorkingRevision: number;
  readonly baseWorkspaceFingerprint: string;
  readonly diff: SandboxWorkingTreeDiff;
}

export interface PrototypePromotionCommand extends PrototypeCommandContext {
  readonly promotion: PrototypePromotionRequest;
}

/**
 * Approval of a WorkspaceTree batch prepared against a known canonical base.
 * The base revisions and fingerprint bind the batch to exactly the source it was made from.
 */
export interface PrototypeOperationApprovalCommand extends PrototypeCommandContext {
  readonly promotion: Omit<PrototypePromotionRequest, 'diff'>;
  readonly operations: readonly WorkspaceOperation[];
}

const workspaceFailure = (error: WorkspaceError): PrototypeApplicationFailure => ({
  success: false,
  error: {
    code:
      error.code === 'STALE_BASE'
        ? 'STALE_FINGERPRINT'
        : error.code === 'TARGET_NOT_FOUND'
          ? 'TARGET_NOT_FOUND'
          : error.code === 'TARGET_EXISTS' ||
              error.code === 'PATH_COLLISION' ||
              error.code === 'CONFLICTING_OPERATIONS'
            ? 'CONFLICT'
            : 'INVALID_OPERATION',
    message: error.path === '' ? error.message : `${error.path}: ${error.message}`,
    workspaceCode: error.code,
    path: error.path,
  },
});

const isOperationApproval = (
  input: PrototypePromotionCommand | PrototypeOperationApprovalCommand,
): input is PrototypeOperationApprovalCommand =>
  'operations' in input && input.operations !== undefined;

/** Turns the command's files or operations into one validated batch; exactly one form is allowed. */
const batchFor = (
  input: PrototypePatchWorkingTreeCommand,
  files: readonly CanonicalSourceFile[],
): readonly WorkspaceOperation[] | PrototypeApplicationFailure => {
  if ((input.files === undefined) === (input.operations === undefined))
    return failure(
      'INVALID_OPERATION',
      'Prototype commands take exactly one of files or operations.',
    );
  if (input.operations !== undefined) {
    const parsed = parseWorkspaceOperations(input.operations);
    return parsed.ok ? parsed.value : workspaceFailure(parsed.error);
  }
  const current = new Map(files.map((file) => [file.path, file.content]));
  const operations: WorkspaceOperation[] = [];
  for (const { path, patch } of input.files ?? []) {
    const before = current.get(path);
    if (before === undefined)
      return failure('INVALID_OPERATION', 'Prototype edit targets must be existing files.');
    operations.push({ type: 'modify', path, baseSha256: sha256Text(before), content: patch });
  }
  return operations;
};

const sandboxEditsFor = (changes: readonly WorkspaceChange[]) =>
  changes.map((change) => ({
    path: change.path,
    expectedSha256: change.before === null ? null : sha256Text(change.before),
    content: change.after,
  }));

/**
 * Why a change may not be saved, or null. Older source that breaks a newer rule does not block
 * an unrelated change; a change may not add to it.
 */
const refusedChange = (
  before: readonly CanonicalSourceFile[],
  after: readonly CanonicalSourceFile[],
  diff: SandboxWorkingTreeDiff,
): WorkspaceError | null => {
  const saved = new Map(before.map(({ path, content }) => [path, content]));
  for (const { path, content } of diff.files) {
    if (content === null) continue;
    const checked = checkChangedFile(path, saved.get(path) ?? null, content);
    if (!checked.ok) return checked.error;
  }
  if (!validateWorkspaceTree(before).ok) {
    const rest = checkChangedOlderTree(before, after);
    return rest.ok ? null : rest.error;
  }
  const tree = validateWorkspaceTree(after);
  return tree.ok ? null : tree.error;
};

/** The saved source with a prepared, not yet approved change on top: what a reader is shown. */
const draftOf = (
  files: readonly CanonicalSourceFile[],
  diff: SandboxWorkingTreeDiff,
): readonly CanonicalSourceFile[] => {
  const draft = new Map(files.map((file) => [file.path, file]));
  for (const { path, currentSha256, content } of diff.files) {
    if (currentSha256 === null) draft.delete(path);
    else if (typeof content === 'string') draft.set(path, { ...draft.get(path), path, content });
  }
  return [...draft.values()];
};

export interface PrototypeWorkspaceView {
  readonly sandboxSessionId: string;
  readonly canonicalRevision: number;
  readonly workingRevision: number;
  readonly workspaceFingerprint: string;
  readonly files: readonly CanonicalSourceFile[];
}

export interface PrototypePatchWorkingTreeResult {
  readonly canonical: false;
  readonly promotion: PrototypePromotionRequest;
}

export interface PrototypePromotionResult {
  readonly canonical: true;
  readonly promotedFiles: readonly CanonicalSourceFile[];
  readonly diff: SandboxWorkingTreeDiff;
  readonly historyReference: string;
}

export interface PrototypeRunCompatibilityCommand extends PrototypeCommandContext {
  readonly action: 'refresh-preview' | 'run-checks' | 'run-tests';
}

export interface PrototypeChecksResult {
  /** True only when every check ran, or had already passed for this exact source. */
  readonly ok: boolean;
  readonly checks: readonly SandboxTaskResult[];
  /** Checks this source defines that have no result yet. Never treat these as passed. */
  readonly notRun: readonly string[];
}

/** One file of a multi-file read, or the reason it has no content. */
export interface PrototypeReadResult {
  readonly path: string;
  readonly content?: string;
  readonly error?: string;
}

const isSandboxPath = (path: string): boolean => {
  try {
    normalizeSandboxPath(path);
    return true;
  } catch {
    return false;
  }
};

const READ_MANY_LIMIT = 20;
const READ_MANY_CHARACTERS = 200_000;
/** A new check does not start after this long, so the caller's request can still be answered. */
const CHECKS_START_BUDGET_MS = 100_000;
const CHECK_TASKS = ['typecheck', 'lint', 'test', 'build', 'requirements'] as const;
type CheckTask = (typeof CHECK_TASKS)[number];
const isCheckTask = (task: string): task is CheckTask =>
  (CHECK_TASKS as readonly string[]).includes(task);

type ResultData =
  | PrototypeChecksResult
  | readonly PrototypeReadResult[]
  | PrototypeWorkspaceView
  | PrototypePatchWorkingTreeResult
  | PrototypePromotionResult
  | { readonly changed: false }
  | SandboxTaskResult
  | SandboxDiagnostics
  | { readonly status: string; readonly url?: string }
  | readonly SandboxInspectionResult[];

const failure = (
  code: PrototypeApplicationErrorCode,
  message: string,
): PrototypeApplicationFailure => ({ success: false, error: { code, message } });

const isFailure = (value: unknown): value is PrototypeApplicationFailure =>
  typeof value === 'object' &&
  value !== null &&
  'success' in value &&
  (value as { readonly success?: unknown }).success === false;

const replayKey = (input: PrototypeCommandContext, stage: 'working' | 'canonical'): string =>
  JSON.stringify([input.projectId, input.idempotencyKey, stage]);

const isBoundedContext = (input: PrototypeCommandContext): PrototypeApplicationFailure | null => {
  if (
    input.projectId.trim() === '' ||
    input.commandId.trim() === '' ||
    input.idempotencyKey.trim() === '' ||
    input.sessionId.trim() === '' ||
    !Number.isSafeInteger(input.expectedWorkingRevision) ||
    input.expectedWorkingRevision < 0
  )
    return failure('INVALID_OPERATION', 'A bounded Prototype command context is required.');
  return null;
};

const userAuthority = (input: PrototypeCommandContext): PrototypeApplicationFailure | null => {
  if (input.authority.classification !== 'user-directed')
    return failure('AUTHORITY_REJECTED', 'Prototype canonical promotion requires user direction.');
  if (
    input.authority.sourceUserInstructionId === undefined ||
    input.authority.sourceUserInstructionId.trim() === ''
  )
    return failure('AUTHORITY_REJECTED', 'Prototype promotion requires its source instruction.');
  return null;
};

const productSource = (
  record: CanonicalProjectRecord,
  projectId: string,
):
  | {
      readonly artifact: ProductPrototypeArtifactV1;
      readonly files: readonly CanonicalSourceFile[];
    }
  | PrototypeApplicationFailure => {
  const parsed = parseProductPrototypeArtifact(record.project.arenas.Product.workingState?.payload);
  if (!parsed.ok || parsed.value.source === undefined)
    return failure('INVALID_OPERATION', 'Canonical Prototype source is unavailable.');
  if (parsed.value.projectId !== projectId)
    return failure('CONFLICT', 'Canonical Prototype belongs to another project.');
  return {
    artifact: parsed.value,
    files: parsed.value.source.files.map(({ path, content }) => ({ path, content })),
  };
};

const messageOf = (caught: unknown): string =>
  caught instanceof Error ? caught.message : 'It gave no reason.';
/** What the sandbox adapters say when the app was built or started and did not work. */
const APP_DID_NOT_RUN =
  /^(?:Preview build failed:|The build failed:|Preview did not answer |The app did not answer\.)/u;

type StringMap = Readonly<Record<string, string>>;
const parseManifest = (
  content: string,
): {
  readonly scripts: StringMap;
  readonly dependencies: StringMap;
  readonly devDependencies: StringMap;
} | null => {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const map = (candidate: unknown): StringMap | null => {
    if (candidate === undefined) return {};
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate))
      return null;
    return Object.values(candidate).every((item) => typeof item === 'string')
      ? (candidate as StringMap)
      : null;
  };
  const scripts = map(record.scripts);
  const dependencies = map(record.dependencies);
  const devDependencies = map(record.devDependencies);
  return scripts === null || dependencies === null || devDependencies === null
    ? null
    : { scripts, dependencies, devDependencies };
};

const updatedProduct = (
  artifact: ProductPrototypeArtifactV1,
  diff: SandboxWorkingTreeDiff,
): ProductPrototypeArtifactV1 | PrototypeApplicationFailure => {
  if (artifact.source === undefined)
    return failure('INVALID_OPERATION', 'Canonical Prototype source is unavailable.');
  const changes = new Map(
    diff.files.map((file) => [
      normalizeSandboxPath(file.path),
      { ...file, path: normalizeSandboxPath(file.path) },
    ]),
  );
  if (changes.get(artifact.source.entrypoint)?.content === null)
    return failure(
      'INVALID_OPERATION',
      `The entrypoint ${artifact.source.entrypoint} cannot be deleted.`,
    );
  const files: ProductSourceFileV1[] = artifact.source.files.flatMap((file) => {
    const change = changes.get(file.path);
    if (change === undefined) return [file];
    return change.content === null
      ? []
      : [{ ...file, content: change.content, origin: 'product-pal-approved' as const }];
  });
  for (const change of diff.files)
    if (
      !artifact.source.files.some(({ path }) => path === change.path) &&
      change.content !== null
    ) {
      const language = workspaceLanguageFor(change.path);
      files.push({
        path: change.path,
        language: language.ok ? language.value : 'text',
        content: change.content,
        origin: 'product-pal-approved',
      });
    }
  // The package manifest is the authority for scripts and dependencies, so an approved
  // package.json resynchronizes them rather than leaving the source model stale.
  let scripts = artifact.source.scripts;
  let dependencies = artifact.source.dependencies;
  let devDependencies = artifact.source.devDependencies;
  const manifest = changes.get('package.json');
  if (manifest !== undefined) {
    if (manifest.content === null)
      return failure('INVALID_OPERATION', 'package.json cannot be deleted from the source.');
    const parsed = parseManifest(manifest.content);
    if (parsed === null)
      return failure(
        'INVALID_OPERATION',
        'package.json must be valid JSON with string script and dependency maps.',
      );
    ({ scripts, dependencies, devDependencies } = parsed);
  }
  const next = {
    ...artifact,
    source: {
      ...artifact.source,
      revision: artifact.source.revision + 1,
      files,
      scripts,
      dependencies,
      devDependencies,
    },
  };
  const valid = validateProductPrototype(next, artifact.projectId);
  return valid.ok ? valid.value : failure('INVALID_OPERATION', valid.error.message);
};

export class PrototypeApplicationService {
  private readonly idempotency = new Map<string, PrototypeApplicationResult<ResultData>>();
  private readonly projectLocks = new Map<string, Promise<void>>();
  /** Per project and sandbox session: the checks that passed, and the source they passed for. */
  private readonly passes = new Map<
    string,
    { readonly source: string; readonly results: Map<CheckTask, SandboxTaskResult> }
  >();

  /** Starts that have not finished yet. A stop gives them up, so it always has the last word. */
  private readonly starting = new Map<string, Set<AppStart>>();
  private readonly running: RunningAppService;

  public constructor(
    private readonly canonical: CanonicalProjectService,
    private readonly execution: ExecutionSandboxPort,
    private readonly options: {
      readonly now: () => string;
      readonly browser?: RunningAppBrowserPort;
      /** How long the requirements may be observed, where a request is cut off at some point. */
      readonly observeWithinMs?: number;
    },
  ) {
    this.running = new RunningAppService(canonical, execution, options.browser);
  }

  /** Needs only the project: any step may be active, and the caller may be behind. */
  public async stopRunningApps(projectId: string): Promise<RunningAppResult<StoppedApps>> {
    const starts = [...(this.starting.get(projectId) ?? [])];
    for (const start of starts) start.stopped = true;
    // Written before anything is looked for: a start this stop does not find will find this.
    const marked = this.execution.shared === true ? await this.markStop(projectId) : null;
    const first = await this.running.stop(projectId);
    if (first.success && marked !== null) return marked;
    // One that had not reached the sandbox yet refuses by itself. The others may have finished
    // while the first stop was under way, so what they left is stopped as well.
    const launched = starts.filter(({ launched }) => launched);
    if (!first.success || launched.length === 0) return first;
    await Promise.allSettled(launched.map(({ ended }) => ended));
    const second = await this.running.stop(projectId);
    return second.success
      ? {
          success: true,
          data: {
            ...first.data,
            ...second.data,
            stopped: first.data.stopped + second.data.stopped,
          },
        }
      : second;
  }

  /** Null when it is kept, or when there is no project whose app could start. */
  private async markStop(projectId: string): Promise<RunningAppFailure | null> {
    const kept = await this.canonical.recordAppStop(projectId, Date.now());
    return kept.ok || kept.error.code === 'PROJECT_NOT_FOUND'
      ? null
      : {
          success: false,
          error: {
            code: 'PERSISTENCE_FAILED',
            message:
              'What runs was stopped, but a start on another server could not be told. Stop it again.',
          },
        };
  }

  /** Whether nobody asked for a stop since. A project that is gone wants no app either. */
  private async stillWanted(
    projectId: string,
    askedAt: number,
    before: number | undefined,
  ): Promise<boolean> {
    const loaded = await this.canonical.read(projectId);
    if (!loaded.ok) throw new Error(loaded.error.message);
    const stoppedAt = loaded.value?.appStoppedAt;
    return (
      loaded.value !== null &&
      (stoppedAt === undefined || (stoppedAt === before && stoppedAt < askedAt))
    );
  }

  /** Stops the app and ends every sandbox of a project that is about to be deleted. */
  public async removeSandboxes(
    projectId: string,
  ): Promise<{ readonly success: true } | RunningAppFailure> {
    const stopped = await this.stopRunningApps(projectId);
    if (!stopped.success) return stopped;
    try {
      await this.execution.stopPrototypeSession(projectId);
      return { success: true };
    } catch (caught) {
      return {
        success: false,
        error: {
          code: 'SANDBOX_UNAVAILABLE',
          message: caught instanceof Error ? caught.message : 'The sandbox did not end.',
        },
      };
    }
  }

  public runningApp(
    projectId: string,
    sessionId?: string,
  ): Promise<RunningAppResult<RunningAppStatus>> {
    return this.running.status(projectId, sessionId);
  }

  /** Opens the running app in a browser this host controls, and reports what is there. */
  public observeRunningApp(
    input: ObserveRunningAppCommand,
  ): Promise<RunningAppResult<AppObservation>> {
    return this.running.observe(input);
  }

  /** Sets this computer up to run apps, where that is something a computer needs. */
  public async prepareExecution(): Promise<
    | { readonly success: true; readonly data: { readonly detail: string } }
    | PrototypeApplicationFailure
  > {
    if (this.execution.prepare === undefined)
      return failure('INVALID_OPERATION', 'This host needs no setup to run apps.');
    try {
      const { ok, detail } = await this.execution.prepare();
      return ok
        ? { success: true, data: { detail } }
        : failure(
            'SANDBOX_UNAVAILABLE',
            `The setup finished, but apps still cannot run: ${detail}`,
          );
    } catch (caught) {
      return failure(
        'SANDBOX_UNAVAILABLE',
        caught instanceof Error ? caught.message : 'The setup did not finish.',
      );
    }
  }

  public async inspectPrototype(
    input: PrototypeInspectCommand,
  ): Promise<PrototypeApplicationResult<ResultData>> {
    return this.withWorkspace<ResultData>(input, async (workspace) => {
      if (input.request.operation === 'runtime')
        return this.success<ResultData>(
          workspace,
          await this.execution.readDiagnostics({ sandbox: workspace.sandbox, limit: 100 }),
        );
      if (input.request.operation === 'read_many')
        return this.readMany(workspace, input.request.paths);
      return this.success(
        workspace,
        await this.execution.inspectWorkingTree({
          sandbox: workspace.sandbox,
          canonicalRevision: workspace.canonicalRevision,
          workspaceFingerprint: workspace.workspaceFingerprint,
          request: input.request,
        }),
      );
    });
  }

  /**
   * One missing or malformed path must not hide the others, so each answers for itself. Only
   * well-formed paths are sent to the sandbox, which refuses a whole request for one bad path.
   */
  private async readMany(
    workspace: Workspace,
    requested: readonly string[],
  ): Promise<PrototypeApplicationResult<ResultData>> {
    const paths = [...new Set(requested)];
    if (paths.length === 0 || paths.length > READ_MANY_LIMIT)
      return failure('INVALID_OPERATION', `Read between 1 and ${READ_MANY_LIMIT} files at once.`);
    const usable = new Set(paths.filter(isSandboxPath));
    const found = new Map(
      usable.size === 0
        ? []
        : (
            await this.execution.inspectWorkingTree({
              sandbox: workspace.sandbox,
              canonicalRevision: workspace.canonicalRevision,
              workspaceFingerprint: workspace.workspaceFingerprint,
              request: { operation: 'read_many', paths: [...usable] },
            })
          ).map(({ path, content }) => [path, content]),
    );
    let characters = 0;
    const results = paths.map((path): PrototypeReadResult => {
      if (!usable.has(path)) return { path, error: 'This is not a path inside the app.' };
      const content = found.get(path);
      if (content === undefined) return { path, error: 'There is no such file.' };
      if (characters > 0 && characters + content.length > READ_MANY_CHARACTERS)
        return { path, error: 'Not read: this answer is full. Ask for it separately.' };
      characters += content.length;
      return { path, content };
    });
    return this.success<ResultData>(workspace, results);
  }

  public async patchPrototypeWorkingTree(
    input: PrototypePatchWorkingTreeCommand,
  ): Promise<PrototypeApplicationResult<PrototypePatchWorkingTreeResult>> {
    const contextFailure = isBoundedContext(input);
    if (contextFailure !== null) return contextFailure;
    const declared = input.operations ?? input.files ?? [];
    if (declared.length === 0 || declared.length > WORKSPACE_LIMITS.maxOperations)
      return failure('INVALID_OPERATION', 'Prototype patch set is not bounded.');
    const prior = this.idempotency.get(replayKey(input, 'working'));
    if (prior !== undefined)
      return prior as PrototypeApplicationResult<PrototypePatchWorkingTreeResult>;
    return this.withWorkspace(input, async (workspace) => {
      // A change is often corrected before it is approved. The next edit builds on the draft,
      // whose bytes and hashes are the ones inspection returns, not on the saved source.
      const earlier = await this.execution.extractWorkingTreeDiff({
        sandbox: workspace.sandbox,
        canonicalRevision: workspace.canonicalRevision,
        workspaceFingerprint: workspace.workspaceFingerprint,
      });
      const draft = draftOf(workspace.files, earlier);
      const batch = batchFor(input, draft);
      if (isFailure(batch)) return batch;
      const applied = applyWorkspaceOperations(draft, batch);
      if (!applied.ok) return workspaceFailure(applied.error);
      const changes = applied.value.changed;
      if (changes.length === 0)
        return failure('INVALID_OPERATION', 'The Prototype patch changes no source.');
      const edits = sandboxEditsFor(changes);
      await this.execution.editWorkingTree({
        sandbox: workspace.sandbox,
        canonicalRevision: workspace.canonicalRevision,
        workspaceFingerprint: workspace.workspaceFingerprint,
        edits,
      });
      const diff = await this.execution.extractWorkingTreeDiff({
        sandbox: workspace.sandbox,
        canonicalRevision: workspace.canonicalRevision,
        workspaceFingerprint: workspace.workspaceFingerprint,
      });
      validateSandboxDiffPromotion({
        projectId: input.projectId,
        canonicalRevision: workspace.canonicalRevision,
        workspaceFingerprint: workspace.workspaceFingerprint,
        canonicalFiles: workspace.files,
        diff,
      });
      // The approval covers the whole draft. Everything in it must come from these edits, and
      // the result must be exactly the draft that was planned.
      const paths = new Set([
        ...earlier.files.map((file) => file.path),
        ...changes.map((change) => change.path),
      ]);
      const prepared = draftOf(workspace.files, diff);
      if (
        diff.files.some((file) => !paths.has(file.path)) ||
        workspaceFingerprintFor(prepared) !== workspaceFingerprintFor(applied.value.files)
      )
        throw new Error('Sandbox diff contains an unrelated source change.');
      const result = this.success(workspace, {
        canonical: false as const,
        promotion: {
          projectId: input.projectId,
          sandboxSessionId: workspace.sandbox.id,
          baseCanonicalRevision: workspace.canonicalRevision,
          baseWorkingRevision: workspace.workingRevision,
          baseWorkspaceFingerprint: workspace.workspaceFingerprint,
          diff,
        },
      });
      this.idempotency.set(
        replayKey(input, 'working'),
        result as PrototypeApplicationResult<ResultData>,
      );
      return result;
    });
  }

  public async executePrototype(
    input: PrototypeExecuteCommand,
  ): Promise<PrototypeApplicationResult<SandboxTaskResult>> {
    return this.withWorkspace(input, async (workspace) => {
      const binding = {
        sandbox: workspace.sandbox,
        canonicalRevision: workspace.canonicalRevision,
        workspaceFingerprint: workspace.workspaceFingerprint,
      };
      const isClean = async () =>
        (await this.execution.extractWorkingTreeDiff(binding)).files.length === 0;
      if (
        input.expectedSourceFingerprint !== undefined &&
        input.expectedSourceFingerprint !== workspace.workspaceFingerprint
      )
        return failure('STALE_FINGERPRINT', 'App checks target an older source revision.');
      if (input.expectedSourceFingerprint !== undefined && !(await isClean()))
        return failure('CONFLICT', 'The sandbox has source changes awaiting approval.');
      // A person who presses Run checks gets a real run. Product Pal may be answered with the pass
      // it already has for these exact bytes, for example right after it saved them.
      const result = await this.runTask(
        workspace,
        input.task,
        input.expectedSourceFingerprint === undefined,
      );
      if (input.expectedSourceFingerprint !== undefined && !(await isClean()))
        return failure('CONFLICT', 'The sandbox source changed while checks were running.');
      return this.success(workspace, result);
    });
  }

  /** Runs every check the source defines, in order, and stops at the first failure. */
  public async checkPrototype(
    input: PrototypeCommandContext,
  ): Promise<PrototypeApplicationResult<PrototypeChecksResult>> {
    return this.withWorkspace(input, async (workspace) => {
      const draft = await this.draftFiles(workspace);
      const manifest = draft.find(({ path }) => path === 'package.json');
      const hasLockfile = draft.some(({ path }) => path === 'pnpm-lock.yaml');
      const scripts = manifest === undefined ? null : parseManifest(manifest.content)?.scripts;
      const planned = CHECK_TASKS.filter((task) =>
        task === 'requirements'
          ? workspace.artifact.implementation?.profile === 'fullstack-hono-pglite.v1'
          : scripts?.[task] !== undefined,
      );
      if (planned.length === 0)
        return failure('INVALID_OPERATION', 'This source defines no checks to run.');
      const checks: SandboxTaskResult[] = [];
      const started = Date.now();
      let installed = false;
      let finished = 0;
      for (const task of planned) {
        const earlier = await this.earlierPass(workspace, task);
        if (earlier !== undefined) {
          checks.push(earlier);
          finished += 1;
          continue;
        }
        if (Date.now() - started >= CHECKS_START_BUDGET_MS) break;
        if (!installed) {
          const setup: SandboxTaskResult[] = [];
          for (const step of hasLockfile
            ? (['install_dependencies'] as const)
            : (['lock_dependencies', 'install_dependencies'] as const)) {
            const result = await this.runTask(workspace, { task: step });
            setup.push(result);
            if (!result.ok) break;
          }
          checks.push(...setup);
          if (!setup.every(({ ok }) => ok)) break;
          installed = true;
          if (Date.now() - started >= CHECKS_START_BUDGET_MS) break;
        }
        const result = await this.runTask(workspace, { task });
        checks.push(result);
        finished += 1;
        if (!result.ok) break;
      }
      return this.success(workspace, {
        ok: finished === planned.length && checks.every(({ ok }) => ok),
        checks,
        notRun: planned.slice(finished),
      });
    });
  }

  private async draftFiles(workspace: Workspace): Promise<readonly CanonicalSourceFile[]> {
    return draftOf(
      workspace.files,
      await this.execution.extractWorkingTreeDiff({
        sandbox: workspace.sandbox,
        canonicalRevision: workspace.canonicalRevision,
        workspaceFingerprint: workspace.workspaceFingerprint,
      }),
    );
  }

  private async earlierPass(
    workspace: Workspace,
    task: CheckTask,
  ): Promise<SandboxTaskResult | undefined> {
    const known = this.passes.get(workspace.sandbox.id);
    const result = known?.results.get(task);
    if (known === undefined || result === undefined) return undefined;
    if (known.source !== workspaceFingerprintFor(await this.draftFiles(workspace)))
      return undefined;
    return {
      ...result,
      canonicalRevision: workspace.canonicalRevision,
      workspaceFingerprint: workspace.workspaceFingerprint,
      output: `Already passed for exactly this source, so it was not run again.\n${result.output}`,
      reused: true,
    };
  }

  private async runTask(
    workspace: Workspace,
    task: SandboxTask,
    mayReuse = true,
  ): Promise<SandboxTaskResult> {
    const name = task.task;
    if (mayReuse && isCheckTask(name)) {
      const earlier = await this.earlierPass(workspace, name);
      if (earlier !== undefined) return earlier;
    }
    if (!isCheckTask(name)) return this.execution.executeTask({ ...bindingOf(workspace), task });
    const before = workspaceFingerprintFor(await this.draftFiles(workspace));
    const startedAt = Date.now();
    const ran =
      name === 'requirements'
        ? await this.observeRequirements(workspace, before)
        : await this.execution.executeTask({ ...bindingOf(workspace), task });
    const durationMs = Date.now() - startedAt;
    const implementation = workspace.artifact.implementation;
    const result: SandboxTaskResult =
      name !== 'test' || implementation === undefined
        ? ran
        : { ...ran, requirements: claimedCoverageFrom(implementation.predicates, ran.output) };
    // A check that rewrote the source says nothing about either version of it.
    if (before !== workspaceFingerprintFor(await this.draftFiles(workspace))) return result;
    // The answer matters more than its record, so a failed write does not fail the check.
    await this.canonical
      .recordCheck(workspace.sandbox.projectId, {
        task: name,
        ok: result.ok && !result.timedOut,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        durationMs,
        finishedAt: this.options.now(),
        sourceFingerprint: before,
        specFingerprint: implementation?.specFingerprint ?? null,
        ...(result.requirements === undefined ? {} : { requirements: result.requirements }),
      })
      .catch(() => undefined);
    const known = this.passes.get(workspace.sandbox.id);
    const results = known?.source === before ? known.results : new Map();
    if (result.ok && !result.timedOut) results.set(name, result);
    else results.delete(name);
    this.passes.set(workspace.sandbox.id, { source: before, results });
    return result;
  }

  /**
   * Observes a separate instance of the app from outside it. The app's output is not read, so a
   * replaced test script, a missing test or a forged report changes nothing here.
   */
  private async observeRequirements(
    workspace: Workspace,
    sourceFingerprint: string,
  ): Promise<SandboxTaskResult> {
    const base = {
      task: 'requirements' as const,
      canonicalRevision: workspace.canonicalRevision,
      workspaceFingerprint: workspace.workspaceFingerprint,
      timedOut: false,
    };
    const spec = workspace.artifact.implementation;
    if (spec === undefined)
      return { ...base, ok: false, exitCode: 2, output: 'This app was not built from a plan.' };
    const startedAt = this.options.now();
    const allowed = this.options.observeWithinMs ?? 900_000;
    const until = Date.now() + allowed;
    const unproven = { ...claimedCoverageFrom(spec.predicates, ''), basis: 'evaluator' as const };
    let target: AcceptanceTarget | null;
    try {
      target = (await this.execution.openAcceptance?.(bindingOf(workspace))) ?? null;
    } catch (caught) {
      const detail = messageOf(caught);
      return (await this.isAppFault(detail))
        ? {
            ...base,
            ok: false,
            exitCode: 1,
            output: `FAILED: the app does not start, so none of its requirements hold.\n${detail}`,
            requirements: unproven,
          }
        : {
            ...base,
            ok: false,
            exitCode: 2,
            output: `Not checked: the sandbox could not run a copy of the app. This says nothing about the app.\n${detail}`,
            requirements: unproven,
          };
    }
    if (target === null)
      return {
        ...base,
        ok: false,
        exitCode: 2,
        output:
          'Not checked: this computer cannot run the app where it can be observed from outside. Set up Docker to check the requirements.',
        requirements: unproven,
      };
    let run;
    let failures: readonly string[] = [];
    let restartFault: string | null = null;
    let outOfTime = false;
    const notes: string[] = [];
    try {
      const screens = await this.observeWithBrowser(
        workspace,
        spec,
        target.url,
        // The requests need the rest. Without them nothing counts.
        Date.now() + (until - Date.now()) / 2,
      );
      const seen = new Set(screens.observations.map(({ predicateId }) => predicateId));
      const { complete, observations, ...rest } = await observeRequirements({
        spec,
        until,
        target: {
          url: target.url,
          restart: async () => {
            try {
              return await target.restart();
            } catch (caught) {
              restartFault = messageOf(caught);
              throw caught;
            }
          },
        },
      });
      outOfTime = rest.outOfTime;
      failures = [...screens.failures, ...rest.failures];
      run = {
        complete,
        observations: [
          ...observations
            .filter(({ predicateId }) => !seen.has(predicateId))
            .map((observation) =>
              screens.unseen !== null &&
              observation.status === 'not-observed' &&
              /^ui-(?:screen|navigation|form-submit):/u.test(observation.predicateId)
                ? { ...observation, detail: screens.unseen }
                : observation,
            ),
          ...screens.observations,
        ],
      };
    } finally {
      // What was seen stays true when the copy could not be cleared away.
      await target.close().catch((caught: unknown) => {
        notes.push(`The observed copy of the app could not be removed: ${messageOf(caught)}`);
      });
    }
    const interrupted = restartFault !== null && !(await this.isAppFault(restartFault));
    const evidence: AcceptanceEvidence = {
      format: 'vpp-acceptance.v1',
      environment: target.environment,
      sourceFingerprint,
      specFingerprint: spec.specFingerprint,
      startedAt,
      finishedAt: this.options.now(),
      ...run,
    };
    const failed = run.observations.filter(({ status }) => status === 'failed');
    const unseen = run.observations.filter(({ status }) => status === 'not-observed');
    const requirements = provenCoverageFrom(spec, evidence, sourceFingerprint);
    const ok = run.complete && failed.length === 0 && failures.length === 0;
    // Only the restart gave way, so there is nothing to hold against the app.
    const onlyInterrupted = interrupted && failed.length === 0 && failures.length === 1;
    const headline = `${requirements.passed} of ${requirements.total} requirements were observed to hold.`;
    return {
      ...base,
      ok,
      exitCode: ok
        ? 0
        : onlyInterrupted || (outOfTime && failed.length + failures.length === 0)
          ? 2
          : 1,
      output: [
        unseen.length === 0
          ? headline
          : `Not fully verified: ${headline} ${unseen.length} could not be observed, and nothing is known about ${unseen.length === 1 ? 'it' : 'them'}.`,
        ...(run.complete ? [] : ['The evaluation ended early, so none of it counts.']),
        ...(outOfTime
          ? [
              `Observing the app took longer than the ${Math.round(allowed / 60_000)} minutes there are here. The app may be sound.`,
            ]
          : []),
        ...(interrupted ? ['The sandbox did not start the app again. The app may be sound.'] : []),
        ...failed.map(({ predicateId, detail }) => `FAILED ${predicateId}: ${detail}`),
        ...failures.map((line) => `failed step ${line}`),
        ...unseen.map(({ predicateId, detail }) => `not observed ${predicateId}: ${detail}`),
        ...notes,
      ].join('\n'),
      requirements,
    };
  }

  /**
   * Whether the app is why its copy did not run. The sandbox says so in its own first words, before
   * anything the app printed, and that counts only while the sandbox itself still works.
   */
  private async isAppFault(message: string): Promise<boolean> {
    if (!APP_DID_NOT_RUN.test(message)) return false;
    return (await this.execution.probe().catch(() => null))?.ok === true;
  }

  /** Screens and forms, where this computer has a browser. `unseen` says why there are none. */
  private async observeWithBrowser(
    workspace: Workspace,
    spec: ImplementationSpecV1,
    url: string,
    until: number,
  ): Promise<{
    readonly observations: readonly PredicateObservation[];
    readonly failures: readonly string[];
    readonly unseen: string | null;
  }> {
    const none = { observations: [], failures: [], unseen: null };
    const { browser } = this.options;
    const usable = await browser?.availability().catch(() => null);
    if (browser === undefined || usable?.available !== true) return none;
    let account;
    if (spec.dataModel.access !== undefined)
      try {
        account = await signUpAccount(url, 'screens');
      } catch (caught) {
        const why = messageOf(caught);
        return {
          ...none,
          failures: [`sign up for the screens: ${why}`],
          unseen: `Nobody could sign up to look at it: ${why}`,
        };
      }
    const design = workspace.record.project.arenas.Design.acceptedSnapshots.find(
      ({ id }) => id === spec.upstream.designSnapshotId,
    );
    const parsed = design === undefined ? null : parseDesignSceneArtifact(design.payload);
    try {
      const observations = await observeScreens({
        spec,
        url,
        browser,
        until,
        ...(parsed?.ok === true ? { design: parsed.value } : {}),
        ...(account === undefined ? {} : { account }),
      });
      return { ...none, observations };
    } catch (caught) {
      return { ...none, unseen: `The browser gave up: ${messageOf(caught)}` };
    }
  }

  public async previewPrototype(
    input: PrototypePreviewCommand,
  ): Promise<
    | PrototypeApplicationResult<{ readonly status: string; readonly url?: string }>
    | RunningAppResult<StoppedApps>
  > {
    return input.action === 'stop'
      ? this.stopRunningApps(input.projectId)
      : this.startPreview(input, input.action);
  }

  private async startPreview(
    input: PrototypeCommandContext,
    action: 'start' | 'restart',
  ): Promise<PrototypeApplicationResult<{ readonly status: string; readonly url?: string }>> {
    const askedAt = Date.now();
    const start: AppStart = { stopped: false, launched: false, ended: Promise.resolve() };
    const work = this.withWorkspace(input, async (workspace) => {
      if (start.stopped)
        return failure('CONFLICT', 'The app was stopped before it started. Start it again.');
      start.launched = true;
      return this.success(
        workspace,
        await this.execution.preview({
          ...bindingOf(workspace),
          action,
          askedAt,
          stillWanted: () =>
            this.stillWanted(input.projectId, askedAt, workspace.record.appStoppedAt),
        }),
      );
    });
    start.ended = work;
    const waiting = this.starting.get(input.projectId) ?? new Set();
    this.starting.set(input.projectId, waiting.add(start));
    try {
      return await work;
    } finally {
      waiting.delete(start);
      if (waiting.size === 0) this.starting.delete(input.projectId);
    }
  }

  public async inspectPrototypeRuntime(
    input: PrototypeCommandContext,
  ): Promise<PrototypeApplicationResult<SandboxDiagnostics>> {
    return this.withWorkspace(input, async (workspace) =>
      this.success(
        workspace,
        await this.execution.readDiagnostics({ sandbox: workspace.sandbox, limit: 100 }),
      ),
    );
  }

  /** A direct edit writes the working revision without leaving a sandbox patch behind on failure. */
  public async savePrototypeSource(
    input: PrototypePatchWorkingTreeCommand,
  ): Promise<PrototypeApplicationResult<PrototypePromotionResult | { readonly changed: false }>> {
    const contextFailure = isBoundedContext(input) ?? userAuthority(input);
    if (contextFailure !== null) return contextFailure;
    const declared = input.operations ?? input.files ?? [];
    if (declared.length === 0 || declared.length > WORKSPACE_LIMITS.maxOperations)
      return failure('INVALID_OPERATION', 'Prototype patch set is not bounded.');
    // A replay returns the first outcome, even though the revision has since moved on.
    const replayed = this.idempotency.get(replayKey(input, 'canonical'));
    if (replayed !== undefined)
      return replayed as PrototypeApplicationResult<
        PrototypePromotionResult | { readonly changed: false }
      >;
    // Saving runs no code, so it must work when no sandbox can start on this computer. A
    // sandbox that is already open picks the new source up before its next use.
    return this.withProjectLock(input.projectId, async () => {
      const prior = this.idempotency.get(replayKey(input, 'canonical'));
      if (prior !== undefined) return prior as PrototypeApplicationResult<PrototypePromotionResult>;
      const base = await this.loadCanonicalWorkspace(input);
      if (isFailure(base)) return base;
      const sandboxSessionId = `editor:${input.sessionId}`;
      const batch = batchFor(input, base.files);
      if (isFailure(batch)) return batch;
      const applied = applyWorkspaceOperations(base.files, batch);
      if (!applied.ok) return workspaceFailure(applied.error);
      if (applied.value.changed.length === 0)
        return this.success<{ readonly changed: false }>(
          { ...base, sandboxSessionId },
          { changed: false },
        );
      return this.commitSourceDiff(
        input,
        { ...base, sandboxSessionId },
        {
          projectId: input.projectId,
          sandboxSessionId,
          baseCanonicalRevision: base.canonicalRevision,
          baseWorkspaceFingerprint: base.workspaceFingerprint,
          files: workspaceChangesToDiff(applied.value.changed),
        },
      );
    });
  }

  public async promotePrototypeDiff(
    input: PrototypePromotionCommand,
  ): Promise<PrototypeApplicationResult<PrototypePromotionResult>> {
    const contextFailure = isBoundedContext(input) ?? userAuthority(input);
    if (contextFailure !== null) return contextFailure;
    const prior = this.idempotency.get(replayKey(input, 'canonical'));
    if (prior !== undefined) return prior as PrototypeApplicationResult<PrototypePromotionResult>;
    if (!input.promotion || !Array.isArray(input.promotion.diff?.files))
      return failure('INVALID_OPERATION', 'The Prototype promotion is malformed.');
    return this.withProjectLock(input.projectId, async () => {
      const workspace = await this.loadWorkspace(input);
      if (isFailure(workspace)) return workspace;
      if (
        workspace.sandbox.id !== input.promotion.sandboxSessionId ||
        input.promotion.diff.sandboxSessionId !== workspace.sandbox.id
      )
        return failure('CONFLICT', 'Prototype promotion targets another sandbox session.');
      if (
        input.promotion.baseWorkingRevision !== workspace.workingRevision ||
        input.promotion.baseCanonicalRevision !== workspace.canonicalRevision ||
        input.promotion.baseWorkspaceFingerprint !== workspace.workspaceFingerprint ||
        input.promotion.diff.baseCanonicalRevision !== input.promotion.baseCanonicalRevision ||
        input.promotion.diff.baseWorkspaceFingerprint !== input.promotion.baseWorkspaceFingerprint
      )
        return failure('STALE_REVISION', 'Prototype promotion targets a stale sandbox base.');
      const diff = await this.completeDiff(workspace, input.promotion.diff);
      if (isFailure(diff)) return diff;
      return this.commitSourceDiff(input, workspace, diff);
    });
  }

  /**
   * Restores file bytes an agent left out of a promotion.
   *
   * The model names what it approved by path and hash; the bytes come from the
   * working tree that prepared them. A hash that no longer matches is refused, so
   * leaving content out can never widen what is promoted.
   */
  private async completeDiff(
    workspace: Workspace,
    diff: SandboxWorkingTreeDiff,
  ): Promise<SandboxWorkingTreeDiff | PrototypeApplicationFailure> {
    if (diff.files.every((file) => file.content !== undefined)) return diff;
    let prepared: SandboxWorkingTreeDiff;
    try {
      prepared = await this.execution.extractWorkingTreeDiff({
        sandbox: workspace.sandbox,
        canonicalRevision: workspace.canonicalRevision,
        workspaceFingerprint: workspace.workspaceFingerprint,
      });
    } catch (caught) {
      return failure(
        'SANDBOX_UNAVAILABLE',
        caught instanceof Error ? caught.message : 'The prepared working tree is unavailable.',
      );
    }
    const byPath = new Map(prepared.files.map((file) => [file.path, file]));
    const files: SandboxWorkingTreeDiff['files'][number][] = [];
    for (const file of diff.files) {
      if (file.content !== undefined) {
        files.push(file);
        continue;
      }
      const source = byPath.get(file.path);
      if (
        source === undefined ||
        source.currentSha256 !== file.currentSha256 ||
        source.baseSha256 !== file.baseSha256
      )
        return failure(
          'CONFLICT',
          `The prepared change to ${file.path} is not the current one. Nothing was saved and nothing was lost. Promote exactly these files: ${JSON.stringify(
            prepared.files.map(({ path, baseSha256, currentSha256 }) => ({
              path,
              baseSha256,
              currentSha256,
            })),
          )}`,
        );
      files.push(source);
    }
    return { ...diff, files };
  }

  /**
   * Commits a prepared proposal after an authenticated editor explicitly clicks Apply.
   * The proposal is checked against current canonical revisions and file hashes; the browser
   * approval does not need to recreate the sandbox session that originally produced it.
   */
  public async approvePrototypeDiff(
    input: PrototypePromotionCommand | PrototypeOperationApprovalCommand,
  ): Promise<PrototypeApplicationResult<PrototypePromotionResult>> {
    if (isOperationApproval(input)) return this.approveOperations(input);
    return this.approveDiff(input);
  }

  private async approveDiff(
    input: PrototypePromotionCommand,
  ): Promise<PrototypeApplicationResult<PrototypePromotionResult>> {
    const contextFailure = isBoundedContext(input) ?? userAuthority(input);
    if (contextFailure !== null) return contextFailure;
    const promotion = input.promotion;
    if (
      !promotion ||
      promotion.projectId !== input.projectId ||
      typeof promotion.sandboxSessionId !== 'string' ||
      promotion.sandboxSessionId.trim() === '' ||
      !promotion.diff ||
      !Array.isArray(promotion.diff.files) ||
      promotion.diff.sandboxSessionId !== promotion.sandboxSessionId ||
      promotion.diff.files.length < 1 ||
      promotion.diff.files.length > DIFF_ENTRY_LIMIT ||
      !Number.isSafeInteger(promotion.baseCanonicalRevision) ||
      !Number.isSafeInteger(promotion.baseWorkingRevision) ||
      typeof promotion.baseWorkspaceFingerprint !== 'string'
    )
      return failure('INVALID_OPERATION', 'The approved Prototype proposal is malformed.');
    const prior = this.idempotency.get(replayKey(input, 'canonical'));
    if (prior !== undefined) return prior as PrototypeApplicationResult<PrototypePromotionResult>;
    return this.withProjectLock(input.projectId, async () => {
      const base = await this.loadCanonicalWorkspace(input);
      if (isFailure(base)) return base;
      if (
        promotion.baseWorkingRevision !== base.workingRevision ||
        promotion.baseCanonicalRevision !== base.canonicalRevision ||
        promotion.baseWorkspaceFingerprint !== base.workspaceFingerprint ||
        promotion.diff.baseCanonicalRevision !== promotion.baseCanonicalRevision ||
        promotion.diff.baseWorkspaceFingerprint !== promotion.baseWorkspaceFingerprint
      )
        return failure('STALE_REVISION', 'Prototype promotion targets a stale source base.');
      const workspace: PromotionWorkspace = {
        ...base,
        sandboxSessionId: promotion.sandboxSessionId,
      };
      return this.commitSourceDiff(input, workspace, promotion.diff);
    });
  }

  /** Approves a WorkspaceTree batch against the canonical base it was prepared from. */
  private async approveOperations(
    input: PrototypeOperationApprovalCommand,
  ): Promise<PrototypeApplicationResult<PrototypePromotionResult>> {
    const contextFailure = isBoundedContext(input) ?? userAuthority(input);
    if (contextFailure !== null) return contextFailure;
    const base = input.promotion;
    if (
      !base ||
      typeof base.projectId !== 'string' ||
      base.projectId !== input.projectId ||
      typeof base.sandboxSessionId !== 'string' ||
      base.sandboxSessionId.trim() === '' ||
      !Number.isSafeInteger(base.baseCanonicalRevision) ||
      !Number.isSafeInteger(base.baseWorkingRevision) ||
      typeof base.baseWorkspaceFingerprint !== 'string'
    )
      return failure('INVALID_OPERATION', 'The approved Prototype operations are malformed.');
    const parsed = parseWorkspaceOperations(input.operations);
    if (!parsed.ok) return workspaceFailure(parsed.error);
    const prior = this.idempotency.get(replayKey(input, 'canonical'));
    if (prior !== undefined) return prior as PrototypeApplicationResult<PrototypePromotionResult>;
    return this.withProjectLock(input.projectId, async () => {
      const canonical = await this.loadCanonicalWorkspace(input);
      if (isFailure(canonical)) return canonical;
      if (
        base.baseWorkingRevision !== canonical.workingRevision ||
        base.baseCanonicalRevision !== canonical.canonicalRevision ||
        base.baseWorkspaceFingerprint !== canonical.workspaceFingerprint
      )
        return failure('STALE_REVISION', 'Prototype operations target a stale source base.');
      const applied = applyWorkspaceOperations(canonical.files, parsed.value);
      if (!applied.ok) return workspaceFailure(applied.error);
      if (applied.value.changed.length === 0)
        return failure('INVALID_OPERATION', 'The Prototype operations change no source.');
      const diff: SandboxWorkingTreeDiff = {
        projectId: input.projectId,
        sandboxSessionId: base.sandboxSessionId,
        baseCanonicalRevision: canonical.canonicalRevision,
        baseWorkspaceFingerprint: canonical.workspaceFingerprint,
        files: workspaceChangesToDiff(applied.value.changed),
      };
      const workspace: PromotionWorkspace = {
        ...canonical,
        sandboxSessionId: base.sandboxSessionId,
      };
      return this.commitSourceDiff(input, workspace, diff);
    });
  }

  private async commitSourceDiff(
    input: PrototypeCommandContext,
    workspace: PromotionWorkspace,
    diff: SandboxWorkingTreeDiff,
  ): Promise<PrototypeApplicationResult<PrototypePromotionResult>> {
    let promoted: readonly CanonicalSourceFile[];
    try {
      promoted = validateSandboxDiffPromotion({
        projectId: input.projectId,
        canonicalRevision: workspace.canonicalRevision,
        workspaceFingerprint: workspace.workspaceFingerprint,
        canonicalFiles: workspace.files,
        diff,
      });
    } catch (caught) {
      return failure(
        /stale|base|fingerprint/iu.test(caught instanceof Error ? caught.message : '')
          ? 'STALE_FINGERPRINT'
          : 'INVALID_OPERATION',
        caught instanceof Error ? caught.message : 'Prototype promotion validation failed.',
      );
    }
    // Every way of saving ends here, so the rules for paths, secrets and sizes are applied here.
    const refused = refusedChange(workspace.files, promoted, diff);
    if (refused !== null) return workspaceFailure(refused);
    const nextArtifact = updatedProduct(workspace.artifact, diff);
    if (isFailure(nextArtifact)) return nextArtifact;
    const edited = editArenaWorking(
      workspace.record.project,
      input.projectId,
      'Product',
      nextArtifact as unknown as JsonValue,
      input.expectedWorkingRevision,
      'user-directed-agent',
      this.options.now(),
    );
    if (!edited.ok) return failure('STALE_REVISION', edited.error.message);
    const historyReference = `prototype-promotion:${input.commandId}`;
    const committed = await this.canonical.commit({
      projectId: input.projectId,
      project: edited.value.project,
      artifacts: workspace.record.artifacts,
      history: [
        ...workspace.record.history,
        {
          type: 'prototype-promotion',
          reference: historyReference,
          commandId: input.commandId,
          canonicalRevision: edited.value.project.revision,
          workingRevision: edited.value.project.arenas.Product.workingRevision,
          authority: input.authority.classification,
        },
      ],
      baseRevision: workspace.record.project.revision,
      baseFingerprint: canonicalProjectFingerprint(workspace.record),
      expectedRevision: edited.value.project.revision,
    });
    if (!committed.ok)
      return failure(
        committed.error.code === 'REPOSITORY_FAILURE' ? 'PERSISTENCE_FAILED' : 'CONFLICT',
        committed.error.message,
      );
    const promotedFingerprint = workspaceFingerprintFor(promoted);
    const result = this.success(
      {
        ...workspace,
        canonicalRevision: committed.value.canonicalRevision,
        workingRevision: edited.value.project.arenas.Product.workingRevision,
        workspaceFingerprint: promotedFingerprint,
        files: promoted,
      } satisfies PrototypeWorkspaceView,
      {
        canonical: true as const,
        promotedFiles: promoted,
        diff,
        historyReference,
      },
    );
    this.idempotency.set(
      replayKey(input, 'canonical'),
      result as PrototypeApplicationResult<ResultData>,
    );
    try {
      if (workspace.sandbox === undefined) return result;
      await this.execution.syncCanonicalWorkspace({
        sandbox: workspace.sandbox,
        projectId: input.projectId,
        canonicalRevision: committed.value.canonicalRevision,
        workspaceFingerprint: promotedFingerprint,
        files: promoted,
      });
    } catch {
      await this.execution.stopPrototypeSession(input.projectId).catch(() => undefined);
    }
    return result;
  }

  public async runPrototypeCompatibility(
    input: PrototypeRunCompatibilityCommand,
  ): Promise<PrototypeApplicationResult<ResultData>> {
    // LEGACY_COMPATIBILITY: preserve prototype_run while callers migrate.
    // DELETION_TRIGGER: remove after execute/preview parity and caller migration are proven.
    if (input.action === 'refresh-preview') return this.startPreview(input, 'restart');
    return this.executePrototype({
      ...input,
      task: { task: input.action === 'run-tests' ? 'test' : 'typecheck' },
    });
  }

  private async withWorkspace<T extends ResultData>(
    input: PrototypeCommandContext,
    work: (workspace: Workspace) => Promise<PrototypeApplicationResult<T>>,
  ): Promise<PrototypeApplicationResult<T>> {
    const contextFailure = isBoundedContext(input);
    if (contextFailure !== null) return contextFailure;
    return this.withProjectLock(input.projectId, async () => {
      const workspace = await this.loadWorkspace(input);
      if (isFailure(workspace)) return workspace;
      try {
        return await work(workspace);
      } catch (caught) {
        return failure(
          /sandbox|remote|vercel|isolated|backend/iu.test(
            caught instanceof Error ? caught.message : '',
          )
            ? 'SANDBOX_UNAVAILABLE'
            : 'INVALID_OPERATION',
          caught instanceof Error ? caught.message : 'Prototype operation failed closed.',
        );
      }
    });
  }

  private async loadWorkspace(
    input: PrototypeCommandContext,
  ): Promise<Workspace | PrototypeApplicationFailure> {
    const base = await this.loadCanonicalWorkspace(input);
    if (isFailure(base)) return base;
    let sandbox;
    try {
      sandbox = await this.execution.ensurePrototypeSession({
        projectId: input.projectId,
        sessionId: input.sessionId,
      });
      if (sandbox.projectId !== input.projectId || sandbox.sessionId !== input.sessionId)
        return failure('CONFLICT', 'Prototype sandbox identity does not match the command.');
      if (
        sandbox.canonicalRevision !== base.canonicalRevision ||
        sandbox.workspaceFingerprint !== base.workspaceFingerprint
      )
        await this.execution.syncCanonicalWorkspace({
          sandbox,
          projectId: input.projectId,
          canonicalRevision: base.canonicalRevision,
          workspaceFingerprint: base.workspaceFingerprint,
          files: base.files,
        });
      if (
        sandbox.canonicalRevision !== base.canonicalRevision ||
        sandbox.workspaceFingerprint !== base.workspaceFingerprint
      )
        return failure('SANDBOX_UNAVAILABLE', 'Prototype sandbox synchronization failed closed.');
    } catch (caught) {
      return failure(
        'SANDBOX_UNAVAILABLE',
        caught instanceof Error ? caught.message : 'Prototype sandbox is unavailable.',
      );
    }
    return {
      ...base,
      sandbox,
      sandboxSessionId: sandbox.id,
    };
  }

  private async loadCanonicalWorkspace(
    input: PrototypeCommandContext,
  ): Promise<CanonicalWorkspace | PrototypeApplicationFailure> {
    const loaded = await this.canonical.read(input.projectId);
    if (!loaded.ok) return failure('PERSISTENCE_FAILED', loaded.error.message);
    if (loaded.value === null) return failure('PROJECT_NOT_FOUND', 'The project does not exist.');
    const record = loaded.value;
    if (record.project.activeArena !== 'Product')
      return failure('CONFLICT', 'The Product Prototype arena is not currently active.');
    const product = record.project.arenas.Product;
    if (product.workingRevision !== input.expectedWorkingRevision)
      return failure('STALE_REVISION', 'The Prototype command targets a stale working revision.');
    const parsed = productSource(record, input.projectId);
    if (isFailure(parsed)) return parsed;
    return {
      record,
      artifact: parsed.artifact,
      files: parsed.files,
      canonicalRevision: record.project.revision,
      workingRevision: product.workingRevision,
      workspaceFingerprint: workspaceFingerprintFor(parsed.files),
    };
  }

  private success<T>(workspace: PrototypeWorkspaceView, data: T): PrototypeApplicationSuccess<T> {
    return {
      success: true,
      canonicalRevision: workspace.canonicalRevision,
      workingRevision: workspace.workingRevision,
      workspaceFingerprint: workspace.workspaceFingerprint,
      data,
    };
  }

  private async withProjectLock<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.projectLocks.get(projectId);
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.projectLocks.set(projectId, current);
    if (previous !== undefined) await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.projectLocks.get(projectId) === current) this.projectLocks.delete(projectId);
    }
  }
}

interface AppStart {
  stopped: boolean;
  /** Whether the sandbox was asked. Until then nothing can be running. */
  launched: boolean;
  ended: Promise<unknown>;
}

interface CanonicalWorkspace extends Omit<PrototypeWorkspaceView, 'sandboxSessionId'> {
  readonly record: CanonicalProjectRecord;
  readonly artifact: ProductPrototypeArtifactV1;
}

interface Workspace extends CanonicalWorkspace {
  readonly sandboxSessionId: string;
  readonly sandbox: Awaited<ReturnType<ExecutionSandboxPort['ensurePrototypeSession']>>;
}

const bindingOf = ({ sandbox, canonicalRevision, workspaceFingerprint }: Workspace) => ({
  sandbox,
  canonicalRevision,
  workspaceFingerprint,
});

interface PromotionWorkspace extends CanonicalWorkspace {
  readonly sandboxSessionId: string;
  readonly sandbox?: Awaited<ReturnType<ExecutionSandboxPort['ensurePrototypeSession']>>;
}
