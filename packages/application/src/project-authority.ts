import type { CanonicalProjectRecord, ProjectRepositoryResult } from './canonical-project-service';
import type { Arena } from '@vibeproductpal/domain';

export type ProjectRole = 'owner' | 'editor' | 'viewer';

/** Durable ownership record connecting an Eve runtime session to one VPP project. */
export interface EveSessionBinding {
  readonly projectId: string;
  readonly principalSubject: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  readonly messageId: string;
  readonly boundAt: string;
}

export type EveSessionBindingUpdate = Pick<
  EveSessionBinding,
  'arena' | 'expectedWorkingRevision' | 'boundAt' | 'messageId'
>;

/** Persistence seam used by both the web authority and the Eve channel guard. */
export interface EveSessionBindingRepository {
  readonly bindEveSession: (
    sessionId: string,
    binding: EveSessionBinding,
  ) => Promise<ProjectRepositoryResult<true>>;
  readonly updateEveSessionBinding: (
    sessionId: string,
    update: EveSessionBindingUpdate,
  ) => Promise<ProjectRepositoryResult<true>>;
  readonly eveBindingFor: (
    sessionId: string,
  ) => Promise<ProjectRepositoryResult<EveSessionBinding | null>>;
}

// Longer than the browser's turn and startup deadlines combined.
export const PRODUCT_PAL_TURN_LEASE_MS = 7 * 60_000;

export type ProductPalTurnLeaseStatus = 'active' | 'completed' | 'cancelled' | 'failed';

/** Durable one-writer lease for a Product Pal user turn. */
export interface ProductPalTurnLease {
  readonly turnId: string;
  readonly projectId: string;
  readonly principalSubject: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  /** Eve session id doubles as the runtime generation; replacement creates a new id. */
  readonly eveSessionId: string;
  readonly status: ProductPalTurnLeaseStatus;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export interface ProductPalTurnLeaseRepository {
  readonly acquireProductPalTurn: (
    lease: ProductPalTurnLease,
  ) => Promise<ProjectRepositoryResult<ProductPalTurnLease>>;
  readonly finishProductPalTurn: (
    projectId: string,
    turnId: string,
    status: Exclude<ProductPalTurnLeaseStatus, 'active'>,
    updatedAt: string,
    principalSubject?: string,
  ) => Promise<ProjectRepositoryResult<ProductPalTurnLease | null>>;
  readonly activeProductPalTurnForProject: (
    projectId: string,
  ) => Promise<ProjectRepositoryResult<ProductPalTurnLease | null>>;
  readonly activeProductPalTurnForSession: (
    eveSessionId: string,
  ) => Promise<ProjectRepositoryResult<ProductPalTurnLease | null>>;
}

/** The only user identity shape allowed to cross from infrastructure into VPP application code. */
export interface AuthenticatedPrincipal {
  readonly subject: string;
  readonly email?: string;
  readonly name?: string;
}

/** Minimal membership seam; Better Auth types must not cross it. */
export interface ProjectAuthorityRepository {
  readonly createProjectWithOwner: (
    record: CanonicalProjectRecord,
    ownerSubject: string,
  ) => Promise<ProjectRepositoryResult<true>>;
  readonly projectRole: (projectId: string, userSubject: string) => Promise<ProjectRole | null>;
  readonly listProjects: (userSubject: string) => Promise<readonly string[]>;
  /**
   * Removes a project and every membership of it, permanently.
   *
   * Deleting is the one project action that cannot be undone, so it is a
   * distinct operation rather than a flag: putting a project away is archiving,
   * and archiving travels with the canonical record.
   */
  readonly deleteProject: (projectId: string) => Promise<ProjectRepositoryResult<true>>;
}

export class ProjectAuthorityService {
  public constructor(private readonly repository: ProjectAuthorityRepository) {}

  public createProject = async (
    record: CanonicalProjectRecord,
    owner: AuthenticatedPrincipal,
  ): Promise<ProjectRepositoryResult<true>> => {
    if (owner.subject.trim().length === 0)
      return {
        ok: false,
        error: { code: 'INVALID_DATA', message: 'An authenticated project owner is required.' },
      };
    return this.repository.createProjectWithOwner(record, owner.subject);
  };

  public roleFor = async (
    projectId: string,
    principal: AuthenticatedPrincipal,
  ): Promise<ProjectRole | null> => {
    if (projectId.trim().length === 0 || principal.subject.trim().length === 0) return null;
    return this.repository.projectRole(projectId, principal.subject);
  };

  public listFor = async (principal: AuthenticatedPrincipal): Promise<readonly string[]> => {
    if (principal.subject.trim().length === 0) return [];
    return this.repository.listProjects(principal.subject);
  };
}
