import { timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { LocalFileProjectRepository } from '@vibeproductpal/infrastructure/local-file-project-repository';
import {
  AppBrowser,
  DesktopWindowHost,
  SelectedLocalExecutionSandboxPort,
} from '@vibeproductpal/infrastructure';
import type { ExecutionSandboxPort } from '@vibeproductpal/application';
import type { AuthenticatedPrincipal } from '@vibeproductpal/auth';
import {
  DESKTOP_DATA_DIRECTORY_ENV,
  DESKTOP_HOST_TOKEN_ENV,
  DESKTOP_HOST_TOKEN_HEADER,
  type ServerPlatform,
} from './server-platform';

/**
 * The desktop host's infrastructure adapter.
 *
 * The desktop application server is started by Electron, bound to loopback, and
 * serves exactly one local person: the one sitting at the machine. There is no
 * hosted account authority to consult, so identity is established by the launch
 * token Electron mints for that run and hands to its own window through the
 * preload bridge. A request without that token is not this application's window.
 */
export const DESKTOP_PRINCIPAL_SUBJECT = 'vpp-desktop-local-owner';

export const desktopPrincipal: AuthenticatedPrincipal = {
  subject: DESKTOP_PRINCIPAL_SUBJECT,
  email: 'local@vibeproductpal.desktop',
  name: 'This computer',
};

const tokensMatch = (presented: string, expected: string): boolean => {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
};

export const desktopDataDirectory = (environment: NodeJS.ProcessEnv = process.env): string => {
  const configured = environment[DESKTOP_DATA_DIRECTORY_ENV]?.trim();
  if (configured !== undefined && configured.length > 0) return configured;
  // The Electron host always supplies its userData path. This fallback keeps a
  // directly-launched standalone server usable for host diagnostics.
  return join(process.cwd(), '.vpp-desktop-data');
};

export const createDesktopServerPlatform = (
  environment: NodeJS.ProcessEnv = process.env,
): ServerPlatform => {
  const repository = new LocalFileProjectRepository(desktopDataDirectory(environment));
  const expectedToken = environment[DESKTOP_HOST_TOKEN_ENV]?.trim() ?? '';
  // The desktop host runs prototype source on the machine the person is already
  // sitting at, bounded by the same execution port contract the hosted product
  // satisfies with a remote sandbox. One port is constructed per server so a
  // prototype session survives the callbacks that use it.
  let sandbox: ExecutionSandboxPort | undefined;
  const appBrowser = new AppBrowser(new DesktopWindowHost());
  return {
    id: 'desktop',
    repository,
    authenticate: async (headers: Headers): Promise<AuthenticatedPrincipal | null> => {
      if (expectedToken.length === 0)
        // Refusing here is the safe answer: a desktop server without a launch
        // token was not started by Electron and has no trustworthy caller.
        throw new Error('DESKTOP_HOST_TOKEN_MISSING');
      const presented = headers.get(DESKTOP_HOST_TOKEN_HEADER)?.trim() ?? '';
      return presented.length > 0 && tokensMatch(presented, expectedToken)
        ? desktopPrincipal
        : null;
    },
    opensProjectsOnDemand: true,
    // Container isolation when Docker is ready; the unisolated runner only when the
    // person running this host set VPP_TRUSTED_LOCAL_EXECUTION=1. See the ADR.
    executionSandbox: () => (sandbox ??= new SelectedLocalExecutionSandboxPort(environment)),
    appBrowser: () => appBrowser,
    ensureProjectOwner: (projectId: string) =>
      repository.ensureOwner(projectId, DESKTOP_PRINCIPAL_SUBJECT),
  };
};
