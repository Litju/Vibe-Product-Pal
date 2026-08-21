import { describe, expect, it } from 'vitest';
import { brainstormArtifactCodec, createArtifactSchemaKey } from '@vibeproductpal/contracts';
import {
  createBrainstormArtifact,
  createDesignSceneArtifact,
  createProductPrototypeArtifact,
  createProject,
  createSystemGraphArtifact,
  type JsonValue,
} from '@vibeproductpal/domain';
import { LocalProjectRepository, V1ArenaService, type IdGenerator } from '../src';

const now = '2026-08-09T00:00:00.000Z';
class IDs implements IdGenerator {
  private count = 0;
  public next = (kind: 'project' | 'snapshot' | 'change' | 'proposal' | 'suggestion') =>
    `${kind}-${++this.count}`;
}

describe('V1ArenaService', () => {
  const setup = () => {
    const repository = new LocalProjectRepository();
    repository.putActive(createProject('project-1', now));
    const service = new V1ArenaService({
      projects: repository,
      repository,
      clock: { now: () => now },
      ids: new IDs(),
    });
    return { repository, service };
  };

  it('initializes, accepts, and advances canonical arenas through predecessor authority', async () => {
    const { service } = setup();
    expect(
      await service.initialize(
        'other-project',
        'Brainstorm',
        createBrainstormArtifact('other-project') as unknown as JsonValue,
      ),
    ).toMatchObject({ ok: false, error: { code: 'PROJECT_MISMATCH' } });
    const brainstorm = await service.initialize(
      'project-1',
      'Brainstorm',
      createBrainstormArtifact('project-1', 'Idea') as unknown as JsonValue,
    );
    expect(brainstorm).toMatchObject({ ok: true, data: { artifact: { workingRevision: 1 } } });
    const accepted = await service.accept('project-1', 'Brainstorm', 1);
    expect(accepted).toMatchObject({
      ok: true,
      data: { artifact: { arena: 'brainstorm', sourceRevision: 1 } },
    });
    if (!accepted.ok) return;
    expect(
      service.advance('project-1', 'Brainstorm', 'System', accepted.data.artifact.snapshotId),
    ).toMatchObject({ ok: true, data: { activeArena: 'System' } });
    const system = await service.initialize(
      'project-1',
      'System',
      createSystemGraphArtifact(
        'project-1',
        accepted.data.artifact.snapshotId,
      ) as unknown as JsonValue,
    );
    expect(system).toMatchObject({
      ok: true,
      data: { artifact: { upstreamSnapshotIds: [accepted.data.artifact.snapshotId] } },
    });
  });

  it('fails closed for stale acceptance, missing predecessor, and unavailable patch services', async () => {
    const { service } = setup();
    await service.initialize(
      'project-1',
      'Brainstorm',
      createBrainstormArtifact('project-1') as unknown as JsonValue,
    );
    expect(await service.accept('project-1', 'Brainstorm', 0)).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION' },
    });
    expect(service.advance('project-1', 'Brainstorm', 'System', 'missing')).toMatchObject({
      ok: false,
      error: { code: 'PREDECESSOR_NOT_ACCEPTED' },
    });
    expect(await service.applyPatch({} as never)).toMatchObject({
      ok: false,
      error: { code: 'PATCH_UNAVAILABLE' },
    });
  });

  it('uses the exact schema codec for every arena', () => {
    const { service } = setup();
    expect(service.schemaKey('Brainstorm').codec.artifactType).toBe(
      brainstormArtifactCodec.artifactType,
    );
    expect(service.schemaKey('Design').codec.arena).toBe('design');
    expect(service.schemaKey('Product').codec.arena).toBe('product');
    expect(service.schemaKey('Export').codec.arena).toBe('export');
    expect(createArtifactSchemaKey(service.schemaKey('System').codec).codec.schemaVersion).toBe(1);
    expect(createDesignSceneArtifact).toBeTypeOf('function');
    expect(createProductPrototypeArtifact).toBeTypeOf('function');
  });
});
