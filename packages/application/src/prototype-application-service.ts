import {
  parseProductPrototypeArtifact,
  type ProductPrototypeArtifactV1,
} from '@vibeproductpal/contracts';
import {
  editArenaWorking,
  validateProductPrototype,
  type JsonValue,
  type ProductSourceFileV1,
} from '@vibeproductpal/domain';
import { sha256FileContent } from './export-service';
import {
  canonicalProjectFingerprint,
  type CanonicalProjectRecord,
  type CanonicalProjectService,
} from './canonical-project-service';
import {
  type CanonicalSourceFile,
  type ExecutionSandboxPort,
  type SandboxDiagnostics,
  type SandboxInspectionRequest,
  type SandboxInspectionResult,
  type SandboxTask,
  type SandboxTaskResult,
  type SandboxWorkingTreeDiff,
  normalizeSandboxPath,
  validateSandboxDiffPromotion,
  workspaceFingerprintFor,
} from './execution-sandbox-port';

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
  readonly error: { readonly code: PrototypeApplicationErrorCode; readonly message: string };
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

export interface PrototypePatchWorkingTreeCommand extends PrototypeCommandContext {
  readonly files: readonly { readonly path: string; readonly patch: string }[];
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

type ResultData =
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
  const files: ProductSourceFileV1[] = artifact.source.files.flatMap((file) => {
    const change = changes.get(file.path);
    if (change === undefined) return [file];
    return change.content === null
      ? []
      : [{ ...file, content: change.content, origin: 'product-pal-approved' as const }];
  });
  const languageForPath = (path: string): ProductSourceFileV1['language'] => {
    if (path.endsWith('.tsx')) return 'tsx';
    if (path.endsWith('.css')) return 'css';
    if (path.endsWith('.html')) return 'html';
    if (path.endsWith('.json')) return 'json';
    if (path.endsWith('.md')) return 'markdown';
    return 'typescript';
  };
  for (const change of diff.files)
    if (!artifact.source.files.some(({ path }) => path === change.path) && change.content !== null)
      files.push({
        path: change.path,
        language: languageForPath(change.path),
        content: change.content,
        origin: 'product-pal-approved',
      });
  const next = {
    ...artifact,
    source: { ...artifact.source, revision: artifact.source.revision + 1, files },
  };
  const valid = validateProductPrototype(next, artifact.projectId);
  return valid.ok ? valid.value : failure('INVALID_OPERATION', valid.error.message);
};

export class PrototypeApplicationService {
  private readonly idempotency = new Map<string, PrototypeApplicationResult<ResultData>>();
  private readonly projectLocks = new Map<string, Promise<void>>();

  public constructor(
    private readonly canonical: CanonicalProjectService,
    private readonly execution: ExecutionSandboxPort,
    private readonly options: { readonly now: () => string },
  ) {}

  public async inspectPrototype(
    input: PrototypeInspectCommand,
  ): Promise<PrototypeApplicationResult<ResultData>> {
    return this.withWorkspace<ResultData>(input, async (workspace) => {
      if (input.request.operation === 'runtime')
        return this.success<ResultData>(
          workspace,
          await this.execution.readDiagnostics({ sandbox: workspace.sandbox, limit: 100 }),
        );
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

  public async patchPrototypeWorkingTree(
    input: PrototypePatchWorkingTreeCommand,
  ): Promise<PrototypeApplicationResult<PrototypePatchWorkingTreeResult>> {
    const contextFailure = isBoundedContext(input);
    if (contextFailure !== null) return contextFailure;
    if (input.files.length === 0 || input.files.length > 20)
      return failure('INVALID_OPERATION', 'Prototype patch set is not bounded.');
    const prior = this.idempotency.get(replayKey(input, 'working'));
    if (prior !== undefined)
      return prior as PrototypeApplicationResult<PrototypePatchWorkingTreeResult>;
    return this.withWorkspace(input, async (workspace) => {
      const canonicalByPath = new Map(workspace.files.map((file) => [file.path, file.content]));
      const edits = input.files.map((candidate) => {
        const before = canonicalByPath.get(candidate.path);
        if (before === undefined) throw new Error('Prototype patch target does not exist.');
        return {
          path: candidate.path,
          expectedSha256: sha256FileContent(before),
          content: candidate.patch,
        };
      });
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
      const paths = new Set(edits.map((edit) => edit.path));
      if (diff.files.length !== paths.size || diff.files.some((file) => !paths.has(file.path)))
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
      const result = await this.execution.executeTask({ ...binding, task: input.task });
      if (input.expectedSourceFingerprint !== undefined && !(await isClean()))
        return failure('CONFLICT', 'The sandbox source changed while checks were running.');
      return this.success(workspace, result);
    });
  }

  public async previewPrototype(
    input: PrototypePreviewCommand,
  ): Promise<PrototypeApplicationResult<{ readonly status: string; readonly url?: string }>> {
    return this.withWorkspace(input, async (workspace) =>
      this.success(
        workspace,
        await this.execution.preview({
          sandbox: workspace.sandbox,
          canonicalRevision: workspace.canonicalRevision,
          workspaceFingerprint: workspace.workspaceFingerprint,
          action: input.action,
        }),
      ),
    );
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
    if (input.files.length === 0 || input.files.length > 20)
      return failure('INVALID_OPERATION', 'Prototype patch set is not bounded.');
    return this.withWorkspace<PrototypePromotionResult | { readonly changed: false }>(
      input,
      async (workspace) => {
        const prior = this.idempotency.get(replayKey(input, 'canonical'));
        if (prior !== undefined)
          return prior as PrototypeApplicationResult<PrototypePromotionResult>;
        const canonicalByPath = new Map(workspace.files.map((file) => [file.path, file.content]));
        const changes: SandboxWorkingTreeDiff['files'][number][] = [];
        const seen = new Set<string>();
        for (const { path, patch } of input.files) {
          const before = canonicalByPath.get(path);
          if (before === undefined || seen.has(path))
            return failure(
              'INVALID_OPERATION',
              'Prototype edit targets must be distinct existing files.',
            );
          seen.add(path);
          if (before !== patch)
            changes.push({
              path,
              baseSha256: sha256FileContent(before),
              currentSha256: sha256FileContent(patch),
              content: patch,
            });
        }
        const diff: SandboxWorkingTreeDiff = {
          projectId: input.projectId,
          sandboxSessionId: workspace.sandbox.id,
          baseCanonicalRevision: workspace.canonicalRevision,
          baseWorkspaceFingerprint: workspace.workspaceFingerprint,
          files: changes,
        };
        if (changes.length === 0) return this.success(workspace, { changed: false as const });
        return this.commitSourceDiff(input, workspace, diff);
      },
    );
  }

  public async promotePrototypeDiff(
    input: PrototypePromotionCommand,
  ): Promise<PrototypeApplicationResult<PrototypePromotionResult>> {
    const contextFailure = isBoundedContext(input) ?? userAuthority(input);
    if (contextFailure !== null) return contextFailure;
    const prior = this.idempotency.get(replayKey(input, 'canonical'));
    if (prior !== undefined) return prior as PrototypeApplicationResult<PrototypePromotionResult>;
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
      return this.commitSourceDiff(input, workspace, input.promotion.diff);
    });
  }

  /**
   * Commits a prepared proposal after an authenticated editor explicitly clicks Apply.
   * The proposal is checked against current canonical revisions and file hashes; the browser
   * approval does not need to recreate the sandbox session that originally produced it.
   */
  public async approvePrototypeDiff(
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
      promotion.diff.files.length > 20 ||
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
    if (input.action === 'refresh-preview')
      return this.previewPrototype({ ...input, action: 'restart' });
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

interface CanonicalWorkspace extends Omit<PrototypeWorkspaceView, 'sandboxSessionId'> {
  readonly record: CanonicalProjectRecord;
  readonly artifact: ProductPrototypeArtifactV1;
}

interface Workspace extends CanonicalWorkspace {
  readonly sandboxSessionId: string;
  readonly sandbox: Awaited<ReturnType<ExecutionSandboxPort['ensurePrototypeSession']>>;
}

interface PromotionWorkspace extends CanonicalWorkspace {
  readonly sandboxSessionId: string;
  readonly sandbox?: Awaited<ReturnType<ExecutionSandboxPort['ensurePrototypeSession']>>;
}
