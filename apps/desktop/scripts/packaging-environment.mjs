import path from 'node:path';

/**
 * Eve's default backend prefers Docker when it is installed on the build host.
 * The portable package cannot carry Docker's image cache, so staging the
 * fallback templates must not depend on the maintainer's local Docker daemon.
 * This override is passed only to packaging processes; it is not persisted in
 * the application or its runtime environment.
 */
export const createPackagingEnvironment = (environment, desktopRoot) => ({
  ...environment,
  EVE_DOCKER_PATH: path.join(desktopRoot, '.packaging-no-docker-cli'),
});
