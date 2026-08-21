import {
  type ArtifactPatch,
  type ArtifactPatchOrigin,
  type ArtifactPatchParseError,
} from '@vibeproductpal/contracts';
import type { JsonValue } from '@vibeproductpal/domain';
import type {
  ArtifactEnvelope,
  ArtifactSchemaKey,
  LineageEntry,
  WorkingArtifactDraft,
} from '@vibeproductpal/contracts';
import type { ArtifactRepository, ArtifactRepositoryFailure } from './artifact-repository';
import {
  parseAndFingerprintArtifactPatch,
  validateArtifactPatch,
} from './artifact-patch-validation';
import type { Clock, IdGenerator } from './ports';

export type ArtifactPatchFailureCode =
  | ArtifactPatchParseError['code']
  | 'IDEMPOTENCY_CONFLICT'
  | 'IDEMPOTENCY_FAILURE'
  | 'PROJECT_MISMATCH'
  | 'ARTIFACT_NOT_FOUND'
  | 'ARENA_MISMATCH'
  | 'ARTIFACT_MISMATCH'
  | 'ARTIFACT_TYPE_MISMATCH'
  | 'SCHEMA_VERSION_MISMATCH'
  | 'STALE_REVISION'
  | 'TARGET_MISMATCH'
  | 'REFERENCE_INVALID'
  | 'ORIGIN_NOT_AUTHORIZED'
  | 'PATH_CONFLICT'
  | 'INVALID_PAYLOAD'
  | 'CODEC_FAILURE'
  | 'REPOSITORY_FAILURE';

export interface ArtifactPatchFailure {
  readonly code: ArtifactPatchFailureCode;
  readonly message: string;
  readonly path?: string;
  readonly operationIndex?: number;
  readonly cause?: ArtifactRepositoryFailure;
}

export interface ArtifactPatchApplied<TPayload extends JsonValue> {
  readonly kind: 'artifact-patch-applied';
  readonly replayed: boolean;
  readonly patchId: string;
  readonly fingerprint: string;
  readonly value: ArtifactEnvelope<TPayload>;
  readonly lineage: LineageEntry;
}

export type ArtifactPatchResult<TPayload extends JsonValue = JsonValue> =
  | { readonly ok: true; readonly data: ArtifactPatchApplied<TPayload> }
  | { readonly ok: false; readonly error: ArtifactPatchFailure };

export interface ArtifactPatchIdempotencyRecord {
  readonly fingerprint: string;
  readonly result: ArtifactPatchResult<JsonValue> & { readonly ok: true };
}

export interface ArtifactPatchIdempotencyStore {
  readonly get: (key: string) => ArtifactPatchIdempotencyRecord | undefined;
  readonly put: (key: string, record: ArtifactPatchIdempotencyRecord) => void;
  readonly delete: (key: string) => void;
}

export interface ArtifactPatchAuthorityContext<TPayload extends JsonValue> {
  readonly patch: ArtifactPatch;
  readonly current: ArtifactEnvelope<TPayload>;
}

export type ArtifactPatchAuthorityResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: ArtifactPatchFailure };

export interface ArtifactPatchAuthorityPorts<TPayload extends JsonValue> {
  readonly verifyUserDirected: (
    context: ArtifactPatchAuthorityContext<TPayload>,
  ) => ArtifactPatchAuthorityResult;
  readonly verifyApproved: (
    context: ArtifactPatchAuthorityContext<TPayload>,
  ) => ArtifactPatchAuthorityResult;
}

export interface ArtifactPatchPorts<TPayload extends JsonValue> {
  readonly activeProjectId: string;
  readonly schemaKey: ArtifactSchemaKey<TPayload>;
  readonly repository: ArtifactRepository;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly idempotency: ArtifactPatchIdempotencyStore;
  readonly authority: ArtifactPatchAuthorityPorts<TPayload>;
}

const failure = (
  code: ArtifactPatchFailureCode,
  message: string,
  details: Omit<ArtifactPatchFailure, 'code' | 'message'> = {},
): { readonly ok: false; readonly error: ArtifactPatchFailure } => ({
  ok: false,
  error: { code, message, ...details },
});

const mapRepositoryFailure = (
  repositoryError: ArtifactRepositoryFailure,
): { readonly ok: false; readonly error: ArtifactPatchFailure } => {
  if (repositoryError.code === 'NOT_FOUND')
    return failure('ARTIFACT_NOT_FOUND', 'The working artifact does not exist.');
  if (repositoryError.code === 'STALE_REVISION')
    return failure('STALE_REVISION', 'The working artifact changed before the patch was saved.');
  return failure('REPOSITORY_FAILURE', 'The artifact repository rejected the patch.', {
    cause: repositoryError,
  });
};

const originLineage = (origin: ArtifactPatchOrigin): LineageEntry['origin'] => {
  if (origin.kind === 'manual') return 'user-manual';
  if (origin.kind === 'user-directed-agent') return 'user-directed-agent';
  return 'agent-initiated-approved';
};

const originReferences = (
  origin: ArtifactPatchOrigin,
): { readonly instructionRef?: string; readonly suggestionRef?: string } => {
  if (origin.kind === 'user-directed-agent')
    return { instructionRef: origin.sourceUserInstructionId };
  if (origin.kind === 'approved-agent') return { suggestionRef: origin.suggestionId };
  return {};
};

export class ArtifactPatchService<TPayload extends JsonValue> {
  public constructor(private readonly ports: ArtifactPatchPorts<TPayload>) {}

  public async execute(input: unknown): Promise<ArtifactPatchResult<TPayload>> {
    const parsed = parseAndFingerprintArtifactPatch(input);
    if (!parsed.ok) return parsed;
    const { patch, fingerprint } = parsed;

    if (patch.projectId !== this.ports.activeProjectId)
      return failure('PROJECT_MISMATCH', 'The patch targets another active project.');

    const prior = this.ports.idempotency.get(patch.idempotencyKey);
    if (prior !== undefined) {
      if (prior.fingerprint !== fingerprint)
        return failure('IDEMPOTENCY_CONFLICT', 'The idempotency key has conflicting patch input.');
      return {
        ok: true,
        data: { ...prior.result.data, replayed: true } as unknown as ArtifactPatchApplied<TPayload>,
      };
    }

    const currentResult = await this.ports.repository.getWorking(
      this.ports.schemaKey,
      patch.projectId,
    );
    if (!currentResult.ok) return mapRepositoryFailure(currentResult.error);
    const current = currentResult.value;
    const validated = validateArtifactPatch(patch, fingerprint, current, {
      activeProjectId: this.ports.activeProjectId,
      schemaKey: this.ports.schemaKey,
      authority: this.ports.authority,
    });
    if (!validated.ok) return validated;
    const { decoded } = validated.data;

    const lineage: LineageEntry = {
      changeId: this.ports.ids.next('change'),
      patchId: patch.patchId,
      origin: originLineage(patch.origin),
      ...originReferences(patch.origin),
      upstreamRefs: patch.references,
      affectedRefs: [patch.target],
      at: this.ports.clock.now(),
    };
    const { workingRevision: _workingRevision, ...currentDraft } = current;
    const draft: WorkingArtifactDraft<TPayload> = {
      ...currentDraft,
      payload: decoded,
      lineage: [...current.lineage, lineage],
      updatedAt: this.ports.clock.now(),
    };

    const appliedData = {
      kind: 'artifact-patch-applied' as const,
      replayed: false as const,
      patchId: patch.patchId,
      fingerprint,
      value: {
        ...draft,
        workingRevision: patch.expectedWorkingRevision + 1,
      } as ArtifactEnvelope<TPayload>,
      lineage,
    };
    try {
      this.ports.idempotency.put(patch.idempotencyKey, {
        fingerprint,
        result: {
          ok: true,
          data: appliedData as unknown as ArtifactPatchApplied<JsonValue>,
        },
      });
    } catch {
      try {
        this.ports.idempotency.delete(patch.idempotencyKey);
      } catch {
        return failure(
          'IDEMPOTENCY_FAILURE',
          'The idempotency reservation could not be removed after failure.',
        );
      }
      return failure('IDEMPOTENCY_FAILURE', 'The idempotency record could not be reserved.');
    }

    const saved = await this.ports.repository.saveWorking(
      this.ports.schemaKey,
      draft,
      patch.expectedWorkingRevision,
    );
    if (!saved.ok) {
      try {
        this.ports.idempotency.delete(patch.idempotencyKey);
      } catch {
        return failure(
          'IDEMPOTENCY_FAILURE',
          'The idempotency reservation could not be removed after repository failure.',
        );
      }
      return mapRepositoryFailure(saved.error);
    }

    appliedData.value = saved.value;
    return { ok: true, data: appliedData };
  }
}
