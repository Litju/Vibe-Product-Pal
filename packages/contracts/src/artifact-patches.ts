import type { JsonValue } from '@vibeproductpal/domain';
import { isArtifactArena, type ArenaId, type ArtifactRef } from './artifacts';

export type ArtifactPatchOrigin =
  | { readonly kind: 'manual' }
  | { readonly kind: 'user-directed-agent'; readonly sourceUserInstructionId: string }
  | { readonly kind: 'approved-agent'; readonly suggestionId: string };

export type ArtifactPathToken =
  | { readonly type: 'key'; readonly key: string }
  | { readonly type: 'index'; readonly index: number };

export type ArtifactPath = readonly ArtifactPathToken[];

export type ArtifactPatchOperation =
  | { readonly type: 'set'; readonly path: ArtifactPath; readonly value: JsonValue }
  | { readonly type: 'remove'; readonly path: ArtifactPath }
  | {
      readonly type: 'insert';
      readonly path: ArtifactPath;
      readonly index: number;
      readonly value: JsonValue;
    };

export interface ArtifactPatch {
  readonly patchId: string;
  readonly idempotencyKey: string;
  readonly projectId: string;
  readonly arena: ArenaId;
  readonly artifactId: string;
  readonly artifactType: string;
  readonly schemaVersion: number;
  readonly expectedWorkingRevision: number;
  readonly target: ArtifactRef;
  readonly references: readonly ArtifactRef[];
  readonly origin: ArtifactPatchOrigin;
  readonly operations: readonly ArtifactPatchOperation[];
}

export type ArtifactPatchParseErrorCode =
  | 'MALFORMED_PATCH'
  | 'UNKNOWN_FIELD'
  | 'INVALID_VALUE'
  | 'UNSUPPORTED_OPERATION';

export interface ArtifactPatchParseError {
  readonly code: ArtifactPatchParseErrorCode;
  readonly path: string;
  readonly message: string;
}

export type ArtifactPatchParseResult =
  | { readonly ok: true; readonly value: ArtifactPatch }
  | { readonly ok: false; readonly error: ArtifactPatchParseError };

type UnknownRecord = Record<string, unknown>;

const parseError = (
  code: ArtifactPatchParseErrorCode,
  path: string,
  message: string,
): { readonly ok: false; readonly error: ArtifactPatchParseError } => ({
  ok: false,
  error: { code, path, message },
});

const isRecord = (value: unknown): value is UnknownRecord => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasDataProperties = (value: UnknownRecord): boolean =>
  Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (descriptor) => 'value' in descriptor && !descriptor.get && !descriptor.set,
  ) && Object.getOwnPropertySymbols(value).length === 0;

const hasOnlyKeys = (value: UnknownRecord, allowed: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowed.includes(key)) &&
  Object.getOwnPropertySymbols(value).length === 0;

const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const stableId = (value: unknown): value is string =>
  nonEmpty(value) && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

const validRevision = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

const validSchemaVersion = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;

type JsonParseResult =
  | { readonly ok: true; readonly value: JsonValue }
  | { readonly ok: false; readonly error: ArtifactPatchParseError };

const parseJsonValue = (
  value: unknown,
  path: string,
  ancestors = new WeakSet<object>(),
): JsonParseResult => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return { ok: true, value };
  if (typeof value === 'number')
    return Number.isFinite(value)
      ? { ok: true, value }
      : parseError('INVALID_VALUE', path, 'JSON numbers must be finite.');
  if (typeof value !== 'object' || value === null)
    return parseError('INVALID_VALUE', path, 'Patch values must be JSON data.');
  if (ancestors.has(value)) return parseError('INVALID_VALUE', path, 'Cyclic JSON is not allowed.');
  if (Array.isArray(value)) {
    if (
      Object.getPrototypeOf(value) !== Array.prototype ||
      Object.getOwnPropertySymbols(value).length
    )
      return parseError('INVALID_VALUE', path, 'Only plain JSON arrays are allowed.');
    ancestors.add(value);
    try {
      const items: JsonValue[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (
          descriptor === undefined ||
          !('value' in descriptor) ||
          descriptor.get ||
          descriptor.set
        )
          return parseError(
            'INVALID_VALUE',
            `${path}[${index}]`,
            'Sparse or accessor arrays are not allowed.',
          );
        const parsed = parseJsonValue(descriptor.value, `${path}[${index}]`, ancestors);
        if (!parsed.ok) return parsed;
        items.push(parsed.value);
      }
      const extra = Object.keys(value).find(
        (key) => !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length,
      );
      return extra === undefined
        ? { ok: true, value: items }
        : parseError('INVALID_VALUE', `${path}.${extra}`, 'Array properties are not allowed.');
    } finally {
      ancestors.delete(value);
    }
  }
  if (!isRecord(value) || !hasDataProperties(value))
    return parseError('INVALID_VALUE', path, 'Only plain JSON objects are allowed.');
  ancestors.add(value);
  try {
    const output: Record<string, JsonValue> = {};
    for (const key of Object.keys(value)) {
      const parsed = parseJsonValue(value[key], `${path}.${key}`, ancestors);
      if (!parsed.ok) return parsed;
      output[key] = parsed.value;
    }
    return { ok: true, value: output };
  } finally {
    ancestors.delete(value);
  }
};

const parseRef = (
  input: unknown,
  path: string,
  target: boolean,
):
  | { readonly ok: true; readonly value: ArtifactRef }
  | (JsonParseResult & { readonly ok: false }) => {
  if (!isRecord(input) || !hasDataProperties(input))
    return parseError('MALFORMED_PATCH', path, 'Artifact references must be plain data objects.');
  const allowed = target
    ? ['projectId', 'arena', 'artifactId']
    : ['projectId', 'arena', 'artifactId', 'elementId', 'snapshotId'];
  if (!hasOnlyKeys(input, allowed))
    return parseError('UNKNOWN_FIELD', path, 'Artifact references reject unknown fields.');
  if (!stableId(input.projectId) || !isArtifactArena(input.arena) || !stableId(input.artifactId))
    return parseError('INVALID_VALUE', path, 'Artifact reference identity is invalid.');
  for (const key of ['elementId', 'snapshotId'] as const) {
    if (key in input && !stableId(input[key]))
      return parseError('INVALID_VALUE', `${path}.${key}`, 'Artifact reference ID is invalid.');
  }
  return { ok: true, value: input as unknown as ArtifactRef };
};

const parsePath = (
  input: unknown,
  path: string,
):
  | { readonly ok: true; readonly value: ArtifactPath }
  | (JsonParseResult & { readonly ok: false }) => {
  if (!Array.isArray(input)) return parseError('INVALID_VALUE', path, 'Paths must be arrays.');
  const tokens: ArtifactPathToken[] = [];
  for (const [index, item] of input.entries()) {
    const tokenPath = `${path}[${index}]`;
    if (!isRecord(item) || !hasDataProperties(item))
      return parseError('MALFORMED_PATCH', tokenPath, 'Path tokens must be plain objects.');
    if (typeof item.type !== 'string')
      return parseError('INVALID_VALUE', tokenPath, 'Path token type is required.');
    if (item.type === 'key') {
      if (!hasOnlyKeys(item, ['type', 'key']) || !nonEmpty(item.key))
        return parseError('INVALID_VALUE', tokenPath, 'Key path tokens require a non-empty key.');
      tokens.push({ type: 'key', key: item.key });
      continue;
    }
    if (item.type === 'index') {
      if (!hasOnlyKeys(item, ['type', 'index']) || !validRevision(item.index))
        return parseError('INVALID_VALUE', tokenPath, 'Index path tokens require a safe index.');
      tokens.push({ type: 'index', index: item.index });
      continue;
    }
    return parseError(
      'UNSUPPORTED_OPERATION',
      `${tokenPath}.type`,
      'Path token type is unsupported.',
    );
  }
  return { ok: true, value: tokens };
};

const parseOrigin = (
  input: unknown,
):
  | { readonly ok: true; readonly value: ArtifactPatchOrigin }
  | (JsonParseResult & { readonly ok: false }) => {
  if (!isRecord(input) || !hasDataProperties(input))
    return parseError('MALFORMED_PATCH', 'origin', 'Patch origin must be a plain object.');
  if (typeof input.kind !== 'string')
    return parseError('INVALID_VALUE', 'origin.kind', 'Patch origin kind is required.');
  if (input.kind === 'manual') {
    return hasOnlyKeys(input, ['kind'])
      ? { ok: true, value: { kind: 'manual' } }
      : parseError('UNKNOWN_FIELD', 'origin', 'Manual origin rejects extra fields.');
  }
  if (input.kind === 'user-directed-agent') {
    return hasOnlyKeys(input, ['kind', 'sourceUserInstructionId']) &&
      stableId(input.sourceUserInstructionId)
      ? {
          ok: true,
          value: { kind: input.kind, sourceUserInstructionId: input.sourceUserInstructionId },
        }
      : parseError(
          'INVALID_VALUE',
          'origin.sourceUserInstructionId',
          'A stable source instruction ID is required.',
        );
  }
  if (input.kind === 'approved-agent') {
    return hasOnlyKeys(input, ['kind', 'suggestionId']) && stableId(input.suggestionId)
      ? { ok: true, value: { kind: input.kind, suggestionId: input.suggestionId } }
      : parseError('INVALID_VALUE', 'origin.suggestionId', 'A stable suggestion ID is required.');
  }
  return parseError('UNSUPPORTED_OPERATION', 'origin.kind', 'Patch origin kind is unsupported.');
};

const parseOperation = (
  input: unknown,
  path: string,
):
  | { readonly ok: true; readonly value: ArtifactPatchOperation }
  | (JsonParseResult & { readonly ok: false }) => {
  if (!isRecord(input) || !hasDataProperties(input))
    return parseError('MALFORMED_PATCH', path, 'Patch operations must be plain objects.');
  if (typeof input.type !== 'string')
    return parseError('INVALID_VALUE', `${path}.type`, 'Operation type is required.');
  if (input.type === 'set') {
    if (!hasOnlyKeys(input, ['type', 'path', 'value']))
      return parseError('UNKNOWN_FIELD', path, 'Set operations reject unknown fields.');
    const parsedPath = parsePath(input.path, `${path}.path`);
    if (!parsedPath.ok) return parsedPath;
    const parsedValue = parseJsonValue(input.value, `${path}.value`);
    if (!parsedValue.ok) return parsedValue;
    return { ok: true, value: { type: 'set', path: parsedPath.value, value: parsedValue.value } };
  }
  if (input.type === 'remove') {
    if (!hasOnlyKeys(input, ['type', 'path']))
      return parseError('UNKNOWN_FIELD', path, 'Remove operations reject unknown fields.');
    const parsedPath = parsePath(input.path, `${path}.path`);
    return parsedPath.ok
      ? { ok: true, value: { type: 'remove', path: parsedPath.value } }
      : parsedPath;
  }
  if (input.type === 'insert') {
    if (!hasOnlyKeys(input, ['type', 'path', 'index', 'value']))
      return parseError('UNKNOWN_FIELD', path, 'Insert operations reject unknown fields.');
    const parsedPath = parsePath(input.path, `${path}.path`);
    if (!parsedPath.ok) return parsedPath;
    if (!validRevision(input.index))
      return parseError(
        'INVALID_VALUE',
        `${path}.index`,
        'Insert index must be a non-negative safe integer.',
      );
    const parsedValue = parseJsonValue(input.value, `${path}.value`);
    if (!parsedValue.ok) return parsedValue;
    return {
      ok: true,
      value: {
        type: 'insert',
        path: parsedPath.value,
        index: input.index,
        value: parsedValue.value,
      },
    };
  }
  return parseError(
    'UNSUPPORTED_OPERATION',
    `${path}.type`,
    'Patch operation type is unsupported.',
  );
};

export const parseArtifactPatch = (input: unknown): ArtifactPatchParseResult => {
  if (!isRecord(input) || !hasDataProperties(input))
    return parseError('MALFORMED_PATCH', '$', 'Artifact patches must be plain data objects.');
  const allowed = [
    'patchId',
    'idempotencyKey',
    'projectId',
    'arena',
    'artifactId',
    'artifactType',
    'schemaVersion',
    'expectedWorkingRevision',
    'target',
    'references',
    'origin',
    'operations',
  ] as const;
  if (!hasOnlyKeys(input, allowed)) {
    const unknown = Object.keys(input).find((key) => !(allowed as readonly string[]).includes(key));
    return parseError('UNKNOWN_FIELD', unknown ?? '$', 'Artifact patches reject unknown fields.');
  }
  if (
    !stableId(input.patchId) ||
    !stableId(input.idempotencyKey) ||
    !stableId(input.projectId) ||
    !isArtifactArena(input.arena) ||
    !stableId(input.artifactId) ||
    !stableId(input.artifactType) ||
    !validSchemaVersion(input.schemaVersion) ||
    !validRevision(input.expectedWorkingRevision)
  )
    return parseError(
      'INVALID_VALUE',
      '$',
      'Artifact patch identity, arena, version, or revision is invalid.',
    );

  const origin = parseOrigin(input.origin);
  if (!origin.ok) return origin;
  const target = parseRef(input.target, 'target', true);
  if (!target.ok) return target;
  if (target.value.projectId !== input.projectId)
    return parseError(
      'INVALID_VALUE',
      'target.projectId',
      'Patch targets must remain in the active project.',
    );
  if (!Array.isArray(input.references))
    return parseError('INVALID_VALUE', 'references', 'Patch references must be an array.');
  const references: ArtifactRef[] = [];
  for (const [index, reference] of input.references.entries()) {
    const parsed = parseRef(reference, `references[${index}]`, false);
    if (!parsed.ok) return parsed;
    if (parsed.value.projectId !== input.projectId)
      return parseError(
        'INVALID_VALUE',
        `references[${index}].projectId`,
        'Patch references must remain in the active project.',
      );
    references.push(parsed.value);
  }
  if (!Array.isArray(input.operations) || input.operations.length === 0)
    return parseError(
      'INVALID_VALUE',
      'operations',
      'Artifact patches require at least one operation.',
    );
  const operations: ArtifactPatchOperation[] = [];
  for (const [index, operation] of input.operations.entries()) {
    const parsed = parseOperation(operation, `operations[${index}]`);
    if (!parsed.ok) return parsed;
    operations.push(parsed.value);
  }
  return {
    ok: true,
    value: {
      patchId: input.patchId,
      idempotencyKey: input.idempotencyKey,
      projectId: input.projectId,
      arena: input.arena,
      artifactId: input.artifactId,
      artifactType: input.artifactType,
      schemaVersion: input.schemaVersion,
      expectedWorkingRevision: input.expectedWorkingRevision,
      target: target.value,
      references,
      origin: origin.value,
      operations,
    },
  };
};
