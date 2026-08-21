import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_ARENAS,
  canonicalJsonStringify,
  cloneArtifactJsonValue,
  deepFreezeArtifactValue,
  isArtifactJsonValue,
  sha256CanonicalJson,
  validateAcceptedArenaSnapshot,
  validateArtifactEnvelope,
  validateArtifactReferences,
  type AcceptedArenaSnapshot,
  type ArtifactEnvelope,
  type JsonValue,
} from '@vibeproductpal/domain';

const metadata = { headerName: 'Authorization', authScheme: 'Bearer', authentication: 'OAuth 2.0' };
const payload: JsonValue = { title: 'Canonical fixture', metadata, values: [2, 1, 'é'] };
const payloadHash = (): string => {
  const result = sha256CanonicalJson(payload);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
};

const makeEnvelope = (): ArtifactEnvelope<JsonValue> => ({
  artifactId: 'artifact-1',
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactType: 'synthetic.artifact',
  schemaVersion: 1,
  workingRevision: 3,
  payload,
  upstreamSnapshotIds: [],
  lineage: [
    {
      changeId: 'change-1',
      patchId: 'patch-1',
      origin: 'user-manual',
      upstreamRefs: [],
      affectedRefs: [
        {
          projectId: 'project-1',
          arena: 'brainstorm',
          artifactId: 'artifact-1',
          elementId: 'title',
        },
      ],
      at: '2026-08-04T00:00:00.000Z',
    },
  ],
  unresolvedItems: [],
  validation: {
    status: 'valid',
    blockingIssueIds: [],
    warningIssueIds: [],
    policyVersion: 'policy-1',
  },
  createdAt: '2026-08-04T00:00:00.000Z',
  updatedAt: '2026-08-04T00:00:01.000Z',
});

const makeSnapshot = (): AcceptedArenaSnapshot<JsonValue> => ({
  snapshotId: 'snapshot-1',
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactType: 'synthetic.artifact',
  schemaVersion: 1,
  sourceRevision: 3,
  payload,
  payloadHash: payloadHash(),
  upstreamSnapshotIds: [],
  unresolvedItems: [],
  lineageDigest: 'lineage-1',
  acceptedAt: '2026-08-04T00:00:01.000Z',
});

describe('VPP-B10-01 domain artifact authority', () => {
  it('validates complete envelopes, immutable values, and lower-case arenas', () => {
    expect(ARTIFACT_ARENAS).toHaveLength(5);
    expect(validateArtifactEnvelope(makeEnvelope(), 'project-1')).toMatchObject({ ok: true });
    expect(
      validateArtifactEnvelope({ ...makeEnvelope(), arena: 'Brainstorm' as never }, 'project-1'),
    ).toMatchObject({
      ok: false,
      issues: [{ id: 'INVALID_ARENA' }],
    });
    const frozen = deepFreezeArtifactValue(cloneArtifactJsonValue(payload));
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen((frozen as { metadata: JsonValue }).metadata)).toBe(true);
  });

  it('produces the exact canonical text and lowercase SHA-256 vectors', () => {
    const first = canonicalJsonStringify({ b: 2, a: 1 });
    expect(first).toEqual({ ok: true, value: '{"a":1,"b":2}' });
    expect(sha256CanonicalJson({ b: 2, a: 1 })).toEqual({
      ok: true,
      value: '43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777',
    });
    expect(canonicalJsonStringify({ z: 'é', a: [2, 1] })).toEqual({
      ok: true,
      value: '{"a":[2,1],"z":"é"}',
    });
    expect(sha256CanonicalJson({ z: 'é', a: [2, 1] })).toEqual({
      ok: true,
      value: '9e5bce4df644abba8f41fa80ec66c7e1439ebbd4fd0f559148e3af9dc9afe9ef',
    });
    expect(canonicalJsonStringify({ negativeZero: -0 })).toEqual({
      ok: true,
      value: '{"negativeZero":0}',
    });
  });

  it('is independent of object insertion order and repeats deterministic fixtures twenty times', () => {
    const ordered = { z: 'é', a: [2, 1] };
    const reordered = { a: [2, 1], z: 'é' };
    for (let run = 0; run < 20; run += 1) {
      expect(canonicalJsonStringify(ordered)).toEqual(canonicalJsonStringify(reordered));
      expect(sha256CanonicalJson(ordered)).toEqual(sha256CanonicalJson(reordered));
    }
  });

  it('covers empty, ASCII, and UTF-8 text hashing with stable repeated output', () => {
    const emptyText = sha256CanonicalJson('');
    const asciiText = sha256CanonicalJson('abc');
    const unicodeText = sha256CanonicalJson('é');

    expect(canonicalJsonStringify('')).toEqual({ ok: true, value: '""' });
    expect(emptyText).toEqual({
      ok: true,
      value: '12ae32cb1ec02d01eda3581b127c1fee3b0dc53572ed6baf239721a03d82e126',
    });
    expect(canonicalJsonStringify('abc')).toEqual({ ok: true, value: '"abc"' });
    expect(asciiText).toEqual({
      ok: true,
      value: '6cc43f858fbb763301637b5af970e2a46b46f461f27e5a0f41e009c59b827b25',
    });
    expect(canonicalJsonStringify('é')).toEqual({ ok: true, value: '"é"' });
    expect(unicodeText.ok).toBe(true);

    for (let run = 0; run < 20; run += 1) {
      expect(sha256CanonicalJson('')).toEqual(emptyText);
      expect(sha256CanonicalJson('abc')).toEqual(asciiText);
      expect(sha256CanonicalJson('é')).toEqual(unicodeText);
    }
  });

  it('rejects every unsupported JSON value without invoking implicit conversion', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.cycle = cyclic;
    class PayloadClass {
      public value = 'class';
    }
    const accessor: Record<string, unknown> = {};
    Object.defineProperty(accessor, 'secret', { get: () => 'never execute', enumerable: true });
    const symbolKey: Record<string | symbol, unknown> = { [Symbol('private')]: 'value' };
    const cases: readonly [string, unknown, string][] = [
      ['undefined', undefined, 'UNSUPPORTED_JSON_VALUE'],
      ['bigint', BigInt(1), 'UNSUPPORTED_JSON_VALUE'],
      ['function', () => 'value', 'UNSUPPORTED_JSON_VALUE'],
      ['symbol', Symbol('value'), 'UNSUPPORTED_JSON_VALUE'],
      ['cycle', cyclic, 'CYCLIC_JSON_VALUE'],
      ['non-finite', Number.NaN, 'UNSUPPORTED_JSON_VALUE'],
      ['date', new Date('2026-01-01T00:00:00.000Z'), 'UNSUPPORTED_JSON_VALUE'],
      ['class instance', new PayloadClass(), 'UNSUPPORTED_JSON_VALUE'],
      ['accessor', accessor, 'UNSUPPORTED_JSON_VALUE'],
      ['symbol-key', symbolKey, 'UNSUPPORTED_JSON_VALUE'],
    ];
    for (const [name, value, code] of cases) {
      const result = canonicalJsonStringify(value);
      expect(result, name).toMatchObject({ ok: false, error: { code } });
      expect(isArtifactJsonValue(value), name).toBe(false);
    }
    const nullPrototype = Object.create(null) as Record<string, JsonValue>;
    nullPrototype.value = 'accepted';
    expect(canonicalJsonStringify(nullPrototype)).toEqual({
      ok: true,
      value: '{"value":"accepted"}',
    });
    expect(isArtifactJsonValue(nullPrototype)).toBe(true);
  });

  it('accepts same-project stable references and rejects cross-project, dangling, duplicate, and unstable references', () => {
    const stable = {
      projectId: 'project-1',
      arena: 'brainstorm' as const,
      artifactId: 'artifact-1',
      elementId: 'title',
    };
    expect(validateArtifactReferences([stable], 'project-1')).toMatchObject({ ok: true });
    expect(
      validateArtifactReferences([{ ...stable, projectId: 'project-2' }], 'project-1'),
    ).toMatchObject({
      ok: false,
      issues: [{ id: 'CROSS_PROJECT_REFERENCE' }],
    });
    expect(
      validateArtifactReferences([stable], 'project-1', { knownReferences: [] }),
    ).toMatchObject({
      ok: false,
      issues: [{ id: 'DANGLING_REFERENCE' }],
    });
    expect(validateArtifactReferences([stable, stable], 'project-1')).toMatchObject({
      ok: false,
      issues: [{ id: 'DUPLICATE_REFERENCE' }],
    });
    expect(
      validateArtifactReferences([{ ...stable, artifactId: 'array[0]' }], 'project-1'),
    ).toMatchObject({
      ok: false,
      issues: [{ id: 'UNSTABLE_REFERENCE' }],
    });
  });

  it('validates payload hashes and keeps accepted snapshots immutable by value', () => {
    const snapshot = makeSnapshot();
    expect(validateAcceptedArenaSnapshot(snapshot, 'project-1')).toMatchObject({ ok: true });
    const copied = deepFreezeArtifactValue({
      ...snapshot,
      payload: cloneArtifactJsonValue(snapshot.payload),
    });
    expect(copied).not.toBe(snapshot);
    expect(copied.payload).not.toBe(snapshot.payload);
    expect(Object.isFrozen(copied)).toBe(true);
    expect(Object.isFrozen(copied.payload)).toBe(true);
    expect(() => {
      (copied.payload as Record<string, JsonValue>).changed = true;
    }).toThrow();
    expect(
      validateAcceptedArenaSnapshot({ ...snapshot, payloadHash: 'b'.repeat(64) }, 'project-1'),
    ).toMatchObject({ ok: true });
  });
});
