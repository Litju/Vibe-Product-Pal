import { PRODUCT_PAL_TURN_LEASE_MS } from '@vibeproductpal/application';
import { neonConfig, Pool as NeonPool } from '@neondatabase/serverless';
import WebSocket from 'ws';
import type {
  CanonicalProjectRecord,
  EveSessionBinding,
  EveSessionBindingRepository,
  EveSessionBindingUpdate,
  ProjectAuthorityRepository,
  ProjectRepository,
  ProjectRepositoryPersistOptions,
  ProjectRepositoryResult,
  ProductPalTurnLease,
  ProductPalTurnLeaseRepository,
  ProductPalTurnLeaseStatus,
} from '@vibeproductpal/application';
import { canonicalProjectFingerprint } from '@vibeproductpal/application';

export interface PostgresQueryResult<Row> {
  readonly rows: readonly Row[];
  readonly rowCount: number | null;
}

export interface PostgresClient {
  readonly query: <Row>(
    sql: string,
    values?: readonly unknown[],
  ) => Promise<PostgresQueryResult<Row>>;
  readonly release: () => void;
}

export interface PostgresPool {
  readonly query: <Row>(
    sql: string,
    values?: readonly unknown[],
  ) => Promise<PostgresQueryResult<Row>>;
  readonly connect: () => Promise<PostgresClient>;
}

type ProjectRow = {
  readonly canonical_record: unknown;
};

type ProjectIdRow = {
  readonly project_id: string;
};

type RoleRow = {
  readonly role: string;
};

type BindingRow = {
  readonly eve_session_id: string;
  readonly project_id: string;
  readonly principal_subject: string;
  readonly arena: string;
  readonly expected_working_revision: number;
  readonly message_id: string;
  readonly bound_at: string;
};

type TurnLeaseRow = {
  readonly turn_id: string;
  readonly project_id: string;
  readonly principal_subject: string;
  readonly arena: string;
  readonly expected_working_revision: number;
  readonly eve_session_id: string;
  readonly status: string;
  readonly started_at: string;
  readonly updated_at: string;
};

type RepositoryRole = 'owner' | 'editor' | 'viewer';

const SCHEMA_VERSION = 1;

const failure = <T>(
  code: 'INVALID_DATA' | 'CONFLICT' | 'NOT_FOUND' | 'STORAGE_FAILURE',
  message: string,
): ProjectRepositoryResult<T> => ({
  ok: false,
  error: { code, message },
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const decodeCanonicalRecord = (value: unknown): CanonicalProjectRecord | null => {
  let candidate: unknown = value;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate) as unknown;
    } catch {
      return null;
    }
  }
  if (!isRecord(candidate) || !isRecord(candidate.project)) return null;
  if (
    typeof candidate.project.projectId !== 'string' ||
    typeof candidate.project.revision !== 'number' ||
    !isRecord(candidate.artifacts) ||
    !Array.isArray(candidate.history)
  )
    return null;
  return candidate as unknown as CanonicalProjectRecord;
};

const projectIdFromRecord = (record: CanonicalProjectRecord): string =>
  record.project.projectId.trim();

const recordValues = (record: CanonicalProjectRecord, now: string): readonly unknown[] => [
  projectIdFromRecord(record),
  record.project.revision,
  canonicalProjectFingerprint(record),
  JSON.stringify(record),
  SCHEMA_VERSION,
  record.project.createdAt,
  now,
];

const validRole = (role: string): role is RepositoryRole =>
  role === 'owner' || role === 'editor' || role === 'viewer';

const validArena = (arena: string): arena is EveSessionBinding['arena'] =>
  arena === 'Brainstorm' ||
  arena === 'System' ||
  arena === 'Design' ||
  arena === 'Product' ||
  arena === 'Export';

const decodeBinding = (row: BindingRow): EveSessionBinding | null => {
  if (
    typeof row.eve_session_id !== 'string' ||
    typeof row.project_id !== 'string' ||
    typeof row.principal_subject !== 'string' ||
    !validArena(row.arena) ||
    !Number.isInteger(row.expected_working_revision) ||
    row.expected_working_revision < 0 ||
    typeof row.message_id !== 'string' ||
    typeof row.bound_at !== 'string'
  )
    return null;
  return {
    projectId: row.project_id,
    principalSubject: row.principal_subject,
    arena: row.arena,
    expectedWorkingRevision: row.expected_working_revision,
    messageId: row.message_id,
    boundAt: row.bound_at,
  };
};

const validTurnLeaseStatus = (status: string): status is ProductPalTurnLeaseStatus =>
  status === 'active' || status === 'completed' || status === 'cancelled' || status === 'failed';

const validTerminalTurnLeaseStatus = (
  status: string,
): status is Exclude<ProductPalTurnLeaseStatus, 'active'> =>
  status === 'completed' || status === 'cancelled' || status === 'failed';

const decodeTurnLease = (row: TurnLeaseRow): ProductPalTurnLease | null => {
  if (
    typeof row.turn_id !== 'string' ||
    row.turn_id.trim().length === 0 ||
    typeof row.project_id !== 'string' ||
    row.project_id.trim().length === 0 ||
    typeof row.principal_subject !== 'string' ||
    row.principal_subject.trim().length === 0 ||
    !validArena(row.arena) ||
    !Number.isSafeInteger(row.expected_working_revision) ||
    row.expected_working_revision < 0 ||
    typeof row.eve_session_id !== 'string' ||
    row.eve_session_id.trim().length === 0 ||
    !validTurnLeaseStatus(row.status) ||
    typeof row.started_at !== 'string' ||
    row.started_at.trim().length === 0 ||
    typeof row.updated_at !== 'string' ||
    row.updated_at.trim().length === 0
  )
    return null;
  return {
    turnId: row.turn_id,
    projectId: row.project_id,
    principalSubject: row.principal_subject,
    arena: row.arena,
    expectedWorkingRevision: row.expected_working_revision,
    eveSessionId: row.eve_session_id,
    status: row.status,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
  };
};

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { readonly code?: unknown }).code === '23505';

const storageFailure = <T>(): ProjectRepositoryResult<T> =>
  failure('STORAGE_FAILURE', 'The PostgreSQL project authority could not complete the request.');

const conflictFailure = <T>(message: string): ProjectRepositoryResult<T> =>
  failure('CONFLICT', message);

/**
 * Neon-backed implementation of the canonical project and membership ports.
 * Schema creation is intentionally outside this class; deployment runs the
 * checked-in migrations before the application starts.
 */
export class NeonPostgresProjectRepository
  implements
    ProjectRepository,
    ProjectAuthorityRepository,
    EveSessionBindingRepository,
    ProductPalTurnLeaseRepository
{
  public constructor(
    private readonly database: PostgresPool,
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly dailyTurnLimit = 100,
  ) {}

  public async read(
    projectId: string,
  ): Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>> {
    const normalizedProjectId = projectId.trim();
    if (normalizedProjectId.length === 0)
      return failure('INVALID_DATA', 'The canonical project id is required.');
    try {
      const result = await this.database.query<ProjectRow>(
        'SELECT canonical_record FROM vpp_projects WHERE project_id = $1',
        [normalizedProjectId],
      );
      const row = result.rows[0];
      if (row === undefined) return { ok: true, value: null };
      const record = decodeCanonicalRecord(row.canonical_record);
      if (record === null || record.project.projectId !== normalizedProjectId)
        return failure('INVALID_DATA', 'The stored canonical project record is invalid.');
      return { ok: true, value: record };
    } catch {
      return storageFailure();
    }
  }

  public async persist(
    record: CanonicalProjectRecord,
    options?: ProjectRepositoryPersistOptions,
  ): Promise<ProjectRepositoryResult<true>> {
    const projectId = projectIdFromRecord(record);
    const fingerprint = canonicalProjectFingerprint(record);
    if (projectId.length === 0 || fingerprint.length === 0)
      return failure('INVALID_DATA', 'The canonical project record is invalid.');
    if (options !== undefined && options.expectedFingerprint.length === 0)
      return failure('INVALID_DATA', 'The expected canonical fingerprint is required.');

    let client: PostgresClient | undefined;
    try {
      client = await this.database.connect();
      await client.query('BEGIN');
      const result =
        options === undefined
          ? await client.query<ProjectIdRow>(
              `INSERT INTO vpp_projects
              (project_id, canonical_revision, workspace_fingerprint, canonical_record,
               schema_version, created_at, updated_at)
             VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
               ON CONFLICT (project_id) DO NOTHING
               RETURNING project_id`,
              recordValues(record, this.now()),
            )
          : await client.query<ProjectIdRow>(
              `UPDATE vpp_projects
                SET canonical_revision = $4,
                    workspace_fingerprint = $5,
                    canonical_record = $6::jsonb,
                    schema_version = $7,
                    updated_at = $8
              WHERE project_id = $1
                AND canonical_revision = $2
                AND workspace_fingerprint = $3
                AND ($9::jsonb IS NULL OR canonical_record = $9::jsonb)
             RETURNING project_id`,
              [
                projectId,
                options.expectedRevision,
                options.expectedFingerprint,
                record.project.revision,
                fingerprint,
                JSON.stringify(record),
                SCHEMA_VERSION,
                this.now(),
                options.expectedCanonicalRecord === undefined
                  ? null
                  : JSON.stringify(options.expectedCanonicalRecord),
              ],
            );
      if (result.rows.length === 0) {
        await client.query('ROLLBACK');
        return conflictFailure('The canonical project changed concurrently or already exists.');
      }
      await client.query('COMMIT');
      return { ok: true, value: true };
    } catch {
      if (client !== undefined) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve the original storage failure without leaking database details.
        }
      }
      return storageFailure();
    } finally {
      client?.release();
    }
  }

  public async createProjectWithOwner(
    record: CanonicalProjectRecord,
    ownerSubject: string,
  ): Promise<ProjectRepositoryResult<true>> {
    const projectId = projectIdFromRecord(record);
    const subject = ownerSubject.trim();
    const fingerprint = canonicalProjectFingerprint(record);
    if (projectId.length === 0 || subject.length === 0 || fingerprint.length === 0)
      return failure('INVALID_DATA', 'The project and owner identities are required.');

    let client: PostgresClient | undefined;
    try {
      client = await this.database.connect();
      await client.query('BEGIN');
      const projectInsert = await client.query<ProjectIdRow>(
        `INSERT INTO vpp_projects
          (project_id, canonical_revision, workspace_fingerprint, canonical_record,
           schema_version, created_at, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
         ON CONFLICT (project_id) DO NOTHING
         RETURNING project_id`,
        recordValues(record, this.now()),
      );
      if (projectInsert.rows.length === 0) {
        await client.query('ROLLBACK');
        return conflictFailure('The canonical project already exists.');
      }
      const membershipInsert = await client.query<ProjectIdRow>(
        `INSERT INTO vpp_project_members
          (project_id, user_subject, role, created_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (project_id, user_subject) DO NOTHING
         RETURNING project_id`,
        [projectId, subject, 'owner', this.now()],
      );
      if (membershipInsert.rows.length === 0) {
        await client.query('ROLLBACK');
        return conflictFailure('The project owner membership already exists.');
      }
      await client.query('COMMIT');
      return { ok: true, value: true };
    } catch {
      if (client !== undefined) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve the original storage failure.
        }
      }
      return storageFailure();
    } finally {
      client?.release();
    }
  }

  public async projectRole(projectId: string, userSubject: string): Promise<RepositoryRole | null> {
    const normalizedProjectId = projectId.trim();
    const subject = userSubject.trim();
    if (normalizedProjectId.length === 0 || subject.length === 0) return null;
    try {
      const result = await this.database.query<RoleRow>(
        `SELECT role FROM vpp_project_members
          WHERE project_id = $1 AND user_subject = $2`,
        [normalizedProjectId, subject],
      );
      const role = result.rows[0]?.role;
      return role !== undefined && validRole(role) ? role : null;
    } catch {
      return null;
    }
  }

  public async listProjects(userSubject: string): Promise<readonly string[]> {
    const subject = userSubject.trim();
    if (subject.length === 0) return [];
    try {
      const result = await this.database.query<ProjectIdRow>(
        `SELECT project_id FROM vpp_project_members
          WHERE user_subject = $1
          ORDER BY project_id ASC`,
        [subject],
      );
      return result.rows.map((row) => row.project_id);
    } catch {
      return [];
    }
  }

  public async deleteProject(projectId: string): Promise<ProjectRepositoryResult<true>> {
    const normalizedProjectId = projectId.trim();
    if (normalizedProjectId.length === 0)
      return failure('INVALID_DATA', 'The canonical project id is required.');
    let client: PostgresClient | undefined;
    try {
      client = await this.database.connect();
      await client.query('BEGIN');
      // Memberships first: a row that outlived its project would keep the
      // project in someone's list with nothing behind it.
      await client.query('DELETE FROM vpp_project_members WHERE project_id = $1', [
        normalizedProjectId,
      ]);
      await client.query('DELETE FROM vpp_projects WHERE project_id = $1', [normalizedProjectId]);
      await client.query('COMMIT');
      return { ok: true, value: true };
    } catch {
      if (client !== undefined) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve the original storage failure without leaking database details.
        }
      }
      return storageFailure();
    } finally {
      client?.release();
    }
  }

  public async bindEveSession(
    sessionId: string,
    binding: EveSessionBinding,
  ): Promise<ProjectRepositoryResult<true>> {
    const normalizedSessionId = sessionId.trim();
    const projectId = binding.projectId.trim();
    const principalSubject = binding.principalSubject.trim();
    if (
      normalizedSessionId.length === 0 ||
      projectId.length === 0 ||
      principalSubject.length === 0 ||
      !validArena(binding.arena) ||
      !Number.isInteger(binding.expectedWorkingRevision) ||
      binding.expectedWorkingRevision < 0 ||
      binding.messageId.trim().length === 0 ||
      binding.boundAt.trim().length === 0
    )
      return failure('INVALID_DATA', 'The Eve session binding is invalid.');

    let client: PostgresClient | undefined;
    try {
      client = await this.database.connect();
      await client.query('BEGIN');
      const existingResult = await client.query<BindingRow>(
        `SELECT eve_session_id, project_id, principal_subject, arena,
                expected_working_revision, message_id, bound_at::text
           FROM vpp_eve_session_bindings
          WHERE eve_session_id = $1
          FOR UPDATE`,
        [normalizedSessionId],
      );
      const existing = existingResult.rows[0];
      if (existing !== undefined) {
        const decoded = decodeBinding(existing);
        if (decoded === null) {
          await client.query('ROLLBACK');
          return failure('INVALID_DATA', 'The stored Eve session binding is invalid.');
        }
        if (decoded.projectId !== projectId) {
          await client.query('ROLLBACK');
          return conflictFailure('The Eve session is bound to another project.');
        }
        if (decoded.principalSubject !== principalSubject) {
          await client.query('ROLLBACK');
          return conflictFailure('The Eve session is bound to another user.');
        }
        const updated = await client.query<{ readonly eve_session_id: string }>(
          `UPDATE vpp_eve_session_bindings
              SET arena = $2,
                  expected_working_revision = $3,
                  message_id = $4,
                  bound_at = $5,
                  updated_at = $6
            WHERE eve_session_id = $1
          RETURNING eve_session_id`,
          [
            normalizedSessionId,
            binding.arena,
            binding.expectedWorkingRevision,
            binding.messageId,
            binding.boundAt,
            this.now(),
          ],
        );
        if (updated.rows.length === 0) {
          await client.query('ROLLBACK');
          return conflictFailure('The Eve session binding changed concurrently.');
        }
      } else {
        const inserted = await client.query<{ readonly eve_session_id: string }>(
          `INSERT INTO vpp_eve_session_bindings
             (eve_session_id, project_id, principal_subject, arena,
              expected_working_revision, message_id, bound_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING eve_session_id`,
          [
            normalizedSessionId,
            projectId,
            principalSubject,
            binding.arena,
            binding.expectedWorkingRevision,
            binding.messageId,
            binding.boundAt,
            this.now(),
          ],
        );
        if (inserted.rows.length === 0) {
          await client.query('ROLLBACK');
          return conflictFailure('The Eve session binding could not be created.');
        }
      }
      await client.query('COMMIT');
      return { ok: true, value: true };
    } catch {
      if (client !== undefined) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve the original storage failure without leaking database details.
        }
      }
      return storageFailure();
    } finally {
      client?.release();
    }
  }

  public async updateEveSessionBinding(
    sessionId: string,
    update: EveSessionBindingUpdate,
  ): Promise<ProjectRepositoryResult<true>> {
    const normalizedSessionId = sessionId.trim();
    if (
      normalizedSessionId.length === 0 ||
      !validArena(update.arena) ||
      !Number.isInteger(update.expectedWorkingRevision) ||
      update.expectedWorkingRevision < 0 ||
      update.boundAt.trim().length === 0
    )
      return failure('INVALID_DATA', 'The Eve session binding update is invalid.');
    try {
      const result = await this.database.query<{ readonly eve_session_id: string }>(
        `UPDATE vpp_eve_session_bindings
            SET arena = $2,
                expected_working_revision = $3,
                bound_at = $4,
                updated_at = $5
          WHERE eve_session_id = $1 AND message_id = $6
        RETURNING eve_session_id`,
        [
          normalizedSessionId,
          update.arena,
          update.expectedWorkingRevision,
          update.boundAt,
          this.now(),
          update.messageId,
        ],
      );
      return result.rows.length === 0
        ? failure('NOT_FOUND', 'The Eve session is not bound.')
        : { ok: true, value: true };
    } catch {
      return storageFailure();
    }
  }

  public async eveBindingFor(
    sessionId: string,
  ): Promise<ProjectRepositoryResult<EveSessionBinding | null>> {
    const normalizedSessionId = sessionId.trim();
    if (normalizedSessionId.length === 0)
      return failure('INVALID_DATA', 'The Eve session id is required.');
    try {
      const result = await this.database.query<BindingRow>(
        `SELECT eve_session_id, project_id, principal_subject, arena,
                expected_working_revision, message_id, bound_at::text
           FROM vpp_eve_session_bindings
          WHERE eve_session_id = $1`,
        [normalizedSessionId],
      );
      const row = result.rows[0];
      if (row === undefined) return { ok: true, value: null };
      const binding = decodeBinding(row);
      return binding === null
        ? failure('INVALID_DATA', 'The stored Eve session binding is invalid.')
        : { ok: true, value: binding };
    } catch {
      return storageFailure();
    }
  }

  public async acquireProductPalTurn(
    lease: ProductPalTurnLease,
  ): Promise<ProjectRepositoryResult<ProductPalTurnLease>> {
    if (
      lease.turnId.trim().length === 0 ||
      lease.projectId.trim().length === 0 ||
      lease.principalSubject.trim().length === 0 ||
      lease.eveSessionId.trim().length === 0 ||
      !validArena(lease.arena) ||
      !Number.isSafeInteger(lease.expectedWorkingRevision) ||
      lease.expectedWorkingRevision < 0 ||
      lease.status !== 'active' ||
      lease.startedAt.trim().length === 0 ||
      lease.updatedAt.trim().length === 0
    )
      return failure('INVALID_DATA', 'The Product Pal turn lease is invalid.');

    let client: PostgresClient | undefined;
    try {
      client = await this.database.connect();
      await client.query('BEGIN');
      const existingResult = await client.query<TurnLeaseRow>(
        `SELECT turn_id, project_id, principal_subject, arena,
                expected_working_revision, eve_session_id, status,
                started_at::text, updated_at::text
           FROM vpp_product_pal_turn_leases
          WHERE project_id = $1 AND turn_id = $2
          FOR UPDATE`,
        [lease.projectId, lease.turnId],
      );
      const existingRow = existingResult.rows[0];
      if (existingRow !== undefined) {
        const existing = decodeTurnLease(existingRow);
        if (existing === null) {
          await client.query('ROLLBACK');
          return failure('INVALID_DATA', 'The stored Product Pal turn lease is invalid.');
        }
        if (
          existing.projectId !== lease.projectId ||
          existing.principalSubject !== lease.principalSubject ||
          existing.eveSessionId !== lease.eveSessionId ||
          existing.arena !== lease.arena ||
          existing.expectedWorkingRevision !== lease.expectedWorkingRevision
        ) {
          await client.query('ROLLBACK');
          return conflictFailure('The Product Pal turn identity is already bound.');
        }
        if (existing.status !== 'active') {
          await client.query('ROLLBACK');
          return conflictFailure('The Product Pal turn has already finished.');
        }
        await client.query('COMMIT');
        return { ok: true, value: existing };
      }
      // Serialize all projects for an account on one transaction lock. The
      // quota row is independent of projects and survives their deletion.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        lease.principalSubject,
      ]);
      // A concurrent retry may have waited for the first request's account
      // lock. Re-read after that wait so it replays without charging.
      const retriedResult = await client.query<TurnLeaseRow>(
        `SELECT turn_id, project_id, principal_subject, arena,
                expected_working_revision, eve_session_id, status,
                started_at::text, updated_at::text
           FROM vpp_product_pal_turn_leases
          WHERE project_id = $1 AND turn_id = $2
          FOR UPDATE`,
        [lease.projectId, lease.turnId],
      );
      const retriedRow = retriedResult.rows[0];
      if (retriedRow !== undefined) {
        const retried = decodeTurnLease(retriedRow);
        if (
          retried === null ||
          retried.projectId !== lease.projectId ||
          retried.principalSubject !== lease.principalSubject ||
          retried.eveSessionId !== lease.eveSessionId ||
          retried.arena !== lease.arena ||
          retried.expectedWorkingRevision !== lease.expectedWorkingRevision ||
          retried.status !== 'active'
        ) {
          await client.query('ROLLBACK');
          return conflictFailure('The Product Pal turn identity is already bound.');
        }
        await client.query('COMMIT');
        return { ok: true, value: retried };
      }
      const usageDay = lease.startedAt.slice(0, 10);
      const admission = await client.query<{ readonly admitted: boolean }>(
        `INSERT INTO vpp_product_pal_daily_admissions
           (principal_subject, usage_day, admitted_count)
         VALUES ($1, $2::date, 1)
         ON CONFLICT (principal_subject) DO UPDATE
           SET usage_day = EXCLUDED.usage_day,
               admitted_count = CASE
                 WHEN vpp_product_pal_daily_admissions.usage_day = EXCLUDED.usage_day
                   THEN vpp_product_pal_daily_admissions.admitted_count + 1
                 ELSE 1
               END
         WHERE vpp_product_pal_daily_admissions.usage_day <> EXCLUDED.usage_day
            OR vpp_product_pal_daily_admissions.admitted_count < $3
         RETURNING admitted_count <= $3 AS admitted`,
        [lease.principalSubject, usageDay, this.dailyTurnLimit],
      );
      if (admission.rows[0]?.admitted !== true) {
        await client.query('ROLLBACK');
        return conflictFailure('The account has reached its daily Product Pal turn limit.');
      }
      const activeResult = await client.query<TurnLeaseRow>(
        `SELECT turn_id, project_id, principal_subject, arena,
                expected_working_revision, eve_session_id, status,
                started_at::text, updated_at::text
           FROM vpp_product_pal_turn_leases
          WHERE project_id = $1 AND status = 'active'
          FOR UPDATE`,
        [lease.projectId],
      );
      const active = activeResult.rows[0];
      if (active !== undefined) {
        const age = Date.parse(lease.startedAt) - Date.parse(active.started_at);
        if (!(age >= PRODUCT_PAL_TURN_LEASE_MS)) {
          await client.query('ROLLBACK');
          return conflictFailure('Another Product Pal turn is already active.');
        }
        await client.query(
          `UPDATE vpp_product_pal_turn_leases SET status = 'failed', updated_at = $3
            WHERE project_id = $1 AND turn_id = $2 AND status = 'active'`,
          [lease.projectId, active.turn_id, lease.startedAt],
        );
      }
      const inserted = await client.query<{ readonly turn_id: string }>(
        `INSERT INTO vpp_product_pal_turn_leases
           (turn_id, project_id, principal_subject, arena,
            expected_working_revision, eve_session_id, status, started_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING turn_id`,
        [
          lease.turnId,
          lease.projectId,
          lease.principalSubject,
          lease.arena,
          lease.expectedWorkingRevision,
          lease.eveSessionId,
          lease.status,
          lease.startedAt,
          lease.updatedAt,
        ],
      );
      if (inserted.rows.length === 0) {
        await client.query('ROLLBACK');
        return conflictFailure('The Product Pal turn lease could not be created.');
      }
      await client.query('COMMIT');
      return { ok: true, value: lease };
    } catch (error) {
      if (client !== undefined) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve the original failure.
        }
      }
      return isUniqueViolation(error)
        ? conflictFailure('Another Product Pal turn is already active.')
        : storageFailure();
    } finally {
      client?.release();
    }
  }

  public async finishProductPalTurn(
    projectId: string,
    turnId: string,
    status: Exclude<ProductPalTurnLeaseStatus, 'active'>,
    updatedAt: string,
    principalSubject?: string,
  ): Promise<ProjectRepositoryResult<ProductPalTurnLease | null>> {
    if (
      projectId.trim().length === 0 ||
      turnId.trim().length === 0 ||
      !validTerminalTurnLeaseStatus(status) ||
      updatedAt.trim().length === 0
    )
      return failure('INVALID_DATA', 'The Product Pal turn completion is invalid.');
    try {
      const result = await this.database.query<TurnLeaseRow>(
        `UPDATE vpp_product_pal_turn_leases
            SET status = $3, updated_at = $4
          WHERE project_id = $1 AND turn_id = $2 AND status = 'active'
            AND ($5::text IS NULL OR principal_subject = $5)
        RETURNING turn_id, project_id, principal_subject, arena,
                  expected_working_revision, eve_session_id, status,
                  started_at::text, updated_at::text`,
        [projectId.trim(), turnId.trim(), status, updatedAt, principalSubject ?? null],
      );
      const row = result.rows[0];
      if (row !== undefined) {
        const lease = decodeTurnLease(row);
        return lease === null
          ? failure('INVALID_DATA', 'The stored Product Pal turn lease is invalid.')
          : { ok: true, value: lease };
      }
      const existingResult = await this.database.query<TurnLeaseRow>(
        `SELECT turn_id, project_id, principal_subject, arena,
                expected_working_revision, eve_session_id, status,
                started_at::text, updated_at::text
           FROM vpp_product_pal_turn_leases
          WHERE project_id = $1 AND turn_id = $2
            AND ($3::text IS NULL OR principal_subject = $3)`,
        [projectId.trim(), turnId.trim(), principalSubject ?? null],
      );
      const existingRow = existingResult.rows[0];
      if (existingRow === undefined) return { ok: true, value: null };
      const existing = decodeTurnLease(existingRow);
      if (existing === null)
        return failure('INVALID_DATA', 'The stored Product Pal turn lease is invalid.');
      if (existing.status === status) return { ok: true, value: existing };
      return conflictFailure('The Product Pal turn has already finished.');
    } catch {
      return storageFailure();
    }
  }

  public async activeProductPalTurnForProject(
    projectId: string,
  ): Promise<ProjectRepositoryResult<ProductPalTurnLease | null>> {
    if (projectId.trim().length === 0)
      return failure('INVALID_DATA', 'The project id is required.');
    try {
      const result = await this.database.query<TurnLeaseRow>(
        `SELECT turn_id, project_id, principal_subject, arena,
                expected_working_revision, eve_session_id, status,
                started_at::text, updated_at::text
           FROM vpp_product_pal_turn_leases
          WHERE project_id = $1 AND status = 'active'`,
        [projectId.trim()],
      );
      const row = result.rows[0];
      if (row === undefined) return { ok: true, value: null };
      const lease = decodeTurnLease(row);
      return lease === null
        ? failure('INVALID_DATA', 'The stored Product Pal turn lease is invalid.')
        : { ok: true, value: lease };
    } catch {
      return storageFailure();
    }
  }

  public async activeProductPalTurnForSession(
    eveSessionId: string,
  ): Promise<ProjectRepositoryResult<ProductPalTurnLease | null>> {
    if (eveSessionId.trim().length === 0)
      return failure('INVALID_DATA', 'The Eve session id is required.');
    try {
      const result = await this.database.query<TurnLeaseRow>(
        `SELECT turn_id, project_id, principal_subject, arena,
                expected_working_revision, eve_session_id, status,
                started_at::text, updated_at::text
           FROM vpp_product_pal_turn_leases
          WHERE eve_session_id = $1 AND status = 'active'`,
        [eveSessionId.trim()],
      );
      const row = result.rows[0];
      if (row === undefined) return { ok: true, value: null };
      const lease = decodeTurnLease(row);
      return lease === null
        ? failure('INVALID_DATA', 'The stored Product Pal turn lease is invalid.')
        : { ok: true, value: lease };
    } catch {
      return storageFailure();
    }
  }
}

/** Adapts Neon’s node-postgres-compatible pool to the narrow repository port. */
export const createNeonPostgresPool = (databaseUrl: string): PostgresPool => {
  if (databaseUrl.trim().length === 0) throw new Error('DATABASE_URL is required.');
  if (neonConfig.webSocketConstructor === undefined) neonConfig.webSocketConstructor = WebSocket;
  const pool = new NeonPool({ connectionString: databaseUrl });
  return {
    query: async <Row>(sql: string, values: readonly unknown[] = []) => {
      const result = (await pool.query(sql, [...values])) as unknown as PostgresQueryResult<Row>;
      return { rows: result.rows, rowCount: result.rowCount };
    },
    connect: async () => {
      const client = await pool.connect();
      return {
        query: async <Row>(sql: string, values: readonly unknown[] = []) => {
          const result = (await client.query(sql, [
            ...values,
          ])) as unknown as PostgresQueryResult<Row>;
          return { rows: result.rows, rowCount: result.rowCount };
        },
        release: () => client.release(),
      } satisfies PostgresClient;
    },
  } satisfies PostgresPool;
};
