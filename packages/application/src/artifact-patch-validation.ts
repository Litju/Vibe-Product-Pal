import {
  parseArtifactPatch,
  type ArtifactEnvelope,
  type ArtifactPatch,
  type ArtifactPatchParseError,
  type ArtifactPatchOperation,
  type ArtifactSchemaKey,
} from '@vibeproductpal/contracts';
import {
  applyJsonValueOperations,
  sha256CanonicalJson,
  validateArtifactReferences,
  type JsonValue,
  type JsonValuePath,
  type JsonValuePathOperation,
} from '@vibeproductpal/domain';
import type {
  ArtifactPatchAuthorityPorts,
  ArtifactPatchFailure,
  ArtifactPatchFailureCode,
} from './artifact-patch-service';

export interface ArtifactPatchValidationPorts<TPayload extends JsonValue> {
  readonly activeProjectId: string;
  readonly schemaKey: ArtifactSchemaKey<TPayload>;
  readonly authority: ArtifactPatchAuthorityPorts<TPayload>;
}

export interface ArtifactPatchValidated<TPayload extends JsonValue> {
  readonly patch: ArtifactPatch;
  readonly fingerprint: string;
  readonly current: ArtifactEnvelope<TPayload>;
  readonly reducedValue: JsonValue;
  readonly decoded: TPayload;
}

export type ArtifactPatchValidationResult<TPayload extends JsonValue> =
  | { readonly ok: true; readonly data: ArtifactPatchValidated<TPayload> }
  | { readonly ok: false; readonly error: ArtifactPatchFailure };

export type ArtifactPatchParsedResult =
  | { readonly ok: true; readonly patch: ArtifactPatch; readonly fingerprint: string }
  | { readonly ok: false; readonly error: ArtifactPatchFailure };

const failure = (
  code: ArtifactPatchFailureCode,
  message: string,
  details: Omit<ArtifactPatchFailure, 'code' | 'message'> = {},
): { readonly ok: false; readonly error: ArtifactPatchFailure } => ({
  ok: false,
  error: { code, message, ...details },
});

const parseFailure = (
  error: ArtifactPatchParseError,
): { readonly ok: false; readonly error: ArtifactPatchFailure } =>
  failure(error.code, error.message, { path: error.path });

const pathText = (path: JsonValuePath): string =>
  path.reduce(
    (text, token) => (token.type === 'key' ? `${text}.${token.key}` : `${text}[${token.index}]`),
    '$',
  );

const toDomainOperation = (operation: ArtifactPatchOperation): JsonValuePathOperation => operation;

export const parseAndFingerprintArtifactPatch = (input: unknown): ArtifactPatchParsedResult => {
  const parsed = parseArtifactPatch(input);
  if (!parsed.ok) return parseFailure(parsed.error);
  const fingerprint = sha256CanonicalJson(parsed.value);
  if (!fingerprint.ok)
    return failure('CODEC_FAILURE', 'The patch fingerprint could not be computed.');
  return { ok: true, patch: parsed.value, fingerprint: fingerprint.value };
};

export const validateArtifactPatch = <TPayload extends JsonValue>(
  patch: ArtifactPatch,
  fingerprint: string,
  current: ArtifactEnvelope<TPayload>,
  ports: ArtifactPatchValidationPorts<TPayload>,
): ArtifactPatchValidationResult<TPayload> => {
  if (patch.projectId !== ports.activeProjectId)
    return failure('PROJECT_MISMATCH', 'The patch targets another active project.');
  if (current.projectId !== patch.projectId)
    return failure('PROJECT_MISMATCH', 'The working artifact belongs to another project.');
  if (current.arena !== patch.arena)
    return failure('ARENA_MISMATCH', 'The patch arena does not match the working artifact.');
  if (current.artifactId !== patch.artifactId)
    return failure('ARTIFACT_MISMATCH', 'The patch artifact does not match the working artifact.');
  if (current.artifactType !== patch.artifactType)
    return failure(
      'ARTIFACT_TYPE_MISMATCH',
      'The patch artifact type does not match the codec boundary.',
    );
  if (current.schemaVersion !== patch.schemaVersion)
    return failure(
      'SCHEMA_VERSION_MISMATCH',
      'The patch schema version does not match the working artifact.',
    );
  if (current.workingRevision !== patch.expectedWorkingRevision)
    return failure('STALE_REVISION', 'The patch targets a stale working revision.');
  if (
    patch.target.projectId !== patch.projectId ||
    patch.target.arena !== patch.arena ||
    patch.target.artifactId !== patch.artifactId
  )
    return failure('TARGET_MISMATCH', 'The patch target does not match the working artifact.');

  const references = validateArtifactReferences(patch.references, patch.projectId, {
    knownSnapshotIds: current.upstreamSnapshotIds,
  });
  if (!references.ok)
    return failure('REFERENCE_INVALID', 'The patch contains an invalid artifact reference.');

  const authority =
    patch.origin.kind === 'manual'
      ? { ok: true as const }
      : patch.origin.kind === 'user-directed-agent'
        ? ports.authority.verifyUserDirected({ patch, current })
        : ports.authority.verifyApproved({ patch, current });
  if (!authority.ok)
    return failure(
      'ORIGIN_NOT_AUTHORIZED',
      authority.error.message,
      authority.error.path === undefined ? {} : { path: authority.error.path },
    );

  const reduced = applyJsonValueOperations(
    current.payload,
    patch.operations.map(toDomainOperation),
  );
  if (!reduced.ok)
    return failure('PATH_CONFLICT', 'The patch path could not be applied to the working payload.', {
      path: pathText(reduced.error.path),
      operationIndex: reduced.error.operationIndex,
    });

  try {
    const decodedResult = ports.schemaKey.codec.decode(reduced.value);
    if (!decodedResult.ok)
      return failure('INVALID_PAYLOAD', 'The final patch payload failed codec validation.', {
        path: decodedResult.error.path,
      });
    return {
      ok: true,
      data: {
        patch,
        fingerprint,
        current,
        reducedValue: reduced.value,
        decoded: decodedResult.value,
      },
    };
  } catch {
    return failure(
      'CODEC_FAILURE',
      'The artifact codec failed while validating the patch payload.',
    );
  }
};
