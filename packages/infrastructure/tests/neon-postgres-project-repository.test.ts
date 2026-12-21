import { describe, expect, it } from 'vitest';
import {
  canonicalProjectFingerprint,
  type CanonicalProjectRecord,
} from '@vibeproductpal/application';
import { createProject } from '@vibeproductpal/domain';
import {
  NeonPostgresProjectRepository,
  type PostgresClient,
  type PostgresPool,
  type PostgresQueryResult,
} from '../src/neon-postgres-project-repository';

type ProjectRow = {
  project_id: string;
  canonical_revision: number;
  workspace_fingerprint: string;
  canonical_record: unknown;
  schema_version: number;
  created_at: string;
  updated_at: string;
};

type MemberRow = {
  project_id: string;
  user_subject: string;
  role: 'owner' | 'editor' | 'viewer';
  created_at: string;
};

type BindingRow = {
  eve_session_id: string;
  project_id: string;
  principal_subject: string;
  arena: string;
  expected_working_revision: number;
  message_id: string;
  bound_at: string;
};

type TurnLeaseRow = {
  turn_id: string;
  project_id: string;
  principal_subject: string;
  arena: string;
  expected_working_revision: number;
  eve_session_id: string;
  status: string;
  started_at: string;
  updated_at: string;
};

const result = <T>(rows: readonly T[]): PostgresQueryResult<T> => ({
  rows,
  rowCount: rows.length,
});

class FakeDatabase implements PostgresPool {
  public readonly projects = new Map<string, ProjectRow>();
  public readonly members = new Map<string, MemberRow>();
  public readonly bindings = new Map<string, BindingRow>();
  public readonly turnLeases = new Map<string, TurnLeaseRow>();
  public readonly transactions: string[] = [];
  public failMembershipInsert = false;
  private transactionProjects: Map<string, ProjectRow> | null = null;
  private transactionMembers: Map<string, MemberRow> | null = null;
  private transactionBindings: Map<string, BindingRow> | null = null;
  private transactionTurnLeases: Map<string, TurnLeaseRow> | null = null;

  public query = async <T>(
    sql: string,
    values: readonly unknown[] = [],
  ): Promise<PostgresQueryResult<T>> => {
    this.transactions.push(sql);
    return this.execute<T>(sql, values);
  };

  public connect = async (): Promise<PostgresClient> => {
    const database = this;
    return {
      query: database.query,
      release: () => undefined,
    };
  };

  private execute = async <T>(
    sql: string,
    values: readonly unknown[],
  ): Promise<PostgresQueryResult<T>> => {
    const normalized = sql.replace(/\s+/gu, ' ').trim().toUpperCase();
    if (normalized === 'BEGIN') {
      this.transactionProjects = new Map(this.projects);
      this.transactionMembers = new Map(this.members);
      this.transactionBindings = new Map(this.bindings);
      this.transactionTurnLeases = new Map(this.turnLeases);
      return result([]);
    }
    if (normalized === 'COMMIT') {
      this.transactionProjects = null;
      this.transactionMembers = null;
      this.transactionBindings = null;
      this.transactionTurnLeases = null;
      return result([]);
    }
    if (normalized === 'ROLLBACK') {
      if (
        this.transactionProjects !== null &&
        this.transactionMembers !== null &&
        this.transactionBindings !== null &&
        this.transactionTurnLeases !== null
      ) {
        this.projects.clear();
        this.members.clear();
        this.bindings.clear();
        this.turnLeases.clear();
        for (const [key, value] of this.transactionProjects) this.projects.set(key, value);
        for (const [key, value] of this.transactionMembers) this.members.set(key, value);
        for (const [key, value] of this.transactionBindings) this.bindings.set(key, value);
        for (const [key, value] of this.transactionTurnLeases) this.turnLeases.set(key, value);
      }
      this.transactionProjects = null;
      this.transactionMembers = null;
      this.transactionBindings = null;
      this.transactionTurnLeases = null;
      return result([]);
    }
    if (normalized.includes('SELECT CANONICAL_RECORD')) {
      const project = this.projects.get(String(values[0]));
      return result(project === undefined ? [] : [project]) as PostgresQueryResult<T>;
    }
    if (
      normalized.includes('SELECT EVE_SESSION_ID') &&
      normalized.includes('VPP_EVE_SESSION_BINDINGS')
    ) {
      const binding = this.bindings.get(String(values[0]));
      return result(binding === undefined ? [] : [binding]) as PostgresQueryResult<T>;
    }
    if (normalized.includes('PG_ADVISORY_XACT_LOCK')) return result([]) as PostgresQueryResult<T>;
    if (normalized.includes('VPP_PRODUCT_PAL_DAILY_ADMISSIONS'))
      return result([{ admitted: true }]) as PostgresQueryResult<T>;
    if (normalized.includes('VPP_PRODUCT_PAL_TURN_LEASES')) {
      if (normalized.includes('INSERT INTO')) {
        const lease: TurnLeaseRow = {
          turn_id: String(values[0]),
          project_id: String(values[1]),
          principal_subject: String(values[2]),
          arena: String(values[3]),
          expected_working_revision: Number(values[4]),
          eve_session_id: String(values[5]),
          status: String(values[6]),
          started_at: String(values[7]),
          updated_at: String(values[8]),
        };
        const key = `${lease.project_id}\u0000${lease.turn_id}`;
        if (
          this.turnLeases.has(key) ||
          [...this.turnLeases.values()].some(
            (candidate) =>
              candidate.project_id === lease.project_id && candidate.status === 'active',
          )
        ) {
          const error = new Error('duplicate active turn lease') as Error & { code?: string };
          error.code = '23505';
          throw error;
        }
        this.turnLeases.set(key, lease);
        return result([{ turn_id: lease.turn_id }]) as PostgresQueryResult<T>;
      }
      if (normalized.startsWith('UPDATE VPP_PRODUCT_PAL_TURN_LEASES')) {
        const projectId = String(values[0]);
        const turnId = String(values[1]);
        const key = `${projectId}\u0000${turnId}`;
        const existing = this.turnLeases.get(key);
        if (
          existing === undefined ||
          existing.project_id !== projectId ||
          existing.status !== 'active'
        )
          return result([]) as PostgresQueryResult<T>;
        const updated: TurnLeaseRow = {
          ...existing,
          status: String(values[2]),
          updated_at: String(values[3]),
        };
        this.turnLeases.set(key, updated);
        return result([updated]) as PostgresQueryResult<T>;
      }
      if (normalized.includes('WHERE PROJECT_ID = $1 AND TURN_ID = $2')) {
        const lease = this.turnLeases.get(`${String(values[0])}\u0000${String(values[1])}`);
        return result(lease === undefined ? [] : [lease]) as PostgresQueryResult<T>;
      }
      if (normalized.includes('WHERE PROJECT_ID = $1')) {
        const lease = [...this.turnLeases.values()].find(
          (candidate) =>
            candidate.project_id === String(values[0]) && candidate.status === 'active',
        );
        return result(lease === undefined ? [] : [lease]) as PostgresQueryResult<T>;
      }
      if (normalized.includes('WHERE EVE_SESSION_ID = $1')) {
        const lease = [...this.turnLeases.values()].find(
          (candidate) =>
            candidate.eve_session_id === String(values[0]) && candidate.status === 'active',
        );
        return result(lease === undefined ? [] : [lease]) as PostgresQueryResult<T>;
      }
    }
    if (normalized.includes('INSERT INTO VPP_PROJECTS')) {
      const projectId = String(values[0]);
      const existing = this.projects.get(projectId);
      const revision = Number(values[1]);
      const fingerprint = String(values[2]);
      if (
        existing !== undefined &&
        (existing.canonical_revision !== revision || existing.workspace_fingerprint !== fingerprint)
      )
        return result([]) as PostgresQueryResult<T>;
      const row: ProjectRow = {
        project_id: projectId,
        canonical_revision: revision,
        workspace_fingerprint: fingerprint,
        canonical_record: values[3],
        schema_version: Number(values[4]),
        created_at: String(values[5]),
        updated_at: String(values[6]),
      };
      this.projects.set(projectId, existing === undefined ? row : { ...existing, ...row });
      return result([{ project_id: projectId }]) as PostgresQueryResult<T>;
    }
    if (normalized.includes('UPDATE VPP_PROJECTS')) {
      const projectId = String(values[0]);
      const expectedRevision = Number(values[1]);
      const expectedFingerprint = String(values[2]);
      const project = this.projects.get(projectId);
      if (
        project === undefined ||
        project.canonical_revision !== expectedRevision ||
        project.workspace_fingerprint !== expectedFingerprint ||
        (values[8] !== undefined &&
          values[8] !== null &&
          JSON.stringify(JSON.parse(String(project.canonical_record))) !==
            JSON.stringify(JSON.parse(String(values[8]))))
      )
        return result([]) as PostgresQueryResult<T>;
      const row: ProjectRow = {
        ...project,
        canonical_revision: Number(values[3]),
        workspace_fingerprint: String(values[4]),
        canonical_record: values[5],
        schema_version: Number(values[6]),
        updated_at: String(values[7]),
      };
      this.projects.set(projectId, row);
      return result([{ project_id: projectId }]) as PostgresQueryResult<T>;
    }
    if (normalized.includes('INSERT INTO VPP_PROJECT_MEMBERS')) {
      if (this.failMembershipInsert) throw new Error('membership insert failed');
      const projectId = String(values[0]);
      const subject = String(values[1]);
      const member: MemberRow = {
        project_id: projectId,
        user_subject: subject,
        role: String(values[2]) as MemberRow['role'],
        created_at: String(values[3]),
      };
      this.members.set(`${projectId}\u0000${subject}`, member);
      return result([{ project_id: projectId }]) as PostgresQueryResult<T>;
    }
    if (normalized.includes('INSERT INTO VPP_EVE_SESSION_BINDINGS')) {
      const binding: BindingRow = {
        eve_session_id: String(values[0]),
        project_id: String(values[1]),
        principal_subject: String(values[2]),
        arena: String(values[3]),
        expected_working_revision: Number(values[4]),
        message_id: String(values[5]),
        bound_at: String(values[6]),
      };
      this.bindings.set(binding.eve_session_id, binding);
      return result([{ eve_session_id: binding.eve_session_id }]) as PostgresQueryResult<T>;
    }
    if (normalized.includes('UPDATE VPP_EVE_SESSION_BINDINGS')) {
      const sessionId = String(values[0]);
      const existing = this.bindings.get(sessionId);
      if (existing === undefined) return result([]) as PostgresQueryResult<T>;
      if (normalized.includes('AND MESSAGE_ID = $6') && existing.message_id !== values[5])
        return result([]) as PostgresQueryResult<T>;
      if (normalized.includes('MESSAGE_ID = $4')) {
        const updated: BindingRow = {
          ...existing,
          arena: String(values[1]),
          expected_working_revision: Number(values[2]),
          message_id: String(values[3]),
          bound_at: String(values[4]),
        };
        this.bindings.set(sessionId, updated);
      } else {
        const updated: BindingRow = {
          ...existing,
          arena: String(values[1]),
          expected_working_revision: Number(values[2]),
          bound_at: String(values[3]),
        };
        this.bindings.set(sessionId, updated);
      }
      return result([{ eve_session_id: sessionId }]) as PostgresQueryResult<T>;
    }
    if (normalized.includes('SELECT ROLE')) {
      const member = this.members.get(`${String(values[0])}\u0000${String(values[1])}`);
      return result(member === undefined ? [] : [{ role: member.role }]) as PostgresQueryResult<T>;
    }
    if (normalized.includes('SELECT PROJECT_ID') && normalized.includes('VPP_PROJECT_MEMBERS')) {
      const subject = String(values[0]);
      return result(
        [...this.members.values()]
          .filter((member) => member.user_subject === subject)
          .map((member) => ({ project_id: member.project_id })),
      ) as PostgresQueryResult<T>;
    }
    throw new Error(`Unexpected fake SQL: ${sql}`);
  };
}

const recordFor = (
  projectId: string,
  revision = 0,
  marker = 'initial',
): CanonicalProjectRecord => ({
  project: {
    ...createProject(projectId, '2026-08-12T00:00:00.000Z'),
    revision,
    updatedAt: `2026-08-12T00:00:0${revision}.000Z`,
  },
  artifacts: { brainstorm: { marker } },
  history: [{ marker }],
});

describe('NeonPostgresProjectRepository', () => {
  it('persists and updates durable Eve session bindings', async () => {
    const database = new FakeDatabase();
    const repository = new NeonPostgresProjectRepository(
      database,
      () => '2026-08-12T00:00:01.000Z',
    );
    const binding = {
      projectId: 'project-1',
      principalSubject: 'user-1',
      arena: 'Brainstorm' as const,
      expectedWorkingRevision: 1,
      messageId: 'message-1',
      boundAt: '2026-08-12T00:00:00.000Z',
    };

    await expect(repository.bindEveSession('eve-session-1', binding)).resolves.toEqual({
      ok: true,
      value: true,
    });
    await expect(repository.eveBindingFor('eve-session-1')).resolves.toEqual({
      ok: true,
      value: binding,
    });
    await expect(
      repository.updateEveSessionBinding('eve-session-1', {
        messageId: 'message-1',
        arena: 'System',
        expectedWorkingRevision: 2,
        boundAt: '2026-08-12T00:00:02.000Z',
      }),
    ).resolves.toEqual({ ok: true, value: true });
    await expect(repository.eveBindingFor('eve-session-1')).resolves.toMatchObject({
      ok: true,
      value: {
        ...binding,
        arena: 'System',
        expectedWorkingRevision: 2,
        boundAt: '2026-08-12T00:00:02.000Z',
      },
    });
  });

  it('creates and reads a canonical JSONB record without losing history or memory', async () => {
    const database = new FakeDatabase();
    const repository = new NeonPostgresProjectRepository(
      database,
      () => '2026-08-12T00:00:01.000Z',
    );
    const input = recordFor('project-1');

    await expect(repository.persist(input)).resolves.toEqual({ ok: true, value: true });
    await expect(repository.read('project-1')).resolves.toEqual({ ok: true, value: input });
  });

  it('rejects a stale CAS writer and leaves the winning record unchanged', async () => {
    const database = new FakeDatabase();
    const repository = new NeonPostgresProjectRepository(
      database,
      () => '2026-08-12T00:00:01.000Z',
    );
    const initial = recordFor('project-1');
    await repository.persist(initial);
    const expectedFingerprint = canonicalProjectFingerprint(initial);
    const winner = recordFor('project-1', 1, 'winner');
    const stale = recordFor('project-1', 1, 'stale');

    await expect(
      repository.persist(winner, {
        expectedRevision: 0,
        expectedFingerprint,
        expectedCanonicalRecord: initial,
      }),
    ).resolves.toEqual({ ok: true, value: true });
    await expect(
      repository.persist(stale, { expectedRevision: 0, expectedFingerprint }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    await expect(
      repository.persist(stale, {
        expectedRevision: 1,
        expectedFingerprint: canonicalProjectFingerprint(winner),
        expectedCanonicalRecord: initial,
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    await expect(repository.read('project-1')).resolves.toEqual({ ok: true, value: winner });
  });

  it('creates owner membership atomically with the project', async () => {
    const database = new FakeDatabase();
    const repository = new NeonPostgresProjectRepository(
      database,
      () => '2026-08-12T00:00:01.000Z',
    );
    const input = recordFor('project-1');

    await expect(repository.createProjectWithOwner(input, 'user-1')).resolves.toEqual({
      ok: true,
      value: true,
    });
    await expect(repository.projectRole('project-1', 'user-1')).resolves.toBe('owner');
    await expect(repository.projectRole('project-1', 'user-2')).resolves.toBeNull();
    await expect(repository.listProjects('user-1')).resolves.toEqual(['project-1']);
    await expect(repository.listProjects('user-2')).resolves.toEqual([]);
  });

  it('fails project creation if owner membership cannot be written', async () => {
    const database = new FakeDatabase();
    database.failMembershipInsert = true;
    const repository = new NeonPostgresProjectRepository(
      database,
      () => '2026-08-12T00:00:01.000Z',
    );

    await expect(
      repository.createProjectWithOwner(recordFor('project-1'), 'user-1'),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'STORAGE_FAILURE' },
    });
    expect(database.projects.has('project-1')).toBe(false);
    expect(database.members.size).toBe(0);
  });

  it('durably serializes Product Pal turns and rejects terminal lease reuse', async () => {
    const database = new FakeDatabase();
    const repository = new NeonPostgresProjectRepository(
      database,
      () => '2026-08-12T00:00:01.000Z',
    );
    const lease = {
      turnId: 'turn-1',
      projectId: 'project-1',
      principalSubject: 'user-1',
      arena: 'Brainstorm' as const,
      expectedWorkingRevision: 1,
      eveSessionId: 'eve-session-1',
      status: 'active' as const,
      startedAt: '2026-08-12T00:00:00.000Z',
      updatedAt: '2026-08-12T00:00:00.000Z',
    };

    await expect(repository.acquireProductPalTurn(lease)).resolves.toEqual({
      ok: true,
      value: lease,
    });
    await expect(repository.acquireProductPalTurn(lease)).resolves.toEqual({
      ok: true,
      value: lease,
    });
    await expect(
      repository.acquireProductPalTurn({ ...lease, eveSessionId: 'eve-session-2' }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    await expect(
      repository.acquireProductPalTurn({
        ...lease,
        turnId: 'turn-2',
        eveSessionId: 'eve-session-2',
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    await expect(repository.activeProductPalTurnForProject('project-1')).resolves.toEqual({
      ok: true,
      value: lease,
    });
    await expect(repository.activeProductPalTurnForSession('eve-session-1')).resolves.toEqual({
      ok: true,
      value: lease,
    });
    await expect(
      repository.finishProductPalTurn(
        'project-1',
        'turn-1',
        'completed',
        '2026-08-12T00:00:02.000Z',
      ),
    ).resolves.toMatchObject({ ok: true, value: { status: 'completed' } });
    await expect(
      repository.finishProductPalTurn(
        'project-1',
        'turn-1',
        'completed',
        '2026-08-12T00:00:03.000Z',
      ),
    ).resolves.toMatchObject({ ok: true, value: { status: 'completed' } });
    await expect(
      repository.finishProductPalTurn('project-1', 'turn-1', 'failed', '2026-08-12T00:00:04.000Z'),
    ).resolves.toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    await expect(repository.activeProductPalTurnForProject('project-1')).resolves.toEqual({
      ok: true,
      value: null,
    });
    await expect(repository.acquireProductPalTurn(lease)).resolves.toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' },
    });
    await expect(
      repository.acquireProductPalTurn({
        ...lease,
        turnId: 'turn-2',
        eveSessionId: 'eve-session-2',
      }),
    ).resolves.toMatchObject({ ok: true, value: { turnId: 'turn-2' } });
    await expect(
      repository.acquireProductPalTurn({
        ...lease,
        projectId: 'project-2',
        eveSessionId: 'eve-session-2',
      }),
    ).resolves.toMatchObject({ ok: true, value: { projectId: 'project-2', turnId: 'turn-1' } });
  });
});
