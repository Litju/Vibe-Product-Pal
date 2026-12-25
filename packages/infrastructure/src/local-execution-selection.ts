import type {
  AcceptanceTarget,
  CanonicalSourceFile,
  CleanroomQualificationResult,
  ExecutionSandboxPort,
  PrototypeSandboxIdentity,
  RunningApp,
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
  (probe.detail.startsWith('runtime-image-missing')
    ? 'Apps run in an isolated container, and this computer needs a one-time setup for that first. ' +
      'Open Preview and press "Set up this computer". It downloads about 100 MB. '
    : probe.detail.startsWith('docker-too-old')
      ? 'Apps run in an isolated container, and Docker on this computer is too old for that. ' +
        'Update Docker Desktop, or Docker Engine to version 28 or newer, then try again. '
      : 'Apps run in an isolated container, and Docker is not ready on this computer. ' +
        'Install or start Docker Desktop, then try again. ') +
  `(Detail: ${probe.detail}) ` +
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
  /** No app was ever started here, so there is nothing to list or stop. */
  public async runningApps(_projectId: string): Promise<readonly RunningApp[]> {
    return [];
  }
  public async stopApps(_projectId: string): Promise<number> {
    return 0;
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
 *
 * A backend that opened a sandbox owns its containers, networks and volumes, and only it can
 * remove them. So a working container backend is never replaced, and one that is replaced
 * ends everything it holds first.
 */
export class SelectedLocalExecutionSandboxPort implements ExecutionSandboxPort {
  private selection: Promise<LocalExecutionSelection> | null = null;
  private preparing: Promise<LocalExecutionProbe> | null = null;
  /** Projects that ever had a sandbox here; asking about any other must not start a check. */
  private readonly projects = new Set<string>();
  private readonly opening = new Set<Promise<unknown>>();
  private closed = false;

  public constructor(
    private readonly environment: NodeJS.ProcessEnv = process.env,
    private readonly runtimeFactory: () => ContainerRuntime = () => new DockerCliRuntime(),
  ) {}

  public async selected(): Promise<LocalExecutionSelection> {
    const pending = (this.selection ??= selectLocalExecutionSandbox(
      this.environment,
      this.runtimeFactory(),
    ));
    const selection = await pending.catch((caught: unknown) => {
      if (this.selection === pending) this.selection = null;
      throw caught;
    });
    // "Not ready" is not remembered: the person may start Docker and try again.
    if (selection.isolation === 'unavailable' && this.selection === pending) this.selection = null;
    return selection;
  }

  /** One-time setup, only when a person asks for it: downloads and builds the runtime image. */
  public prepare(): Promise<LocalExecutionProbe> {
    return (this.preparing ??= this.prepareOnce().finally(() => {
      this.preparing = null;
    }));
  }

  private async prepareOnce(): Promise<LocalExecutionProbe> {
    await ContainerExecutionSandboxPort.prepareImage(this.runtimeFactory());
    // Also waits for a check that was already under way, so two backends are never both in use.
    let current: LocalExecutionSelection | null = null;
    while (this.selection !== null && current?.isolation !== 'trusted-unisolated') {
      current = await this.selected().catch(() => null);
      if (current?.isolation === 'container') return current.port.probe();
    }
    // Asked again: a check that began before the image existed must not answer for after.
    const next = selectLocalExecutionSandbox(this.environment, this.runtimeFactory());
    if (current?.isolation !== 'trusted-unisolated') {
      this.selection = next;
      return (await this.selected()).probe;
    }
    // The unisolated runner keeps serving until a container is ready to take over from it.
    const selection = await next;
    if (selection.isolation !== 'container') return selection.probe;
    this.selection = next;
    await Promise.allSettled(this.opening);
    for (const projectId of [...this.projects]) await current.port.stopPrototypeSession(projectId);
    return selection.probe;
  }

  /** Containers whose program ended without stopping them. Asks Docker only this one thing. */
  public async reapAbandoned(): Promise<void> {
    await new ContainerExecutionSandboxPort(this.runtimeFactory()).reapAbandonedResources();
  }

  public async close(): Promise<void> {
    this.closed = true;
    if (this.selection !== null) await (await this.selected()).port.close?.();
  }

  private async port(): Promise<ExecutionSandboxPort> {
    if (this.closed) throw new Error('This program is closing, so no sandbox is opened.');
    return (await this.selected()).port;
  }

  public async probe(): Promise<LocalExecutionProbe> {
    return (await this.port()).probe();
  }
  public async ensurePrototypeSession(input: PrototypeSandboxIdentity): Promise<SandboxHandle> {
    const port = await this.port();
    this.projects.add(input.projectId);
    const opening = port.ensurePrototypeSession(input);
    this.opening.add(opening);
    try {
      return await opening;
    } finally {
      this.opening.delete(opening);
    }
  }
  public async openAcceptance(
    input: Parameters<NonNullable<ExecutionSandboxPort['openAcceptance']>>[0],
  ): Promise<AcceptanceTarget | null> {
    return (await (await this.port()).openAcceptance?.(input)) ?? null;
  }
  public async runningApps(projectId: string): Promise<readonly RunningApp[]> {
    return this.projects.has(projectId) ? (await this.port()).runningApps(projectId) : [];
  }
  public async stopApps(projectId: string): Promise<number> {
    return this.projects.has(projectId) ? (await this.port()).stopApps(projectId) : 0;
  }
  public async appCrashed(projectId: string): Promise<boolean> {
    return (
      this.projects.has(projectId) && ((await (await this.port()).appCrashed?.(projectId)) ?? false)
    );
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
    if (this.projects.has(projectId)) await (await this.port()).stopPrototypeSession(projectId);
  }
  public async destroy(handle: SandboxHandle): Promise<void> {
    return (await this.port()).destroy(handle);
  }
}
