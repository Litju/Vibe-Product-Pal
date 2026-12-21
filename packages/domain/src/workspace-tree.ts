/**
 * WorkspaceTree V2: the one operation protocol for changing generated source.
 *
 * Agent, API, application, sandbox and UI share these limits and these
 * operations. An operation names the exact bytes it expects to replace, so a
 * stale proposal fails instead of overwriting newer work.
 */
export const WORKSPACE_LIMITS = Object.freeze({
  maxFiles: 400,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 4 * 1024 * 1024,
  maxOperations: 60,
  maxPathLength: 180,
});

export interface WorkspaceFile {
  readonly path: string;
  readonly content: string;
}

export type WorkspaceOperation =
  | { readonly type: 'create'; readonly path: string; readonly content: string }
  | {
      readonly type: 'modify';
      readonly path: string;
      readonly baseSha256: string;
      readonly content: string;
    }
  | { readonly type: 'delete'; readonly path: string; readonly baseSha256: string }
  | {
      readonly type: 'rename';
      readonly path: string;
      readonly to: string;
      readonly baseSha256: string;
      /** Omitted when the bytes move unchanged. */
      readonly content?: string;
    };

export type WorkspaceErrorCode =
  | 'INVALID_PATH'
  | 'RESERVED_PATH'
  | 'UNSUPPORTED_FILE_TYPE'
  | 'PATH_COLLISION'
  | 'TARGET_EXISTS'
  | 'TARGET_NOT_FOUND'
  | 'STALE_BASE'
  | 'CONFLICTING_OPERATIONS'
  | 'LIMIT_EXCEEDED'
  | 'SECRET_CONTENT'
  | 'MALFORMED_OPERATION';

export interface WorkspaceError {
  readonly code: WorkspaceErrorCode;
  readonly path: string;
  readonly message: string;
}
export type WorkspaceResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: WorkspaceError };
