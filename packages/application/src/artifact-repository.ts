import type {
  AcceptedArenaSnapshot,
  ArtifactEnvelope,
  ArtifactSchemaKey,
  WorkingArtifactDraft,
} from '@vibeproductpal/contracts';
import type { JsonValue } from '@vibeproductpal/domain';

export type ArtifactRepositoryResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ArtifactRepositoryFailure };

export interface ArtifactRepositoryFailureBase {
  readonly message: string;
}

export type ArtifactRepositoryFailure =
  | (ArtifactRepositoryFailureBase & {
      readonly code: 'NOT_FOUND';
      readonly entity: 'working' | 'snapshot';
      readonly id: string;
    })
  | (ArtifactRepositoryFailureBase & {
      readonly code: 'ALREADY_EXISTS';
      readonly entity: 'working' | 'snapshot';
      readonly id: string;
    })
  | (ArtifactRepositoryFailureBase & {
      readonly code: 'SNAPSHOT_CONFLICT';
      readonly snapshotId: string;
      readonly reason: string;
    })
  | (ArtifactRepositoryFailureBase & {
      readonly code: 'STALE_REVISION';
      readonly artifactId: string;
      readonly expectedRevision: number;
      readonly currentRevision: number;
    })
  | (ArtifactRepositoryFailureBase & {
      readonly code: 'UNSUPPORTED_SCHEMA_VERSION';
      readonly artifactType: string;
      readonly receivedVersion: number;
      readonly supportedVersions: readonly number[];
    })
  | (ArtifactRepositoryFailureBase & {
      readonly code: 'VALIDATION_FAILED';
      readonly stage: 'envelope' | 'payload' | 'reference' | 'hash';
      readonly issueIds: readonly string[];
    })
  | (ArtifactRepositoryFailureBase & {
      readonly code: 'MIGRATION_FAILED';
      readonly artifactType: string;
      readonly fromVersion: number;
      readonly toVersion: number;
      readonly reason: string;
    })
  | (ArtifactRepositoryFailureBase & {
      readonly code: 'STORAGE_FAILURE';
      readonly operation: string;
      readonly retryable: boolean;
    })
  | (ArtifactRepositoryFailureBase & {
      readonly code: 'IDEMPOTENCY_CONFLICT';
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    });

export interface ArtifactRepository {
  getWorking<TPayload extends JsonValue>(
    key: ArtifactSchemaKey<TPayload>,
    projectId: string,
  ): Promise<ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>>;
  saveWorking<TPayload extends JsonValue>(
    key: ArtifactSchemaKey<TPayload>,
    draft: WorkingArtifactDraft<TPayload>,
    expectedRevision: number,
  ): Promise<ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>>;
  getSnapshot<TPayload extends JsonValue>(
    key: ArtifactSchemaKey<TPayload>,
    projectId: string,
    snapshotId: string,
  ): Promise<ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>>;
  saveSnapshot<TPayload extends JsonValue>(
    key: ArtifactSchemaKey<TPayload>,
    snapshot: AcceptedArenaSnapshot<TPayload>,
  ): Promise<ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>>;
}

export const repositoryOk = <T>(value: T): ArtifactRepositoryResult<T> => ({ ok: true, value });

export const repositoryFailure = <T = never>(
  error: ArtifactRepositoryFailure,
): ArtifactRepositoryResult<T> => ({ ok: false, error });

export const isArtifactRepositoryFailure = (value: unknown): value is ArtifactRepositoryFailure =>
  value !== null &&
  typeof value === 'object' &&
  typeof (value as { readonly code?: unknown }).code === 'string' &&
  typeof (value as { readonly message?: unknown }).message === 'string';
