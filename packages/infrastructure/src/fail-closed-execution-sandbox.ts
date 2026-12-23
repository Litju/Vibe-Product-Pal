import type {
  CleanroomQualificationResult,
  ExecutionSandboxPort,
  PrototypeSandboxIdentity,
  RunningApp,
  SandboxHandle,
} from '@vibeproductpal/application';

const unavailable = (): never => {
  throw new Error('Remote production execution is unavailable; local execution is disabled.');
};

export class FailClosedExecutionSandboxPort implements ExecutionSandboxPort {
  public async probe() {
    return {
      ok: false,
      backend: 'unavailable',
      detail: 'Remote production execution is unavailable; local execution is disabled.',
    } as const;
  }
  public async ensurePrototypeSession(_input: PrototypeSandboxIdentity): Promise<SandboxHandle> {
    return unavailable();
  }
  public async syncCanonicalWorkspace(
    _input: Parameters<ExecutionSandboxPort['syncCanonicalWorkspace']>[0],
  ): Promise<void> {
    return unavailable();
  }
  public async executeTask(_input: Parameters<ExecutionSandboxPort['executeTask']>[0]) {
    return unavailable();
  }
  public async preview(_input: Parameters<ExecutionSandboxPort['preview']>[0]) {
    return unavailable();
  }
  /** No app was ever started here, so there is nothing to list or stop. */
  public async runningApps(_projectId: string): Promise<readonly RunningApp[]> {
    return [];
  }
  public async stopApps(_projectId: string): Promise<number> {
    return 0;
  }
  public async readDiagnostics(_input: Parameters<ExecutionSandboxPort['readDiagnostics']>[0]) {
    return unavailable();
  }
  public async inspectWorkingTree(
    _input: Parameters<ExecutionSandboxPort['inspectWorkingTree']>[0],
  ) {
    return unavailable();
  }
  public async editWorkingTree(
    _input: Parameters<ExecutionSandboxPort['editWorkingTree']>[0],
  ): Promise<void> {
    return unavailable();
  }
  public async extractWorkingTreeDiff(
    _input: Parameters<ExecutionSandboxPort['extractWorkingTreeDiff']>[0],
  ) {
    return unavailable();
  }
  public async qualifyExport(
    _input: Parameters<ExecutionSandboxPort['qualifyExport']>[0],
  ): Promise<CleanroomQualificationResult> {
    return unavailable();
  }
  public async stopPrototypeSession(_projectId: string): Promise<void> {}
  public async destroy(_handle: SandboxHandle): Promise<void> {}
}
