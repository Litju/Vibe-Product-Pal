import {
  acceptArenaSnapshot,
  advanceArena,
  currentAcceptedSnapshot,
  editArenaWorking,
  predecessorArena,
  type Arena,
  type ProductProject,
  type JsonValue,
} from '@vibeproductpal/domain';
import {
  brainstormArtifactCodec,
  createArtifactSchemaKey,
  designSceneArtifactCodec,
  exportPackageArtifactCodec,
  productPrototypeArtifactCodec,
  systemGraphArtifactCodec,
  type AcceptedArenaSnapshot,
  type ArtifactEnvelope,
  type ArtifactPatch,
  type ArtifactSchemaKey,
  type ArenaId,
} from '@vibeproductpal/contracts';
import { sha256CanonicalJson, type AcceptedSnapshot } from '@vibeproductpal/domain';
import type { ArtifactPatchPreviewService } from './artifact-patch-preview-service';
import type { ArtifactPatchResult, ArtifactPatchService } from './artifact-patch-service';
import type { ArtifactRepository } from './artifact-repository';
import type { ActiveProjectStore, Clock, IdGenerator } from './ports';

const ARENA_IDS: Readonly<Record<Arena, ArenaId>> = {
  Brainstorm: 'brainstorm',
  System: 'system',
  Design: 'design',
  Product: 'product',
  Export: 'export',
};
const CODECS = {
  brainstorm: createArtifactSchemaKey(brainstormArtifactCodec),
  system: createArtifactSchemaKey(systemGraphArtifactCodec),
  design: createArtifactSchemaKey(designSceneArtifactCodec),
  product: createArtifactSchemaKey(productPrototypeArtifactCodec),
  export: createArtifactSchemaKey(exportPackageArtifactCodec),
} as const;
const failure = <T>(code: V1ArenaErrorCode, message: string): V1ArenaResult<T> => ({
  ok: false,
  error: { code, message },
});
const toArenaId = (arena: Arena): ArenaId => ARENA_IDS[arena];
const toArena = (arena: ArenaId): Arena =>
  arena === 'brainstorm'
    ? 'Brainstorm'
    : arena === 'system'
      ? 'System'
      : arena === 'design'
        ? 'Design'
        : arena === 'product'
          ? 'Product'
          : 'Export';

export type V1ArenaErrorCode =
  | 'NO_ACTIVE_PROJECT'
  | 'PROJECT_MISMATCH'
  | 'ARENA_MISMATCH'
  | 'NOT_FOUND'
  | 'INVALID_PAYLOAD'
  | 'STALE_REVISION'
  | 'PREDECESSOR_NOT_ACCEPTED'
  | 'PATCH_UNAVAILABLE'
  | 'REPOSITORY_FAILURE'
  | 'HASH_FAILURE';
export interface V1ArenaError {
  readonly code: V1ArenaErrorCode;
  readonly message: string;
}
export type V1ArenaResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: V1ArenaError };
export interface V1ArenaServicePorts {
  readonly projects: ActiveProjectStore;
  readonly repository: ArtifactRepository;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly patchService?: ArtifactPatchService<JsonValue>;
  readonly previewService?: ArtifactPatchPreviewService<JsonValue>;
}
export interface V1WorkingArtifact {
  readonly project: ProductProject;
  readonly artifact: ArtifactEnvelope<JsonValue>;
}
export interface V1AcceptedArtifact {
  readonly project: ProductProject;
  readonly artifact: AcceptedArenaSnapshot<JsonValue>;
}

const mapPatchResult = (
  result: ArtifactPatchResult<JsonValue>,
): V1ArenaResult<ArtifactEnvelope<JsonValue>> =>
  result.ok
    ? { ok: true, data: result.data.value }
    : failure(
        result.error.code === 'STALE_REVISION' ? 'STALE_REVISION' : 'REPOSITORY_FAILURE',
        result.error.message,
      );

export class V1ArenaService {
  public constructor(private readonly ports: V1ArenaServicePorts) {}

  public readonly schemaKey = (arena: Arena): ArtifactSchemaKey<JsonValue> =>
    CODECS[toArenaId(arena)];

  public async getWorking(
    projectId: string,
    arena: Arena,
  ): Promise<V1ArenaResult<V1WorkingArtifact>> {
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
    if (project.projectId !== projectId)
      return failure('PROJECT_MISMATCH', 'The artifact targets another project.');
    const result = await this.ports.repository.getWorking(this.schemaKey(arena), projectId);
    if (!result.ok)
      return failure(
        result.error.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'REPOSITORY_FAILURE',
        result.error.message,
      );
    return { ok: true, data: { project, artifact: result.value } };
  }

  public async initialize(
    projectId: string,
    arena: Arena,
    payload: JsonValue,
    upstreamSnapshotIds: readonly string[] = [],
  ): Promise<V1ArenaResult<V1WorkingArtifact>> {
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
    if (project.projectId !== projectId)
      return failure('PROJECT_MISMATCH', 'The artifact targets another project.');
    if (project.activeArena !== arena)
      return failure('ARENA_MISMATCH', 'Only the active arena may be initialized.');
    const key = this.schemaKey(arena);
    const existing = await this.ports.repository.getWorking(key, projectId);
    if (existing.ok) return { ok: true, data: { project, artifact: existing.value } };
    const decoded = key.codec.decode(payload);
    if (!decoded.ok) return failure('INVALID_PAYLOAD', decoded.error.message);
    if (
      decoded.value === null ||
      typeof decoded.value !== 'object' ||
      Array.isArray(decoded.value) ||
      !('projectId' in decoded.value) ||
      decoded.value.projectId !== projectId
    )
      return failure('PROJECT_MISMATCH', 'The artifact payload belongs to another project.');
    const now = this.ports.clock.now();
    const predecessor = predecessorArena(arena);
    const predecessorSnapshot =
      predecessor === null ? null : currentAcceptedSnapshot(project, predecessor);
    if (predecessor !== null && predecessorSnapshot === null)
      return failure('PREDECESSOR_NOT_ACCEPTED', 'The predecessor snapshot is not accepted.');
    const inheritedUpstream = predecessorSnapshot === null ? [] : [predecessorSnapshot.id];
    if (
      upstreamSnapshotIds.length > 0 &&
      (upstreamSnapshotIds.length !== inheritedUpstream.length ||
        upstreamSnapshotIds.some((id, index) => id !== inheritedUpstream[index]))
    )
      return failure(
        'PREDECESSOR_NOT_ACCEPTED',
        'The artifact upstream snapshot is not authoritative.',
      );
    const draft = {
      artifactId: `${toArenaId(arena)}-${projectId}`,
      projectId,
      arena: toArenaId(arena),
      artifactType: key.codec.artifactType,
      schemaVersion: key.codec.schemaVersion,
      payload: decoded.value,
      upstreamSnapshotIds:
        upstreamSnapshotIds.length > 0 ? [...upstreamSnapshotIds] : inheritedUpstream,
      lineage: [],
      unresolvedItems: [],
      validation: {
        status: 'valid' as const,
        blockingIssueIds: [],
        warningIssueIds: [],
        policyVersion: 'v1',
      },
      createdAt: now,
      updatedAt: now,
    };
    const saved = await this.ports.repository.saveWorking(key, draft, 0);
    if (!saved.ok) return failure('REPOSITORY_FAILURE', saved.error.message);
    const mutation = editArenaWorking(
      project,
      projectId,
      arena,
      decoded.value,
      project.arenas[arena].workingRevision,
      'user-manual',
      now,
    );
    if (!mutation.ok)
      return failure(
        mutation.error.code === 'STALE_WORKING_REVISION' ? 'STALE_REVISION' : 'ARENA_MISMATCH',
        mutation.error.message,
      );
    this.ports.projects.putActive(mutation.value.project);
    return { ok: true, data: { project: mutation.value.project, artifact: saved.value } };
  }

  public async applyPatch(
    patch: ArtifactPatch,
  ): Promise<V1ArenaResult<ArtifactEnvelope<JsonValue>>> {
    if (this.ports.patchService === undefined)
      return failure('PATCH_UNAVAILABLE', 'The canonical ArtifactPatch service is not configured.');
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
    if (project.projectId !== patch.projectId)
      return failure('PROJECT_MISMATCH', 'The patch targets another project.');
    const arena = toArena(patch.arena);
    if (project.activeArena !== arena)
      return failure('ARENA_MISMATCH', 'Only the active arena may be patched.');
    if (project.arenas[arena].workingRevision !== patch.expectedWorkingRevision)
      return failure('STALE_REVISION', 'The patch working revision is stale.');
    const result = await this.ports.patchService.execute(patch);
    if (!result.ok) return mapPatchResult(result);
    const origin =
      patch.origin.kind === 'manual'
        ? 'user-manual'
        : patch.origin.kind === 'user-directed-agent'
          ? 'user-directed-agent'
          : 'agent-initiated-approved';
    const mutation = editArenaWorking(
      project,
      patch.projectId,
      arena,
      result.data.value.payload,
      patch.expectedWorkingRevision,
      origin,
      this.ports.clock.now(),
    );
    if (!mutation.ok)
      return failure(
        'STALE_REVISION',
        'The canonical project revision could not follow the patch.',
      );
    this.ports.projects.putActive(mutation.value.project);
    return { ok: true, data: result.data.value };
  }

  public previewPatch(
    input: Parameters<NonNullable<V1ArenaServicePorts['previewService']>['preview']>[0],
  ):
    | ReturnType<NonNullable<V1ArenaServicePorts['previewService']>['preview']>
    | V1ArenaResult<never> {
    if (this.ports.previewService === undefined)
      return failure('PATCH_UNAVAILABLE', 'The canonical PatchPreview service is not configured.');
    return this.ports.previewService.preview(input);
  }

  public async accept(
    projectId: string,
    arena: Arena,
    expectedWorkingRevision: number,
  ): Promise<V1ArenaResult<V1AcceptedArtifact>> {
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
    if (project.projectId !== projectId)
      return failure('PROJECT_MISMATCH', 'The artifact targets another project.');
    const working = await this.ports.repository.getWorking(this.schemaKey(arena), projectId);
    if (!working.ok) return failure('NOT_FOUND', working.error.message);
    if (working.value.workingRevision !== expectedWorkingRevision)
      return failure('STALE_REVISION', 'The working artifact revision is stale.');
    const projectWorking = project.arenas[arena].workingState;
    if (projectWorking === null || projectWorking.revision !== expectedWorkingRevision)
      return failure('STALE_REVISION', 'The active project working revision is stale.');
    const projectHash = sha256CanonicalJson(projectWorking.payload);
    const repositoryHash = sha256CanonicalJson(working.value.payload);
    if (!projectHash.ok || !repositoryHash.ok || projectHash.value !== repositoryHash.value)
      return failure(
        'REPOSITORY_FAILURE',
        'The repository and active project working payloads have diverged.',
      );
    const now = this.ports.clock.now();
    const snapshotId = this.ports.ids.next('snapshot');
    const domainMutation = acceptArenaSnapshot(
      project,
      projectId,
      arena,
      expectedWorkingRevision,
      snapshotId,
      now,
    );
    if (!domainMutation.ok)
      return failure(
        domainMutation.error.code === 'PREDECESSOR_NOT_ACCEPTED'
          ? 'PREDECESSOR_NOT_ACCEPTED'
          : domainMutation.error.code === 'STALE_WORKING_REVISION'
            ? 'STALE_REVISION'
            : 'ARENA_MISMATCH',
        domainMutation.error.message,
      );
    const payloadHash = sha256CanonicalJson(working.value.payload);
    if (!payloadHash.ok)
      return failure('HASH_FAILURE', 'The accepted payload hash could not be computed.');
    const lineageDigest = sha256CanonicalJson(working.value.lineage);
    if (!lineageDigest.ok)
      return failure('HASH_FAILURE', 'The accepted lineage digest could not be computed.');
    const snapshot: AcceptedArenaSnapshot<JsonValue> = {
      snapshotId,
      projectId,
      arena: toArenaId(arena),
      artifactType: working.value.artifactType,
      schemaVersion: working.value.schemaVersion,
      sourceRevision: working.value.workingRevision,
      payload: working.value.payload,
      payloadHash: payloadHash.value,
      upstreamSnapshotIds: working.value.upstreamSnapshotIds,
      unresolvedItems: working.value.unresolvedItems,
      lineageDigest: lineageDigest.value,
      acceptedAt: now,
    };
    const saved = await this.ports.repository.saveSnapshot(this.schemaKey(arena), snapshot);
    if (!saved.ok) return failure('REPOSITORY_FAILURE', saved.error.message);
    this.ports.projects.putActive(domainMutation.value.project);
    return { ok: true, data: { project: domainMutation.value.project, artifact: snapshot } };
  }

  public advance(
    projectId: string,
    from: Arena,
    to: Arena,
    predecessorSnapshotId: string,
  ): V1ArenaResult<ProductProject> {
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
    const result = advanceArena(
      project,
      projectId,
      from,
      to,
      predecessorSnapshotId,
      this.ports.clock.now(),
    );
    if (!result.ok)
      return failure(
        result.error.code === 'PREDECESSOR_NOT_ACCEPTED'
          ? 'PREDECESSOR_NOT_ACCEPTED'
          : 'ARENA_MISMATCH',
        result.error.message,
      );
    this.ports.projects.putActive(result.value.project);
    return { ok: true, data: result.value.project };
  }

  public acceptedSnapshot(projectId: string, arena: Arena): AcceptedSnapshot | null {
    const project = this.ports.projects.getActive();
    return project?.projectId === projectId ? currentAcceptedSnapshot(project, arena) : null;
  }
}

export { ARENA_IDS as V1_ARENA_IDS };
