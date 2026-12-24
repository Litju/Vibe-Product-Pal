import { app, session } from 'electron';
import { join } from 'node:path';
import { AppBrowserWindows } from './app-browser-window';
import { createMainWindow } from './create-main-window';
import {
  desktopServerEnvironment,
  startPackagedNextRuntime,
  type NextRuntimeHandle,
} from './next-runtime-host';
import { askServerToClose, endEverything } from './quit';
import { startPackagedEveRuntime, type EveRuntimeHandle } from './eve-runtime-host';
import { mintHostLaunchToken, registerHostCapabilityHandlers } from './host-capabilities';
import { registerIpcHandlers } from './ipc-registry';
import { securityPosture } from './security-posture';
import type { BridgeResult, RuntimeInfo, SecurityPosture } from '@vibeproductpal/contracts';
import { securityPostureResultSchema } from '../contracts/schemas';
import { describeHostRuntime } from './host-runtime-info';
import {
  providerOptionsFromEnvFiles,
  reportProductPalDiagnostic,
  type MainProviderOptions,
} from './product-pal-provider';

/**
 * The desktop host.
 *
 * VibeProductPal has exactly one product implementation and, on this host,
 * exactly one authority over it: the canonical Next application served from
 * this launch's own loopback port, backed by the desktop platform adapter.
 * Every project read, every project write, every Product Pal tool, every
 * revision and every proposal resolves there.
 *
 * This process owns only what a browser genuinely cannot do: the window, the
 * file system, native dialogs, notifications, the hidden windows a running app is
 * looked at in, and the two local server processes -- the application server and the
 * packaged Product Pal runtime.
 * It holds no project state, runs no application command, and answers no
 * question about the product.
 */

// The application is served from this launch's own ephemeral loopback port, so
// there is nothing worth caching between launches -- and a stale entry actively
// breaks the window: Electron revalidates, the server answers 304, and there is
// no body to render.
app.commandLine.appendSwitch('disable-http-cache');

/**
 * The port the packaged application server forwards Product Pal traffic to.
 *
 * That forward is compiled into the application build, so it cannot be chosen
 * at launch; the runtime has to answer on the port the build names.
 */
export const EMBEDDED_EVE_RUNTIME_PORT = 4274;

export const embeddedEveRuntimePort = (environment: NodeJS.ProcessEnv = process.env): number => {
  const configured = environment.EVE_NEXT_PRODUCTION_PORT?.trim();
  if (configured === undefined || configured === '') return EMBEDDED_EVE_RUNTIME_PORT;
  const parsed = Number.parseInt(configured, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed < 65_536
    ? parsed
    : EMBEDDED_EVE_RUNTIME_PORT;
};

let mainWindow: ReturnType<typeof createMainWindow> | null = null;
let appBrowser: AppBrowserWindows | null = null;
let nextRuntime: NextRuntimeHandle | null = null;
let eveRuntime: EveRuntimeHandle | null = null;
// Minted once per launch. The application server, and the Product Pal runtime
// behind it, accept only this window.
const hostLaunchToken = mintHostLaunchToken();
const toolCallbackToken = mintHostLaunchToken();

const developmentEntry = process.env.MAIN_WINDOW_WEBPACK_ENTRY ?? 'http://localhost:3000';

const runtimeInfo = (): BridgeResult<RuntimeInfo> =>
  describeHostRuntime({
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    chromiumVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    platform: process.platform,
    architecture: process.arch,
    packaged: app.isPackaged,
  });

const securityInfo = (): BridgeResult<SecurityPosture> => {
  const parsed = securityPostureResultSchema.safeParse({ ok: true, data: securityPosture() });
  return parsed.success
    ? parsed.data
    : {
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'The security posture was invalid.' },
      };
};

/** The provider credentials this machine already holds, if any. */
const desktopProviderOptions = (): MainProviderOptions => {
  const configuredE2eRoot = process.env.VPP_E2E_PROJECT_ROOT;
  if (configuredE2eRoot !== undefined && process.env.VPP_LIVE_PROVIDER_E2E !== '1') return {};
  return providerOptionsFromEnvFiles([
    join(process.cwd(), '.env'),
    join(app.getPath('documents'), 'VibeProductPal', '.env'),
    join(app.getPath('userData'), '.env'),
  ]);
};

/**
 * Starts the packaged Product Pal runtime.
 *
 * The runtime is reached through the application server's own Product Pal
 * route, and its tool callback points straight back at that server: the runtime
 * never calls into this process, and this process never executes a product tool.
 */
const startProductPalRuntime = async (applicationOrigin: string): Promise<void> => {
  const configuredE2eRoot = process.env.VPP_E2E_PROJECT_ROOT;
  const stateRoot =
    configuredE2eRoot === undefined
      ? join(app.getPath('userData'), 'product-pal-eve')
      : join(configuredE2eRoot, `product-pal-eve-${String(process.pid)}`);
  try {
    eveRuntime = await startPackagedEveRuntime({
      runtimeRoot: join(process.resourcesPath, 'product-pal-agent-runtime'),
      stateRoot,
      toolCallbackUrl: `${applicationOrigin}/api/eve/tools`,
      toolCallbackToken,
      hostToken: hostLaunchToken,
      provider: desktopProviderOptions(),
      mockModel:
        process.env.VPP_EVE_MOCK_MODEL === '1' ||
        (configuredE2eRoot !== undefined && process.env.VPP_LIVE_PROVIDER_E2E !== '1'),
      reservePort: async () => embeddedEveRuntimePort(),
    });
  } catch (caught: unknown) {
    // A missing assistant is not a reason to refuse the workspace: every arena
    // still works by hand, and the application server reports the runtime as
    // unavailable rather than pretending a turn is in flight.
    reportProductPalDiagnostic(
      'product pal runtime unavailable',
      caught instanceof Error
        ? caught.message
        : 'The packaged Product Pal runtime failed to start.',
    );
  }
};

const boot = async (): Promise<void> => {
  // One frontend, two hosts: development points at the shared Next dev server
  // and production starts the packaged Next standalone server on a loopback
  // port. Either way the window loads the same Next.js application the browser
  // loads -- the desktop renders no product of its own.
  if (app.isPackaged) {
    try {
      nextRuntime = await startPackagedNextRuntime({
        resourcesPath: process.resourcesPath,
        execPath: process.execPath,
        environment: desktopServerEnvironment(hostLaunchToken, app.getPath('userData'), {
          ...process.env,
          EVE_NEXT_PRODUCTION_PORT: String(embeddedEveRuntimePort()),
          VPP_TOOL_CALLBACK_TOKEN: toolCallbackToken,
        }),
        logPath: join(app.getPath('userData'), 'application-server.log'),
      });
    } catch (caught: unknown) {
      reportProductPalDiagnostic(
        'next runtime unavailable',
        caught instanceof Error
          ? caught.message
          : 'The packaged application server failed to start.',
      );
      app.quit();
      return;
    }
    if (nextRuntime.channel !== undefined)
      appBrowser = new AppBrowserWindows(nextRuntime.channel, [
        nextRuntime.origin,
        `http://127.0.0.1:${String(embeddedEveRuntimePort())}`,
      ]);
    await startProductPalRuntime(nextRuntime.origin);
  }
  // Each launch serves the application from a fresh ephemeral port, so a cached
  // shell from a previous run can only do harm: Electron revalidates, the server
  // answers 304, and the window has no body to render. Start every launch with
  // an empty HTTP cache.
  try {
    await session.defaultSession.clearCache();
  } catch {
    /* an unavailable cache is not a reason to refuse to start */
  }
  const rendererUrl = nextRuntime?.origin ?? developmentEntry;
  const activeOrigin = new URL(rendererUrl).origin;
  mainWindow = createMainWindow(
    rendererUrl,
    process.env.MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY ?? '',
    activeOrigin,
    hostLaunchToken,
  );
  // A hidden window still open would keep the app running after its own window closed.
  mainWindow.once('closed', () => appBrowser?.closeAll());
  registerHostCapabilityHandlers(() => mainWindow);
  registerIpcHandlers({
    activeOrigin,
    getRuntimeInfo: runtimeInfo,
    getSecurityPosture: securityInfo,
    getWindow: () => mainWindow,
  });
};

void app.whenReady().then(boot);
let quitting = false;
app.on('will-quit', (event) => {
  if (eveRuntime === null && nextRuntime === null) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  appBrowser?.closeAll();
  void endEverything(
    nextRuntime === null ? null : askServerToClose(nextRuntime.origin, hostLaunchToken),
    [eveRuntime, nextRuntime].flatMap((runtime) => (runtime === null ? [] : [runtime.shutdown])),
  ).finally(() => app.exit(0));
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
