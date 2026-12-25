import type {
  EveSessionBindingRepository,
  ProductPalTurnLeaseRepository,
  ProjectAuthorityRepository,
  ProjectRepository,
} from '@vibeproductpal/application';
import type { ExecutionSandboxPort, RunningAppBrowserPort } from '@vibeproductpal/application';
import type { RemoteSandboxFactory } from '@vibeproductpal/infrastructure';
import type { AuthenticatedPrincipal } from '@vibeproductpal/auth';

export type ServerPlatformId = 'web' | 'desktop' | 'parity';

export type ServerAuthorityRepository = ProjectRepository &
  ProjectAuthorityRepository &
  EveSessionBindingRepository &
  ProductPalTurnLeaseRepository;

/**
 * The one server-side seam between the canonical application and its host.
 *
 * Both hosts run the same Next application, the same application commands and
 * the same domain objects. Only the infrastructure behind this contract
 * differs: where canonical records live, and how a request proves who it is.
 * Nothing here may fork application semantics.
 */
export interface ServerPlatform {
  readonly id: ServerPlatformId;
  /** Canonical record storage plus the project membership authority. */
  readonly repository: ServerAuthorityRepository;
  /**
   * Resolves the principal for a request, or null when it is unauthenticated.
   * Throws only when the authority itself is unreachable, which callers report
   * as AUTHORITY_UNAVAILABLE rather than as a rejected identity.
   */
  readonly authenticate: (headers: Headers) => Promise<AuthenticatedPrincipal | null>;
  /**
   * Whether a freshly referenced project should be opened on demand. The hosted
   * product requires an explicit, owned project; the desktop host owns its local
   * data directory outright and opens a project the moment it is addressed.
   */
  readonly opensProjectsOnDemand: boolean;
  /**
   * Records the acting principal as owner of a project this host opened on
   * demand. Hosts with an explicit creation flow leave this undefined.
   */
  readonly ensureProjectOwner?: (projectId: string) => void;
  /**
   * Where this host runs prototype source: the hosted product uses a remote
   * production sandbox, the desktop host uses the machine it is already
   * running on. A host that cannot isolate execution returns a fail-closed
   * port rather than running anything. Undefined leaves the hosted default.
   */
  readonly executionSandbox?: () => ExecutionSandboxPort;
  /**
   * The browser this host can look at a running app with: a hidden window on the desktop, an
   * installed Chrome or Edge on a person's own computer, and on the hosted web a sandbox of its
   * own, opened with the credentials of the request. A host without one says why.
   */
  readonly appBrowser: (remote?: RemoteSandboxFactory | null) => RunningAppBrowserPort;
}

export const DESKTOP_PLATFORM_ENV = 'VPP_SERVER_PLATFORM';
export const DESKTOP_DATA_DIRECTORY_ENV = 'VPP_DESKTOP_DATA_DIR';
export const DESKTOP_HOST_TOKEN_ENV = 'VPP_DESKTOP_HOST_TOKEN';
export const DESKTOP_HOST_TOKEN_HEADER = 'x-vpp-desktop-host-token';

export const configuredServerPlatformId = (
  environment: NodeJS.ProcessEnv = process.env,
): ServerPlatformId => {
  const configured = environment[DESKTOP_PLATFORM_ENV];
  if (configured === 'desktop') return 'desktop';
  // 'parity' is test infrastructure. Naming it here only selects it; the parity
  // platform itself refuses to start unless every harness condition holds.
  if (configured === 'parity') return 'parity';
  return 'web';
};
