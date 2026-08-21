import { describe, expect, it } from 'vitest';
import {
  brainstormArtifactCodec,
  createArtifactSchemaKey,
  type AcceptedArenaSnapshot,
  type ArtifactEnvelope,
  type WorkingArtifactDraft,
} from '@vibeproductpal/contracts';
import {
  createBrainstormArtifact,
  createProject,
  sha256CanonicalJson,
  type JsonValue,
} from '@vibeproductpal/domain';
import { LocalProjectRepository } from '../src';

const now = '2026-08-09T00:00:00.000Z';
const key = createArtifactSchemaKey(brainstormArtifactCodec);
const payload = createBrainstormArtifact('project-1', 'A bounded idea') as unknown as JsonValue;
const draft = (): WorkingArtifactDraft<JsonValue> => ({
  artifactId: 'brainstorm-project-1',
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactType: brainstormArtifactCodec.artifactType,
  schemaVersion: 1,
  payload,
  upstreamSnapshotIds: [],
  lineage: [],
  unresolvedItems: [],
  validation: { status: 'valid', blockingIssueIds: [], warningIssueIds: [], policyVersion: 'v1' },
  createdAt: now,
  updatedAt: now,
});

describe('LocalProjectRepository', () => {
  const setup = () => {
    const repository = new LocalProjectRepository();
    repository.putActive(createProject('project-1', now));
    return repository;
  };

  it('enforces compare-and-swap revisions and returns immutable copies', async () => {
    const repository = setup();
    expect(await repository.saveWorking(key, draft(), 1)).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION' },
    });
    const saved = await repository.saveWorking(key, draft(), 0);
    expect(saved).toMatchObject({ ok: true, value: { workingRevision: 1 } });
    if (!saved.ok) return;
    const read = await repository.getWorking(key, 'project-1');
    expect(read).toMatchObject({ ok: true, value: { workingRevision: 1 } });
    if (!read.ok) return;
    expect(read.value).not.toBe(saved.value);
    expect(read.value.payload).not.toBe(saved.value.payload);
    expect(Object.isFrozen(read.value)).toBe(true);
  });

  it('validates snapshot hashes and protects accepted payload identity', async () => {
    const repository = setup();
    const saved = await repository.saveWorking(key, draft(), 0);
    expect(saved.ok).toBe(true);
    const hash = sha256CanonicalJson(payload);
    if (!saved.ok || !hash.ok) throw new Error('fixture failed');
    const snapshot: AcceptedArenaSnapshot<JsonValue> = {
      snapshotId: 'snapshot-1',
      projectId: 'project-1',
      arena: 'brainstorm',
      artifactType: brainstormArtifactCodec.artifactType,
      schemaVersion: 1,
      sourceRevision: saved.value.workingRevision,
      payload,
      payloadHash: hash.value,
      upstreamSnapshotIds: [],
      unresolvedItems: [],
      lineageDigest: 'lineage-1',
      acceptedAt: now,
    };
    const stored = await repository.saveSnapshot(key, snapshot);
    expect(stored).toMatchObject({ ok: true, value: { snapshotId: 'snapshot-1' } });
    expect(
      await repository.saveSnapshot(key, {
        ...snapshot,
        snapshotId: 'snapshot-2',
        payloadHash: 'f'.repeat(64),
      }),
    ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED', stage: 'hash' } });
    const read = await repository.getSnapshot(key, 'project-1', 'snapshot-1');
    expect(read).toMatchObject({ ok: true, value: { snapshotId: 'snapshot-1' } });
    if (read.ok) expect(read.value.payload).not.toBe(snapshot.payload);
  });

  it('rejects cross-project writes and restores only parsed repository state', async () => {
    const repository = setup();
    expect(
      await repository.saveWorking(key, { ...draft(), projectId: 'project-2' }, 0),
    ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    const saved = await repository.saveWorking(key, draft(), 0);
    expect(saved.ok).toBe(true);
    const restored = new LocalProjectRepository();
    restored.restore(repository.toJSON());
    expect(await restored.getWorking(key, 'project-1')).toMatchObject({
      ok: true,
      value: { workingRevision: 1 },
    });
    const storedState = repository.toJSON();
    const corrupted = {
      ...storedState,
      working: storedState.working.map((item, index) =>
        index === 0
          ? {
              ...item,
              payload: {
                ...(payload as Record<string, JsonValue>),
                projectId: 'project-2',
              },
            }
          : item,
      ),
    };
    expect(() => restored.restore(corrupted)).toThrow(TypeError);
    expect(() =>
      restored.restore({ project: undefined, working: [{ malformed: true }], snapshots: [] }),
    ).toThrow(TypeError);
  });
});
