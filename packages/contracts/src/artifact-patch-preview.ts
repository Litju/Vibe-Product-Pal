import type { JsonValue } from '@vibeproductpal/domain';
import type { ArtifactPath, ArtifactPatchParseErrorCode } from './artifact-patches';
import type { ArtifactEnvelope, ArtifactRef } from './artifacts';

export interface ArtifactPatchPreviewRequest<TPayload extends JsonValue> {
  readonly current: ArtifactEnvelope<TPayload>;
  readonly patch: unknown;
}

export type ArtifactPatchPreviewAvailability = 'available' | 'unsupported';

export interface ArtifactPatchPreviewSection<TDescriptor> {
  readonly availability: ArtifactPatchPreviewAvailability;
  readonly descriptors: readonly TDescriptor[];
}

export type ArtifactPatchPreviewValueKind =
  | 'missing'
  | 'null'
  | 'boolean'
  | 'number'
  | 'string'
  | 'array'
  | 'object';

export type ArtifactPatchPreviewValuePresence =
  | {
      readonly present: false;
      readonly kind: 'missing';
      readonly redacted: false;
    }
  | {
      readonly present: true;
      readonly kind: Exclude<ArtifactPatchPreviewValueKind, 'missing'>;
      readonly redacted: boolean;
      readonly value?: JsonValue;
    };

export interface ArtifactPatchStructuralChange {
  readonly kind: 'added' | 'removed' | 'replaced';
  readonly before: ArtifactPatchPreviewValuePresence;
  readonly after: ArtifactPatchPreviewValuePresence;
}

export interface ArtifactPatchArrayEffect {
  readonly kind: 'insert' | 'remove' | 'replace';
  readonly path: ArtifactPath;
  readonly index: number;
  readonly beforeLength: number;
  readonly afterLength: number;
}

export interface ArtifactPatchStructuralOperationDescriptor {
  readonly operationIndex: number;
  readonly operation: 'set' | 'remove' | 'insert';
  readonly path: ArtifactPath;
  readonly affectedPath: ArtifactPath;
  readonly change: ArtifactPatchStructuralChange;
  readonly arrayEffect?: ArtifactPatchArrayEffect;
}

export interface ArtifactPatchReferenceEffects {
  readonly added: readonly ArtifactRef[];
  readonly removed: readonly ArtifactRef[];
}

export interface ArtifactPatchStructuralPreview {
  readonly operations: readonly ArtifactPatchStructuralOperationDescriptor[];
  readonly affectedPaths: readonly ArtifactPath[];
  readonly referenceEffects: ArtifactPatchReferenceEffects;
}

export type ArtifactPatchVisualRole = 'text' | 'label' | 'collection' | 'reference' | 'state';

export type ArtifactPatchVisualSemantic =
  | 'content'
  | 'ordering'
  | 'membership'
  | 'reference'
  | 'state';

export interface ArtifactPatchVisualDescriptor {
  readonly kind: 'visual-semantic';
  readonly operationIndex: number;
  readonly path: ArtifactPath;
  readonly role: ArtifactPatchVisualRole;
  readonly semantics: readonly ArtifactPatchVisualSemantic[];
}

export interface ArtifactPatchCodeDescriptor {
  readonly kind: 'code-descriptor';
  readonly operationIndex: number;
  readonly path: ArtifactPath;
  readonly operation: 'set' | 'remove' | 'insert';
  readonly sourceField: 'code' | 'source';
  readonly valueKind: 'string' | 'missing';
  readonly language?: string;
  readonly filePath?: string;
}

export type ArtifactPatchPreviewConsequenceDescriptor =
  | {
      readonly kind: 'validation';
      readonly status: 'accepted' | 'rejected';
      readonly code?: 'INVALID_PAYLOAD' | 'CODEC_FAILURE';
    }
  | {
      readonly kind: 'revision';
      readonly status: 'advance' | 'stale';
      readonly expected: number;
      readonly current: number;
      readonly next?: number;
    }
  | {
      readonly kind: 'conflict';
      readonly status: 'none' | 'rejected';
      readonly code?:
        | 'TARGET_MISMATCH'
        | 'PATH_CONFLICT'
        | 'ARENA_MISMATCH'
        | 'ARTIFACT_MISMATCH'
        | 'ARTIFACT_TYPE_MISMATCH'
        | 'SCHEMA_VERSION_MISMATCH';
    }
  | {
      readonly kind: 'reference-effects';
      readonly status: 'accepted' | 'rejected';
      readonly added: readonly ArtifactRef[];
      readonly removed: readonly ArtifactRef[];
    }
  | {
      readonly kind: 'accepted-snapshot-constraints';
      readonly status: 'accepted' | 'rejected' | 'not-applicable';
      readonly snapshotIds: readonly string[];
    };

export type ArtifactPatchPreviewFailureCode =
  | 'MALFORMED_PREVIEW_REQUEST'
  | 'INVALID_CURRENT_ENVELOPE'
  | 'PREVIEW_OUTPUT_BOUNDS'
  | ArtifactPatchParseErrorCode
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
  | 'REPOSITORY_FAILURE'
  | 'VISUAL_AUTHORITY_FAILURE';

export interface ArtifactPatchPreviewFailure {
  readonly code: ArtifactPatchPreviewFailureCode;
  readonly message: string;
  readonly path?: string;
  readonly operationIndex?: number;
  readonly consequences?: readonly ArtifactPatchPreviewConsequenceDescriptor[];
}

export interface ArtifactPatchPreviewData {
  readonly kind: 'artifact-patch-preview';
  readonly patchId: string;
  readonly fingerprint: string;
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly structural: ArtifactPatchStructuralPreview;
  readonly visual: ArtifactPatchPreviewSection<ArtifactPatchVisualDescriptor>;
  readonly code: ArtifactPatchPreviewSection<ArtifactPatchCodeDescriptor>;
  readonly consequences: readonly ArtifactPatchPreviewConsequenceDescriptor[];
}

export type ArtifactPatchPreviewResult =
  | { readonly ok: true; readonly data: ArtifactPatchPreviewData }
  | { readonly ok: false; readonly error: ArtifactPatchPreviewFailure };

export const isArtifactPatchPreviewRequest = (
  input: unknown,
): input is ArtifactPatchPreviewRequest<JsonValue> => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const value = input as Record<string, unknown>;
  const keys = Object.keys(value);
  if (
    Object.getOwnPropertyNames(value).length !== 2 ||
    keys.length !== 2 ||
    !keys.includes('current') ||
    !keys.includes('patch')
  )
    return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  if (
    !Object.values(Object.getOwnPropertyDescriptors(value)).every(
      (descriptor) => 'value' in descriptor && !descriptor.get && !descriptor.set,
    )
  )
    return false;
  const current = value.current;
  return current !== null && typeof current === 'object' && !Array.isArray(current);
};
