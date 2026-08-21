import { describe, expect, it } from 'vitest';
import { createProject, type Arena } from '@vibeproductpal/domain';
import { createWebBootstrapRecord } from '../src/server/project-bootstrap';

const projectId = 'fresh-authority-project';
const now = '2026-08-19T00:00:00.000Z';

const bootstrapped = () =>
  createWebBootstrapRecord(
    {
      project: createProject(projectId, now),
      artifacts: { brainstorm: null, system: null, design: null, product: null, export: null },
      history: [],
    },
    now,
    'web-project-bootstrap',
  );

const downstream: readonly Arena[] = ['System', 'Design', 'Product', 'Export'];

/**
 * A new project may offer an empty brief to write into. It must never claim the
 * person accepted anything, because everything downstream keys off acceptance.
 */
describe('a fresh project claims no authority the person did not give', () => {
  it('gives Brainstorm somewhere to write but no accepted snapshot', () => {
    const { project } = bootstrapped();
    expect(project.arenas.Brainstorm.workingState).not.toBeNull();
    expect(project.arenas.Brainstorm.acceptedSnapshots).toHaveLength(0);
    expect(project.arenas.Brainstorm.currentAcceptedSnapshotId ?? null).toBeNull();
  });

  it.each(downstream)('leaves %s completely empty', (arena) => {
    const { project } = bootstrapped();
    expect(project.arenas[arena].workingState).toBeNull();
    expect(project.arenas[arena].workingRevision).toBe(0);
    expect(project.arenas[arena].acceptedSnapshots).toHaveLength(0);
    expect(project.arenas[arena].currentAcceptedSnapshotId ?? null).toBeNull();
  });

  it('mints no seed snapshot anywhere that lineage could later trust', () => {
    const { project } = bootstrapped();
    const ids = Object.values(project.arenas).flatMap((arena) =>
      arena.acceptedSnapshots.map(({ id }) => id),
    );
    expect(ids).toEqual([]);
    expect(JSON.stringify(project)).not.toContain('seed-');
  });

  it('derives no downstream artifact', () => {
    const { artifacts } = bootstrapped();
    expect(artifacts.system).toBeNull();
    expect(artifacts.design).toBeNull();
    expect(artifacts.product).toBeNull();
    expect(artifacts.export).toBeNull();
  });
});
