import type { JsonValue } from '@vibeproductpal/domain';
export type { JsonValue } from '@vibeproductpal/domain';

export const ARTIFACT_ARENAS = ['brainstorm', 'system', 'design', 'product', 'export'] as const;
export type ArenaId = (typeof ARTIFACT_ARENAS)[number];

export const isArtifactArena = (value: unknown): value is ArenaId =>
  typeof value === 'string' && (ARTIFACT_ARENAS as readonly string[]).includes(value);

export interface ArtifactRef {
  readonly projectId: string;
  readonly arena: ArenaId;
  readonly artifactId: string;
  readonly elementId?: string;
  readonly snapshotId?: string;
}

export type LineageOrigin =
  | 'user-manual'
  | 'user-directed-agent'
  | 'agent-initiated-approved'
  | 'system-generation';

export interface LineageEntry {
  readonly changeId: string;
  readonly patchId: string;
  readonly origin: LineageOrigin;
  readonly instructionRef?: string;
  readonly suggestionRef?: string;
  readonly upstreamRefs: readonly ArtifactRef[];
  readonly affectedRefs: readonly ArtifactRef[];
  readonly at: string;
}

export type ValidationStatus =
  | 'unknown'
  | 'dirty'
  | 'valid'
  | 'valid-with-warnings'
  | 'invalid'
  | 'stale';

export interface ValidationSummary {
  readonly status: ValidationStatus;
  readonly blockingIssueIds: readonly string[];
  readonly warningIssueIds: readonly string[];
  readonly policyVersion: string;
}

export interface UnresolvedItem {
  readonly itemId: string;
  readonly summary: string;
  readonly blocking: boolean;
  readonly sourceRefs: readonly ArtifactRef[];
}

export interface ArtifactEnvelope<TPayload extends JsonValue> {
  readonly artifactId: string;
  readonly projectId: string;
  readonly arena: ArenaId;
  readonly artifactType: string;
  readonly schemaVersion: number;
  readonly workingRevision: number;
  readonly payload: TPayload;
  readonly upstreamSnapshotIds: readonly string[];
  readonly lineage: readonly LineageEntry[];
  readonly unresolvedItems: readonly UnresolvedItem[];
  readonly validation: ValidationSummary;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AcceptedArenaSnapshot<TPayload extends JsonValue> {
  readonly snapshotId: string;
  readonly projectId: string;
  readonly arena: ArenaId;
  readonly artifactType: string;
  readonly schemaVersion: number;
  readonly sourceRevision: number;
  readonly payload: TPayload;
  readonly payloadHash: string;
  readonly upstreamSnapshotIds: readonly string[];
  readonly unresolvedItems: readonly UnresolvedItem[];
  readonly lineageDigest: string;
  readonly acceptedAt: string;
}

export type ArtifactCodecResult<TPayload extends JsonValue> =
  | { readonly ok: true; readonly value: TPayload }
  | { readonly ok: false; readonly error: ArtifactCodecError };

export interface ArtifactCodecError {
  readonly code:
    | 'UNKNOWN_FIELD'
    | 'INVALID_VALUE'
    | 'CROSS_PROJECT_REFERENCE'
    | 'UNSUPPORTED_SCHEMA_VERSION';
  readonly path: string;
  readonly message: string;
}

export interface ArtifactCodec<TPayload extends JsonValue> {
  readonly artifactType: string;
  readonly arena: ArenaId | null;
  readonly schemaVersion: number;
  readonly decode: (value: unknown) => ArtifactCodecResult<TPayload>;
  readonly encode: (value: TPayload) => JsonValue;
}

export interface ArtifactSchemaKey<TPayload extends JsonValue> {
  readonly codec: ArtifactCodec<TPayload>;
}

export const createArtifactSchemaKey = <TPayload extends JsonValue>(
  codec: ArtifactCodec<TPayload>,
): ArtifactSchemaKey<TPayload> => {
  if (
    codec === null ||
    typeof codec !== 'object' ||
    typeof codec.decode !== 'function' ||
    typeof codec.encode !== 'function' ||
    typeof codec.artifactType !== 'string' ||
    codec.artifactType.trim().length === 0 ||
    (codec.arena !== null && !isArtifactArena(codec.arena)) ||
    !Number.isSafeInteger(codec.schemaVersion) ||
    codec.schemaVersion < 1
  ) {
    throw new TypeError('A valid ArtifactCodec is required to create an ArtifactSchemaKey.');
  }
  return Object.freeze({ codec });
};

export type WorkingArtifactDraft<TPayload extends JsonValue> = Omit<
  ArtifactEnvelope<TPayload>,
  'workingRevision'
>;

export type ArtifactEnvelopeParseErrorCode =
  | 'MALFORMED_ENVELOPE'
  | 'UNKNOWN_FIELD'
  | 'INVALID_VALUE';

export interface ArtifactEnvelopeParseError {
  readonly code: ArtifactEnvelopeParseErrorCode;
  readonly path: string;
  readonly message: string;
}

export type ArtifactEnvelopeParseResult<TPayload extends JsonValue = JsonValue> =
  | { readonly ok: true; readonly value: ArtifactEnvelope<TPayload> }
  | { readonly ok: false; readonly error: ArtifactEnvelopeParseError };

export type AcceptedSnapshotParseResult<TPayload extends JsonValue = JsonValue> =
  | { readonly ok: true; readonly value: AcceptedArenaSnapshot<TPayload> }
  | { readonly ok: false; readonly error: ArtifactEnvelopeParseError };

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasOnlyKeys = (value: UnknownRecord, allowed: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowed.includes(key)) &&
  Object.getOwnPropertySymbols(value).length === 0;

const hasDataProperties = (value: UnknownRecord): boolean =>
  Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (descriptor) => 'value' in descriptor && !descriptor.get && !descriptor.set,
  );

const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const validId = (value: unknown): value is string =>
  nonEmpty(value) && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

const validTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    return false;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
};

const validRevision = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

const validSchemaVersion = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;

const parseError = (
  code: ArtifactEnvelopeParseErrorCode,
  path: string,
  message: string,
): { readonly ok: false; readonly error: ArtifactEnvelopeParseError } => ({
  ok: false,
  error: { code, path, message },
});

type JsonParseResult =
  | { readonly ok: true; readonly value: JsonValue }
  | { readonly ok: false; readonly error: ArtifactEnvelopeParseError };

const parseJsonValue = (
  value: unknown,
  path: string,
  ancestors = new WeakSet<object>(),
): JsonParseResult => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return { ok: true, value };
  }
  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? { ok: true, value }
      : parseError('INVALID_VALUE', path, 'JSON numbers must be finite.');
  }
  if (typeof value === 'object' && value !== null && ancestors.has(value)) {
    return parseError('INVALID_VALUE', path, 'Cyclic JSON values are not allowed.');
  }
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) {
      return parseError('INVALID_VALUE', path, 'Only plain arrays are JSON values.');
    }
    ancestors.add(value);
    try {
      if (Object.getOwnPropertySymbols(value).length > 0) {
        return parseError('INVALID_VALUE', path, 'Symbol-keyed JSON properties are not allowed.');
      }
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, index)) {
          return parseError(
            'INVALID_VALUE',
            `${path}[${index}]`,
            'Sparse arrays are not JSON values.',
          );
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (
          descriptor === undefined ||
          !('value' in descriptor) ||
          descriptor.get ||
          descriptor.set
        ) {
          return parseError(
            'INVALID_VALUE',
            `${path}[${index}]`,
            'Accessor properties are not allowed.',
          );
        }
        const result = parseJsonValue(descriptor.value, `${path}[${index}]`, ancestors);
        if (!result.ok) return result;
      }
      const extraKeys = Object.keys(value).filter(
        (key) => !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length,
      );
      return extraKeys.length === 0
        ? { ok: true, value: value as readonly JsonValue[] }
        : parseError(
            'INVALID_VALUE',
            `${path}.${extraKeys[0]}`,
            'Array properties are not allowed.',
          );
    } finally {
      ancestors.delete(value);
    }
  }
  if (
    !isRecord(value) ||
    !hasDataProperties(value) ||
    Object.getOwnPropertySymbols(value).length > 0
  ) {
    return parseError('INVALID_VALUE', path, 'Only plain JSON objects are allowed.');
  }
  ancestors.add(value);
  try {
    for (const key of Object.keys(value)) {
      const result = parseJsonValue(value[key], `${path}.${key}`, ancestors);
      if (!result.ok) return result;
    }
    return { ok: true, value: value as { readonly [key: string]: JsonValue } };
  } finally {
    ancestors.delete(value);
  }
};

const parseRef = (value: unknown, path: string): ArtifactRef | ArtifactEnvelopeParseError => {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['projectId', 'arena', 'artifactId', 'elementId', 'snapshotId'])
  ) {
    return {
      code: 'UNKNOWN_FIELD',
      path,
      message: 'Artifact references must use their exact field set.',
    };
  }
  if (
    !hasDataProperties(value) ||
    !validId(value.projectId) ||
    !isArtifactArena(value.arena) ||
    !validId(value.artifactId)
  ) {
    return {
      code: 'INVALID_VALUE',
      path,
      message: 'Artifact references contain an invalid identity.',
    };
  }
  for (const optional of ['elementId', 'snapshotId'] as const) {
    if (optional in value && !validId(value[optional])) {
      return {
        code: 'INVALID_VALUE',
        path: `${path}.${optional}`,
        message: `${optional} must be a stable identifier.`,
      };
    }
  }
  return value as unknown as ArtifactRef;
};

const parseRefs = (value: unknown, path: string): ArtifactRef[] | ArtifactEnvelopeParseError => {
  if (!Array.isArray(value))
    return { code: 'INVALID_VALUE', path, message: 'References must be arrays.' };
  const refs: ArtifactRef[] = [];
  for (const [index, item] of value.entries()) {
    const parsed = parseRef(item, `${path}[${index}]`);
    if ('code' in parsed) return parsed;
    refs.push(parsed);
  }
  return refs;
};

const parseLineage = (value: unknown): LineageEntry[] | ArtifactEnvelopeParseError => {
  if (!Array.isArray(value))
    return { code: 'INVALID_VALUE', path: 'lineage', message: 'Lineage must be an array.' };
  const entries: LineageEntry[] = [];
  for (const [index, item] of value.entries()) {
    const path = `lineage[${index}]`;
    if (
      !isRecord(item) ||
      !hasOnlyKeys(item, [
        'changeId',
        'patchId',
        'origin',
        'instructionRef',
        'suggestionRef',
        'upstreamRefs',
        'affectedRefs',
        'at',
      ])
    ) {
      return {
        code: 'UNKNOWN_FIELD',
        path,
        message: 'Lineage entries must use their exact field set.',
      };
    }
    if (
      !hasDataProperties(item) ||
      !validId(item.changeId) ||
      !validId(item.patchId) ||
      ![
        'user-manual',
        'user-directed-agent',
        'agent-initiated-approved',
        'system-generation',
      ].includes(item.origin as string) ||
      !validTimestamp(item.at)
    ) {
      return {
        code: 'INVALID_VALUE',
        path,
        message: 'Lineage entries contain an invalid identity, origin, or timestamp.',
      };
    }
    for (const optional of ['instructionRef', 'suggestionRef'] as const) {
      if (optional in item && !validId(item[optional])) {
        return {
          code: 'INVALID_VALUE',
          path: `${path}.${optional}`,
          message: `${optional} must be a stable identifier.`,
        };
      }
    }
    const upstreamRefs = parseRefs(item.upstreamRefs, `${path}.upstreamRefs`);
    if (!Array.isArray(upstreamRefs)) return upstreamRefs;
    const affectedRefs = parseRefs(item.affectedRefs, `${path}.affectedRefs`);
    if (!Array.isArray(affectedRefs)) return affectedRefs;
    entries.push({ ...item, upstreamRefs, affectedRefs } as unknown as LineageEntry);
  }
  return entries;
};

const parseUnresolvedItems = (value: unknown): UnresolvedItem[] | ArtifactEnvelopeParseError => {
  if (!Array.isArray(value))
    return {
      code: 'INVALID_VALUE',
      path: 'unresolvedItems',
      message: 'Unresolved items must be an array.',
    };
  const items: UnresolvedItem[] = [];
  for (const [index, item] of value.entries()) {
    const path = `unresolvedItems[${index}]`;
    if (!isRecord(item) || !hasOnlyKeys(item, ['itemId', 'summary', 'blocking', 'sourceRefs'])) {
      return {
        code: 'UNKNOWN_FIELD',
        path,
        message: 'Unresolved items must use their exact field set.',
      };
    }
    if (
      !hasDataProperties(item) ||
      !validId(item.itemId) ||
      !nonEmpty(item.summary) ||
      typeof item.blocking !== 'boolean'
    ) {
      return { code: 'INVALID_VALUE', path, message: 'Unresolved items contain an invalid value.' };
    }
    const sourceRefs = parseRefs(item.sourceRefs, `${path}.sourceRefs`);
    if (!Array.isArray(sourceRefs)) return sourceRefs;
    items.push({ ...item, sourceRefs } as unknown as UnresolvedItem);
  }
  return items;
};

const parseValidation = (value: unknown): ValidationSummary | ArtifactEnvelopeParseError => {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['status', 'blockingIssueIds', 'warningIssueIds', 'policyVersion'])
  ) {
    return {
      code: 'UNKNOWN_FIELD',
      path: 'validation',
      message: 'Validation must use its exact field set.',
    };
  }
  if (
    !hasDataProperties(value) ||
    !['unknown', 'dirty', 'valid', 'valid-with-warnings', 'invalid', 'stale'].includes(
      value.status as string,
    ) ||
    !Array.isArray(value.blockingIssueIds) ||
    !Array.isArray(value.warningIssueIds) ||
    !value.blockingIssueIds.every(validId) ||
    !value.warningIssueIds.every(validId) ||
    !nonEmpty(value.policyVersion)
  ) {
    return {
      code: 'INVALID_VALUE',
      path: 'validation',
      message: 'Validation contains an invalid value.',
    };
  }
  return value as unknown as ValidationSummary;
};

const parseEnvelopeRecord = (
  input: unknown,
):
  | { readonly ok: true; readonly record: UnknownRecord }
  | { readonly ok: false; readonly error: ArtifactEnvelopeParseError } => {
  if (!isRecord(input) || !hasDataProperties(input)) {
    return parseError('MALFORMED_ENVELOPE', '$', 'Artifact envelopes must be plain data objects.');
  }
  const allowed = [
    'artifactId',
    'projectId',
    'arena',
    'artifactType',
    'schemaVersion',
    'workingRevision',
    'payload',
    'upstreamSnapshotIds',
    'lineage',
    'unresolvedItems',
    'validation',
    'createdAt',
    'updatedAt',
  ] as const;
  if (!hasOnlyKeys(input, allowed)) {
    const unknown = Object.keys(input).find((key) => !(allowed as readonly string[]).includes(key));
    return parseError(
      'UNKNOWN_FIELD',
      unknown === undefined ? '$' : unknown,
      'Artifact envelopes reject unknown fields.',
    );
  }
  return { ok: true, record: input };
};

export const parseArtifactEnvelope = (input: unknown): ArtifactEnvelopeParseResult => {
  const recordResult = parseEnvelopeRecord(input);
  if (!recordResult.ok) return recordResult;
  const value = recordResult.record;
  if (
    !validId(value.artifactId) ||
    !validId(value.projectId) ||
    !isArtifactArena(value.arena) ||
    !validId(value.artifactType) ||
    !validSchemaVersion(value.schemaVersion) ||
    !validRevision(value.workingRevision) ||
    !validTimestamp(value.createdAt) ||
    !validTimestamp(value.updatedAt)
  ) {
    return parseError(
      'INVALID_VALUE',
      '$',
      'Artifact envelope identity, version, revision, or timestamps are invalid.',
    );
  }
  const payload = parseJsonValue(value.payload, 'payload');
  if (!payload.ok) return payload;
  if (!Array.isArray(value.upstreamSnapshotIds) || !value.upstreamSnapshotIds.every(validId)) {
    return parseError(
      'INVALID_VALUE',
      'upstreamSnapshotIds',
      'Upstream snapshot IDs must be stable identifiers.',
    );
  }
  const lineage = parseLineage(value.lineage);
  if (!Array.isArray(lineage)) return parseError(lineage.code, lineage.path, lineage.message);
  const unresolvedItems = parseUnresolvedItems(value.unresolvedItems);
  if (!Array.isArray(unresolvedItems))
    return parseError(unresolvedItems.code, unresolvedItems.path, unresolvedItems.message);
  const validation = parseValidation(value.validation);
  if (!('status' in validation))
    return parseError(validation.code, validation.path, validation.message);
  return {
    ok: true,
    value: {
      ...value,
      payload: payload.value,
      lineage,
      unresolvedItems,
      validation,
    } as unknown as ArtifactEnvelope<JsonValue>,
  };
};

export const parseAcceptedArenaSnapshot = (input: unknown): AcceptedSnapshotParseResult => {
  if (!isRecord(input) || !hasDataProperties(input)) {
    return parseError('MALFORMED_ENVELOPE', '$', 'Accepted snapshots must be plain data objects.');
  }
  const allowed = [
    'snapshotId',
    'projectId',
    'arena',
    'artifactType',
    'schemaVersion',
    'sourceRevision',
    'payload',
    'payloadHash',
    'upstreamSnapshotIds',
    'unresolvedItems',
    'lineageDigest',
    'acceptedAt',
  ] as const;
  if (!hasOnlyKeys(input, allowed)) {
    const unknown = Object.keys(input).find((key) => !(allowed as readonly string[]).includes(key));
    return parseError(
      'UNKNOWN_FIELD',
      unknown === undefined ? '$' : unknown,
      'Accepted snapshots reject unknown fields.',
    );
  }
  if (
    !validId(input.snapshotId) ||
    !validId(input.projectId) ||
    !isArtifactArena(input.arena) ||
    !validId(input.artifactType) ||
    !validSchemaVersion(input.schemaVersion) ||
    !validRevision(input.sourceRevision) ||
    typeof input.payloadHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.payloadHash) ||
    !validId(input.lineageDigest) ||
    !validTimestamp(input.acceptedAt)
  ) {
    return parseError(
      'INVALID_VALUE',
      '$',
      'Accepted snapshot identity, hash, version, or timestamp is invalid.',
    );
  }
  const payload = parseJsonValue(input.payload, 'payload');
  if (!payload.ok) return payload;
  if (!Array.isArray(input.upstreamSnapshotIds) || !input.upstreamSnapshotIds.every(validId)) {
    return parseError(
      'INVALID_VALUE',
      'upstreamSnapshotIds',
      'Upstream snapshot IDs must be stable identifiers.',
    );
  }
  const unresolvedItems = parseUnresolvedItems(input.unresolvedItems);
  if (!Array.isArray(unresolvedItems))
    return parseError(unresolvedItems.code, unresolvedItems.path, unresolvedItems.message);
  return {
    ok: true,
    value: {
      ...input,
      payload: payload.value,
      unresolvedItems,
    } as unknown as AcceptedArenaSnapshot<JsonValue>,
  };
};
