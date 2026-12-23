import {
  createProductPrototypeArtifact,
  editArenaWorking,
  productPrototypeArtifactAsJson,
  type Arena,
} from '@vibeproductpal/domain';
import {
  CanonicalProjectService,
  PrototypeApplicationService,
  sha256FileContent,
  workspaceFingerprintFor,
  type CanonicalProjectRecord,
  type ExecutionSandboxPort,
  type ProjectRepository,
  type ProjectRepositoryResult,
  type RunningApp,
  type RunningAppBrowserPort,
  type SandboxHandle,
  type SandboxWorkingTreeDiff,
} from '../src';
import { ProductPalMemoryServiceV1 } from '../src/product-pal-v1';

export const projectId = 'running-app-project';
const timestamp = '2026-12-23T00:00:00.000Z';

class MemoryRepository implements ProjectRepository {
  public record: CanonicalProjectRecord | null = null;
  public async read(): Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>> {
    return { ok: true, value: this.record };
  }
  public async persist(record: CanonicalProjectRecord): Promise<ProjectRepositoryResult<true>> {
    this.record = record;
    return { ok: true, value: true };
  }
}

/** One sandbox per project and session, as every real adapter keeps them. */
export class FakeSandbox implements ExecutionSandboxPort {
  public readonly calls: string[] = [];
  public readonly requestedPaths: string[] = [];
  public apps: RunningApp[] = [];
  /** Set to hold the next start until it resolves. */
  public startGate: Promise<void> | null = null;
  private runs = 0;
  private readonly handles = new Map<string, SandboxHandle>();
  private readonly files = new Map<string, Map<string, string>>();
  private readonly base = new Map<string, Map<string, string>>();

  public async probe() {
    return { ok: true, backend: 'fake', detail: 'test' } as const;
  }
  public async ensurePrototypeSession(input: { projectId: string; sessionId: string }) {
    this.calls.push('ensure');
    const key = `${input.projectId}:${input.sessionId}`;
    const known = this.handles.get(key);
    if (known !== undefined) return known;
    const handle: SandboxHandle = {
      id: `sandbox-${input.sessionId}`,
      ...input,
      kind: 'prototype',
      canonicalRevision: null,
      workspaceFingerprint: null,
    };
    this.handles.set(key, handle);
    return handle;
  }
  public async syncCanonicalWorkspace(
    input: Parameters<ExecutionSandboxPort['syncCanonicalWorkspace']>[0],
  ): Promise<void> {
    this.calls.push('sync');
    this.apps = this.apps.filter((app) => app.sandboxId !== input.sandbox.id);
    const files = new Map(input.files.map(({ path, content }) => [path, content]));
    this.files.set(input.sandbox.id, files);
    this.base.set(input.sandbox.id, new Map(files));
    input.sandbox.canonicalRevision = input.canonicalRevision;
    input.sandbox.workspaceFingerprint = input.workspaceFingerprint;
  }
  public async executeTask(input: Parameters<ExecutionSandboxPort['executeTask']>[0]) {
    return {
      ok: true,
      task: input.task.task,
      canonicalRevision: input.canonicalRevision,
      workspaceFingerprint: input.workspaceFingerprint,
      exitCode: 0,
      output: 'ok',
      timedOut: false,
    } as const;
  }
  public async preview(input: Parameters<ExecutionSandboxPort['preview']>[0]) {
    this.calls.push(`preview:${input.action}`);
    const gate = this.startGate;
    this.startGate = null;
    if (gate !== null) await gate;
    this.apps = this.apps.filter((app) => app.sandboxId !== input.sandbox.id);
    if (input.action === 'stop') return { status: 'stopped' };
    this.runs += 1;
    const files = this.files.get(input.sandbox.id) ?? new Map<string, string>();
    const app: RunningApp = {
      runId: `run-${this.runs}`,
      sandboxId: input.sandbox.id,
      sessionId: input.sandbox.sessionId,
      url: `http://127.0.0.1:${40_000 + this.runs}`,
      sourceFingerprint: workspaceFingerprintFor(
        [...files].map(([path, content]) => ({ path, content })),
      ),
      startedAt: new Date(Date.UTC(2026, 11, 23, 0, 0, this.runs)).toISOString(),
    };
    this.apps.push(app);
    return { status: 'running', url: app.url };
  }
  public async runningApps(id: string): Promise<readonly RunningApp[]> {
    this.calls.push('running');
    return id === projectId ? [...this.apps] : [];
  }
  public async stopApps(id: string): Promise<number> {
    this.calls.push('stop-apps');
    if (id !== projectId) return 0;
    const stopped = this.apps.length;
    this.apps = [];
    return stopped;
  }
  public async readDiagnostics(input: { sandbox: SandboxHandle }) {
    return {
      status: 'idle' as const,
      canonicalRevision: input.sandbox.canonicalRevision,
      workspaceFingerprint: input.sandbox.workspaceFingerprint,
      lines: [],
    };
  }
  public async inspectWorkingTree(
    input: Parameters<ExecutionSandboxPort['inspectWorkingTree']>[0],
  ) {
    if (input.request.operation !== 'read_many') return [];
    this.calls.push('read_many');
    this.requestedPaths.push(...input.request.paths);
    const files = this.files.get(input.sandbox.id);
    return input.request.paths.flatMap((path) => {
      // Every real adapter refuses the whole call for one path like this.
      if (path.includes('..') || path.startsWith('/') || path === '')
        throw new Error('Sandbox path is outside the bounded workspace.');
      const content = files?.get(path);
      return content === undefined ? [] : [{ path, content }];
    });
  }
  public async editWorkingTree(
    input: Parameters<ExecutionSandboxPort['editWorkingTree']>[0],
  ): Promise<void> {
    const files = this.files.get(input.sandbox.id)!;
    for (const edit of input.edits)
      if (edit.content === null) files.delete(edit.path);
      else files.set(edit.path, edit.content);
  }
  public async extractWorkingTreeDiff(
    input: Parameters<ExecutionSandboxPort['extractWorkingTreeDiff']>[0],
  ): Promise<SandboxWorkingTreeDiff> {
    const base = this.base.get(input.sandbox.id)!;
    const files = this.files.get(input.sandbox.id)!;
    return {
      projectId,
      sandboxSessionId: input.sandbox.id,
      baseCanonicalRevision: input.canonicalRevision,
      baseWorkspaceFingerprint: input.workspaceFingerprint,
      files: [...new Set([...base.keys(), ...files.keys()])].sort().flatMap((path) => {
        const before = base.get(path) ?? null;
        const content = files.get(path) ?? null;
        return before === content
          ? []
          : [
              {
                path,
                baseSha256: before === null ? null : sha256FileContent(before),
                currentSha256: content === null ? null : sha256FileContent(content),
                content,
              },
            ];
      }),
    };
  }
  public async qualifyExport(): Promise<never> {
    throw new Error('not used');
  }
  public async stopPrototypeSession(): Promise<void> {}
  public async destroy(): Promise<void> {}
}

export const createFixture = async (browser?: RunningAppBrowserPort) => {
  const repository = new MemoryRepository();
  const memory = new ProductPalMemoryServiceV1({ now: () => timestamp });
  const canonical = new CanonicalProjectService(repository, {
    now: () => timestamp,
    createProductPal: (id) => memory.create(id),
  });
  const opened = await canonical.open(projectId);
  if (!opened.ok) throw new Error('fixture open failed');
  const product = editArenaWorking(
    { ...opened.value.project, activeArena: 'Product' },
    projectId,
    'Product',
    productPrototypeArtifactAsJson(createProductPrototypeArtifact(projectId, 'design-1')),
    0,
    'user-manual',
    timestamp,
  );
  if (!product.ok) throw new Error('fixture product failed');
  repository.record = { ...opened.value, project: product.value.project };
  const sandbox = new FakeSandbox();
  const service = new PrototypeApplicationService(canonical, sandbox, {
    now: () => timestamp,
    ...(browser === undefined ? {} : { browser }),
  });
  const moveTo = (arena: Arena) => {
    const record = repository.record!;
    repository.record = {
      ...record,
      project: { ...record.project, activeArena: arena, revision: record.project.revision + 1 },
    };
  };
  return { repository, sandbox, service, moveTo };
};

export const context = (
  id = 'command-1',
  expectedWorkingRevision = 1,
  sessionId = 'session-1',
) => ({
  projectId,
  commandId: id,
  idempotencyKey: id,
  sessionId,
  expectedWorkingRevision,
  authority: { classification: 'user-directed' as const, sourceUserInstructionId: 'instruction-1' },
});
