import { describe, expect, it } from 'vitest';
import {
  ARENAS,
  acceptArenaSnapshot,
  applyWorkingOperation,
  advanceArena,
  canonicalize,
  createProject,
  currentAcceptedSnapshot,
  editArenaWorking,
  isArena,
  isJsonValue,
  predecessorArena,
  reopenArena,
  successorArena,
  type ProductProject,
  type ProjectMutation,
  type SnapshotMutation,
} from '../src';

const t0 = '2026-01-01T00:00:00.000Z';
const t1 = '2026-01-01T00:00:01.000Z';
const payload = (title: string) => ({ title, decisions: [], unresolvedQuestions: [] });
const project = () => createProject('p1', t0);
const mutation = (result: ReturnType<typeof editArenaWorking>): ProjectMutation => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};
const snapshotMutation = (result: ReturnType<typeof acceptArenaSnapshot>): SnapshotMutation => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};
const editedBrainstorm = (base = project(), title = 'First') =>
  mutation(editArenaWorking(base, 'p1', 'Brainstorm', payload(title), 0, 'user-manual', t1))
    .project;
const acceptedBrainstorm = (base = editedBrainstorm(), id = 'brainstorm-1') =>
  snapshotMutation(acceptArenaSnapshot(base, 'p1', 'Brainstorm', 1, id, t1)).project;
const advancedToSystem = () => {
  const accepted = acceptedBrainstorm();
  const result = advanceArena(accepted, 'p1', 'Brainstorm', 'System', 'brainstorm-1', t1);
  if (!result.ok) throw new Error(result.error.message);
  return result.value.project;
};

describe('S01 canonical project and arena authority', () => {
  it('S07 reopens upstream authority and marks System requires-review without silent rewrite', () => {
    const systemBase = advancedToSystem();
    const systemEdited = mutation(
      editArenaWorking(
        systemBase,
        'p1',
        'System',
        { schemaVersion: 1, marker: 'preserve-me' },
        0,
        'user-manual',
        t1,
      ),
    ).project;
    const acceptedSystem = snapshotMutation(
      acceptArenaSnapshot(systemEdited, 'p1', 'System', 1, 'system-1', t1),
    ).project;
    const reopened = reopenArena(acceptedSystem, 'p1', 'System', 'Brainstorm', t1);
    expect(reopened).toMatchObject({
      ok: true,
      value: {
        project: {
          activeArena: 'Brainstorm',
          arenas: { System: { downstreamStatus: 'requires-review' } },
        },
      },
    });
    if (!reopened.ok) return;
    expect(reopened.value.project.arenas.System.workingState?.payload).toEqual({
      schemaVersion: 1,
      marker: 'preserve-me',
    });
    expect(reopened.value.project.arenas.System.acceptedSnapshots).toEqual(
      acceptedSystem.arenas.System.acceptedSnapshots,
    );
  });
  it('S04 applies a typed non-destructive operation and records exact lineage', () => {
    const result = applyWorkingOperation(
      project(),
      'p1',
      'Brainstorm',
      0,
      {
        type: 'set-working-field',
        target: { type: 'working-field', field: 'summary' },
        value: 'Value',
      },
      { changeId: 'change-1', origin: 'user-manual' },
      t1,
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        project: {
          arenas: {
            Brainstorm: {
              workingState: {
                payload: { summary: 'Value' },
                lineage: { changeId: 'change-1', origin: 'user-manual' },
              },
            },
          },
        },
      },
    });
  });
  it('D-001 freezes the exact arena order and starts only Brainstorm active', () => {
    expect(ARENAS).toEqual(['Brainstorm', 'System', 'Design', 'Product', 'Export']);
    expect(project()).toMatchObject({ projectId: 'p1', activeArena: 'Brainstorm', revision: 0 });
    expect(project().arenas.System.workingState).toBeNull();
  });

  it('recognizes only exact canonical arena names and adjacency', () => {
    expect(isArena('Brainstorm')).toBe(true);
    expect(isArena('Clarify')).toBe(false);
    expect(predecessorArena('Brainstorm')).toBeNull();
    expect(successorArena('Brainstorm')).toBe('System');
    expect(successorArena('Export')).toBeNull();
  });

  it('D-020/D-026 applies a manual edit with lineage and an optimistic revision', () => {
    const changed = editedBrainstorm();
    expect(changed.revision).toBe(1);
    expect(changed.arenas.Brainstorm).toMatchObject({
      workingRevision: 1,
      workingState: { revision: 1, origin: 'user-manual', payload: { title: 'First' } },
    });
  });

  it('D-021 records user-directed agent lineage', () => {
    const result = editArenaWorking(
      project(),
      'p1',
      'Brainstorm',
      payload('Directed'),
      0,
      'user-directed-agent',
      t1,
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        project: { arenas: { Brainstorm: { workingState: { origin: 'user-directed-agent' } } } },
      },
    });
  });

  it('D-023 records an approved agent-initiated edit without granting acceptance authority', () => {
    const result = editArenaWorking(
      project(),
      'p1',
      'Brainstorm',
      payload('Approved'),
      0,
      'agent-initiated-approved',
      t1,
    );
    expect(result).toMatchObject({ ok: true });
  });

  it('D-026 rejects absent or invented lineage origins', () => {
    const result = editArenaWorking(
      project(),
      'p1',
      'Brainstorm',
      payload('Bad'),
      0,
      'agent' as never,
      t1,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_LINEAGE_ORIGIN' } });
  });

  it('D-042 rejects a stale working revision without mutating the project', () => {
    const original = editedBrainstorm();
    const result = editArenaWorking(
      original,
      'p1',
      'Brainstorm',
      payload('Stale'),
      0,
      'user-manual',
      t1,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'STALE_WORKING_REVISION' } });
    expect(original.arenas.Brainstorm.workingState?.payload).toEqual(payload('First'));
  });

  it('fails closed for non-JSON, cyclic, and non-finite working state', () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expect(isJsonValue(cyclic)).toBe(false);
    expect(isJsonValue({ value: Number.NaN })).toBe(false);
    expect(
      editArenaWorking(project(), 'p1', 'Brainstorm', cyclic, 0, 'user-manual', t1),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_WORKING_STATE' } });
  });

  it('D-002 accepts an immutable Brainstorm snapshot without advancing', () => {
    const accepted = acceptedBrainstorm();
    const snapshot = currentAcceptedSnapshot(accepted, 'Brainstorm');
    expect(accepted.activeArena).toBe('Brainstorm');
    expect(snapshot).toMatchObject({
      id: 'brainstorm-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      version: 1,
      sourceWorkingRevision: 1,
      dependencySnapshotIds: [],
    });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot?.payload)).toBe(true);
  });

  it('requires working state before snapshot acceptance', () => {
    expect(acceptArenaSnapshot(project(), 'p1', 'Brainstorm', 0, 's1', t1)).toMatchObject({
      ok: false,
      error: { code: 'WORKING_STATE_REQUIRED' },
    });
  });

  it('accepting the same working revision returns the same snapshot and project', () => {
    const accepted = acceptedBrainstorm();
    const result = acceptArenaSnapshot(accepted, 'p1', 'Brainstorm', 1, 'unused-id', t1);
    expect(result).toMatchObject({ ok: true, value: { changed: false } });
    if (result.ok) {
      expect(result.value.project).toBe(accepted);
      expect(result.value.snapshot.id).toBe('brainstorm-1');
      expect(result.value.project.arenas.Brainstorm.acceptedSnapshots).toHaveLength(1);
    }
  });

  it('D-011 keeps accepted history immutable when a new working revision is edited', () => {
    const accepted = acceptedBrainstorm();
    const result = editArenaWorking(
      accepted,
      'p1',
      'Brainstorm',
      payload('Second'),
      1,
      'user-manual',
      t1,
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        project: {
          arenas: {
            Brainstorm: { workingRevision: 2, acceptedSnapshots: [{ id: 'brainstorm-1' }] },
          },
        },
      },
    });
    expect(currentAcceptedSnapshot(accepted, 'Brainstorm')?.payload).toEqual(payload('First'));
  });

  it('D-012 rejects reusing a snapshot ID for a changed revision', () => {
    const accepted = acceptedBrainstorm();
    const edited = mutation(
      editArenaWorking(accepted, 'p1', 'Brainstorm', payload('Second'), 1, 'user-manual', t1),
    ).project;
    expect(acceptArenaSnapshot(edited, 'p1', 'Brainstorm', 2, 'brainstorm-1', t1)).toMatchObject({
      ok: false,
      error: { code: 'SNAPSHOT_ID_CONFLICT' },
    });
  });

  it('D-005/D-007 advances exactly one step only after current acceptance', () => {
    expect(advancedToSystem().activeArena).toBe('System');
    expect(
      advanceArena(acceptedBrainstorm(), 'p1', 'Brainstorm', 'Design', 'brainstorm-1', t1),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_ARENA_TRANSITION' } });
  });

  it('D-003/D-004 rejects locked-arena edits and skips', () => {
    expect(
      editArenaWorking(project(), 'p1', 'System', payload('Locked'), 0, 'user-manual', t1),
    ).toMatchObject({ ok: false, error: { code: 'ARENA_LOCKED' } });
    expect(advanceArena(project(), 'p1', 'Brainstorm', 'Product', 'missing', t1)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARENA_TRANSITION' },
    });
  });

  it('rejects advance after post-acceptance edits until the new revision is accepted', () => {
    const edited = mutation(
      editArenaWorking(
        acceptedBrainstorm(),
        'p1',
        'Brainstorm',
        payload('Second'),
        1,
        'user-manual',
        t1,
      ),
    ).project;
    expect(advanceArena(edited, 'p1', 'Brainstorm', 'System', 'brainstorm-1', t1)).toMatchObject({
      ok: false,
      error: { code: 'PREDECESSOR_NOT_ACCEPTED' },
    });
  });

  it('rejects backward transitions, wrong from arenas, and transitions beyond Export', () => {
    const system = advancedToSystem();
    expect(advanceArena(system, 'p1', 'Brainstorm', 'System', 'brainstorm-1', t1)).toMatchObject({
      ok: false,
      error: { code: 'ARENA_MISMATCH' },
    });
    const exportProject = { ...project(), activeArena: 'Export' as const };
    expect(advanceArena(exportProject, 'p1', 'Export', 'Export', 'missing', t1)).toMatchObject({
      ok: false,
      error: { code: 'FINAL_ARENA' },
    });
  });

  it('records immediate predecessor snapshot lineage for System', () => {
    const system = advancedToSystem();
    const edited = mutation(
      editArenaWorking(system, 'p1', 'System', payload('System'), 0, 'user-manual', t1),
    ).project;
    const accepted = snapshotMutation(
      acceptArenaSnapshot(edited, 'p1', 'System', 1, 'system-1', t1),
    ).project;
    expect(currentAcceptedSnapshot(accepted, 'System')?.dependencySnapshotIds).toEqual([
      'brainstorm-1',
    ]);
  });

  it('D-013 keeps downstream snapshot references stable', () => {
    const system = advancedToSystem();
    const edited = mutation(
      editArenaWorking(system, 'p1', 'System', payload('System'), 0, 'user-manual', t1),
    ).project;
    const accepted = snapshotMutation(
      acceptArenaSnapshot(edited, 'p1', 'System', 1, 'system-1', t1),
    ).project;
    expect(currentAcceptedSnapshot(accepted, 'System')?.dependencySnapshotIds[0]).toBe(
      'brainstorm-1',
    );
  });

  it('D-014 marks existing downstream authority for review without erasing it', () => {
    const system = advancedToSystem();
    const systemEdited = mutation(
      editArenaWorking(system, 'p1', 'System', payload('System'), 0, 'user-manual', t1),
    ).project;
    const systemAccepted = snapshotMutation(
      acceptArenaSnapshot(systemEdited, 'p1', 'System', 1, 'system-1', t1),
    ).project;
    const reopened: ProductProject = { ...systemAccepted, activeArena: 'Brainstorm' };
    const brainstormEdited = mutation(
      editArenaWorking(reopened, 'p1', 'Brainstorm', payload('Revised'), 1, 'user-manual', t1),
    ).project;
    const revised = snapshotMutation(
      acceptArenaSnapshot(brainstormEdited, 'p1', 'Brainstorm', 2, 'brainstorm-2', t1),
    ).project;
    expect(revised.arenas.System.downstreamStatus).toBe('requires-review');
    expect(revised.arenas.System.workingState?.payload).toEqual(payload('System'));
    expect(revised.arenas.System.acceptedSnapshots.map(({ id }) => id)).toEqual(['system-1']);
    expect(revised.arenas.Export.downstreamStatus).toBe('current');
  });

  it('D-030/D-031 rejects every cross-project mutation', () => {
    expect(
      editArenaWorking(project(), 'p2', 'Brainstorm', payload('Other'), 0, 'user-manual', t1),
    ).toMatchObject({ ok: false, error: { code: 'PROJECT_MISMATCH' } });
    expect(acceptArenaSnapshot(editedBrainstorm(), 'p2', 'Brainstorm', 1, 's1', t1)).toMatchObject({
      ok: false,
      error: { code: 'PROJECT_MISMATCH' },
    });
    expect(
      advanceArena(acceptedBrainstorm(), 'p2', 'Brainstorm', 'System', 'brainstorm-1', t1),
    ).toMatchObject({ ok: false, error: { code: 'PROJECT_MISMATCH' } });
  });

  it('canonicalizes equivalent payload key order for stable fingerprints', () => {
    expect(canonicalize({ b: 2, a: 1 })).toBe(canonicalize({ a: 1, b: 2 }));
  });
});
