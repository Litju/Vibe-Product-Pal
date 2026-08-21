import { describe, expect, it } from 'vitest';
import {
  ActiveProjectApplicationService,
  type ActiveProjectPorts,
  type IdempotencyRecord,
} from '../src';
import type { ProductProject } from '@vibeproductpal/domain';

const makePorts = (): ActiveProjectPorts & {
  readonly state: { projectWrites: number; idempotencyWrites: number };
} => {
  let sequence = 0;
  let active: ProductProject | undefined;
  const records = new Map<string, IdempotencyRecord>();
  const state = { projectWrites: 0, idempotencyWrites: 0 };
  return {
    state,
    clock: { now: () => '2026-01-01T00:00:00.000Z' },
    ids: { next: (kind) => `${kind}-${++sequence}` },
    projects: {
      getActive: () => active,
      putActive: (project) => {
        active = project;
        state.projectWrites += 1;
      },
    },
    idempotency: {
      get: (key) => records.get(key),
      put: (key, record) => {
        records.set(key, record);
        state.idempotencyWrites += 1;
      },
    },
  };
};

const createCommand = (projectId: string | undefined = 'p1') => ({
  type: 'create-project' as const,
  commandId: 'create-command',
  idempotencyKey: 'create-key',
  ...(projectId === undefined ? {} : { projectId }),
});
const editCommand = (overrides: Record<string, unknown> = {}) => ({
  type: 'edit-arena-working' as const,
  commandId: 'edit-command',
  idempotencyKey: 'edit-key',
  projectId: 'p1',
  arena: 'Brainstorm' as const,
  expectedWorkingRevision: 0,
  payload: { title: 'One' },
  ...overrides,
});
const projectOf = (result: ReturnType<ActiveProjectApplicationService['execute']>) => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data.project;
};
const setup = () => {
  const ports = makePorts();
  const app = new ActiveProjectApplicationService(ports);
  expect(app.execute(createCommand())).toMatchObject({ ok: true });
  return { app, ports };
};

describe('S01 active-project application orchestration', () => {
  it('creates exactly one explicit project through injected ports', () => {
    const ports = makePorts();
    const result = new ActiveProjectApplicationService(ports).execute(createCommand());
    expect(result).toMatchObject({
      ok: true,
      data: { kind: 'project-created', replayed: false, project: { projectId: 'p1' } },
    });
    expect(ports.state.projectWrites).toBe(1);
  });

  it('uses a deterministic generated project ID and clock', () => {
    const app = new ActiveProjectApplicationService(makePorts());
    expect(
      projectOf(
        app.execute({
          type: 'create-project',
          commandId: 'create-command',
          idempotencyKey: 'create-key',
        }),
      ),
    ).toMatchObject({
      projectId: 'project-1',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('rejects a second active project without replacing the first', () => {
    const { app, ports } = setup();
    const result = app.execute({
      ...createCommand('p2'),
      commandId: 'create-command-2',
      idempotencyKey: 'create-key-2',
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'ACTIVE_PROJECT_CONFLICT' } });
    expect(ports.projects.getActive()?.projectId).toBe('p1');
    expect(ports.state.projectWrites).toBe(1);
  });

  it('rejects mutation when there is no active project', () => {
    expect(new ActiveProjectApplicationService(makePorts()).execute(editCommand())).toMatchObject({
      ok: false,
      error: { code: 'NO_ACTIVE_PROJECT' },
    });
  });

  it('edits working state and preserves project scope', () => {
    const { app } = setup();
    expect(projectOf(app.execute(editCommand()))).toMatchObject({
      projectId: 'p1',
      arenas: { Brainstorm: { workingRevision: 1, workingState: { origin: 'user-manual' } } },
    });
  });

  it('rejects another project ID without a canonical project write', () => {
    const { app, ports } = setup();
    const writes = ports.state.projectWrites;
    expect(app.execute(editCommand({ projectId: 'p2' }))).toMatchObject({
      ok: false,
      error: { code: 'PROJECT_MISMATCH' },
    });
    expect(ports.state.projectWrites).toBe(writes);
  });

  it('rejects stale revisions without a canonical project write', () => {
    const { app, ports } = setup();
    app.execute(editCommand());
    const writes = ports.state.projectWrites;
    expect(
      app.execute(
        editCommand({
          commandId: 'edit-stale',
          idempotencyKey: 'edit-stale-key',
          payload: { title: 'Stale' },
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'STALE_WORKING_REVISION' } });
    expect(ports.state.projectWrites).toBe(writes);
  });

  it('accepts a snapshot without advancing the arena', () => {
    const { app } = setup();
    app.execute(editCommand());
    const result = app.execute({
      type: 'accept-arena-snapshot',
      commandId: 'accept-command',
      idempotencyKey: 'accept-key',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
    });
    expect(result).toMatchObject({
      ok: true,
      data: {
        replayed: false,
        snapshot: { id: 'snapshot-1', arena: 'Brainstorm' },
        project: { activeArena: 'Brainstorm' },
      },
    });
  });

  it('advances only through the referenced current accepted snapshot', () => {
    const { app } = setup();
    app.execute(editCommand());
    app.execute({
      type: 'accept-arena-snapshot',
      commandId: 'accept-command',
      idempotencyKey: 'accept-key',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
    });
    const result = app.execute({
      type: 'advance-arena',
      commandId: 'advance-command',
      idempotencyKey: 'advance-key',
      projectId: 'p1',
      from: 'Brainstorm',
      to: 'System',
      predecessorSnapshotId: 'snapshot-1',
    });
    expect(projectOf(result).activeArena).toBe('System');
  });

  it('rejects a mismatched predecessor snapshot without a project write', () => {
    const { app, ports } = setup();
    app.execute(editCommand());
    app.execute({
      type: 'accept-arena-snapshot',
      commandId: 'accept-command',
      idempotencyKey: 'accept-key',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
    });
    const writes = ports.state.projectWrites;
    expect(
      app.execute({
        type: 'advance-arena',
        commandId: 'advance-command',
        idempotencyKey: 'advance-key',
        projectId: 'p1',
        from: 'Brainstorm',
        to: 'System',
        predecessorSnapshotId: 'wrong',
      }),
    ).toMatchObject({ ok: false, error: { code: 'PREDECESSOR_NOT_ACCEPTED' } });
    expect(ports.state.projectWrites).toBe(writes);
  });

  it('D-040 replays the prior result without another write', () => {
    const { app, ports } = setup();
    const command = editCommand();
    const first = app.execute(command);
    const projectWrites = ports.state.projectWrites;
    const idempotencyWrites = ports.state.idempotencyWrites;
    const second = app.execute(command);
    expect(first).toMatchObject({ ok: true, data: { replayed: false } });
    expect(second).toMatchObject({ ok: true, data: { replayed: true } });
    expect(projectOf(second)).toBe(projectOf(first));
    expect(ports.state.projectWrites).toBe(projectWrites);
    expect(ports.state.idempotencyWrites).toBe(idempotencyWrites);
  });

  it('D-041 rejects conflicting key reuse without any write', () => {
    const { app, ports } = setup();
    app.execute(editCommand());
    const projectWrites = ports.state.projectWrites;
    const idempotencyWrites = ports.state.idempotencyWrites;
    expect(app.execute(editCommand({ payload: { title: 'Different' } }))).toMatchObject({
      ok: false,
      error: { code: 'IDEMPOTENCY_CONFLICT' },
    });
    expect(ports.state.projectWrites).toBe(projectWrites);
    expect(ports.state.idempotencyWrites).toBe(idempotencyWrites);
  });

  it('re-accepting the unchanged working revision does not write canonical state', () => {
    const { app, ports } = setup();
    app.execute(editCommand());
    const accept = {
      type: 'accept-arena-snapshot' as const,
      commandId: 'accept-command',
      idempotencyKey: 'accept-key',
      projectId: 'p1',
      arena: 'Brainstorm' as const,
      expectedWorkingRevision: 1,
    };
    const first = app.execute(accept);
    const writes = ports.state.projectWrites;
    const second = app.execute({
      ...accept,
      commandId: 'accept-command-2',
      idempotencyKey: 'accept-key-2',
    });
    expect(projectOf(second)).toBe(projectOf(first));
    expect(ports.state.projectWrites).toBe(writes);
  });

  it('fails closed for malformed, unknown, and unknown-field commands', () => {
    const app = new ActiveProjectApplicationService(makePorts());
    expect(app.execute(null)).toMatchObject({ ok: false, error: { code: 'MALFORMED_COMMAND' } });
    expect(app.execute({ type: 'unknown' })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_COMMAND' },
    });
    expect(app.execute({ ...createCommand(), unexpected: true })).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_COMMAND' },
    });
  });
});
