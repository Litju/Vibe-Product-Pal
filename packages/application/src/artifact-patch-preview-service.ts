import {
  isArtifactPatchPreviewRequest,
  parseArtifactEnvelope,
  type ArtifactEnvelope,
  type ArtifactPatch,
  type ArtifactPatchCodeDescriptor,
  type ArtifactPatchPreviewConsequenceDescriptor,
  type ArtifactPatchPreviewData,
  type ArtifactPatchPreviewFailure,
  type ArtifactPatchPreviewFailureCode,
  type ArtifactPatchPreviewRequest,
  type ArtifactPatchPreviewResult,
  type ArtifactPatchPreviewValuePresence,
  type ArtifactSchemaKey,
  type ArtifactPatchStructuralOperationDescriptor,
  type ArtifactPatchStructuralPreview,
  type ArtifactPatchVisualDescriptor,
  type ArtifactRef,
} from '@vibeproductpal/contracts';
import {
  applyJsonValueOperation,
  canonicalJsonStringify,
  type JsonValue,
  type JsonValuePath,
  type JsonValuePathOperation,
} from '@vibeproductpal/domain';
import type { ArtifactPatchAuthorityPorts } from './artifact-patch-service';
import {
  parseAndFingerprintArtifactPatch,
  validateArtifactPatch,
} from './artifact-patch-validation';

export interface ArtifactPatchPreviewVisualAuthority<TPayload extends JsonValue> {
  readonly describe: (input: {
    readonly current: ArtifactEnvelope<TPayload>;
    readonly patch: ArtifactPatch;
    readonly nextPayload: TPayload;
    readonly structural: ArtifactPatchStructuralPreview;
  }) => readonly ArtifactPatchVisualDescriptor[] | undefined;
}

export interface ArtifactPatchPreviewPorts<TPayload extends JsonValue> {
  readonly activeProjectId: string;
  readonly schemaKey: ArtifactSchemaKey<TPayload>;
  readonly authority: ArtifactPatchAuthorityPorts<TPayload>;
  readonly visualAuthority?: ArtifactPatchPreviewVisualAuthority<TPayload>;
}

type PreviewPathRead =
  | { readonly present: false }
  | { readonly present: true; readonly value: JsonValue };

type SafeValue =
  | { readonly included: false; readonly redacted: true }
  | { readonly included: true; readonly redacted: boolean; readonly value: JsonValue };

const secretKey =
  /password|secret|token|api[-_]?key|apikey|credential|authorization|private[-_]?key/i;

type JsonObject = { readonly [key: string]: JsonValue };

const isJsonObject = (value: JsonValue): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const pathKey = (path: JsonValuePath): string => {
  const result = canonicalJsonStringify(path);
  return result.ok ? result.value : JSON.stringify(path);
};

const compareCanonical = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const pathWithinPreviewBounds = (path: JsonValuePath): boolean => {
  const canonical = canonicalJsonStringify(path);
  return canonical.ok && new TextEncoder().encode(canonical.value).byteLength <= 256;
};

const referenceKey = (reference: ArtifactRef): string => {
  const result = canonicalJsonStringify(reference);
  return result.ok ? result.value : JSON.stringify(reference);
};

const clonePath = (path: JsonValuePath): JsonValuePath => path.map((token) => ({ ...token }));

const cloneData = <T>(value: T): T => structuredClone(value);

const valueKind = (
  value: JsonValue,
): Exclude<ArtifactPatchPreviewValuePresence['kind'], 'missing'> => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') return 'object';
  return typeof value as 'boolean' | 'number' | 'string';
};

const containsSecretKey = (path: JsonValuePath): boolean =>
  path.some((token) => token.type === 'key' && secretKey.test(token.key));

const safeJsonValue = (value: JsonValue, path: JsonValuePath, depth = 0): SafeValue => {
  if (containsSecretKey(path) || depth > 5) return { included: false, redacted: true };
  if (typeof value === 'string' && value.length > 256) return { included: false, redacted: true };
  if (Array.isArray(value)) {
    if (value.length > 32) return { included: false, redacted: true };
    const output: JsonValue[] = [];
    for (const [index, item] of value.entries()) {
      const child = safeJsonValue(item, [...path, { type: 'index', index }], depth + 1);
      if (!child.included) return { included: false, redacted: true };
      output.push(child.value);
    }
    return boundedValue(output, false);
  }
  if (isJsonObject(value)) {
    const keys = Object.keys(value).sort();
    if (keys.length > 32 || keys.some((key) => secretKey.test(key)))
      return { included: false, redacted: true };
    const output: Record<string, JsonValue> = {};
    for (const key of keys) {
      const child = safeJsonValue(value[key]!, [...path, { type: 'key', key }], depth + 1);
      if (!child.included) return { included: false, redacted: true };
      output[key] = child.value;
    }
    return boundedValue(output, false);
  }
  return boundedValue(value, false);
};

const boundedValue = (value: JsonValue, redacted: boolean): SafeValue => {
  const canonical = canonicalJsonStringify(value);
  if (!canonical.ok || new TextEncoder().encode(canonical.value).byteLength > 2048)
    return { included: false, redacted: true };
  return { included: true, redacted, value };
};

const presence = (
  read: PreviewPathRead,
  path: JsonValuePath,
): ArtifactPatchPreviewValuePresence => {
  if (!read.present) return { present: false, kind: 'missing', redacted: false };
  const safe = safeJsonValue(read.value, path);
  return {
    present: true,
    kind: valueKind(read.value),
    redacted: safe.redacted,
    ...(safe.included ? { value: safe.value } : {}),
  };
};

const readPath = (value: JsonValue, path: JsonValuePath): PreviewPathRead => {
  let current = value;
  for (const token of path) {
    if (token.type === 'index') {
      if (!Array.isArray(current) || token.index >= current.length) return { present: false };
      current = current[token.index]!;
      continue;
    }
    if (!isJsonObject(current) || !Object.prototype.hasOwnProperty.call(current, token.key))
      return { present: false };
    current = current[token.key]!;
  }
  return { present: true, value: current };
};

const arrayEffect = (
  operation: JsonValuePathOperation,
  before: JsonValue,
  after: JsonValue,
): ArtifactPatchStructuralOperationDescriptor['arrayEffect'] => {
  if (operation.type === 'insert') {
    const target = readPath(before, operation.path);
    const next = readPath(after, operation.path);
    if (
      !target.present ||
      !Array.isArray(target.value) ||
      !next.present ||
      !Array.isArray(next.value)
    )
      return undefined;
    return {
      kind: 'insert',
      path: clonePath(operation.path),
      index: operation.index,
      beforeLength: target.value.length,
      afterLength: next.value.length,
    };
  }
  const last = operation.path.at(-1);
  if (last?.type !== 'index') return undefined;
  const parent = operation.path.slice(0, -1);
  const target = readPath(before, parent);
  const next = readPath(after, parent);
  if (
    !target.present ||
    !Array.isArray(target.value) ||
    !next.present ||
    !Array.isArray(next.value)
  )
    return undefined;
  return {
    kind: operation.type === 'remove' ? 'remove' : 'replace',
    path: clonePath(parent),
    index: last.index,
    beforeLength: target.value.length,
    afterLength: next.value.length,
  };
};

const operationDescriptor = (
  operationIndex: number,
  operation: JsonValuePathOperation,
  before: JsonValue,
  after: JsonValue,
): ArtifactPatchStructuralOperationDescriptor => {
  const affectedPath =
    operation.type === 'insert'
      ? [...operation.path, { type: 'index' as const, index: operation.index }]
      : operation.path;
  const beforeRead =
    operation.type === 'insert' ? { present: false as const } : readPath(before, operation.path);
  const afterRead = readPath(after, affectedPath);
  const effect = arrayEffect(operation, before, after);
  return {
    operationIndex,
    operation: operation.type,
    path: clonePath(operation.path),
    affectedPath: clonePath(affectedPath),
    change: {
      kind:
        operation.type === 'set'
          ? beforeRead.present
            ? 'replaced'
            : 'added'
          : operation.type === 'insert'
            ? 'added'
            : 'removed',
      before: presence(beforeRead, operation.path),
      after: presence(afterRead, affectedPath),
    },
    ...(effect === undefined ? {} : { arrayEffect: effect }),
  };
};

const sortedReferences = (references: readonly ArtifactRef[]): readonly ArtifactRef[] =>
  references
    .map((reference) => ({ reference, key: referenceKey(reference) }))
    .sort((left, right) => compareCanonical(left.key, right.key))
    .map(({ reference }) => ({ ...reference }));

const currentReferences = (current: ArtifactEnvelope<JsonValue>): readonly ArtifactRef[] => {
  const references = new Map<string, ArtifactRef>();
  for (const entry of current.lineage) {
    for (const reference of [...entry.upstreamRefs, ...entry.affectedRefs])
      references.set(referenceKey(reference), reference);
  }
  return sortedReferences([...references.values()]);
};

const referenceEffects = (
  current: ArtifactEnvelope<JsonValue>,
  patch: ArtifactPatch,
): { readonly added: readonly ArtifactRef[]; readonly removed: readonly ArtifactRef[] } => {
  const currentMap = new Map(
    currentReferences(current).map((reference) => [referenceKey(reference), reference]),
  );
  const nextMap = new Map(
    patch.references.map((reference) => [referenceKey(reference), reference]),
  );
  return {
    added: sortedReferences(
      [...nextMap.entries()]
        .filter(([key]) => !currentMap.has(key))
        .map(([, reference]) => reference),
    ),
    removed: sortedReferences(
      [...currentMap.entries()]
        .filter(([key]) => !nextMap.has(key))
        .map(([, reference]) => reference),
    ),
  };
};

const structuralPreview = (
  current: ArtifactEnvelope<JsonValue>,
  patch: ArtifactPatch,
): ArtifactPatchStructuralPreview | ArtifactPatchPreviewFailure => {
  let before = current.payload;
  const operations: ArtifactPatchStructuralOperationDescriptor[] = [];
  for (const [operationIndex, operation] of patch.operations.entries()) {
    const result = applyJsonValueOperation(before, operation);
    if (!result.ok)
      return {
        code: 'PATH_CONFLICT',
        message: 'The preview path could not be applied to the working payload.',
        path: pathKey(result.error.path),
        operationIndex,
      };
    operations.push(operationDescriptor(operationIndex, operation, before, result.value));
    before = result.value;
  }
  const affectedPaths = operations
    .map(({ affectedPath }) => affectedPath)
    .sort((left, right) => compareCanonical(pathKey(left), pathKey(right)));
  return {
    operations,
    affectedPaths,
    referenceEffects: referenceEffects(current, patch),
  };
};

const codeField = (path: JsonValuePath): 'code' | 'source' | undefined => {
  const last = path.at(-1);
  return last?.type === 'key' && (last.key === 'code' || last.key === 'source')
    ? last.key
    : undefined;
};

const boundedLanguage = (value: JsonValue | undefined): string | undefined => {
  if (typeof value !== 'string' || value.length > 128 || !/^[A-Za-z0-9._+#-]+$/.test(value))
    return undefined;
  return value;
};

const boundedFilePath = (value: JsonValue | undefined): string | undefined =>
  typeof value === 'string' && value.length <= 256 ? value : undefined;

const codePreview = (
  current: ArtifactEnvelope<JsonValue>,
  structural: ArtifactPatchStructuralPreview,
  nextPayload: JsonValue,
): ArtifactPatchPreviewData['code'] => {
  if (!current.artifactType.startsWith('code.'))
    return { availability: 'unsupported', descriptors: [] };
  const descriptors: ArtifactPatchCodeDescriptor[] = [];
  for (const descriptor of structural.operations) {
    if (descriptor.operation === 'insert') continue;
    const sourceField = codeField(descriptor.path);
    if (sourceField === undefined) continue;
    const beforeString =
      descriptor.change.before.present && descriptor.change.before.kind === 'string';
    const afterString =
      descriptor.change.after.present && descriptor.change.after.kind === 'string';
    if (descriptor.operation === 'set' && !afterString) continue;
    if (descriptor.operation === 'remove' && !beforeString) continue;
    const payload = isJsonObject(nextPayload) ? nextPayload : undefined;
    const language = boundedLanguage(payload?.language);
    const filePath = boundedFilePath(payload?.filePath);
    descriptors.push({
      kind: 'code-descriptor',
      operationIndex: descriptor.operationIndex,
      path: clonePath(descriptor.affectedPath),
      operation: descriptor.operation,
      sourceField,
      valueKind: afterString ? 'string' : 'missing',
      ...(language === undefined ? {} : { language }),
      ...(filePath === undefined ? {} : { filePath }),
    });
  }
  return descriptors.length === 0
    ? { availability: 'unsupported', descriptors: [] }
    : { availability: 'available', descriptors };
};

const failureMessage = (code: ArtifactPatchPreviewFailureCode): string => {
  switch (code) {
    case 'MALFORMED_PREVIEW_REQUEST':
      return 'The artifact patch preview request is malformed.';
    case 'INVALID_CURRENT_ENVELOPE':
      return 'The current artifact envelope is invalid.';
    case 'PREVIEW_OUTPUT_BOUNDS':
      return 'The artifact patch preview exceeds its output bounds.';
    case 'MALFORMED_PATCH':
      return 'The artifact patch is malformed.';
    case 'UNKNOWN_FIELD':
      return 'The artifact patch contains an unknown field.';
    case 'INVALID_VALUE':
      return 'The artifact patch contains an invalid value.';
    case 'UNSUPPORTED_OPERATION':
      return 'The artifact patch contains an unsupported operation.';
    case 'PROJECT_MISMATCH':
      return 'The patch targets another active project.';
    case 'ARTIFACT_NOT_FOUND':
      return 'The working artifact does not exist.';
    case 'ARENA_MISMATCH':
      return 'The patch arena does not match the working artifact.';
    case 'ARTIFACT_MISMATCH':
      return 'The patch artifact does not match the working artifact.';
    case 'ARTIFACT_TYPE_MISMATCH':
      return 'The patch artifact type does not match the codec boundary.';
    case 'SCHEMA_VERSION_MISMATCH':
      return 'The patch schema version does not match the working artifact.';
    case 'STALE_REVISION':
      return 'The patch targets a stale working revision.';
    case 'TARGET_MISMATCH':
      return 'The patch target does not match the working artifact.';
    case 'REFERENCE_INVALID':
      return 'The patch contains an invalid artifact reference.';
    case 'ORIGIN_NOT_AUTHORIZED':
      return 'The patch origin is not authorized.';
    case 'PATH_CONFLICT':
      return 'The patch path could not be applied to the working payload.';
    case 'INVALID_PAYLOAD':
      return 'The final patch payload failed codec validation.';
    case 'CODEC_FAILURE':
      return 'The artifact codec failed while validating the patch payload.';
    case 'VISUAL_AUTHORITY_FAILURE':
      return 'The visual preview authority failed.';
    default:
      return 'The artifact patch preview was rejected.';
  }
};

const failureConsequences = (
  error: { readonly code: string; readonly operationIndex?: number },
  current: ArtifactEnvelope<JsonValue> | undefined,
  patch: ArtifactPatch | undefined,
): readonly ArtifactPatchPreviewConsequenceDescriptor[] => {
  if (current === undefined) return [];
  const expected = patch?.expectedWorkingRevision ?? current.workingRevision;
  const references =
    patch === undefined ? { added: [], removed: [] } : referenceEffects(current, patch);
  const consequences: ArtifactPatchPreviewConsequenceDescriptor[] = [];
  if (error.code === 'STALE_REVISION')
    consequences.push({
      kind: 'revision',
      status: 'stale',
      expected,
      current: current.workingRevision,
    });
  if (
    [
      'TARGET_MISMATCH',
      'PATH_CONFLICT',
      'ARENA_MISMATCH',
      'ARTIFACT_MISMATCH',
      'ARTIFACT_TYPE_MISMATCH',
      'SCHEMA_VERSION_MISMATCH',
    ].includes(error.code)
  )
    consequences.push({
      kind: 'conflict',
      status: 'rejected',
      code: error.code as
        | 'TARGET_MISMATCH'
        | 'PATH_CONFLICT'
        | 'ARENA_MISMATCH'
        | 'ARTIFACT_MISMATCH'
        | 'ARTIFACT_TYPE_MISMATCH'
        | 'SCHEMA_VERSION_MISMATCH',
    });
  if (error.code === 'REFERENCE_INVALID') {
    consequences.push({ kind: 'reference-effects', status: 'rejected', ...references });
    const snapshotIds =
      patch?.references.flatMap((reference) =>
        reference.snapshotId === undefined ? [] : [reference.snapshotId],
      ) ?? [];
    consequences.push({
      kind: 'accepted-snapshot-constraints',
      status: snapshotIds.length === 0 ? 'not-applicable' : 'rejected',
      snapshotIds,
    });
  }
  if (error.code === 'INVALID_PAYLOAD' || error.code === 'CODEC_FAILURE')
    consequences.push({ kind: 'validation', status: 'rejected', code: error.code });
  return consequences;
};

const toFailure = (
  error: {
    readonly code: ArtifactPatchPreviewFailureCode;
    readonly path?: string;
    readonly operationIndex?: number;
  },
  current?: ArtifactEnvelope<JsonValue>,
  patch?: ArtifactPatch,
): { readonly ok: false; readonly error: ArtifactPatchPreviewFailure } => ({
  ok: false,
  error: {
    code: error.code,
    message: failureMessage(error.code),
    ...(error.path === undefined ? {} : { path: error.path.slice(0, 256) }),
    ...(error.operationIndex === undefined ? {} : { operationIndex: error.operationIndex }),
    consequences: failureConsequences(error, current, patch),
  },
});

const successConsequences = (
  current: ArtifactEnvelope<JsonValue>,
  patch: ArtifactPatch,
  structural: ArtifactPatchStructuralPreview,
): readonly ArtifactPatchPreviewConsequenceDescriptor[] => {
  const snapshotIds = patch.references.flatMap((reference) =>
    reference.snapshotId === undefined ? [] : [reference.snapshotId],
  );
  return [
    { kind: 'validation', status: 'accepted' },
    {
      kind: 'revision',
      status: 'advance',
      expected: patch.expectedWorkingRevision,
      current: current.workingRevision,
      next: patch.expectedWorkingRevision + 1,
    },
    { kind: 'conflict', status: 'none' },
    { kind: 'reference-effects', status: 'accepted', ...structural.referenceEffects },
    {
      kind: 'accepted-snapshot-constraints',
      status: snapshotIds.length === 0 ? 'not-applicable' : 'accepted',
      snapshotIds,
    },
  ];
};

const visualPreview = <TPayload extends JsonValue>(
  ports: ArtifactPatchPreviewPorts<TPayload>,
  current: ArtifactEnvelope<TPayload>,
  patch: ArtifactPatch,
  nextPayload: TPayload,
  structural: ArtifactPatchStructuralPreview,
):
  | Extract<ArtifactPatchPreviewResult, { readonly ok: true }>['data']['visual']
  | ArtifactPatchPreviewFailure => {
  if (ports.visualAuthority === undefined) return { availability: 'unsupported', descriptors: [] };
  try {
    const descriptors = ports.visualAuthority.describe({
      current: cloneData(current),
      patch: cloneData(patch),
      nextPayload: cloneData(nextPayload),
      structural: cloneData(structural),
    });
    const semanticOrder: readonly ArtifactPatchVisualDescriptor['semantics'][number][] = [
      'content',
      'ordering',
      'membership',
      'reference',
      'state',
    ];
    const roles: readonly ArtifactPatchVisualDescriptor['role'][] = [
      'text',
      'label',
      'collection',
      'reference',
      'state',
    ];
    const normalized = (descriptors ?? []).map((descriptor) => {
      if (
        !Number.isSafeInteger(descriptor.operationIndex) ||
        descriptor.operationIndex < 0 ||
        !roles.includes(descriptor.role) ||
        descriptor.semantics.length === 0 ||
        descriptor.semantics.some((semantic) => !semanticOrder.includes(semantic)) ||
        !pathWithinPreviewBounds(descriptor.path) ||
        !structural.operations.some(
          (operation) =>
            operation.operationIndex === descriptor.operationIndex &&
            pathKey(operation.path) === pathKey(descriptor.path),
        )
      )
        throw new Error('Invalid visual descriptor.');
      const semantics = [...new Set(descriptor.semantics)].sort(
        (left, right) => semanticOrder.indexOf(left) - semanticOrder.indexOf(right),
      );
      return {
        kind: 'visual-semantic' as const,
        operationIndex: descriptor.operationIndex,
        path: clonePath(descriptor.path),
        role: descriptor.role,
        semantics,
      };
    });
    const ordered = normalized.sort((left, right) => {
      if (left.operationIndex !== right.operationIndex)
        return left.operationIndex - right.operationIndex;
      return compareCanonical(pathKey(left.path), pathKey(right.path));
    });
    return { availability: 'available', descriptors: ordered };
  } catch {
    return {
      code: 'VISUAL_AUTHORITY_FAILURE',
      message: failureMessage('VISUAL_AUTHORITY_FAILURE'),
    };
  }
};

export class ArtifactPatchPreviewService<TPayload extends JsonValue> {
  public constructor(private readonly ports: ArtifactPatchPreviewPorts<TPayload>) {}

  public preview(input: ArtifactPatchPreviewRequest<TPayload>): ArtifactPatchPreviewResult {
    if (!isArtifactPatchPreviewRequest(input))
      return toFailure({ code: 'MALFORMED_PREVIEW_REQUEST' });
    const currentResult = parseArtifactEnvelope(input.current);
    if (!currentResult.ok) return toFailure({ code: 'INVALID_CURRENT_ENVELOPE' });
    const current = currentResult.value as ArtifactEnvelope<TPayload>;
    const parsed = parseAndFingerprintArtifactPatch(input.patch);
    if (!parsed.ok) return toFailure(parsed.error as ArtifactPatchPreviewFailure);
    const { patch, fingerprint } = parsed;
    const validated = validateArtifactPatch(patch, fingerprint, current, {
      activeProjectId: this.ports.activeProjectId,
      schemaKey: this.ports.schemaKey,
      authority: {
        verifyUserDirected: ({ patch: authorityPatch, current: authorityCurrent }) =>
          this.ports.authority.verifyUserDirected({
            patch: cloneData(authorityPatch),
            current: cloneData(authorityCurrent),
          }),
        verifyApproved: ({ patch: authorityPatch, current: authorityCurrent }) =>
          this.ports.authority.verifyApproved({
            patch: cloneData(authorityPatch),
            current: cloneData(authorityCurrent),
          }),
      },
    });
    if (!validated.ok)
      return toFailure(validated.error as ArtifactPatchPreviewFailure, current, patch);
    if (
      patch.operations.some(
        (operation) =>
          !pathWithinPreviewBounds(operation.path) ||
          (operation.type === 'insert' &&
            !pathWithinPreviewBounds([
              ...operation.path,
              { type: 'index', index: operation.index },
            ])),
      )
    )
      return toFailure({ code: 'PREVIEW_OUTPUT_BOUNDS' }, current, patch);
    const structural = structuralPreview(current, patch);
    if ('code' in structural) return toFailure(structural, current, patch);
    const visual = visualPreview(this.ports, current, patch, validated.data.decoded, structural);
    if ('code' in visual) return toFailure(visual, current, patch);
    const code = codePreview(current, structural, validated.data.reducedValue);
    const data: ArtifactPatchPreviewData = {
      kind: 'artifact-patch-preview',
      patchId: patch.patchId,
      fingerprint,
      fromRevision: current.workingRevision,
      toRevision: patch.expectedWorkingRevision + 1,
      structural,
      visual,
      code,
      consequences: successConsequences(current, patch, structural),
    };
    return { ok: true, data };
  }
}
