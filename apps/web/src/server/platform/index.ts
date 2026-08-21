import { createDesktopServerPlatform } from './desktop-server-platform';
import { createParityServerPlatform } from './parity-server-platform';
import { createWebServerPlatform } from './web-server-platform';
import { configuredServerPlatformId, type ServerPlatform } from './server-platform';

export * from './server-platform';
export { desktopPrincipal, DESKTOP_PRINCIPAL_SUBJECT } from './desktop-server-platform';
export { webDevelopmentRepository } from './web-server-platform';
export {
  parityPrincipal,
  PARITY_PRINCIPAL_SUBJECT,
  assertParityConditions,
} from './parity-server-platform';

let resolved: ServerPlatform | undefined;

/**
 * The active host's platform, chosen once per server process. The canonical
 * application asks for this; it never asks which host it is running on.
 */
export const serverPlatform = (): ServerPlatform => {
  if (resolved === undefined) {
    const id = configuredServerPlatformId();
    resolved =
      id === 'desktop'
        ? createDesktopServerPlatform()
        : id === 'parity'
          ? createParityServerPlatform()
          : createWebServerPlatform();
  }
  return resolved;
};

/** Test seam: forget the resolved platform so a suite can select another host. */
export const resetServerPlatform = (): void => {
  resolved = undefined;
};
