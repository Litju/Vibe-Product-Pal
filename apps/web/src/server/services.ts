import {
  CanonicalProjectService,
  ProductPalMemoryServiceV1,
  ProjectAuthorityService,
  ProjectDirectoryService,
  PrototypeApplicationService,
  SemanticApplicationService,
  canonicalProjectFingerprint,
  workspaceFingerprintFor,
  type CanonicalProjectRecord,
  type EveSessionBinding,
  type EveSessionBindingRepository,
  type EveSessionBindingUpdate,
  type ProjectRepositoryResult,
  type ProjectSummary,
  type ProjectAuthorityRepository,
  type ProjectRepository,
  type ProductPalTurnLease,
  type ProductPalTurnLeaseRepository,
  type ProductPalTurnLeaseStatus,
  type SemanticApplicationError,
} from '@vibeproductpal/application';
import { FailClosedExecutionSandboxPort } from '@vibeproductpal/infrastructure/fail-closed-execution-sandbox';
import {
  createVercelSandboxFactory,
  RemoteProductionSandboxBackend,
  type VercelSandboxCredentials,
} from '@vibeproductpal/infrastructure/vercel-sandbox-adapter';
import { parseProductPrototypeArtifact } from '@vibeproductpal/contracts';
import { type Arena, type JsonValue } from '@vibeproductpal/domain';
import { createWebBootstrapCanonicalRecord, isPristineWebProject } from './project-bootstrap';
import { serverPlatform, webDevelopmentRepository } from './platform';

const fixedNow = (): string => process.env.VPP_WEB_FIXED_TIME?.trim() || new Date().toISOString();

const remoteCredentials = (requestOidcToken?: string): VercelSandboxCredentials | null => {
  const token =
    requestOidcToken?.trim() ||
    process.env.VERCEL_OIDC_TOKEN ||
    process.env.VERCEL_TOKEN ||
    process.env.VERCEL_SANDBOX_TOKEN;
  const teamId = process.env.VERCEL_TEAM_ID;
  const projectId = process.env.VERCEL_PROJECT_ID;
  return token !== undefined && teamId !== undefined && projectId !== undefined
    ? { token, teamId, projectId }
    : null;
};

const makeExecutionPort = (requestOidcToken?: string) => {
  // Where prototype source runs is a host concern, so the active platform
  // answers it when it has an answer of its own.
  const hostSandbox = serverPlatform().executionSandbox?.();
  if (hostSandbox !== undefined) return hostSandbox;
  const credentials = remoteCredentials(requestOidcToken);
  return credentials === null && process.env.VERCEL !== '1'
    ? new FailClosedExecutionSandboxPort()
    : new RemoteProductionSandboxBackend(createVercelSandboxFactory(credentials ?? undefined));
};

export interface WebWorkspaceResponse {
  readonly project: CanonicalProjectRecord['project'];
  readonly arena: Arena;
  readonly canonicalRevision: number;
  readonly workingRevision: number;
  readonly workspaceFingerprint: string;
  readonly sourceFingerprint?: string;
  readonly artifact: JsonValue | null;
}

export interface WebMutationError {
  readonly success: false;
  readonly error: SemanticApplicationError | { readonly code: string; readonly message: string };
}

type WebAuthorityRepository = ProjectRepository &
  ProjectAuthorityRepository &
  EveSessionBindingRepository &
  ProductPalTurnLeaseRepository;

/**
 * Canonical storage authority for whichever host is running. The application
 * services below are constructed against this one seam, so a command means the
 * same thing in the browser and on the desktop; only the adapter differs.
 */
export const webRepository: WebAuthorityRepository = {
  read: (...args) => serverPlatform().repository.read(...args),
  persist: (...args) => serverPlatform().repository.persist(...args),
  createProjectWithOwner: (...args) => serverPlatform().repository.createProjectWithOwner(...args),
  projectRole: (...args) => serverPlatform().repository.projectRole(...args),
  listProjects: (...args) => serverPlatform().repository.listProjects(...args),
  deleteProject: (...args) => serverPlatform().repository.deleteProject(...args),
  bindEveSession: (...args) => serverPlatform().repository.bindEveSession(...args),
  updateEveSessionBinding: (...args) =>
    serverPlatform().repository.updateEveSessionBinding(...args),
  eveBindingFor: (...args) => serverPlatform().repository.eveBindingFor(...args),
  acquireProductPalTurn: (...args) => serverPlatform().repository.acquireProductPalTurn(...args),
  finishProductPalTurn: (...args) => serverPlatform().repository.finishProductPalTurn(...args),
  activeProductPalTurnForProject: (...args) =>
    serverPlatform().repository.activeProductPalTurnForProject(...args),
  activeProductPalTurnForSession: (...args) =>
    serverPlatform().repository.activeProductPalTurnForSession(...args),
};
export const productPalMemory = new ProductPalMemoryServiceV1({ now: fixedNow });
export const projectAuthorityService = new ProjectAuthorityService(webRepository);
/**
 * The person's own list of projects: what each one is called, how far it got,
 * and the few things they can do to one from outside it. It reads through the
 * same repository every host already uses, so both hosts agree.
 */
export const projectDirectoryService = new ProjectDirectoryService(webRepository, {
  now: fixedNow,
});
export const canonicalProjectService = new CanonicalProjectService(webRepository, {
  now: fixedNow,
  createProductPal: (projectId) => productPalMemory.create(projectId),
});
export const semanticApplicationService = new SemanticApplicationService(canonicalProjectService, {
  now: fixedNow,
});
/**
 * The default prototype runtime service, constructed on first use so the active
 * platform -- and therefore the execution port it supplies -- is resolved by a
 * request rather than by module load order.
 */
let defaultPrototypeService: PrototypeApplicationService | undefined;
const prototypeService = (): PrototypeApplicationService =>
  (defaultPrototypeService ??= new PrototypeApplicationService(
    canonicalProjectService,
    makeExecutionPort(),
    { now: fixedNow },
  ));

// Vercel Functions receive the short-lived OIDC token on each request rather
// than in process.env. Keep one runtime service per token so a remote sandbox
// session remains available across the callback requests that use it.
const requestPrototypeServices = new Map<string, PrototypeApplicationService>();

export const prototypeApplicationServiceForRequest = (
  requestOidcToken?: string,
): PrototypeApplicationService => {
  const token = requestOidcToken?.trim();
  if (token === undefined || token.length === 0) return prototypeService();
  const existing = requestPrototypeServices.get(token);
  if (existing !== undefined) return existing;
  const service = new PrototypeApplicationService(
    canonicalProjectService,
    makeExecutionPort(token),
    { now: fixedNow },
  );
  requestPrototypeServices.set(token, service);
  if (requestPrototypeServices.size > 4) {
    const oldest = requestPrototypeServices.keys().next().value;
    if (typeof oldest === 'string') requestPrototypeServices.delete(oldest);
  }
  return service;
};

const migratePristineProductionProject = async (
  record: CanonicalProjectRecord,
): Promise<CanonicalProjectRecord> => {
  if (!isPristineWebProject(record)) return record;

  const bootstrapped = createWebBootstrapCanonicalRecord(
    record,
    fixedNow(),
    'web-project-bootstrap',
  );
  const persisted = await webRepository.persist(bootstrapped, {
    expectedRevision: record.project.revision,
    expectedFingerprint: canonicalProjectFingerprint(record),
    expectedCanonicalRecord: record,
  });
  if (persisted.ok) return bootstrapped;

  // A concurrent first write wins. Re-read instead of overwriting it or
  // turning a harmless race into a false successful bootstrap.
  const latest = await canonicalProjectService.read(record.project.projectId);
  if (latest.ok && latest.value !== null && !isPristineWebProject(latest.value))
    return latest.value;
  throw new Error(`PROJECT_BOOTSTRAP_CONFLICT: ${persisted.error.message}`);
};

export const openWebProject = async (projectId: string): Promise<CanonicalProjectRecord> => {
  const platform = serverPlatform();
  if (platform.id === 'web' && process.env.NODE_ENV !== 'production')
    webDevelopmentRepository.seed(projectId, fixedNow());
  if (!platform.opensProjectsOnDemand) {
    const existing = await canonicalProjectService.read(projectId);
    if (!existing.ok) throw new Error(`${existing.error.code}: ${existing.error.message}`);
    if (existing.value === null) throw new Error('PROJECT_NOT_FOUND');
    return migratePristineProductionProject(existing.value);
  }
  // The desktop host owns its data directory, so a first reference to a project
  // opens it through the same canonical bootstrap the browser uses locally.
  const opened = await canonicalProjectService.open(projectId);
  if (!opened.ok) throw new Error(`${opened.error.code}: ${opened.error.message}`);
  const record = await migratePristineProductionProject(opened.value);
  platform.ensureProjectOwner?.(record.project.projectId);
  return record;
};

export const createWebProject = async (
  projectId: string,
  ownerSubject: string,
): Promise<CanonicalProjectRecord> => {
  const now = fixedNow();
  const created = await projectAuthorityService.createProject(
    createWebBootstrapCanonicalRecord(
      canonicalProjectService.create(projectId),
      now,
      'web-project-bootstrap',
    ),
    { subject: ownerSubject },
  );
  if (!created.ok) throw new Error(`${created.error.code}: ${created.error.message}`);
  const opened = await canonicalProjectService.read(projectId);
  if (!opened.ok || opened.value === null)
    throw new Error(opened.ok ? 'PROJECT_NOT_FOUND' : opened.error.message);
  return opened.value;
};

export const listWebProjects = async (ownerSubject: string): Promise<readonly string[]> =>
  projectAuthorityService.listFor({ subject: ownerSubject });

export const listWebProjectSummaries = async (
  ownerSubject: string,
): Promise<readonly ProjectSummary[]> => projectDirectoryService.listFor({ subject: ownerSubject });

export const readWebProject = async (projectId: string): Promise<CanonicalProjectRecord> => {
  const record = await openWebProject(projectId);
  return record;
};

export const workspaceFor = async (
  projectId: string,
  arena: Arena,
): Promise<WebWorkspaceResponse> => {
  const record = await readWebProject(projectId);
  const area = record.project.arenas[arena];
  const artifact = area.workingState?.payload ?? null;
  const prototype = arena === 'Product' ? parseProductPrototypeArtifact(artifact) : null;
  const files = prototype?.ok === true ? prototype.value.source?.files : undefined;
  return {
    project: record.project,
    arena,
    canonicalRevision: record.project.revision,
    workingRevision: area.workingRevision,
    workspaceFingerprint: canonicalProjectFingerprint(record),
    ...(files === undefined ? {} : { sourceFingerprint: workspaceFingerprintFor(files) }),
    artifact,
  };
};

export const projectFingerprintFor = (record: CanonicalProjectRecord): string =>
  canonicalProjectFingerprint(record);

export const resetWebDevelopmentState = (): void => {
  webDevelopmentRepository.clear();
};

export const bindEveSession = async (
  sessionId: string,
  binding: EveSessionBinding,
): Promise<void> => {
  if (sessionId.trim().length === 0) throw new Error('EVE_SESSION_ID_REQUIRED');
  const existing = await webRepository.eveBindingFor(sessionId);
  if (!existing.ok) throw new Error(`EVE_SESSION_LOOKUP_FAILED: ${existing.error.message}`);
  if (existing.value !== null) {
    if (existing.value.projectId !== binding.projectId)
      throw new Error('EVE_SESSION_PROJECT_CONFLICT: The Eve session is bound to another project.');
    if (existing.value.principalSubject !== binding.principalSubject)
      throw new Error('EVE_SESSION_PRINCIPAL_CONFLICT: The Eve session is bound to another user.');
  }
  // A single Eve session cannot run two turns at once, so an active lease still
  // held by this session and project belongs to a turn that has already ended —
  // its completion was never recorded, or was recorded under a different turn id.
  // Reclaiming it here keeps a conversation alive instead of deadlocking every
  // turn after the first. A lease held by a *different* session still conflicts.
  const stranded = await webRepository.activeProductPalTurnForProject(binding.projectId);
  if (
    stranded.ok &&
    stranded.value !== null &&
    stranded.value.turnId !== binding.messageId &&
    stranded.value.eveSessionId === sessionId &&
    stranded.value.principalSubject === binding.principalSubject
  )
    await webRepository.finishProductPalTurn(
      binding.projectId,
      stranded.value.turnId,
      'completed',
      fixedNow(),
    );
  const lease = await webRepository.acquireProductPalTurn({
    turnId: binding.messageId,
    projectId: binding.projectId,
    principalSubject: binding.principalSubject,
    arena: binding.arena,
    expectedWorkingRevision: binding.expectedWorkingRevision,
    eveSessionId: sessionId,
    status: 'active',
    startedAt: binding.boundAt,
    updatedAt: binding.boundAt,
  });
  if (!lease.ok) {
    const code = lease.error.code === 'CONFLICT' ? 'PRODUCT_PAL_TURN_CONFLICT' : lease.error.code;
    throw new Error(`${code}: ${lease.error.message}`);
  }
  const result = await webRepository.bindEveSession(sessionId, binding);
  if (!result.ok) {
    await webRepository.finishProductPalTurn(
      binding.projectId,
      binding.messageId,
      'failed',
      fixedNow(),
    );
    const code =
      result.error.code === 'CONFLICT' && result.error.message.includes('another project')
        ? 'EVE_SESSION_PROJECT_CONFLICT'
        : result.error.code === 'CONFLICT' && result.error.message.includes('another user')
          ? 'EVE_SESSION_PRINCIPAL_CONFLICT'
          : result.error.code;
    throw new Error(`${code}: ${result.error.message}`);
  }
};

export const updateEveSessionBinding = async (
  sessionId: string,
  update: Pick<EveSessionBinding, 'arena' | 'expectedWorkingRevision'>,
): Promise<void> => {
  const result = await webRepository.updateEveSessionBinding(sessionId, {
    ...update,
    boundAt: fixedNow(),
  } satisfies EveSessionBindingUpdate);
  if (!result.ok) throw new Error(`EVE_SESSION_NOT_BOUND: ${result.error.message}`);
};

export const eveBindingFor = async (sessionId: string): Promise<EveSessionBinding | undefined> => {
  const result = await webRepository.eveBindingFor(sessionId);
  if (!result.ok) throw new Error(`EVE_SESSION_LOOKUP_FAILED: ${result.error.message}`);
  return result.value ?? undefined;
};

export const activeProductPalTurnForProject = async (
  projectId: string,
): Promise<ProductPalTurnLease | undefined> => {
  const result = await webRepository.activeProductPalTurnForProject(projectId);
  if (!result.ok) throw new Error(`PRODUCT_PAL_TURN_LOOKUP_FAILED: ${result.error.message}`);
  return result.value ?? undefined;
};

export const activeProductPalTurnForSession = async (
  eveSessionId: string,
): Promise<ProductPalTurnLease | undefined> => {
  const result = await webRepository.activeProductPalTurnForSession(eveSessionId);
  if (!result.ok) throw new Error(`PRODUCT_PAL_TURN_LOOKUP_FAILED: ${result.error.message}`);
  return result.value ?? undefined;
};

export const finishProductPalTurn = async (
  projectId: string,
  turnId: string,
  status: Exclude<ProductPalTurnLeaseStatus, 'active'>,
): Promise<ProductPalTurnLease | undefined> => {
  const result = await webRepository.finishProductPalTurn(projectId, turnId, status, fixedNow());
  if (!result.ok) {
    const code =
      result.error.code === 'CONFLICT'
        ? 'PRODUCT_PAL_TURN_CONFLICT'
        : 'PRODUCT_PAL_TURN_FINISH_FAILED';
    throw new Error(`${code}: ${result.error.message}`);
  }
  return result.value ?? undefined;
};

export const resetEveBindings = (): void => {
  if (process.env.NODE_ENV !== 'production') {
    webDevelopmentRepository.clearEveSessionBindings();
    webDevelopmentRepository.clearProductPalTurnLeases();
  }
};

export const repositoryResultFailure = <T>(message: string): ProjectRepositoryResult<T> => ({
  ok: false,
  error: { code: 'STORAGE_FAILURE', message },
});

/**
 * The pending architecture proposal for a project.
 *
 * `system_compose` deliberately does not mutate: it returns the draft it
 * proposed plus the prospective System payload VPP composed from it. That pair
 * is held here rather than pushed through the Eve event stream, because VPP tool
 * results come back over the trusted callback and never appear on that stream.
 * Holding it server-side also means the proposal survives a page reload, and
 * applying it re-composes from the draft so identifiers stay server-minted.
 */
export interface PendingArchitectureProposal {
  readonly draft: JsonValue;
  readonly prospective: JsonValue;
  readonly proposedAt: string;
}

const pendingArchitectureProposals = new Map<string, PendingArchitectureProposal>();

export const setPendingArchitectureProposal = (
  projectId: string,
  proposal: PendingArchitectureProposal,
): void => {
  pendingArchitectureProposals.set(projectId, proposal);
};

export const pendingArchitectureProposalFor = (
  projectId: string,
): PendingArchitectureProposal | undefined => pendingArchitectureProposals.get(projectId);

export const clearPendingArchitectureProposal = (projectId: string): void => {
  pendingArchitectureProposals.delete(projectId);
};
