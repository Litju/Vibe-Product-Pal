import { WORKSPACE_LIMITS, type RequirementCoverage } from '@vibeproductpal/domain';
import { sha256FileContent } from './export-service';

/** Diff entries a promotion may carry: a rename is two entries, so the budget is twice the operation cap. */
export const DIFF_ENTRY_LIMIT = WORKSPACE_LIMITS.maxOperations * 2;

export interface CanonicalSourceFile {
  readonly path: string;
  readonly content: string;
}

export interface PrototypeSandboxIdentity {
  readonly projectId: string;
  readonly sessionId: string;
}

/**
 * Opaque identity and binding metadata for a Prototype working environment.
 * Provider handles, host paths, container names, and SDK objects stay inside
 * concrete adapters.
 */
export interface SandboxHandle {
  readonly id: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly kind: 'prototype' | 'export-cleanroom';
  canonicalRevision: number | null;
  workspaceFingerprint: string | null;
}

export type SandboxTask =
  | {
      readonly task:
        | 'typecheck'
        | 'lint'
        | 'test'
        | 'build'
        /** Not a script: the evaluator observes the running app from outside. */
        | 'requirements'
        | 'lock_dependencies'
        | 'install_dependencies'
        | 'verify_checksums';
    }
  | { readonly task: 'package_script'; readonly name: string };

export interface SandboxTaskResult {
  readonly ok: boolean;
  readonly task: SandboxTask['task'];
  readonly canonicalRevision: number;
  readonly workspaceFingerprint: string;
  readonly exitCode: number;
  readonly output: string;
  readonly timedOut: boolean;
  /** Set when this is the recorded pass for the very same source, and nothing was run again. */
  readonly reused?: true;
  /** For a generated app: which requirements are proved, or for `test`, which it claims. */
  readonly requirements?: RequirementCoverage;
}

export interface SandboxDiagnostics {
  readonly status: 'idle' | 'running' | 'stopped' | 'unavailable';
  readonly canonicalRevision: number | null;
  readonly workspaceFingerprint: string | null;
  readonly lines: readonly string[];
  /** Optional: preview lifecycle detail added by the containment work. */
  readonly previewState?: 'idle' | 'starting' | 'ready' | 'crashed' | 'stopped';
  /** Optional: exit code of a preview server that stopped on its own. */
  readonly exitCode?: number;
}

export interface CleanroomQualificationResult {
  readonly ok: boolean;
  readonly canonicalRevision: number;
  readonly workspaceFingerprint: string;
  readonly checks: readonly SandboxTaskResult[];
  readonly manifestSha256: string;
  readonly destroyed: boolean;
}

export type SandboxInspectionRequest =
  | { readonly operation: 'read'; readonly path: string }
  /** Answers only for the files that exist. Read together, because one read costs a container. */
  | { readonly operation: 'read_many'; readonly paths: readonly string[] }
  | { readonly operation: 'glob'; readonly pattern: string }
  | { readonly operation: 'grep'; readonly pattern: string; readonly path?: string };

export interface SandboxInspectionResult {
  readonly path: string;
  readonly content?: string;
  readonly line?: string;
}

export interface SandboxWorkingTreeDiff {
  readonly projectId: string;
  readonly sandboxSessionId: string;
  readonly baseCanonicalRevision: number;
  readonly baseWorkspaceFingerprint: string;
  readonly files: readonly {
    readonly path: string;
    readonly baseSha256: string | null;
    readonly currentSha256: string | null;
    readonly content: string | null;
  }[];
}

/**
 * A second instance of the app, for the evaluator alone: the same source, a new empty database,
 * and no connection to the app a person is using. Closing it removes its data.
 */
export interface AcceptanceTarget {
  /** Where it runs, for the evidence. */
  readonly environment: string;
  readonly url: string;
  /** Stops the process and starts it again on the same data. Answers with its address. */
  restart(): Promise<string>;
  close(): Promise<void>;
}

/** One app a sandbox is serving now. */
export interface RunningApp {
  /** New on every start, also when the address stays the same. */
  readonly runId: string;
  readonly sandboxId: string;
  readonly sessionId: string;
  readonly url: string;
  /**
   * The exact source it serves, prepared changes included. A built app keeps the source it was
   * started from. A development server follows every edit; during one this matches no source.
   */
  readonly sourceFingerprint: string;
  readonly startedAt: string;
}

export interface ExecutionSandboxPort {
  /** Set when several server processes serve one project, so a stop must be kept for all. */
  readonly shared?: boolean;
  probe(): Promise<{ readonly ok: boolean; readonly backend: string; readonly detail: string }>;
  /** Optional: a one-time setup of this computer, run only when a person asks for it. */
  prepare?(): Promise<{ readonly ok: boolean; readonly backend: string; readonly detail: string }>;
  ensurePrototypeSession(input: PrototypeSandboxIdentity): Promise<SandboxHandle>;
  syncCanonicalWorkspace(input: {
    readonly sandbox: SandboxHandle;
    readonly projectId: string;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly files: readonly CanonicalSourceFile[];
  }): Promise<void>;
  executeTask(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly task: SandboxTask;
  }): Promise<SandboxTaskResult>;
  preview(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly action: 'start' | 'restart' | 'stop';
    /** When the person asked, in milliseconds. A stop that came later wins over this start. */
    readonly askedAt?: number;
    /** Answers false once a stop that is kept outside every sandbox came after `askedAt`. */
    readonly stillWanted?: () => Promise<boolean>;
  }): Promise<{
    readonly status: string;
    readonly url?: string;
    /** Optional: the preview profile that was served, e.g. fullstack-hono-pglite.v1. */
    readonly profile?: string;
    /** Optional: true only after the app answered its readiness check. */
    readonly ready?: boolean;
  }>;
  /** Absent, or answers null, where no isolated copy of the app can be served. */
  openAcceptance?(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
  }): Promise<AcceptanceTarget | null>;
  /**
   * The apps this project is running, newest last. Never opens a sandbox, and throws when it
   * cannot be known: an empty list means that none runs.
   */
  runningApps(projectId: string): Promise<readonly RunningApp[]>;
  /**
   * Stops every app this project is running and answers how many. Needs no revision, opens no
   * sandbox, keeps prepared changes, and throws when an app could not be stopped. A start that
   * is under way is given up at once.
   */
  stopApps(projectId: string): Promise<number>;
  /** Optional: whether the app `runningApps` no longer lists ended by itself. */
  appCrashed?(projectId: string): Promise<boolean>;
  /** Optional: whether the last stop also ended prepared changes. Answers true once. */
  discardedChanges?(projectId: string): Promise<boolean>;
  readDiagnostics(input: {
    readonly sandbox: SandboxHandle;
    readonly limit: number;
  }): Promise<SandboxDiagnostics>;
  inspectWorkingTree(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly request: SandboxInspectionRequest;
  }): Promise<readonly SandboxInspectionResult[]>;
  editWorkingTree(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly edits: readonly {
      readonly path: string;
      readonly expectedSha256: string | null;
      readonly content: string | null;
    }[];
  }): Promise<void>;
  extractWorkingTreeDiff(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
  }): Promise<SandboxWorkingTreeDiff>;
  qualifyExport(input: {
    readonly projectId: string;
    readonly sessionId: string;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly files: readonly CanonicalSourceFile[];
  }): Promise<CleanroomQualificationResult>;
  /** Ends every sandbox of the project, and throws when something of it still runs. */
  stopPrototypeSession(projectId: string): Promise<void>;
  destroy(handle: SandboxHandle): Promise<void>;
  /** Optional: removes what a server that ended without cleaning up left on this computer. */
  reapAbandoned?(): Promise<void>;
  /** Optional: ends everything this process opened, because it is about to end itself. */
  close?(): Promise<void>;
}

export const normalizeSandboxPath = (value: string): string => {
  const normalized = value.replaceAll('\\', '/');
  if (
    normalized.length === 0 ||
    normalized.length > 240 ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:($|\/)/u.test(normalized) ||
    normalized.includes('\0') ||
    normalized.split('/').some((part) => part === '' || part === '.' || part === '..')
  )
    throw new Error('Sandbox path is outside the bounded workspace.');
  return normalized;
};

export const workspaceFingerprintFor = (files: readonly CanonicalSourceFile[]): string =>
  `sha256:${sha256FileContent(
    files
      .map(({ path, content }) => `${normalizeSandboxPath(path)}\0${content}`)
      .sort()
      .join('\n'),
  )}`;

/**
 * Validate a sandbox diff against the exact canonical source it was derived
 * from. This is the promotion seam; it never writes canonical state.
 */
export const validateSandboxDiffPromotion = (input: {
  readonly projectId: string;
  readonly canonicalRevision: number;
  readonly workspaceFingerprint: string;
  readonly canonicalFiles: readonly CanonicalSourceFile[];
  readonly diff: SandboxWorkingTreeDiff;
}): readonly CanonicalSourceFile[] => {
  if (
    input.diff.projectId !== input.projectId ||
    input.diff.baseCanonicalRevision !== input.canonicalRevision ||
    input.diff.baseWorkspaceFingerprint !== input.workspaceFingerprint ||
    workspaceFingerprintFor(input.canonicalFiles) !== input.workspaceFingerprint
  )
    throw new Error('Sandbox diff cannot be promoted from a stale canonical base.');
  if (input.diff.files.length === 0 || input.diff.files.length > DIFF_ENTRY_LIMIT)
    throw new Error('Sandbox diff promotion set is not bounded.');

  const files = new Map<string, string>();
  for (const file of input.canonicalFiles) {
    const path = normalizeSandboxPath(file.path);
    if (files.has(path)) throw new Error('Canonical source contains duplicate paths.');
    files.set(path, file.content);
  }
  const changedPaths = new Set<string>();
  for (const change of input.diff.files) {
    const path = normalizeSandboxPath(change.path);
    if (changedPaths.has(path)) throw new Error('Sandbox diff contains duplicate paths.');
    changedPaths.add(path);
    const canonical = files.get(path) ?? null;
    const canonicalHash = canonical === null ? null : sha256FileContent(canonical);
    if (canonicalHash !== change.baseSha256)
      throw new Error('Sandbox diff base hash no longer matches canonical source.');
    if (change.content === null) {
      files.delete(path);
      continue;
    }
    if (sha256FileContent(change.content) !== change.currentSha256)
      throw new Error('Sandbox diff content hash is invalid.');
    files.set(path, change.content);
  }
  return [...files]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, content]) => ({ path, content }));
};
