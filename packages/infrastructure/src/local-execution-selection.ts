import type {
  CanonicalSourceFile,
  CleanroomQualificationResult,
  ExecutionSandboxPort,
  PrototypeSandboxIdentity,
  SandboxHandle,
  SandboxInspectionRequest,
  SandboxInspectionResult,
  SandboxTask,
  SandboxTaskResult,
  SandboxWorkingTreeDiff,
} from '@vibeproductpal/application';
import { BoundedLocalExecutionSandboxPort } from './bounded-local-execution-sandbox';
import {
  ContainerExecutionSandboxPort,
  DockerCliRuntime,
  type ContainerRuntime,
} from './container-execution-sandbox';

/**
 * Set to exactly "1" by the person running the host, and only then, to allow
 * prototype code to run without containment on this machine. Nothing else sets it.
 */
export const TRUSTED_LOCAL_EXECUTION_ENV = 'VPP_TRUSTED_LOCAL_EXECUTION';

export interface LocalExecutionProbe {
  readonly ok: boolean;
  readonly backend: string;
  readonly detail: string;
}

export interface LocalExecutionSelection {
  readonly port: ExecutionSandboxPort;
  readonly isolation: 'container' | 'trusted-unisolated' | 'unavailable';
  readonly probe: LocalExecutionProbe;
}

const failureMessage = (probe: LocalExecutionProbe): string =>
  `Local prototype execution needs an isolated container runtime, and it is not available (${probe.detail}). ` +
  'Start Docker Desktop, run `node packages/infrastructure/scripts/prepare-container-sandbox.ts` once, then retry. ' +
  `Setting ${TRUSTED_LOCAL_EXECUTION_ENV}=1 runs prototype code WITHOUT containment on this machine; use it only for code you trust.`;

/** Refuses every operation with the actionable reason. Never runs prototype code. */
export class UnavailableLocalExecutionSandboxPort implements ExecutionSandboxPort {
  public constructor(private readonly probeResult: LocalExecutionProbe) {}

  private refuse(): never {
    throw new Error(failureMessage(this.probeResult));
  }

  public async probe(): Promise<LocalExecutionProbe> {
    return { ...this.probeResult, detail: failureMessage(this.probeResult) };
  }
  public async ensurePrototypeSession(_input: PrototypeSandboxIdentity): Promise<SandboxHandle> {
    return this.refuse();
  }
  public async syncCanonicalWorkspace(_input: {
    readonly sandbox: SandboxHandle;
    readonly projectId: string;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly files: readonly CanonicalSourceFile[];
  }): Promise<void> {
    return this.refuse();
  }
  public async executeTask(_input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly task: SandboxTask;
  }): Promise<SandboxTaskResult> {
    return this.refuse();
  }
  public async preview(_input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly action: 'start' | 'restart' | 'stop';
  }): Promise<{ readonly status: string; readonly url?: string }> {
    return this.refuse();
  }
  public async readDiagnostics(_input: {
    readonly sandbox: SandboxHandle;
    readonly limit: number;
  }): Promise<{
    readonly status: 'idle' | 'running' | 'stopped' | 'unavailable';
    readonly canonicalRevision: number | null;
    readonly workspaceFingerprint: string | null;
    readonly lines: readonly string[];
  }> {
    return this.refuse();
  }
  public async inspectWorkingTree(_input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly request: SandboxInspectionRequest;
  }): Promise<readonly SandboxInspectionResult[]> {
    return this.refuse();
  }
  public async editWorkingTree(_input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly edits: readonly {
      readonly path: string;
      readonly expectedSha256: string | null;
      readonly content: string | null;
    }[];
  }): Promise<void> {
    return this.refuse();
  }
  public async extractWorkingTreeDiff(_input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
  }): Promise<SandboxWorkingTreeDiff> {
    return this.refuse();
  }
  public async qualifyExport(_input: {
    readonly projectId: string;
    readonly sessionId: string;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly files: readonly CanonicalSourceFile[];
  }): Promise<CleanroomQualificationResult> {
    return this.refuse();
  }
  public async stopPrototypeSession(_projectId: string): Promise<void> {}
  public async destroy(_handle: SandboxHandle): Promise<void> {}
}

/**
 * The selection policy for local execution.
 *
 * 1. The container port, when the Docker engine answers and its containment
 *    self-check passes.
 * 2. Otherwise the unisolated bounded runner, only when the host set
 *    VPP_TRUSTED_LOCAL_EXECUTION=1 explicitly.
 * 3. Otherwise an unavailable port that explains what to do.
 */
export const selectLocalExecutionSandbox = async (
  environment: NodeJS.ProcessEnv = process.env,
  runtime: ContainerRuntime = new DockerCliRuntime(),
): Promise<LocalExecutionSelection> => {
  const container = new ContainerExecutionSandboxPort(runtime);
  await container.reapAbandonedResources().catch(() => 0);
  const probe: LocalExecutionProbe = await container.probe().catch((caught: unknown) => ({
    ok: false,
    backend: 'container-docker-cli',
    detail: `docker-probe-failed: ${caught instanceof Error ? caught.message : 'unknown error'}`,
  }));
  if (probe.ok) return { port: container, isolation: 'container', probe };
  if (environment[TRUSTED_LOCAL_EXECUTION_ENV] === '1') {
    const local = new BoundedLocalExecutionSandboxPort();
    return {
      port: local,
      isolation: 'trusted-unisolated',
      probe: {
        ok: true,
        backend: 'bounded-local-development',
        detail: `not-production-isolation: ${TRUSTED_LOCAL_EXECUTION_ENV}=1 was set; container containment unavailable (${probe.detail})`,
      },
    };
  }
  return {
    port: new UnavailableLocalExecutionSandboxPort(probe),
    isolation: 'unavailable',
    probe,
  };
};

/**
 * An ExecutionSandboxPort that resolves its selection on first use. The
 * platforms need a synchronous port, and the Docker probe is asynchronous.
 */
export class SelectedLocalExecutionSandboxPort implements ExecutionSandboxPort {
  private selection: Promise<LocalExecutionSelection> | null = null;

  public constructor(
    private readonly environment: NodeJS.ProcessEnv = process.env,
    private readonly runtimeFactory: () => ContainerRuntime = () => new DockerCliRuntime(),
  ) {}

  public selected(): Promise<LocalExecutionSelection> {
    this.selection ??= selectLocalExecutionSandbox(this.environment, this.runtimeFactory());
    return this.selection;
  }

  private async port(): Promise<ExecutionSandboxPort> {
    return (await this.selected()).port;
  }

  public async probe(): Promise<LocalExecutionProbe> {
    return (await this.port()).probe();
  }
  public async ensurePrototypeSession(input: PrototypeSandboxIdentity): Promise<SandboxHandle> {
    return (await this.port()).ensurePrototypeSession(input);
  }
  public async syncCanonicalWorkspace(
    input: Parameters<ExecutionSandboxPort['syncCanonicalWorkspace']>[0],
  ): Promise<void> {
    return (await this.port()).syncCanonicalWorkspace(input);
  }
  public async executeTask(
    input: Parameters<ExecutionSandboxPort['executeTask']>[0],
  ): Promise<SandboxTaskResult> {
    return (await this.port()).executeTask(input);
  }
  public async preview(
    input: Parameters<ExecutionSandboxPort['preview']>[0],
  ): Promise<{ readonly status: string; readonly url?: string }> {
    return (await this.port()).preview(input);
  }
  public async readDiagnostics(
    input: Parameters<ExecutionSandboxPort['readDiagnostics']>[0],
  ): Promise<Awaited<ReturnType<ExecutionSandboxPort['readDiagnostics']>>> {
    return (await this.port()).readDiagnostics(input);
  }
  public async inspectWorkingTree(
    input: Parameters<ExecutionSandboxPort['inspectWorkingTree']>[0],
  ): Promise<readonly SandboxInspectionResult[]> {
    return (await this.port()).inspectWorkingTree(input);
  }
  public async editWorkingTree(
    input: Parameters<ExecutionSandboxPort['editWorkingTree']>[0],
  ): Promise<void> {
    return (await this.port()).editWorkingTree(input);
  }
  public async extractWorkingTreeDiff(
    input: Parameters<ExecutionSandboxPort['extractWorkingTreeDiff']>[0],
  ): Promise<SandboxWorkingTreeDiff> {
    return (await this.port()).extractWorkingTreeDiff(input);
  }
  public async qualifyExport(
    input: Parameters<ExecutionSandboxPort['qualifyExport']>[0],
  ): Promise<CleanroomQualificationResult> {
    return (await this.port()).qualifyExport(input);
  }
  public async stopPrototypeSession(projectId: string): Promise<void> {
    return (await this.port()).stopPrototypeSession(projectId);
  }
  public async destroy(handle: SandboxHandle): Promise<void> {
    return (await this.port()).destroy(handle);
  }
}
