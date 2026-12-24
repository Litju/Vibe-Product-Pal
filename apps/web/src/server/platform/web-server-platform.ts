import {
  createNeonPostgresPool,
  NeonPostgresProjectRepository,
} from '@vibeproductpal/infrastructure/neon-postgres-project-repository';
import { getAuthenticatedPrincipal, type AuthenticatedPrincipal } from '@vibeproductpal/auth';
import {
  APP_VIEWER_SNAPSHOT_ENV,
  AppBrowser,
  InstalledChromeHost,
  NoBrowserHost,
  RemoteAppBrowser,
  SelectedLocalExecutionSandboxPort,
} from '@vibeproductpal/infrastructure';
import type { ExecutionSandboxPort } from '@vibeproductpal/application';
import { DevelopmentProjectRepository } from '../development-repository';
import type { ServerAuthorityRepository, ServerPlatform } from './server-platform';

/**
 * The hosted product's infrastructure adapter: Better Auth for identity and
 * Neon Postgres for canonical records, with the deterministic in-process
 * repository retained for local development and tests.
 */
const developmentRepository = new DevelopmentProjectRepository();
let productionRepository: ServerAuthorityRepository | undefined;

export const webDevelopmentRepository = developmentRepository;

const isHostedProduction = (environment: NodeJS.ProcessEnv): boolean =>
  environment.NODE_ENV === 'production';

const productionDailyTurnLimit = (environment: NodeJS.ProcessEnv): number => {
  const configured = environment.VPP_PRODUCT_PAL_DAILY_TURN_LIMIT?.trim();
  if (configured === undefined || configured.length === 0) return 100;
  const limit = Number(configured);
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error('INVALID_VPP_PRODUCT_PAL_DAILY_TURN_LIMIT');
  return limit;
};

const productionDatabaseUrl = (environment: NodeJS.ProcessEnv): string => {
  const value = environment.DATABASE_URL?.trim();
  if (value === undefined || value.length === 0) throw new Error('PRODUCTION_DATABASE_REQUIRED');
  return value;
};

export const createWebServerPlatform = (
  environment: NodeJS.ProcessEnv = process.env,
  now: () => string = () => new Date().toISOString(),
): ServerPlatform => {
  const repositoryForEnvironment = (): ServerAuthorityRepository => {
    if (!isHostedProduction(environment)) return developmentRepository;
    productionRepository ??= new NeonPostgresProjectRepository(
      createNeonPostgresPool(productionDatabaseUrl(environment)),
      now,
      productionDailyTurnLimit(environment),
    );
    return productionRepository;
  };

  // Resolving per call keeps production from ever reaching the local map, and
  // keeps the pool from being constructed until a request actually needs it.
  const repository: ServerAuthorityRepository = {
    read: (...args) => repositoryForEnvironment().read(...args),
    persist: (...args) => repositoryForEnvironment().persist(...args),
    createProjectWithOwner: (...args) => repositoryForEnvironment().createProjectWithOwner(...args),
    projectRole: (...args) => repositoryForEnvironment().projectRole(...args),
    listProjects: (...args) => repositoryForEnvironment().listProjects(...args),
    deleteProject: (...args) => repositoryForEnvironment().deleteProject(...args),
    bindEveSession: (...args) => repositoryForEnvironment().bindEveSession(...args),
    updateEveSessionBinding: (...args) =>
      repositoryForEnvironment().updateEveSessionBinding(...args),
    eveBindingFor: (...args) => repositoryForEnvironment().eveBindingFor(...args),
    acquireProductPalTurn: (...args) => repositoryForEnvironment().acquireProductPalTurn(...args),
    finishProductPalTurn: (...args) => repositoryForEnvironment().finishProductPalTurn(...args),
    activeProductPalTurnForProject: (...args) =>
      repositoryForEnvironment().activeProductPalTurnForProject(...args),
    activeProductPalTurnForSession: (...args) =>
      repositoryForEnvironment().activeProductPalTurnForSession(...args),
  };

  // Outside hosted production there is no remote sandbox to reach, so the
  // Preview arena would fail closed and nothing local could be run at all.
  // Local work uses the same bounded local port the desktop host uses; hosted
  // production keeps the remote production sandbox and never sees this.
  let localSandbox: ExecutionSandboxPort | undefined;
  // The hosted functions have no browser in them, and a picture is never made up for one. One
  // that is opened elsewhere needs its saved image, which the owner builds and names.
  const appBrowser = new AppBrowser(
    isHostedProduction(environment)
      ? new NoBrowserHost(
          'This web version runs on servers without a browser, so the running app cannot be looked at from here. The desktop app can.',
        )
      : new InstalledChromeHost(environment),
  );
  return {
    appBrowser: (remote) => {
      const viewer = environment[APP_VIEWER_SNAPSHOT_ENV]?.trim() ?? '';
      return isHostedProduction(environment) && viewer !== '' && remote
        ? new RemoteAppBrowser(remote, viewer)
        : appBrowser;
    },
    id: 'web',
    repository,
    authenticate: async (headers: Headers) => getAuthenticatedPrincipal(headers),
    opensProjectsOnDemand: !isHostedProduction(environment),
    ...(isHostedProduction(environment)
      ? {}
      : {
          executionSandbox: () =>
            (localSandbox ??= new SelectedLocalExecutionSandboxPort(environment)),
        }),
  };
};

export type { AuthenticatedPrincipal };
