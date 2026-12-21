import { PRODUCT_PAL_TURN_LEASE_MS } from '@vibeproductpal/application';
import type {
  CanonicalProjectRecord,
  EveSessionBinding,
  EveSessionBindingRepository,
  ProjectAuthorityRepository,
  ProjectRepository,
  ProjectRepositoryPersistOptions,
  ProjectRepositoryResult,
  ProductPalTurnLease,
  ProductPalTurnLeaseRepository,
  ProductPalTurnLeaseStatus,
} from '@vibeproductpal/application';
import {
  canonicalProjectFingerprint,
  canonicalProjectRecordFingerprint,
  type EveSessionBindingUpdate,
} from '@vibeproductpal/application';
import { createProject, isArena, type Arena, type JsonValue } from '@vibeproductpal/domain';
import { createWebBootstrapRecord } from './project-bootstrap';

const DEV_IDENTITY = 'gate3-local';

export const DEVELOPMENT_IDENTITY_HEADER = 'x-vpp-dev-identity';
export const DEVELOPMENT_IDENTITY_VALUE = DEV_IDENTITY;

const repositoryFailure = <T>(message: string): ProjectRepositoryResult<T> => ({
  ok: false,
  error: { code: 'STORAGE_FAILURE', message },
});

const isDevelopmentEnvironment = (): boolean =>
  process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

/**
 * Gate 3 only: an in-process repository for deterministic local browser work.
 * It is deliberately not a durable authority and is never valid in production.
 */
export class DevelopmentProjectRepository
  implements
    ProjectRepository,
    ProjectAuthorityRepository,
    EveSessionBindingRepository,
    ProductPalTurnLeaseRepository
{
  private readonly records = new Map<string, CanonicalProjectRecord>();
  private readonly memberships = new Map<string, 'owner' | 'editor' | 'viewer'>();
  private readonly eveBindings = new Map<string, EveSessionBinding>();
  private readonly productPalTurnLeases = new Map<string, ProductPalTurnLease>();

  private assertAllowed(): void {
    if (!isDevelopmentEnvironment())
      throw new Error('DEV_REPOSITORY_DISABLED: hosted production requires Gate 4 authority.');
  }

  public async read(
    projectId: string,
  ): Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>> {
    this.assertAllowed();
    const value = this.records.get(projectId);
    return { ok: true, value: value === undefined ? null : structuredClone(value) };
  }

  public async persist(
    record: CanonicalProjectRecord,
    options?: ProjectRepositoryPersistOptions,
  ): Promise<ProjectRepositoryResult<true>> {
    try {
      this.assertAllowed();
      if (record.project.projectId.trim().length === 0)
        return repositoryFailure('The canonical project id is required.');
      const current = this.records.get(record.project.projectId);
      if (options !== undefined) {
        if (
          current === undefined ||
          current.project.revision !== options.expectedRevision ||
          canonicalProjectFingerprint(current) !== options.expectedFingerprint ||
          (options.expectedCanonicalRecord !== undefined &&
            canonicalProjectRecordFingerprint(current) !==
              canonicalProjectRecordFingerprint(options.expectedCanonicalRecord)) ||
          (record.project.revision !== current.project.revision &&
            record.project.revision !== current.project.revision + 1)
        )
          return {
            ok: false,
            error: { code: 'CONFLICT', message: 'The development project changed concurrently.' },
          };
      }
      this.records.set(record.project.projectId, structuredClone(record));
      return { ok: true, value: true };
    } catch (error) {
      return repositoryFailure(
        error instanceof Error ? error.message : 'The development repository is disabled.',
      );
    }
  }

  public seed(projectId: string, now: string): void {
    this.assertAllowed();
    if (!this.records.has(projectId)) {
      this.records.set(projectId, seedRecord(projectId, now));
      this.memberships.set(`${projectId}\u0000${DEV_IDENTITY}`, 'owner');
    }
  }

  public clear(): void {
    this.assertAllowed();
    this.records.clear();
    this.memberships.clear();
    this.eveBindings.clear();
    this.productPalTurnLeases.clear();
  }

  public clearEveSessionBindings(): void {
    if (isDevelopmentEnvironment()) this.eveBindings.clear();
  }

  public clearProductPalTurnLeases(): void {
    if (isDevelopmentEnvironment()) this.productPalTurnLeases.clear();
  }

  public async createProjectWithOwner(
    record: CanonicalProjectRecord,
    ownerSubject: string,
  ): Promise<ProjectRepositoryResult<true>> {
    this.assertAllowed();
    const projectId = record.project.projectId;
    if (projectId.trim().length === 0 || ownerSubject.trim().length === 0)
      return repositoryFailure('The project and owner identities are required.');
    if (this.records.has(projectId))
      return { ok: false, error: { code: 'CONFLICT', message: 'The project already exists.' } };
    this.records.set(projectId, structuredClone(record));
    this.memberships.set(`${projectId}\u0000${ownerSubject}`, 'owner');
    return { ok: true, value: true };
  }

  public async projectRole(
    projectId: string,
    userSubject: string,
  ): Promise<'owner' | 'editor' | 'viewer' | null> {
    this.assertAllowed();
    return this.memberships.get(`${projectId}\u0000${userSubject}`) ?? null;
  }

  public async listProjects(userSubject: string): Promise<readonly string[]> {
    this.assertAllowed();
    return [...this.memberships.keys()]
      .filter((key) => key.endsWith(`\u0000${userSubject}`))
      .map((key) => key.slice(0, key.indexOf('\u0000')))
      .sort();
  }

  public async deleteProject(projectId: string): Promise<ProjectRepositoryResult<true>> {
    this.assertAllowed();
    this.records.delete(projectId);
    for (const key of [...this.memberships.keys()])
      if (key.startsWith(`${projectId}\u0000`)) this.memberships.delete(key);
    return { ok: true, value: true };
  }

  public async bindEveSession(
    sessionId: string,
    binding: EveSessionBinding,
  ): Promise<ProjectRepositoryResult<true>> {
    try {
      this.assertAllowed();
      if (
        sessionId.trim().length === 0 ||
        binding.projectId.trim().length === 0 ||
        binding.principalSubject.trim().length === 0
      )
        return repositoryFailure('The Eve session and project identities are required.');
      const existing = this.eveBindings.get(sessionId);
      if (existing !== undefined) {
        if (existing.projectId !== binding.projectId)
          return {
            ok: false,
            error: { code: 'CONFLICT', message: 'The Eve session is bound to another project.' },
          };
        if (existing.principalSubject !== binding.principalSubject)
          return {
            ok: false,
            error: { code: 'CONFLICT', message: 'The Eve session is bound to another user.' },
          };
      }
      this.eveBindings.set(sessionId, structuredClone(binding));
      return { ok: true, value: true };
    } catch (error) {
      return repositoryFailure(
        error instanceof Error ? error.message : 'The development repository is disabled.',
      );
    }
  }

  public async updateEveSessionBinding(
    sessionId: string,
    update: EveSessionBindingUpdate,
  ): Promise<ProjectRepositoryResult<true>> {
    try {
      this.assertAllowed();
      const existing = this.eveBindings.get(sessionId);
      if (existing === undefined || existing.messageId !== update.messageId)
        return {
          ok: false,
          error: { code: 'NOT_FOUND', message: 'The Eve session is not bound.' },
        };
      this.eveBindings.set(sessionId, structuredClone({ ...existing, ...update }));
      return { ok: true, value: true };
    } catch (error) {
      return repositoryFailure(
        error instanceof Error ? error.message : 'The development repository is disabled.',
      );
    }
  }

  public async eveBindingFor(
    sessionId: string,
  ): Promise<ProjectRepositoryResult<EveSessionBinding | null>> {
    try {
      this.assertAllowed();
      const binding = this.eveBindings.get(sessionId);
      return { ok: true, value: binding === undefined ? null : structuredClone(binding) };
    } catch (error) {
      return repositoryFailure(
        error instanceof Error ? error.message : 'The development repository is disabled.',
      );
    }
  }

  public async acquireProductPalTurn(
    lease: ProductPalTurnLease,
  ): Promise<ProjectRepositoryResult<ProductPalTurnLease>> {
    try {
      this.assertAllowed();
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
        return repositoryFailure('The Product Pal turn lease is invalid.');
      const key = `${lease.projectId}\u0000${lease.turnId}`;
      const existing = this.productPalTurnLeases.get(key);
      if (existing !== undefined) {
        if (
          existing.projectId !== lease.projectId ||
          existing.principalSubject !== lease.principalSubject ||
          existing.eveSessionId !== lease.eveSessionId ||
          existing.arena !== lease.arena ||
          existing.expectedWorkingRevision !== lease.expectedWorkingRevision
        )
          return {
            ok: false,
            error: { code: 'CONFLICT', message: 'The Product Pal turn identity is already bound.' },
          };
        if (existing.status !== 'active')
          return {
            ok: false,
            error: { code: 'CONFLICT', message: 'The Product Pal turn has already finished.' },
          };
        return { ok: true, value: structuredClone(existing) };
      }
      const active = [...this.productPalTurnLeases.values()].find(
        (candidate) => candidate.projectId === lease.projectId && candidate.status === 'active',
      );
      if (active !== undefined) {
        const age = Date.parse(lease.startedAt) - Date.parse(active.startedAt);
        if (!(age >= PRODUCT_PAL_TURN_LEASE_MS))
          return {
            ok: false,
            error: { code: 'CONFLICT', message: 'Another Product Pal turn is already active.' },
          };
        this.productPalTurnLeases.set(`${active.projectId}\u0000${active.turnId}`, {
          ...active,
          status: 'failed',
          updatedAt: lease.startedAt,
        });
      }
      this.productPalTurnLeases.set(key, structuredClone(lease));
      return { ok: true, value: structuredClone(lease) };
    } catch (error) {
      return repositoryFailure(
        error instanceof Error ? error.message : 'The development repository is disabled.',
      );
    }
  }

  public async finishProductPalTurn(
    projectId: string,
    turnId: string,
    status: Exclude<ProductPalTurnLeaseStatus, 'active'>,
    updatedAt: string,
    principalSubject?: string,
  ): Promise<ProjectRepositoryResult<ProductPalTurnLease | null>> {
    try {
      this.assertAllowed();
      if (
        projectId.trim().length === 0 ||
        turnId.trim().length === 0 ||
        (status !== 'completed' && status !== 'cancelled' && status !== 'failed') ||
        updatedAt.trim().length === 0
      )
        return repositoryFailure('The Product Pal turn completion is invalid.');
      const key = `${projectId}\u0000${turnId}`;
      const existing = this.productPalTurnLeases.get(key);
      if (
        existing === undefined ||
        (principalSubject !== undefined && existing.principalSubject !== principalSubject)
      )
        return { ok: true, value: null };
      if (existing.status !== 'active') {
        if (existing.status === status) return { ok: true, value: structuredClone(existing) };
        return {
          ok: false,
          error: { code: 'CONFLICT', message: 'The Product Pal turn has already finished.' },
        };
      }
      const updated = { ...existing, status, updatedAt };
      this.productPalTurnLeases.set(key, updated);
      return { ok: true, value: structuredClone(updated) };
    } catch (error) {
      return repositoryFailure(
        error instanceof Error ? error.message : 'The development repository is disabled.',
      );
    }
  }

  public async activeProductPalTurnForProject(
    projectId: string,
  ): Promise<ProjectRepositoryResult<ProductPalTurnLease | null>> {
    try {
      this.assertAllowed();
      const active = [...this.productPalTurnLeases.values()].find(
        (candidate) => candidate.projectId === projectId && candidate.status === 'active',
      );
      return { ok: true, value: active === undefined ? null : structuredClone(active) };
    } catch (error) {
      return repositoryFailure(
        error instanceof Error ? error.message : 'The development repository is disabled.',
      );
    }
  }

  public async activeProductPalTurnForSession(
    eveSessionId: string,
  ): Promise<ProjectRepositoryResult<ProductPalTurnLease | null>> {
    try {
      this.assertAllowed();
      const active = [...this.productPalTurnLeases.values()].find(
        (candidate) => candidate.eveSessionId === eveSessionId && candidate.status === 'active',
      );
      return { ok: true, value: active === undefined ? null : structuredClone(active) };
    } catch (error) {
      return repositoryFailure(
        error instanceof Error ? error.message : 'The development repository is disabled.',
      );
    }
  }
}

const seedRecord = (projectId: string, now: string): CanonicalProjectRecord =>
  createWebBootstrapRecord(
    {
      project: createProject(projectId, now),
      artifacts: { brainstorm: null, system: null, design: null, product: null, export: null },
      history: [],
    },
    now,
    'gate3-development-seed',
  ) as CanonicalProjectRecord;
