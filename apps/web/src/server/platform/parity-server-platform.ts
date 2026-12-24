import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { LocalFileProjectRepository } from '@vibeproductpal/infrastructure/local-file-project-repository';
import {
  AppBrowser,
  InstalledChromeHost,
  SelectedLocalExecutionSandboxPort,
  TRUSTED_LOCAL_EXECUTION_ENV,
} from '@vibeproductpal/infrastructure';
import type { ExecutionSandboxPort } from '@vibeproductpal/application';
import type { AuthenticatedPrincipal } from '@vibeproductpal/auth';
import { DESKTOP_HOST_TOKEN_HEADER, type ServerPlatform } from './server-platform';

/**
 * Test-only platform for the twin parity harness.
 *
 * Parity has to compare the same Next build on both hosts. The hosted platform
 * cannot serve that build without its real account authority and database, and
 * provisioning those merely to take screenshots would be the wrong trade. This
 * platform fills that gap for the harness alone: same application commands,
 * same domain objects, same frontend, with an ephemeral repository under the
 * system temp directory and one fixed test principal.
 *
 * It is deliberately hard to switch on. Every condition below must hold or
 * startup fails, so it cannot be reached by a stray environment variable, and
 * it is never a fallback for a misconfigured production host.
 */
export const PARITY_PRINCIPAL_SUBJECT = 'vpp-parity-harness-principal';

export const parityPrincipal: AuthenticatedPrincipal = {
  subject: PARITY_PRINCIPAL_SUBJECT,
  email: 'harness@vibeproductpal.test',
  name: 'Parity harness',
};

export const PARITY_ENABLED_ENV = 'VPP_PARITY_E2E';
export const PARITY_REPOSITORY_ROOT_ENV = 'VPP_PARITY_REPOSITORY_ROOT';
export const PARITY_HOST_TOKEN_ENV = 'VPP_PARITY_HOST_TOKEN';

const MINIMUM_TOKEN_LENGTH = 32;

const tokensMatch = (presented: string, expected: string): boolean => {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Every condition the harness must satisfy, checked before anything starts. */
export const assertParityConditions = (environment: NodeJS.ProcessEnv): void => {
  const refuse = (reason: string): never => {
    throw new Error(`PARITY_PLATFORM_REFUSED: ${reason}`);
  };

  if (environment[PARITY_ENABLED_ENV] !== '1') refuse(`${PARITY_ENABLED_ENV} must be exactly "1"`);
  if (environment.VPP_SERVER_PLATFORM !== 'parity')
    refuse('VPP_SERVER_PLATFORM must be exactly "parity"');

  const host = environment.HOSTNAME?.trim();
  if (host !== '127.0.0.1') refuse('HOSTNAME must bind loopback only (127.0.0.1)');

  const token = environment[PARITY_HOST_TOKEN_ENV]?.trim() ?? '';
  if (token.length < MINIMUM_TOKEN_LENGTH)
    refuse(`${PARITY_HOST_TOKEN_ENV} must be a random token of at least 32 characters`);

  const root = environment[PARITY_REPOSITORY_ROOT_ENV]?.trim() ?? '';
  if (root.length === 0) refuse(`${PARITY_REPOSITORY_ROOT_ENV} must name a temporary directory`);
  const resolved = resolve(root);
  const temporaryRoot = resolve(tmpdir());
  // An ephemeral repository under the system temp directory, never a real one.
  if (!resolved.startsWith(temporaryRoot))
    refuse(`${PARITY_REPOSITORY_ROOT_ENV} must live under the system temporary directory`);
  if (!existsSync(resolved))
    refuse(`${PARITY_REPOSITORY_ROOT_ENV} must already exist; the harness creates it`);
};

export const createParityServerPlatform = (
  environment: NodeJS.ProcessEnv = process.env,
): ServerPlatform => {
  assertParityConditions(environment);
  const expectedToken = (environment[PARITY_HOST_TOKEN_ENV] ?? '').trim();
  const repository = new LocalFileProjectRepository(
    resolve((environment[PARITY_REPOSITORY_ROOT_ENV] ?? '').trim()),
  );
  // The harness proves the desktop host's behaviour, so it runs prototype
  // source the same bounded local way the desktop host does.
  let sandbox: ExecutionSandboxPort | undefined;
  const appBrowser = new AppBrowser(new InstalledChromeHost(environment));
  return {
    id: 'parity',
    repository,
    authenticate: async (headers: Headers): Promise<AuthenticatedPrincipal | null> => {
      // The harness token is the only accepted proof. No identity claimed by the
      // page -- a user id, an email, a subject -- is ever trusted here.
      const presented = headers.get(DESKTOP_HOST_TOKEN_HEADER)?.trim() ?? '';
      return presented.length > 0 && tokensMatch(presented, expectedToken) ? parityPrincipal : null;
    },
    opensProjectsOnDemand: true,
    // The harness is test-only and sets the trusted flag explicitly, so a machine
    // without Docker can still run parity; with Docker the container port is used.
    executionSandbox: () =>
      (sandbox ??= new SelectedLocalExecutionSandboxPort({
        ...environment,
        [TRUSTED_LOCAL_EXECUTION_ENV]: '1',
      })),
    appBrowser: () => appBrowser,
    ensureProjectOwner: (projectId: string) =>
      repository.ensureOwner(projectId, PARITY_PRINCIPAL_SUBJECT),
  };
};
