import type {
  AcceptedArenaSnapshot,
  ArtifactCodec,
  ArtifactEnvelope,
  ArtifactSchemaKey,
  JsonValue,
  WorkingArtifactDraft,
} from '@vibeproductpal/contracts';
import {
  brainstormArtifactCodec,
  designSceneArtifactCodec,
  exportPackageArtifactCodec,
  isProductProject,
  parseAcceptedArenaSnapshot,
  parseArtifactEnvelope,
  productPrototypeArtifactCodec,
  systemGraphArtifactCodec,
} from '@vibeproductpal/contracts';
import {
  cloneArtifactJsonValue,
  deepFreezeArtifactValue,
  sha256CanonicalJson,
  validateAcceptedArenaSnapshot,
  validateArtifactEnvelope,
  type ProductProject,
} from '@vibeproductpal/domain';
import {
  repositoryFailure,
  repositoryOk,
  type ArtifactRepository,
  type ArtifactRepositoryFailure,
  type ArtifactRepositoryResult,
} from './artifact-repository';
import type { ActiveProjectStore } from './ports';

type Envelope = ArtifactEnvelope<JsonValue>;
type Snapshot = AcceptedArenaSnapshot<JsonValue>;
type StoredState = {
  readonly project: ProductProject | undefined;
  readonly working: readonly Envelope[];
  readonly snapshots: readonly Snapshot[];
};

const failure = <T>(error: ArtifactRepositoryFailure): ArtifactRepositoryResult<T> =>
  repositoryFailure(error);
const notFound = <T>(entity: 'working' | 'snapshot', id: string): ArtifactRepositoryResult<T> =>
  failure({ code: 'NOT_FOUND', entity, id, message: `The ${entity} artifact was not found.` });
const keyFor = (projectId: string, artifactType: string): string =>
  `${projectId}\u0000${artifactType}`;

const validationFailure = (
  stage: 'envelope' | 'payload' | 'reference' | 'hash',
  issueIds: readonly string[],
  message: string,
): ArtifactRepositoryFailure => ({ code: 'VALIDATION_FAILED', stage, issueIds, message });
const V1_CODECS = new Map<string, ArtifactCodec<JsonValue>>([
  [brainstormArtifactCodec.artifactType, brainstormArtifactCodec],
  [systemGraphArtifactCodec.artifactType, systemGraphArtifactCodec],
  [designSceneArtifactCodec.artifactType, designSceneArtifactCodec],
  [productPrototypeArtifactCodec.artifactType, productPrototypeArtifactCodec],
  [exportPackageArtifactCodec.artifactType, exportPackageArtifactCodec],
]);

const payloadProjectId = (value: JsonValue): string | undefined => {
  if (value === null || Array.isArray(value) || typeof value !== 'object') return undefined;
  return 'projectId' in value && typeof value.projectId === 'string' ? value.projectId : undefined;
};
const payloadMatchesProject = (
  artifactType: string,
  value: JsonValue,
  projectId: string,
): boolean => !V1_CODECS.has(artifactType) || payloadProjectId(value) === projectId;

const restoredEnvelope = (input: unknown, projectId?: string): Envelope => {
  const parsed = parseArtifactEnvelope(input);
  if (!parsed.ok) throw new TypeError('The working repository state is invalid.');
  const codec = V1_CODECS.get(parsed.value.artifactType);
  if (
    codec === undefined ||
    codec.arena !== parsed.value.arena ||
    codec.schemaVersion !== parsed.value.schemaVersion
  )
    throw new TypeError('The working repository schema is unsupported.');
  const decoded = codec.decode(parsed.value.payload);
  if (!decoded.ok) throw new TypeError('The working repository payload is invalid.');
  if (payloadProjectId(decoded.value) !== parsed.value.projectId)
    throw new TypeError('The working repository payload belongs to another project.');
  const valid = validateArtifactEnvelope(parsed.value, projectId);
  if (!valid.ok) throw new TypeError('The working repository references are invalid.');
  return deepFreezeArtifactValue({
    ...parsed.value,
    payload: cloneArtifactJsonValue(decoded.value),
  }) as Envelope;
};

const restoredSnapshot = (input: unknown, projectId?: string): Snapshot => {
  const parsed = parseAcceptedArenaSnapshot(input);
  if (!parsed.ok) throw new TypeError('The snapshot repository state is invalid.');
  const codec = V1_CODECS.get(parsed.value.artifactType);
  if (
    codec === undefined ||
    codec.arena !== parsed.value.arena ||
    codec.schemaVersion !== parsed.value.schemaVersion
  )
    throw new TypeError('The snapshot repository schema is unsupported.');
  const decoded = codec.decode(parsed.value.payload);
  if (!decoded.ok) throw new TypeError('The snapshot repository payload is invalid.');
  if (payloadProjectId(decoded.value) !== parsed.value.projectId)
    throw new TypeError('The snapshot repository payload belongs to another project.');
  const valid = validateAcceptedArenaSnapshot(parsed.value, projectId);
  if (!valid.ok) throw new TypeError('The snapshot repository references are invalid.');
  const hash = sha256CanonicalJson(decoded.value);
  if (!hash.ok || hash.value !== parsed.value.payloadHash)
    throw new TypeError('The snapshot repository payload hash is invalid.');
  return deepFreezeArtifactValue({
    ...parsed.value,
    payload: cloneArtifactJsonValue(decoded.value),
  }) as Snapshot;
};

/** In-memory canonical repository used by the application and deterministic tests.
 * Filesystem persistence is intentionally owned by the desktop main process. */
export class LocalProjectRepository implements ArtifactRepository, ActiveProjectStore {
  private project: ProductProject | undefined;
  private readonly working = new Map<string, Envelope>();
  private readonly snapshots = new Map<string, Snapshot>();

  public getActive = (): ProductProject | undefined => this.project;
  public putActive = (project: ProductProject): void => {
    this.project = project;
  };

  public async getWorking<TPayload extends JsonValue>(
    key: ArtifactSchemaKey<TPayload>,
    projectId: string,
  ): Promise<ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>> {
    const value = this.working.get(keyFor(projectId, key.codec.artifactType));
    if (value === undefined) return notFound('working', projectId);
    if (
      value.arena !== key.codec.arena ||
      value.artifactType !== key.codec.artifactType ||
      value.schemaVersion !== key.codec.schemaVersion
    ) {
      return failure({
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        artifactType: key.codec.artifactType,
        receivedVersion: value.schemaVersion,
        supportedVersions: [key.codec.schemaVersion],
        message: 'The stored working artifact schema does not match the codec.',
      });
    }
    const decoded = key.codec.decode(value.payload);
    if (!decoded.ok)
      return failure(validationFailure('payload', [decoded.error.path], decoded.error.message));
    return repositoryOk(
      deepFreezeArtifactValue({
        ...value,
        payload: cloneArtifactJsonValue(decoded.value),
      }) as ArtifactEnvelope<TPayload>,
    );
  }

  public async saveWorking<TPayload extends JsonValue>(
    key: ArtifactSchemaKey<TPayload>,
    draft: WorkingArtifactDraft<TPayload>,
    expectedRevision: number,
  ): Promise<ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>> {
    const identity = keyFor(draft.projectId, key.codec.artifactType);
    const current = this.working.get(identity);
    const currentRevision = current?.workingRevision ?? 0;
    if (
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0 ||
      expectedRevision !== currentRevision
    ) {
      return failure({
        code: 'STALE_REVISION',
        artifactId: draft.artifactId,
        expectedRevision,
        currentRevision,
        message: 'The working artifact revision is stale.',
      });
    }
    if (
      draft.arena !== key.codec.arena ||
      draft.artifactType !== key.codec.artifactType ||
      draft.schemaVersion !== key.codec.schemaVersion
    ) {
      return failure({
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        artifactType: draft.artifactType,
        receivedVersion: draft.schemaVersion,
        supportedVersions: [key.codec.schemaVersion],
        message: 'The working artifact schema does not match the codec.',
      });
    }
    if (this.project !== undefined && draft.projectId !== this.project.projectId)
      return failure(
        validationFailure(
          'reference',
          ['PROJECT_MISMATCH'],
          'The working artifact belongs to another project.',
        ),
      );
    const decoded = key.codec.decode(draft.payload);
    if (!decoded.ok)
      return failure(validationFailure('payload', [decoded.error.path], decoded.error.message));
    if (!payloadMatchesProject(key.codec.artifactType, decoded.value, draft.projectId))
      return failure(
        validationFailure(
          'reference',
          ['PROJECT_MISMATCH'],
          'The working artifact payload belongs to another project.',
        ),
      );
    const candidate = {
      ...draft,
      payload: decoded.value,
      workingRevision: currentRevision + 1,
    } as Envelope;
    const parsed = parseArtifactEnvelope(candidate);
    if (!parsed.ok)
      return failure(validationFailure('envelope', [parsed.error.code], parsed.error.message));
    const valid = validateArtifactEnvelope(parsed.value, draft.projectId);
    if (!valid.ok)
      return failure(
        validationFailure(
          'reference',
          valid.issues.map((issue) => issue.id),
          'The working artifact failed validation.',
        ),
      );
    const persisted = deepFreezeArtifactValue({
      ...parsed.value,
      payload: cloneArtifactJsonValue(decoded.value),
    }) as Envelope;
    this.working.set(identity, persisted);
    return repositoryOk(
      deepFreezeArtifactValue({
        ...persisted,
        payload: cloneArtifactJsonValue(persisted.payload),
      }) as ArtifactEnvelope<TPayload>,
    );
  }

  public async getSnapshot<TPayload extends JsonValue>(
    key: ArtifactSchemaKey<TPayload>,
    projectId: string,
    snapshotId: string,
  ): Promise<ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>> {
    const value = this.snapshots.get(`${projectId}\u0000${snapshotId}`);
    if (value === undefined) return notFound('snapshot', snapshotId);
    if (
      value.arena !== key.codec.arena ||
      value.artifactType !== key.codec.artifactType ||
      value.schemaVersion !== key.codec.schemaVersion
    ) {
      return failure({
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        artifactType: key.codec.artifactType,
        receivedVersion: value.schemaVersion,
        supportedVersions: [key.codec.schemaVersion],
        message: 'The stored snapshot schema does not match the codec.',
      });
    }
    const decoded = key.codec.decode(value.payload);
    if (!decoded.ok)
      return failure(validationFailure('payload', [decoded.error.path], decoded.error.message));
    return repositoryOk(
      deepFreezeArtifactValue({
        ...value,
        payload: cloneArtifactJsonValue(decoded.value),
      }) as AcceptedArenaSnapshot<TPayload>,
    );
  }

  public async saveSnapshot<TPayload extends JsonValue>(
    key: ArtifactSchemaKey<TPayload>,
    snapshot: AcceptedArenaSnapshot<TPayload>,
  ): Promise<ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>> {
    if (this.project !== undefined && snapshot.projectId !== this.project.projectId)
      return failure(
        validationFailure(
          'reference',
          ['PROJECT_MISMATCH'],
          'The snapshot belongs to another project.',
        ),
      );
    if (
      snapshot.arena !== key.codec.arena ||
      snapshot.artifactType !== key.codec.artifactType ||
      snapshot.schemaVersion !== key.codec.schemaVersion
    ) {
      return failure({
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        artifactType: snapshot.artifactType,
        receivedVersion: snapshot.schemaVersion,
        supportedVersions: [key.codec.schemaVersion],
        message: 'The snapshot schema does not match the codec.',
      });
    }
    const decoded = key.codec.decode(snapshot.payload);
    if (!decoded.ok)
      return failure(validationFailure('payload', [decoded.error.path], decoded.error.message));
    if (!payloadMatchesProject(key.codec.artifactType, decoded.value, snapshot.projectId))
      return failure(
        validationFailure(
          'reference',
          ['PROJECT_MISMATCH'],
          'The snapshot payload belongs to another project.',
        ),
      );
    const parsed = parseAcceptedArenaSnapshot({ ...snapshot, payload: decoded.value });
    if (!parsed.ok)
      return failure(validationFailure('envelope', [parsed.error.code], parsed.error.message));
    const valid = validateAcceptedArenaSnapshot(parsed.value, snapshot.projectId);
    if (!valid.ok)
      return failure(
        validationFailure(
          'reference',
          valid.issues.map((issue) => issue.id),
          'The snapshot failed validation.',
        ),
      );
    const recomputed = sha256CanonicalJson(decoded.value);
    if (!recomputed.ok || recomputed.value !== snapshot.payloadHash)
      return failure(
        validationFailure(
          'hash',
          ['PAYLOAD_HASH_MISMATCH'],
          'The snapshot payload hash does not match its canonical payload.',
        ),
      );
    const identity = `${snapshot.projectId}\u0000${snapshot.snapshotId}`;
    const existing = this.snapshots.get(identity);
    if (existing !== undefined)
      return existing.payloadHash === snapshot.payloadHash
        ? repositoryOk(existing as AcceptedArenaSnapshot<TPayload>)
        : failure({
            code: 'SNAPSHOT_CONFLICT',
            snapshotId: snapshot.snapshotId,
            reason: 'The snapshot ID already contains different bytes.',
            message: 'Snapshot identity conflict.',
          });
    const persisted = deepFreezeArtifactValue({
      ...parsed.value,
      payload: cloneArtifactJsonValue(decoded.value),
    }) as Snapshot;
    this.snapshots.set(identity, persisted);
    return repositoryOk(
      deepFreezeArtifactValue({
        ...persisted,
        payload: cloneArtifactJsonValue(persisted.payload),
      }) as AcceptedArenaSnapshot<TPayload>,
    );
  }

  public capture = (): StoredState => ({
    project: this.project,
    working: [...this.working.values()],
    snapshots: [...this.snapshots.values()],
  });

  public restore = (state: unknown): void => {
    if (state === null || typeof state !== 'object')
      throw new TypeError('A repository state is required.');
    const value = state as StoredState;
    if (!Array.isArray(value.working) || !Array.isArray(value.snapshots))
      throw new TypeError('A repository state is invalid.');
    if (value.project !== undefined && !isProductProject(value.project))
      throw new TypeError('The repository project state is invalid.');
    const projectId = value.project?.projectId;
    const nextWorking = new Map<string, Envelope>();
    const nextSnapshots = new Map<string, Snapshot>();
    for (const item of value.working) {
      const restored = restoredEnvelope(item, projectId);
      const identity = keyFor(restored.projectId, restored.artifactType);
      if (nextWorking.has(identity))
        throw new TypeError('The repository contains duplicate working artifact identities.');
      nextWorking.set(identity, restored);
    }
    for (const item of value.snapshots) {
      const restored = restoredSnapshot(item, projectId);
      const identity = `${restored.projectId}\u0000${restored.snapshotId}`;
      if (nextSnapshots.has(identity))
        throw new TypeError('The repository contains duplicate snapshot identities.');
      nextSnapshots.set(identity, restored);
    }
    this.project = value.project;
    this.working.clear();
    this.snapshots.clear();
    for (const [key, item] of nextWorking) this.working.set(key, item);
    for (const [key, item] of nextSnapshots) this.snapshots.set(key, item);
  };

  public toJSON = (): StoredState => this.capture();
}

export class InMemoryLocalProjectRepository extends LocalProjectRepository {}
