import type { JsonValue } from './model';

export const ARTIFACT_ARENAS = ['brainstorm', 'system', 'design', 'product', 'export'] as const;
export type ArenaId = (typeof ARTIFACT_ARENAS)[number];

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

export type WorkingArtifactDraft<TPayload extends JsonValue> = Omit<
  ArtifactEnvelope<TPayload>,
  'workingRevision'
>;

export interface ArtifactCodecIdentity {
  readonly artifactType: string;
  readonly arena: ArenaId | null;
  readonly schemaVersion: number;
}

export interface ArtifactValidationIssue {
  readonly id: string;
  readonly path: string;
  readonly message: string;
}

export type ArtifactValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly ArtifactValidationIssue[] };

const success = <T>(value: T): ArtifactValidationResult<T> => ({ ok: true, value });
const failure = (...issues: ArtifactValidationIssue[]): ArtifactValidationResult<never> => ({
  ok: false,
  issues,
});

const issue = (id: string, path: string, message: string): ArtifactValidationIssue => ({
  id,
  path,
  message,
});

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isStableId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

const isTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
};

export const isArtifactArena = (value: unknown): value is ArenaId =>
  typeof value === 'string' && (ARTIFACT_ARENAS as readonly string[]).includes(value);

const strictJsonValue = (
  value: unknown,
  path: string,
  ancestors: WeakSet<object>,
): ArtifactValidationResult<JsonValue> => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return success(value);
  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? success(value)
      : failure(issue('NON_FINITE_NUMBER', path, 'JSON numbers must be finite.'));
  }
  if (typeof value !== 'object') {
    return failure(
      issue('UNSUPPORTED_JSON_VALUE', path, `Unsupported JSON value kind: ${typeof value}.`),
    );
  }
  if (ancestors.has(value))
    return failure(issue('CYCLIC_JSON_VALUE', path, 'Cyclic JSON values are not allowed.'));
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        return failure(issue('CLASS_INSTANCE', path, 'Only plain arrays are JSON values.'));
      }
      if (Object.getOwnPropertySymbols(value).length > 0) {
        return failure(issue('SYMBOL_KEY', path, 'Symbol-keyed properties are not JSON values.'));
      }
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, index)) {
          return failure(
            issue('INVALID_ARRAY', `${path}[${index}]`, 'Sparse arrays are not JSON values.'),
          );
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (
          descriptor === undefined ||
          !('value' in descriptor) ||
          descriptor.get ||
          descriptor.set
        ) {
          return failure(
            issue(
              'ACCESSOR_PROPERTY',
              `${path}[${index}]`,
              'Accessor properties are not JSON values.',
            ),
          );
        }
        const nested = strictJsonValue(descriptor.value, `${path}[${index}]`, ancestors);
        if (!nested.ok) return nested;
      }
      for (const key of Object.keys(value)) {
        if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
          return failure(
            issue('INVALID_ARRAY', `${path}.${key}`, 'Array properties are not JSON values.'),
          );
        }
      }
      return success(value as readonly JsonValue[]);
    }
    if (!isPlainRecord(value)) {
      return failure(issue('CLASS_INSTANCE', path, 'Only plain objects are JSON values.'));
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      return failure(issue('SYMBOL_KEY', path, 'Symbol-keyed properties are not JSON values.'));
    }
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor === undefined ||
        !('value' in descriptor) ||
        descriptor.get ||
        descriptor.set
      ) {
        return failure(
          issue('ACCESSOR_PROPERTY', `${path}.${key}`, 'Accessor properties are not JSON values.'),
        );
      }
      const nested = strictJsonValue(descriptor.value, `${path}.${key}`, ancestors);
      if (!nested.ok) return nested;
    }
    return success(value as { readonly [key: string]: JsonValue });
  } finally {
    ancestors.delete(value);
  }
};

export const isArtifactJsonValue = (value: unknown): value is JsonValue =>
  strictJsonValue(value, '$', new WeakSet<object>()).ok;

export interface CanonicalJsonError {
  readonly code: 'UNSUPPORTED_JSON_VALUE' | 'CYCLIC_JSON_VALUE';
  readonly path: string;
  readonly valueKind: string;
}

export type CanonicalJsonResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: CanonicalJsonError };

const canonicalError = (
  code: CanonicalJsonError['code'],
  path: string,
  valueKind: string,
): CanonicalJsonResult => ({ ok: false, error: { code, path, valueKind } });

const canonicalizeValue = (
  value: unknown,
  path: string,
  ancestors: WeakSet<object>,
): CanonicalJsonResult => {
  if (value === null) return { ok: true, value: 'null' };
  if (typeof value === 'string') return { ok: true, value: JSON.stringify(value) };
  if (typeof value === 'boolean') return { ok: true, value: value ? 'true' : 'false' };
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      return canonicalError('UNSUPPORTED_JSON_VALUE', path, 'non-finite-number');
    return { ok: true, value: JSON.stringify(Object.is(value, -0) ? 0 : value) };
  }
  if (typeof value === 'undefined')
    return canonicalError('UNSUPPORTED_JSON_VALUE', path, 'undefined');
  if (typeof value === 'bigint') return canonicalError('UNSUPPORTED_JSON_VALUE', path, 'bigint');
  if (typeof value === 'function')
    return canonicalError('UNSUPPORTED_JSON_VALUE', path, 'function');
  if (typeof value === 'symbol') return canonicalError('UNSUPPORTED_JSON_VALUE', path, 'symbol');
  if (ancestors.has(value)) return canonicalError('CYCLIC_JSON_VALUE', path, 'cycle');
  if (value instanceof Date) return canonicalError('UNSUPPORTED_JSON_VALUE', path, 'Date');
  if (Array.isArray(value)) {
    const checked = strictJsonValue(value, path, new WeakSet<object>());
    if (!checked.ok) {
      const first = checked.issues[0]!;
      return canonicalError(
        first.id === 'CYCLIC_JSON_VALUE' ? 'CYCLIC_JSON_VALUE' : 'UNSUPPORTED_JSON_VALUE',
        first.path,
        first.id,
      );
    }
  } else if (!isPlainRecord(value)) {
    return canonicalError('UNSUPPORTED_JSON_VALUE', path, 'class-instance');
  }
  if (Object.getOwnPropertySymbols(value).length > 0)
    return canonicalError('UNSUPPORTED_JSON_VALUE', path, 'symbol-key');
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !('value' in descriptor) || descriptor.get || descriptor.set) {
      return canonicalError('UNSUPPORTED_JSON_VALUE', `${path}.${key}`, 'accessor');
    }
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const parts: string[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, index)) {
          return canonicalError('UNSUPPORTED_JSON_VALUE', `${path}[${index}]`, 'sparse-array');
        }
        const nested = canonicalizeValue(value[index], `${path}[${index}]`, ancestors);
        if (!nested.ok) return nested;
        parts.push(nested.value);
      }
      return { ok: true, value: `[${parts.join(',')}]` };
    }
    const parts: string[] = [];
    for (const key of Object.keys(value).sort()) {
      const nested = canonicalizeValue(value[key], `${path}.${key}`, ancestors);
      if (!nested.ok) return nested;
      parts.push(`${JSON.stringify(key)}:${nested.value}`);
    }
    return { ok: true, value: `{${parts.join(',')}}` };
  } finally {
    ancestors.delete(value);
  }
};

export const canonicalJsonStringify = (value: unknown): CanonicalJsonResult =>
  canonicalizeValue(value, '$', new WeakSet<object>());

const SHA256_ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

const rotateRight = (value: number, amount: number): number =>
  (value >>> amount) | (value << (32 - amount));

const utf8Bytes = (value: string): Uint8Array => {
  const bytes: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    let codePoint = value.charCodeAt(index);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff) {
      const lowSurrogate = value.charCodeAt(index + 1);
      if (lowSurrogate >= 0xdc00 && lowSurrogate <= 0xdfff) {
        codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + lowSurrogate - 0xdc00;
        index += 1;
      } else {
        codePoint = 0xfffd;
      }
    } else if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
      codePoint = 0xfffd;
    }

    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >>> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >>> 12),
        0x80 | ((codePoint >>> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >>> 18),
        0x80 | ((codePoint >>> 12) & 0x3f),
        0x80 | ((codePoint >>> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
};

const sha256Utf8 = (value: string): string => {
  const input = utf8Bytes(value);
  const bitLength = input.length * 8;
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
  const message = new Uint8Array(paddedLength);
  message.set(input);
  message[input.length] = 0x80;

  const highLength = Math.floor(bitLength / 0x100000000);
  const lowLength = bitLength >>> 0;
  const lengthOffset = paddedLength - 8;
  message[lengthOffset] = highLength >>> 24;
  message[lengthOffset + 1] = highLength >>> 16;
  message[lengthOffset + 2] = highLength >>> 8;
  message[lengthOffset + 3] = highLength;
  message[lengthOffset + 4] = lowLength >>> 24;
  message[lengthOffset + 5] = lowLength >>> 16;
  message[lengthOffset + 6] = lowLength >>> 8;
  message[lengthOffset + 7] = lowLength;

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  for (let offset = 0; offset < paddedLength; offset += 64) {
    const words = new Uint32Array(64);
    for (let index = 0; index < 16; index += 1) {
      const byteOffset = offset + index * 4;
      words[index] =
        (message[byteOffset]! << 24) |
        (message[byteOffset + 1]! << 16) |
        (message[byteOffset + 2]! << 8) |
        message[byteOffset + 3]!;
    }
    for (let index = 16; index < 64; index += 1) {
      const previous = words[index - 15]!;
      const secondPrevious = words[index - 2]!;
      const smallSigma0 = rotateRight(previous, 7) ^ rotateRight(previous, 18) ^ (previous >>> 3);
      const smallSigma1 =
        rotateRight(secondPrevious, 17) ^ rotateRight(secondPrevious, 19) ^ (secondPrevious >>> 10);
      words[index] = (words[index - 16]! + smallSigma0 + words[index - 7]! + smallSigma1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let index = 0; index < 64; index += 1) {
      const bigSigma1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choose = (e & f) ^ (~e & g);
      const temp1 = (h + bigSigma1 + choose + SHA256_ROUND_CONSTANTS[index]! + words[index]!) >>> 0;
      const bigSigma0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (bigSigma0 + majority) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
};

/** SHA-256 hex digest of the exact UTF-8 bytes of a string. */
export const sha256Text = (value: string): string => sha256Utf8(value);

export const sha256CanonicalJson = (value: unknown): CanonicalJsonResult => {
  const canonical = canonicalJsonStringify(value);
  if (!canonical.ok) return canonical;
  return {
    ok: true,
    value: sha256Utf8(canonical.value),
  };
};

export const cloneArtifactJsonValue = <T extends JsonValue>(value: T): T => {
  if (Array.isArray(value))
    return value.map((item) => cloneArtifactJsonValue(item)) as unknown as T;
  if (value !== null && typeof value === 'object') {
    const clone = Object.create(Object.getPrototypeOf(value)) as Record<string, JsonValue>;
    for (const key of Object.keys(value as { readonly [key: string]: JsonValue })) {
      clone[key] = cloneArtifactJsonValue((value as { readonly [key: string]: JsonValue })[key]!);
    }
    return clone as T;
  }
  return value;
};

export const deepFreezeArtifactValue = <T>(value: T): T => {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>))
      deepFreezeArtifactValue(nested);
  }
  return value;
};

export interface ArtifactReferenceValidationContext {
  readonly knownReferences?: readonly ArtifactRef[];
  readonly knownSnapshotIds?: readonly string[];
}

const referenceKey = (reference: ArtifactRef): string =>
  [
    reference.projectId,
    reference.arena,
    reference.artifactId,
    reference.elementId ?? '',
    reference.snapshotId ?? '',
  ].join('|');

export const validateArtifactReferences = (
  references: readonly ArtifactRef[],
  projectId: string,
  context: ArtifactReferenceValidationContext = {},
): ArtifactValidationResult<readonly ArtifactRef[]> => {
  const seen = new Set<string>();
  const known = context.knownReferences?.map(referenceKey);
  for (const [index, reference] of references.entries()) {
    const path = `references[${index}]`;
    if (reference.projectId !== projectId) {
      return failure(
        issue(
          'CROSS_PROJECT_REFERENCE',
          `${path}.projectId`,
          'References must remain within the active project.',
        ),
      );
    }
    if (!isArtifactArena(reference.arena) || !isStableId(reference.artifactId)) {
      return failure(
        issue('UNSTABLE_REFERENCE', path, 'References require stable artifact identity.'),
      );
    }
    if (reference.elementId !== undefined && !isStableId(reference.elementId)) {
      return failure(
        issue(
          'UNSTABLE_REFERENCE',
          `${path}.elementId`,
          'References require stable element identity.',
        ),
      );
    }
    if (reference.snapshotId !== undefined) {
      if (!isStableId(reference.snapshotId)) {
        return failure(
          issue(
            'UNSTABLE_REFERENCE',
            `${path}.snapshotId`,
            'References require stable snapshot identity.',
          ),
        );
      }
      if (
        context.knownSnapshotIds !== undefined &&
        !context.knownSnapshotIds.includes(reference.snapshotId)
      ) {
        return failure(
          issue(
            'DANGLING_REFERENCE',
            `${path}.snapshotId`,
            'The referenced snapshot does not exist.',
          ),
        );
      }
    }
    const key = referenceKey(reference);
    if (seen.has(key))
      return failure(issue('DUPLICATE_REFERENCE', path, 'Stable references must be unique.'));
    seen.add(key);
    if (known !== undefined && !known.includes(key)) {
      return failure(issue('DANGLING_REFERENCE', path, 'The referenced artifact does not exist.'));
    }
  }
  return success(references);
};

export const validateArtifactIdentity = (
  value: Pick<
    ArtifactEnvelope<JsonValue> | AcceptedArenaSnapshot<JsonValue>,
    'artifactType' | 'arena' | 'schemaVersion'
  >,
  codec: ArtifactCodecIdentity,
): ArtifactValidationResult<void> => {
  const issues: ArtifactValidationIssue[] = [];
  if (value.artifactType !== codec.artifactType)
    issues.push(
      issue('ARTIFACT_TYPE_MISMATCH', 'artifactType', 'Artifact type does not match the codec.'),
    );
  if (codec.arena !== null && value.arena !== codec.arena)
    issues.push(issue('ARENA_MISMATCH', 'arena', 'Arena does not match the codec.'));
  if (value.schemaVersion !== codec.schemaVersion)
    issues.push(
      issue('SCHEMA_VERSION_MISMATCH', 'schemaVersion', 'Schema version does not match the codec.'),
    );
  return issues.length === 0 ? success(undefined) : { ok: false, issues };
};

export const validateArtifactEnvelope = <TPayload extends JsonValue>(
  envelope: ArtifactEnvelope<TPayload>,
  activeProjectId?: string,
  context: ArtifactReferenceValidationContext = {},
): ArtifactValidationResult<ArtifactEnvelope<TPayload>> => {
  const issues: ArtifactValidationIssue[] = [];
  if (!isStableId(envelope.artifactId))
    issues.push(issue('INVALID_ARTIFACT_ID', 'artifactId', 'Artifact ID must be stable.'));
  if (!isStableId(envelope.projectId))
    issues.push(issue('INVALID_PROJECT_ID', 'projectId', 'Project ID must be stable.'));
  if (activeProjectId !== undefined && envelope.projectId !== activeProjectId)
    issues.push(
      issue('PROJECT_MISMATCH', 'projectId', 'Artifact project does not match the active project.'),
    );
  if (!isArtifactArena(envelope.arena))
    issues.push(
      issue('INVALID_ARENA', 'arena', 'Artifact arena must use the lower-case V2 discriminant.'),
    );
  if (!isStableId(envelope.artifactType))
    issues.push(issue('INVALID_ARTIFACT_TYPE', 'artifactType', 'Artifact type must be stable.'));
  if (!Number.isSafeInteger(envelope.schemaVersion) || envelope.schemaVersion < 1)
    issues.push(
      issue(
        'INVALID_SCHEMA_VERSION',
        'schemaVersion',
        'Schema version must be a positive safe integer.',
      ),
    );
  if (!Number.isSafeInteger(envelope.workingRevision) || envelope.workingRevision < 0)
    issues.push(
      issue(
        'INVALID_REVISION',
        'workingRevision',
        'Working revision must be a non-negative safe integer.',
      ),
    );
  if (!isTimestamp(envelope.createdAt) || !isTimestamp(envelope.updatedAt))
    issues.push(
      issue(
        'INVALID_TIMESTAMP',
        'timestamps',
        'Artifact timestamps must be canonical UTC timestamps.',
      ),
    );
  if (!isArtifactJsonValue(envelope.payload))
    issues.push(
      issue('INVALID_PAYLOAD', 'payload', 'Artifact payload must be finite, acyclic JSON data.'),
    );
  if (new Set(envelope.upstreamSnapshotIds).size !== envelope.upstreamSnapshotIds.length)
    issues.push(
      issue(
        'DUPLICATE_SNAPSHOT_REFERENCE',
        'upstreamSnapshotIds',
        'Upstream snapshot IDs must be unique.',
      ),
    );
  const allRefs = envelope.lineage
    .flatMap((entry) => [...entry.upstreamRefs, ...entry.affectedRefs])
    .concat(envelope.unresolvedItems.flatMap((item) => [...item.sourceRefs]));
  const refs = validateArtifactReferences(allRefs, envelope.projectId, context);
  if (!refs.ok) issues.push(...refs.issues);
  return issues.length === 0 ? success(envelope) : { ok: false, issues };
};

export const validateAcceptedArenaSnapshot = <TPayload extends JsonValue>(
  snapshot: AcceptedArenaSnapshot<TPayload>,
  activeProjectId?: string,
  context: ArtifactReferenceValidationContext = {},
): ArtifactValidationResult<AcceptedArenaSnapshot<TPayload>> => {
  const issues: ArtifactValidationIssue[] = [];
  if (!isStableId(snapshot.snapshotId))
    issues.push(issue('INVALID_SNAPSHOT_ID', 'snapshotId', 'Snapshot ID must be stable.'));
  if (!isStableId(snapshot.projectId))
    issues.push(issue('INVALID_PROJECT_ID', 'projectId', 'Project ID must be stable.'));
  if (activeProjectId !== undefined && snapshot.projectId !== activeProjectId)
    issues.push(
      issue('PROJECT_MISMATCH', 'projectId', 'Snapshot project does not match the active project.'),
    );
  if (!isArtifactArena(snapshot.arena))
    issues.push(
      issue('INVALID_ARENA', 'arena', 'Snapshot arena must use the lower-case V2 discriminant.'),
    );
  if (!isStableId(snapshot.artifactType))
    issues.push(issue('INVALID_ARTIFACT_TYPE', 'artifactType', 'Artifact type must be stable.'));
  if (!Number.isSafeInteger(snapshot.schemaVersion) || snapshot.schemaVersion < 1)
    issues.push(
      issue(
        'INVALID_SCHEMA_VERSION',
        'schemaVersion',
        'Schema version must be a positive safe integer.',
      ),
    );
  if (!Number.isSafeInteger(snapshot.sourceRevision) || snapshot.sourceRevision < 0)
    issues.push(
      issue(
        'INVALID_REVISION',
        'sourceRevision',
        'Source revision must be a non-negative safe integer.',
      ),
    );
  if (!/^[a-f0-9]{64}$/.test(snapshot.payloadHash))
    issues.push(
      issue('INVALID_PAYLOAD_HASH', 'payloadHash', 'Payload hash must be lowercase SHA-256.'),
    );
  if (!isArtifactJsonValue(snapshot.payload))
    issues.push(
      issue('INVALID_PAYLOAD', 'payload', 'Snapshot payload must be finite, acyclic JSON data.'),
    );
  if (!isTimestamp(snapshot.acceptedAt))
    issues.push(
      issue('INVALID_TIMESTAMP', 'acceptedAt', 'Accepted timestamp must be canonical UTC.'),
    );
  if (new Set(snapshot.upstreamSnapshotIds).size !== snapshot.upstreamSnapshotIds.length)
    issues.push(
      issue(
        'DUPLICATE_SNAPSHOT_REFERENCE',
        'upstreamSnapshotIds',
        'Upstream snapshot IDs must be unique.',
      ),
    );
  return issues.length === 0 ? success(snapshot) : { ok: false, issues };
};

export const artifactValidationIssueIds = (
  result: ArtifactValidationResult<unknown>,
): readonly string[] => (result.ok ? [] : result.issues.map(({ id }) => id));
