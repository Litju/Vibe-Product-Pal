import { PRODUCT_PAL_TURN_LEASE_MS } from '@vibeproductpal/application';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';
import type {
  CanonicalProjectRecord,
  EveSessionBinding,
  EveSessionBindingRepository,
  EveSessionBindingUpdate,
  ProductPalTurnLease,
  ProductPalTurnLeaseRepository,
  ProductPalTurnLeaseStatus,
  ProjectAuthorityRepository,
  ProjectRepository,
  ProjectRepositoryPersistOptions,
  ProjectRepositoryResult,
} from '@vibeproductpal/application';
import {
  canonicalProjectFingerprint,
  canonicalProjectRecordFingerprint,
} from '@vibeproductpal/application';
import { isArena } from '@vibeproductpal/domain';

/**
 * Durable local persistence for the desktop host.
 *
 * The desktop runs the same canonical application as the browser; only the
 * infrastructure differs. This is the storage adapter for that host: one JSON
 * document per project, written atomically, guarded by the same optimistic
 * concurrency contract the hosted repository enforces. It stores canonical
 * records -- there is no desktop DTO and no desktop command implementation.
 */
const failure = <T>(message: string): ProjectRepositoryResult<T> => ({
  ok: false,
  error: { code: 'STORAGE_FAILURE', message },
});

const conflict = <T>(message: string): ProjectRepositoryResult<T> => ({
  ok: false,
  error: { code: 'CONFLICT', message },
});

/** Project ids reach the filesystem, so only the validated shape is allowed. */
const safeProjectId = (projectId: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(projectId);

const fileNameFor = (projectId: string): string =>
  `${encodeURIComponent(projectId).replace(/\*/gu, '%2A')}.json`;

const membershipKey = (projectId: string, subject: string): string => `${projectId} ${subject}`;

export class LocalFileProjectRepository
  implements
    ProjectRepository,
    ProjectAuthorityRepository,
    EveSessionBindingRepository,
    ProductPalTurnLeaseRepository
{
  private readonly projectsDirectory: string;
  private readonly membershipFile: string;
  // Eve bindings and turn leases describe work in flight inside this running
  // host. They are deliberately process-scoped: a relaunched desktop app has no
  // in-flight turns to resume, and a stale lease on disk would deadlock it.
  private readonly eveBindings = new Map<string, EveSessionBinding>();
  private readonly turnLeases = new Map<string, ProductPalTurnLease>();

  public constructor(dataDirectory: string) {
    this.projectsDirectory = join(dataDirectory, 'projects');
    this.membershipFile = join(dataDirectory, 'memberships.json');
    mkdirSync(this.projectsDirectory, { recursive: true });
  }

  private pathFor(projectId: string): string {
    return join(this.projectsDirectory, fileNameFor(projectId));
  }

  private readRecord(projectId: string): CanonicalProjectRecord | null {
    const path = this.pathFor(projectId);
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, 'utf8')) as CanonicalProjectRecord;
  }

  /** Write through a temporary file so a crash never leaves a half-written project. */
  private writeAtomic(path: string, contents: string): void {
    const temporary = `${path}.${String(process.pid)}.tmp`;
    writeFileSync(temporary, contents, 'utf8');
    renameSync(temporary, path);
  }

  private readMemberships(): Record<string, 'owner' | 'editor' | 'viewer'> {
    if (!existsSync(this.membershipFile)) return {};
    try {
      return JSON.parse(readFileSync(this.membershipFile, 'utf8')) as Record<
        string,
        'owner' | 'editor' | 'viewer'
      >;
    } catch {
      // A damaged membership index must not make existing projects unreachable;
      // the desktop owner is re-established the next time a project is created.
      return {};
    }
  }

  private writeMemberships(memberships: Record<string, 'owner' | 'editor' | 'viewer'>): void {
    this.writeAtomic(this.membershipFile, JSON.stringify(memberships, null, 2));
  }

  public async read(
    projectId: string,
  ): Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>> {
    try {
      if (!safeProjectId(projectId)) return failure('The canonical project id is invalid.');
      return { ok: true, value: this.readRecord(projectId) };
    } catch (error) {
      return failure(error instanceof Error ? error.message : 'The project could not be read.');
    }
  }

  public async persist(
    record: CanonicalProjectRecord,
    options?: ProjectRepositoryPersistOptions,
  ): Promise<ProjectRepositoryResult<true>> {
    try {
      const projectId = record.project.projectId;
      if (!safeProjectId(projectId)) return failure('The canonical project id is invalid.');
      const current = this.readRecord(projectId);
      if (options !== undefined) {
        if (
          current === null ||
          current.project.revision !== options.expectedRevision ||
          canonicalProjectFingerprint(current) !== options.expectedFingerprint ||
          (options.expectedCanonicalRecord !== undefined &&
            canonicalProjectRecordFingerprint(current) !==
              canonicalProjectRecordFingerprint(options.expectedCanonicalRecord)) ||
          (record.project.revision !== current.project.revision &&
            record.project.revision !== current.project.revision + 1)
        )
          return conflict('The local project changed concurrently.');
      }
      this.writeAtomic(this.pathFor(projectId), JSON.stringify(record));
      return { ok: true, value: true };
    } catch (error) {
      return failure(error instanceof Error ? error.message : 'The project could not be saved.');
    }
  }

  public async createProjectWithOwner(
    record: CanonicalProjectRecord,
    ownerSubject: string,
  ): Promise<ProjectRepositoryResult<true>> {
    try {
      const projectId = record.project.projectId;
      if (!safeProjectId(projectId) || ownerSubject.trim().length === 0)
        return failure('The project and owner identities are required.');
      if (this.readRecord(projectId) !== null) return conflict('The project already exists.');
      this.writeAtomic(this.pathFor(projectId), JSON.stringify(record));
      const memberships = this.readMemberships();
      memberships[membershipKey(projectId, ownerSubject)] = 'owner';
      this.writeMemberships(memberships);
      return { ok: true, value: true };
    } catch (error) {
      return failure(error instanceof Error ? error.message : 'The project could not be created.');
    }
  }

  public async projectRole(
    projectId: string,
    userSubject: string,
  ): Promise<'owner' | 'editor' | 'viewer' | null> {
    return this.readMemberships()[membershipKey(projectId, userSubject)] ?? null;
  }

  public async listProjects(userSubject: string): Promise<readonly string[]> {
    const suffix = ` ${userSubject}`;
    return Object.keys(this.readMemberships())
      .filter((key) => key.endsWith(suffix))
      .map((key) => key.slice(0, key.length - suffix.length))
      .sort();
  }

  public async deleteProject(projectId: string): Promise<ProjectRepositoryResult<true>> {
    try {
      if (!safeProjectId(projectId)) return failure('The canonical project id is invalid.');
      const path = this.pathFor(projectId);
      if (existsSync(path)) rmSync(path);
      const memberships = this.readMemberships();
      const prefix = `${projectId} `;
      let changed = false;
      for (const key of Object.keys(memberships))
        if (key.startsWith(prefix)) {
          delete memberships[key];
          changed = true;
        }
      if (changed) this.writeMemberships(memberships);
      return { ok: true, value: true };
    } catch (error) {
      return failure(error instanceof Error ? error.message : 'The project could not be deleted.');
    }
  }

  /**
   * Records ownership for a project this host already stores.
   *
   * A host that owns its data directory opens a project the moment it is
   * addressed, which persists the record before any ownership is written.
   * Without this the project would exist on disk but never appear in the
   * person's own project list.
   */
  public ensureOwner(projectId: string, ownerSubject: string): void {
    if (!safeProjectId(projectId) || ownerSubject.trim().length === 0) return;
    const memberships = this.readMemberships();
    const key = membershipKey(projectId, ownerSubject);
    if (memberships[key] === 'owner') return;
    memberships[key] = 'owner';
    this.writeMemberships(memberships);
  }

  /** Every project document present on disk, regardless of membership. */
  public storedProjectIds(): readonly string[] {
    if (!existsSync(this.projectsDirectory)) return [];
    return readdirSync(this.projectsDirectory)
      .filter((name) => name.endsWith('.json'))
      .map((name) => decodeURIComponent(name.slice(0, -'.json'.length)))
      .sort();
  }

  public async bindEveSession(
    sessionId: string,
    binding: EveSessionBinding,
  ): Promise<ProjectRepositoryResult<true>> {
    if (
      sessionId.trim().length === 0 ||
      binding.projectId.trim().length === 0 ||
      binding.principalSubject.trim().length === 0
    )
      return failure('The Eve session and project identities are required.');
    const existing = this.eveBindings.get(sessionId);
    if (existing !== undefined) {
      if (existing.projectId !== binding.projectId)
        return conflict('The Eve session is bound to another project.');
      if (existing.principalSubject !== binding.principalSubject)
        return conflict('The Eve session is bound to another user.');
    }
    this.eveBindings.set(sessionId, structuredClone(binding));
    return { ok: true, value: true };
  }

  public async updateEveSessionBinding(
    sessionId: string,
    update: EveSessionBindingUpdate,
  ): Promise<ProjectRepositoryResult<true>> {
    const existing = this.eveBindings.get(sessionId);
    if (existing === undefined || existing.messageId !== update.messageId)
      return { ok: false, error: { code: 'NOT_FOUND', message: 'The Eve session is not bound.' } };
    this.eveBindings.set(sessionId, structuredClone({ ...existing, ...update }));
    return { ok: true, value: true };
  }

  public async eveBindingFor(
    sessionId: string,
  ): Promise<ProjectRepositoryResult<EveSessionBinding | null>> {
    const binding = this.eveBindings.get(sessionId);
    return { ok: true, value: binding === undefined ? null : structuredClone(binding) };
  }

  public async acquireProductPalTurn(
    lease: ProductPalTurnLease,
  ): Promise<ProjectRepositoryResult<ProductPalTurnLease>> {
    if (
      lease.turnId.trim().length === 0 ||
      lease.projectId.trim().length === 0 ||
      lease.principalSubject.trim().length === 0 ||
      lease.eveSessionId.trim().length === 0 ||
      !isArena(lease.arena) ||
      !Number.isSafeInteger(lease.expectedWorkingRevision) ||
      lease.expectedWorkingRevision < 0 ||
      lease.status !== 'active' ||
      lease.startedAt.trim().length === 0 ||
      lease.updatedAt.trim().length === 0
    )
      return failure('The Product Pal turn lease is invalid.');
    const key = membershipKey(lease.projectId, lease.turnId);
    const existing = this.turnLeases.get(key);
    if (existing !== undefined) {
      if (
        existing.projectId !== lease.projectId ||
        existing.principalSubject !== lease.principalSubject ||
        existing.eveSessionId !== lease.eveSessionId ||
        existing.arena !== lease.arena ||
        existing.expectedWorkingRevision !== lease.expectedWorkingRevision
      )
        return conflict('The Product Pal turn identity is already bound.');
      if (existing.status !== 'active')
        return conflict('The Product Pal turn has already finished.');
      return { ok: true, value: structuredClone(existing) };
    }
    const active = [...this.turnLeases.values()].find(
      (candidate) => candidate.projectId === lease.projectId && candidate.status === 'active',
    );
    if (active !== undefined) {
      const age = Date.parse(lease.startedAt) - Date.parse(active.startedAt);
      if (!(age >= PRODUCT_PAL_TURN_LEASE_MS))
        return conflict('Another Product Pal turn is already active.');
      this.turnLeases.set(membershipKey(active.projectId, active.turnId), {
        ...active,
        status: 'failed',
        updatedAt: lease.startedAt,
      });
    }
    this.turnLeases.set(key, structuredClone(lease));
    return { ok: true, value: structuredClone(lease) };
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
      (status !== 'completed' && status !== 'cancelled' && status !== 'failed') ||
      updatedAt.trim().length === 0
    )
      return failure('The Product Pal turn completion is invalid.');
    const key = membershipKey(projectId, turnId);
    const existing = this.turnLeases.get(key);
    if (
      existing === undefined ||
      (principalSubject !== undefined && existing.principalSubject !== principalSubject)
    )
      return { ok: true, value: null };
    if (existing.status !== 'active') {
      if (existing.status === status) return { ok: true, value: structuredClone(existing) };
      return conflict('The Product Pal turn has already finished.');
    }
    const updated = { ...existing, status, updatedAt };
    this.turnLeases.set(key, updated);
    return { ok: true, value: structuredClone(updated) };
  }

  public async activeProductPalTurnForProject(
    projectId: string,
  ): Promise<ProjectRepositoryResult<ProductPalTurnLease | null>> {
    const active = [...this.turnLeases.values()].find(
      (candidate) => candidate.projectId === projectId && candidate.status === 'active',
    );
    return { ok: true, value: active === undefined ? null : structuredClone(active) };
  }

  public async activeProductPalTurnForSession(
    eveSessionId: string,
  ): Promise<ProjectRepositoryResult<ProductPalTurnLease | null>> {
    const active = [...this.turnLeases.values()].find(
      (candidate) => candidate.eveSessionId === eveSessionId && candidate.status === 'active',
    );
    return { ok: true, value: active === undefined ? null : structuredClone(active) };
  }
}
