import { describe, expect, it } from 'vitest';
import {
  repositoryFailure,
  type ArtifactRepository,
  type ArtifactRepositoryFailure,
  type ArtifactRepositoryResult,
} from '@vibeproductpal/application';
import {
  createArtifactSchemaKey,
  parseAcceptedArenaSnapshot,
  parseArtifactEnvelope,
  type AcceptedArenaSnapshot,
  type ArtifactCodec,
  type ArtifactEnvelope,
  type JsonValue,
  type WorkingArtifactDraft,
} from '@vibeproductpal/contracts';
import {
  ArtifactSchemaRegistry,
  cloneArtifactJsonValue,
  deepFreezeArtifactValue,
  sha256CanonicalJson,
  validateAcceptedArenaSnapshot,
  validateArtifactEnvelope,
  validateArtifactIdentity,
} from '@vibeproductpal/domain';

type SyntheticPayload = Readonly<Record<string, JsonValue>> & {
  readonly title: string;
  readonly metadata: Readonly<Record<string, JsonValue>>;
};

const safePayload: SyntheticPayload = {
  title: 'Repository fixture',
  metadata: {
    headerName: 'Authorization',
    authScheme: 'Bearer',
    authentication: 'OAuth 2.0',
    sourcePath: 'src/server.ts',
    command: 'pnpm build',
  },
};

const codecCalls = { decode: 0, encode: 0 };
const codec: ArtifactCodec<SyntheticPayload> = {
  artifactType: 'synthetic.artifact',
  arena: 'brainstorm',
  schemaVersion: 2,
  decode: (value) => {
    codecCalls.decode += 1;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return {
        ok: false,
        error: { code: 'INVALID_VALUE', path: '$', message: 'Payload must be an object.' },
      };
    }
    const record = value as Record<string, unknown>;
    if (Object.keys(record).some((key) => !['title', 'metadata'].includes(key))) {
      return {
        ok: false,
        error: { code: 'UNKNOWN_FIELD', path: '$', message: 'Unknown payload field.' },
      };
    }
    const title = record.title;
    const metadata = record.metadata;
    if (
      typeof title !== 'string' ||
      metadata === null ||
      typeof metadata !== 'object' ||
      Array.isArray(metadata)
    ) {
      return {
        ok: false,
        error: { code: 'INVALID_VALUE', path: '$', message: 'Payload shape is invalid.' },
      };
    }
    const metadataRecord = metadata as Record<string, unknown>;
    if (
      typeof metadataRecord.token === 'string' ||
      typeof metadataRecord.password === 'string' ||
      typeof metadataRecord.authorizationValue === 'string'
    ) {
      return {
        ok: false,
        error: {
          code: 'INVALID_VALUE',
          path: 'metadata',
          message: 'Live credential material is not accepted.',
        },
      };
    }
    return { ok: true, value: value as SyntheticPayload };
  },
  encode: (value) => {
    codecCalls.encode += 1;
    return value;
  },
};

const key = createArtifactSchemaKey(codec);
const payloadHash = (value: JsonValue): string => {
  const result = sha256CanonicalJson(value);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
};
const baseDraft = (): WorkingArtifactDraft<SyntheticPayload> => ({
  artifactId: 'artifact-1',
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactType: codec.artifactType,
  schemaVersion: codec.schemaVersion,
  payload: safePayload,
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
  updatedAt: '2026-08-04T00:00:01.000Z',
});

const makeSnapshot = (
  payload: SyntheticPayload = safePayload,
): AcceptedArenaSnapshot<SyntheticPayload> => ({
  snapshotId: 'snapshot-1',
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactType: codec.artifactType,
  schemaVersion: codec.schemaVersion,
  sourceRevision: 1,
  payload,
  payloadHash: payloadHash(payload),
  upstreamSnapshotIds: [],
  unresolvedItems: [],
  lineageDigest: 'lineage-1',
  acceptedAt: '2026-08-04T00:00:02.000Z',
});

const failure = <T>(error: ArtifactRepositoryFailure): ArtifactRepositoryResult<T> =>
  repositoryFailure(error);

class InMemoryArtifactRepository {
  private readonly working = new Map<string, unknown>();
  private readonly snapshots = new Map<string, unknown>();
  private readonly migrations: ArtifactSchemaRegistry;
  public failOperation: string | undefined;

  public constructor(migrations = new ArtifactSchemaRegistry()) {
    this.migrations = migrations;
  }

  public seedRawWorking = (value: unknown, storageArtifactType = codec.artifactType): void => {
    const record = value as { readonly projectId: string; readonly artifactType: string };
    this.working.set(this.workingKey(record.projectId, storageArtifactType), value);
  };

  public getWorking = async <TPayload extends JsonValue>(
    schemaKey: typeof key,
    projectId: string,
  ): Promise<ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>> => {
    const raw = this.working.get(this.workingKey(projectId, schemaKey.codec.artifactType));
    if (raw === undefined)
      return failure({
        code: 'NOT_FOUND',
        entity: 'working',
        id: projectId,
        message: 'Working artifact was not found.',
      });
    const prepared = this.prepareEnvelope(schemaKey, raw, projectId);
    if (!prepared.ok)
      return prepared.result as ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>;
    const decoded = this.decode(schemaKey, prepared.value.payload);
    if (!decoded.ok) return decoded as ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>;
    return {
      ok: true,
      value: deepFreezeArtifactValue({
        ...prepared.value,
        payload: cloneArtifactJsonValue(decoded.value),
      }) as unknown as ArtifactEnvelope<TPayload>,
    };
  };

  public saveWorking = async <TPayload extends JsonValue>(
    schemaKey: typeof key,
    draft: WorkingArtifactDraft<TPayload>,
    expectedRevision: number,
  ): Promise<ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>> => {
    const storageFailure = this.storage('saveWorking');
    if (storageFailure !== undefined)
      return storageFailure as ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>;
    const storageKey = this.workingKey(draft.projectId, schemaKey.codec.artifactType);
    const existing = this.working.get(storageKey) as ArtifactEnvelope<JsonValue> | undefined;
    const currentRevision = existing?.workingRevision ?? 0;
    if (existing === undefined && expectedRevision !== 0) {
      return failure({
        code: 'STALE_REVISION',
        artifactId: draft.artifactId,
        expectedRevision,
        currentRevision,
        message: 'Missing working artifact requires expected revision 0.',
      });
    }
    if (existing !== undefined && expectedRevision !== currentRevision) {
      return failure({
        code: 'STALE_REVISION',
        artifactId: draft.artifactId,
        expectedRevision,
        currentRevision,
        message: 'Working revision is stale.',
      });
    }
    const encoded = this.encode(schemaKey, draft.payload as SyntheticPayload);
    if (!encoded.ok) return encoded as ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>;
    const decoded = this.decode(schemaKey, encoded.value);
    if (!decoded.ok) return decoded as ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>;
    const candidate = {
      ...draft,
      artifactType: schemaKey.codec.artifactType,
      arena: schemaKey.codec.arena ?? draft.arena,
      schemaVersion: schemaKey.codec.schemaVersion,
      workingRevision: currentRevision + 1,
      payload: decoded.value,
    } as ArtifactEnvelope<JsonValue>;
    const parsed = parseArtifactEnvelope(candidate);
    if (!parsed.ok)
      return failure({
        code: 'VALIDATION_FAILED',
        stage: 'envelope',
        issueIds: [parsed.error.code],
        message: parsed.error.message,
      });
    const valid = validateArtifactEnvelope(parsed.value, draft.projectId);
    if (!valid.ok)
      return failure({
        code: 'VALIDATION_FAILED',
        stage: valid.issues.some((item) => item.id.includes('REFERENCE')) ? 'reference' : 'payload',
        issueIds: valid.issues.map((item) => item.id),
        message: 'Working artifact failed validation.',
      });
    const persisted = deepFreezeArtifactValue({
      ...parsed.value,
      payload: cloneArtifactJsonValue(decoded.value),
    });
    this.working.set(storageKey, persisted);
    return {
      ok: true,
      value: deepFreezeArtifactValue({
        ...persisted,
        payload: cloneArtifactJsonValue(persisted.payload),
      }) as unknown as ArtifactEnvelope<TPayload>,
    };
  };

  public getSnapshot = async <TPayload extends JsonValue>(
    schemaKey: typeof key,
    projectId: string,
    snapshotId: string,
  ): Promise<ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>> => {
    const raw = this.snapshots.get(this.snapshotKey(projectId, snapshotId));
    if (raw === undefined)
      return failure({
        code: 'NOT_FOUND',
        entity: 'snapshot',
        id: snapshotId,
        message: 'Snapshot was not found.',
      });
    const prepared = this.prepareSnapshot(schemaKey, raw, projectId);
    if (!prepared.ok)
      return prepared.result as ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>;
    const decoded = this.decode(schemaKey, prepared.value.payload);
    if (!decoded.ok) return decoded as ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>;
    return {
      ok: true,
      value: deepFreezeArtifactValue({
        ...prepared.value,
        payload: cloneArtifactJsonValue(decoded.value),
      }) as AcceptedArenaSnapshot<TPayload>,
    };
  };

  public saveSnapshot = async <TPayload extends JsonValue>(
    schemaKey: typeof key,
    snapshot: AcceptedArenaSnapshot<TPayload>,
  ): Promise<ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>> => {
    const storageFailure = this.storage('saveSnapshot');
    if (storageFailure !== undefined)
      return storageFailure as ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>;
    const storageKey = this.snapshotKey(snapshot.projectId, snapshot.snapshotId);
    if (this.snapshots.has(storageKey))
      return failure({
        code: 'SNAPSHOT_CONFLICT',
        snapshotId: snapshot.snapshotId,
        reason: 'Snapshot IDs are immutable and unique.',
        message: 'Snapshot ID already exists.',
      });
    const encoded = this.encode(schemaKey, snapshot.payload as SyntheticPayload);
    if (!encoded.ok) return encoded as ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>;
    const decoded = this.decode(schemaKey, encoded.value);
    if (!decoded.ok) return decoded as ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>;
    const candidate = {
      ...snapshot,
      artifactType: schemaKey.codec.artifactType,
      arena: schemaKey.codec.arena ?? snapshot.arena,
      schemaVersion: schemaKey.codec.schemaVersion,
      payload: decoded.value,
    } as AcceptedArenaSnapshot<JsonValue>;
    const parsed = parseAcceptedArenaSnapshot(candidate);
    if (!parsed.ok)
      return failure({
        code: 'VALIDATION_FAILED',
        stage: 'envelope',
        issueIds: [parsed.error.code],
        message: parsed.error.message,
      });
    const valid = validateAcceptedArenaSnapshot(parsed.value, snapshot.projectId);
    if (!valid.ok)
      return failure({
        code: 'VALIDATION_FAILED',
        stage: 'reference',
        issueIds: valid.issues.map((item) => item.id),
        message: 'Snapshot failed validation.',
      });
    const recomputed = sha256CanonicalJson(decoded.value);
    if (!recomputed.ok || recomputed.value !== snapshot.payloadHash)
      return failure({
        code: 'VALIDATION_FAILED',
        stage: 'hash',
        issueIds: ['PAYLOAD_HASH_MISMATCH'],
        message: 'Snapshot payload hash does not match canonical payload.',
      });
    const persisted = deepFreezeArtifactValue({
      ...parsed.value,
      payload: cloneArtifactJsonValue(decoded.value),
    });
    this.snapshots.set(storageKey, persisted);
    return {
      ok: true,
      value: deepFreezeArtifactValue({
        ...persisted,
        payload: cloneArtifactJsonValue(persisted.payload),
      }) as unknown as AcceptedArenaSnapshot<TPayload>,
    };
  };

  private prepareEnvelope = (
    schemaKey: typeof key,
    raw: unknown,
    projectId: string,
  ):
    | { readonly ok: true; readonly value: ArtifactEnvelope<JsonValue> }
    | { readonly ok: false; readonly result: ArtifactRepositoryResult<never> } => {
    const parsed = parseArtifactEnvelope(raw);
    if (!parsed.ok)
      return {
        ok: false,
        result: failure({
          code: 'VALIDATION_FAILED',
          stage: 'envelope',
          issueIds: [parsed.error.code],
          message: parsed.error.message,
        }),
      };
    if (
      parsed.value.artifactType !== schemaKey.codec.artifactType ||
      (schemaKey.codec.arena !== null && parsed.value.arena !== schemaKey.codec.arena)
    ) {
      return {
        ok: false,
        result: failure({
          code: 'VALIDATION_FAILED',
          stage: 'envelope',
          issueIds: ['CODEC_ENVELOPE_MISMATCH'],
          message: 'Stored envelope identity does not match the codec.',
        }),
      };
    }
    if (parsed.value.schemaVersion > schemaKey.codec.schemaVersion) {
      return {
        ok: false,
        result: failure({
          code: 'UNSUPPORTED_SCHEMA_VERSION',
          artifactType: schemaKey.codec.artifactType,
          receivedVersion: parsed.value.schemaVersion,
          supportedVersions: [schemaKey.codec.schemaVersion],
          message: 'Stored schema is newer than the codec.',
        }),
      };
    }
    if (parsed.value.schemaVersion < schemaKey.codec.schemaVersion) {
      const migrated = this.migrations.preview(
        schemaKey.codec.artifactType,
        parsed.value.schemaVersion,
        schemaKey.codec.schemaVersion,
        parsed.value.payload,
      );
      if (!migrated.ok)
        return {
          ok: false,
          result:
            migrated.error.code === 'UNSUPPORTED_SCHEMA_VERSION'
              ? failure({
                  code: 'UNSUPPORTED_SCHEMA_VERSION',
                  artifactType: schemaKey.codec.artifactType,
                  receivedVersion: parsed.value.schemaVersion,
                  supportedVersions: this.migrations.getSupportedVersions(
                    schemaKey.codec.artifactType,
                  ),
                  message: migrated.error.reason,
                })
              : failure({
                  code: 'MIGRATION_FAILED',
                  artifactType: schemaKey.codec.artifactType,
                  fromVersion: parsed.value.schemaVersion,
                  toVersion: schemaKey.codec.schemaVersion,
                  reason: migrated.error.reason,
                  message: migrated.error.reason,
                }),
        };
      return {
        ok: true,
        value: {
          ...parsed.value,
          schemaVersion: schemaKey.codec.schemaVersion,
          payload: migrated.value,
        },
      };
    }
    const valid = validateArtifactEnvelope(parsed.value, projectId);
    return valid.ok
      ? { ok: true, value: parsed.value }
      : {
          ok: false,
          result: failure({
            code: 'VALIDATION_FAILED',
            stage: 'reference',
            issueIds: valid.issues.map((item) => item.id),
            message: 'Stored envelope failed validation.',
          }),
        };
  };

  private prepareSnapshot = (
    schemaKey: typeof key,
    raw: unknown,
    projectId: string,
  ):
    | { readonly ok: true; readonly value: AcceptedArenaSnapshot<JsonValue> }
    | { readonly ok: false; readonly result: ArtifactRepositoryResult<never> } => {
    const parsed = parseAcceptedArenaSnapshot(raw);
    if (!parsed.ok)
      return {
        ok: false,
        result: failure({
          code: 'VALIDATION_FAILED',
          stage: 'envelope',
          issueIds: [parsed.error.code],
          message: parsed.error.message,
        }),
      };
    const identity = validateArtifactIdentity(parsed.value, schemaKey.codec);
    if (!identity.ok)
      return {
        ok: false,
        result: failure({
          code: 'VALIDATION_FAILED',
          stage: 'envelope',
          issueIds: identity.issues.map((item) => item.id),
          message: 'Stored snapshot identity does not match the codec.',
        }),
      };
    const valid = validateAcceptedArenaSnapshot(parsed.value, projectId);
    return valid.ok
      ? { ok: true, value: parsed.value }
      : {
          ok: false,
          result: failure({
            code: 'VALIDATION_FAILED',
            stage: 'reference',
            issueIds: valid.issues.map((item) => item.id),
            message: 'Stored snapshot failed validation.',
          }),
        };
  };

  private encode = (
    schemaKey: typeof key,
    value: SyntheticPayload,
  ): ArtifactRepositoryResult<JsonValue> => {
    try {
      const encoded = schemaKey.codec.encode(value);
      const hashable = sha256CanonicalJson(encoded);
      return hashable.ok
        ? { ok: true, value: encoded }
        : failure({
            code: 'VALIDATION_FAILED',
            stage: 'payload',
            issueIds: [hashable.error.code],
            message: 'Codec encoded an unsupported payload.',
          });
    } catch {
      return failure({
        code: 'VALIDATION_FAILED',
        stage: 'payload',
        issueIds: ['CODEC_ENCODE_FAILED'],
        message: 'Codec encoding failed.',
      });
    }
  };

  private decode = <TPayload extends JsonValue>(
    schemaKey: typeof key,
    value: JsonValue,
  ): ArtifactRepositoryResult<TPayload> => {
    try {
      const decoded = schemaKey.codec.decode(value);
      return decoded.ok
        ? (decoded as unknown as ArtifactRepositoryResult<TPayload>)
        : failure({
            code:
              decoded.error.code === 'UNSUPPORTED_SCHEMA_VERSION'
                ? 'UNSUPPORTED_SCHEMA_VERSION'
                : 'VALIDATION_FAILED',
            ...(decoded.error.code === 'UNSUPPORTED_SCHEMA_VERSION'
              ? {
                  artifactType: schemaKey.codec.artifactType,
                  receivedVersion: schemaKey.codec.schemaVersion,
                  supportedVersions: [schemaKey.codec.schemaVersion],
                }
              : { stage: 'payload' as const, issueIds: [decoded.error.code] }),
            message: decoded.error.message,
          } as ArtifactRepositoryFailure);
    } catch {
      return failure({
        code: 'VALIDATION_FAILED',
        stage: 'payload',
        issueIds: ['CODEC_DECODE_FAILED'],
        message: 'Codec decoding failed.',
      });
    }
  };

  private storage = (operation: string): ArtifactRepositoryResult<never> | undefined =>
    this.failOperation === operation
      ? failure({
          code: 'STORAGE_FAILURE',
          operation,
          retryable: true,
          message: 'Deterministic storage failure.',
        })
      : undefined;

  private workingKey = (projectId: string, artifactType: string): string =>
    `${projectId}|${artifactType}`;
  private snapshotKey = (projectId: string, snapshotId: string): string =>
    `${projectId}|${snapshotId}`;
}

describe('VPP-B10-01 codec-keyed repository port', () => {
  it('creates revision 1, then only the repository-owned next revision, and invokes runtime decoding', async () => {
    codecCalls.decode = 0;
    codecCalls.encode = 0;
    const repository = new InMemoryArtifactRepository();
    const port: ArtifactRepository = repository as unknown as ArtifactRepository;
    const first = await port.saveWorking(key, baseDraft(), 0);
    expect(first).toMatchObject({
      ok: true,
      value: {
        workingRevision: 1,
        artifactType: codec.artifactType,
        arena: codec.arena,
        schemaVersion: 2,
      },
    });
    const second = await repository.saveWorking(
      key,
      { ...baseDraft(), updatedAt: '2026-08-04T00:00:03.000Z' },
      1,
    );
    expect(second).toMatchObject({ ok: true, value: { workingRevision: 2 } });
    expect(codecCalls.encode).toBe(2);
    expect(codecCalls.decode).toBeGreaterThanOrEqual(2);
    const read = await repository.getWorking(key, 'project-1');
    expect(read).toMatchObject({ ok: true, value: { workingRevision: 2, payload: safePayload } });
  });

  it('returns stale, not-found, and typed storage failures without mutation', async () => {
    const repository = new InMemoryArtifactRepository();
    const missing = await repository.getWorking(key, 'project-1');
    expect(missing).toMatchObject({ ok: false, error: { code: 'NOT_FOUND', entity: 'working' } });
    const first = await repository.saveWorking(key, baseDraft(), 0);
    expect(first).toMatchObject({ ok: true });
    const before = await repository.getWorking(key, 'project-1');
    const stale = await repository.saveWorking(
      key,
      { ...baseDraft(), payload: { ...safePayload, title: 'stale' } },
      0,
    );
    expect(stale).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION', expectedRevision: 0, currentRevision: 1 },
    });
    expect(await repository.getWorking(key, 'project-1')).toEqual(before);
    repository.failOperation = 'saveWorking';
    expect(
      await repository.saveWorking(
        key,
        { ...baseDraft(), payload: { ...safePayload, title: 'storage' } },
        1,
      ),
    ).toMatchObject({ ok: false, error: { code: 'STORAGE_FAILURE' } });
    expect(await repository.getWorking(key, 'project-1')).toEqual(before);
  });

  it('rejects codec/envelope identity mismatches before decode and leaves the prior value unchanged', async () => {
    const repository = new InMemoryArtifactRepository();
    expect(await repository.saveWorking(key, baseDraft(), 0)).toMatchObject({ ok: true });
    const before = await repository.getWorking(key, 'project-1');
    repository.seedRawWorking(
      { ...(before.ok ? before.value : baseDraft()), artifactType: 'different.artifact' },
      codec.artifactType,
    );
    codecCalls.decode = 0;
    const mismatch = await repository.getWorking(key, 'project-1');
    expect(mismatch).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', stage: 'envelope' },
    });
    expect(codecCalls.decode).toBe(0);
    expect(await repository.getWorking(key, 'project-1')).toEqual(mismatch);
  });

  it('migrates lower schemas through the pure registry and rejects forward schemas before decode', async () => {
    const registry = new ArtifactSchemaRegistry();
    registry.register({
      artifactType: codec.artifactType,
      fromVersion: 1,
      toVersion: 2,
      preservedFields: ['title'],
      migrate: (value) => ({ ...(value as SyntheticPayload), metadata: safePayload.metadata }),
    });
    const repository = new InMemoryArtifactRepository(registry);
    repository.seedRawWorking({
      ...baseDraft(),
      schemaVersion: 1,
      workingRevision: 1,
      payload: safePayload,
    });
    const migrated = await repository.getWorking(key, 'project-1');
    expect(migrated).toMatchObject({ ok: true, value: { schemaVersion: 2, workingRevision: 1 } });
    repository.seedRawWorking({
      ...baseDraft(),
      schemaVersion: 3,
      workingRevision: 1,
      payload: safePayload,
    });
    codecCalls.decode = 0;
    expect(await repository.getWorking(key, 'project-1')).toMatchObject({
      ok: false,
      error: { code: 'UNSUPPORTED_SCHEMA_VERSION' },
    });
    expect(codecCalls.decode).toBe(0);
  });

  it('stores accepted snapshots only after hash validation, rejects duplicates, and returns immutable copies', async () => {
    const repository = new InMemoryArtifactRepository();
    const snapshot = makeSnapshot();
    const saved = await repository.saveSnapshot(key, snapshot);
    expect(saved).toMatchObject({
      ok: true,
      value: { snapshotId: 'snapshot-1', payloadHash: snapshot.payloadHash },
    });
    const read = await repository.getSnapshot(key, 'project-1', 'snapshot-1');
    expect(read).toMatchObject({ ok: true, value: snapshot });
    if (read.ok) {
      expect(read.value).not.toBe(snapshot);
      expect(read.value.payload).not.toBe(snapshot.payload);
      expect(Object.isFrozen(read.value)).toBe(true);
      expect(Object.isFrozen(read.value.payload)).toBe(true);
    }
    const conflict = await repository.saveSnapshot(key, snapshot);
    expect(conflict).toMatchObject({
      ok: false,
      error: { code: 'SNAPSHOT_CONFLICT', snapshotId: 'snapshot-1' },
    });
    const hashFailure = await repository.saveSnapshot(key, {
      ...makeSnapshot(),
      snapshotId: 'snapshot-2',
      payloadHash: 'f'.repeat(64),
    });
    expect(hashFailure).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', stage: 'hash' },
    });
    expect(await repository.getSnapshot(key, 'project-1', 'snapshot-1')).toEqual(read);
  });

  it('rejects actual credential-shaped values without echoing them while accepting safe technical metadata', async () => {
    const repository = new InMemoryArtifactRepository();
    expect(await repository.saveWorking(key, baseDraft(), 0)).toMatchObject({ ok: true });
    const secret = 'sk-live-DO_NOT_LOG_1234567890';
    const result = await repository.saveWorking(
      key,
      {
        ...baseDraft(),
        payload: { ...safePayload, metadata: { ...safePayload.metadata, token: secret } },
      },
      1,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', stage: 'payload' },
    });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(await repository.getWorking(key, 'project-1')).toMatchObject({
      ok: true,
      value: { payload: safePayload },
    });
  });
});
