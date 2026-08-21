import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_ARENAS,
  createArtifactSchemaKey,
  parseAcceptedArenaSnapshot,
  parseArtifactEnvelope,
  type ArtifactCodec,
  type ArtifactEnvelope,
  type JsonValue,
} from '@vibeproductpal/contracts';

type SyntheticPayload = Readonly<Record<string, JsonValue>> & {
  readonly title: string;
  readonly metadata: Readonly<Record<string, JsonValue>>;
};

const payload: SyntheticPayload = {
  title: 'Contract fixture',
  metadata: { headerName: 'Authorization', authScheme: 'Bearer', sourcePath: 'src/server.ts' },
};

const envelope = (
  arena: (typeof ARTIFACT_ARENAS)[number] = 'brainstorm',
): ArtifactEnvelope<JsonValue> => ({
  artifactId: 'artifact-1',
  projectId: 'project-1',
  arena,
  artifactType: 'synthetic.artifact',
  schemaVersion: 1,
  workingRevision: 0,
  payload,
  upstreamSnapshotIds: [],
  lineage: [],
  unresolvedItems: [],
  validation: {
    status: 'valid',
    blockingIssueIds: [],
    warningIssueIds: [],
    policyVersion: 'policy-1',
  },
  createdAt: '2026-08-04T00:00:00.000Z',
  updatedAt: '2026-08-04T00:00:00.000Z',
});

const codec: ArtifactCodec<SyntheticPayload> = {
  artifactType: 'synthetic.artifact',
  arena: 'brainstorm',
  schemaVersion: 1,
  decode: (value) => {
    if (
      value === null ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).some((key) => !['title', 'metadata'].includes(key))
    ) {
      return {
        ok: false,
        error: {
          code: 'UNKNOWN_FIELD',
          path: '$',
          message: 'Synthetic payload fields are closed.',
        },
      };
    }
    return { ok: true, value: value as SyntheticPayload };
  },
  encode: (value) => value,
};

describe('VPP-B10-01 public contract artifacts', () => {
  it('exports the exact five lower-case V2 arenas and round-trips a complete envelope', () => {
    expect(ARTIFACT_ARENAS).toEqual(['brainstorm', 'system', 'design', 'product', 'export']);
    for (const arena of ARTIFACT_ARENAS) {
      const result = parseArtifactEnvelope(envelope(arena));
      expect(result).toMatchObject({ ok: true, value: { arena } });
      if (result.ok) expect(result.value).toEqual(envelope(arena));
    }
  });

  it('creates a read-only schema key whose exact codec object owns identity', () => {
    const key = createArtifactSchemaKey(codec);
    expect(Object.keys(key)).toEqual(['codec']);
    expect(key.codec).toBe(codec);
    expect(Object.isFrozen(key)).toBe(true);
    expect(key.codec.artifactType).toBe('synthetic.artifact');
    expect(key.codec.arena).toBe('brainstorm');
    expect(key.codec.schemaVersion).toBe(1);
    expect(() => createArtifactSchemaKey(undefined as never)).toThrow(TypeError);
  });

  it('rejects unknown top-level envelope fields and malformed identity', () => {
    expect(parseArtifactEnvelope({ ...envelope(), rendererState: {} })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_FIELD' },
    });
    expect(parseArtifactEnvelope({ ...envelope(), arena: 'Brainstorm' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE' },
    });
    expect(parseArtifactEnvelope({ ...envelope(), workingRevision: -1 })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE' },
    });
    expect(parseArtifactEnvelope({ ...envelope(), createdAt: 'not-a-timestamp' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE' },
    });
  });

  it('rejects nested unknown fields through the registered runtime codec', () => {
    const result = codec.decode({ ...payload, unknown: 'closed' });
    expect(result).toMatchObject({ ok: false, error: { code: 'UNKNOWN_FIELD' } });
    expect(
      parseArtifactEnvelope({ ...envelope(), payload: { ...payload, unknown: 'closed' } }),
    ).toMatchObject({ ok: true });
  });

  it('rejects cyclic and unsupported envelope payload values before implicit serialization', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(parseArtifactEnvelope({ ...envelope(), payload: cyclic })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE' },
    });
    expect(parseArtifactEnvelope({ ...envelope(), payload: { value: undefined } })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE' },
    });
    expect(parseArtifactEnvelope({ ...envelope(), payload: new Date() })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE' },
    });
  });

  it('parses accepted snapshots through the same public strict boundary', () => {
    const snapshot = {
      snapshotId: 'snapshot-1',
      projectId: 'project-1',
      arena: 'brainstorm' as const,
      artifactType: 'synthetic.artifact',
      schemaVersion: 1,
      sourceRevision: 1,
      payload,
      payloadHash: 'a'.repeat(64),
      upstreamSnapshotIds: [],
      unresolvedItems: [],
      lineageDigest: 'digest-1',
      acceptedAt: '2026-08-04T00:00:00.000Z',
    };
    expect(parseAcceptedArenaSnapshot(snapshot)).toMatchObject({ ok: true, value: snapshot });
    expect(parseAcceptedArenaSnapshot({ ...snapshot, extra: true })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_FIELD' },
    });
  });
});
