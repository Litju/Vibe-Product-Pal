import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setAsideWhenFull } from './bounded-log';
import { reportProductPalDiagnostic, OPENCODE_GO_PROVIDER } from './product-pal-provider';
import type { MainProviderOptions } from './product-pal-provider';
import { reserveLoopbackPort, waitUntilHealthy } from './next-runtime-host';

/**
 * The packaged Product Pal agent runtime.
 *
 * Running the agent process is a native host capability: it is a real operating
 * system process that has to be started, supervised and stopped with the window.
 * It is deliberately the *only* Product Pal concern the host owns. The runtime
 * answers the canonical application server, and every tool it calls is executed
 * by that server's own trusted callback -- never by this process.
 */
export interface EveRuntimeHandle {
  readonly port: number;
  readonly origin: string;
  readonly shutdown: () => Promise<void>;
}

export interface EveRuntimeProcessHandle {
  readonly kill: () => void;
  readonly onExit: (listener: () => void) => void;
  readonly onDiagnostic: (listener: (line: string) => void) => void;
}

export interface StartEveRuntimeOptions {
  /** Directory holding `runtime-host.mjs` and the built `.output` server. */
  readonly runtimeRoot: string;
  /** Writable directory for the runtime's own state and diagnostics. */
  readonly stateRoot: string;
  /** Where the runtime sends every VPP tool call: the canonical application server. */
  readonly toolCallbackUrl: string;
  /** Shared secret the canonical application server requires on that callback. */
  readonly toolCallbackToken: string;
  /**
   * The launch token this window proves itself with.
   *
   * The runtime is reached through the application server, which forwards the
   * window's own request headers unchanged. The runtime has to recognise the
   * same token to answer as the one canonical desktop principal rather than
   * falling back to an identity of its own.
   */
  readonly hostToken: string;
  readonly provider?: MainProviderOptions;
  readonly mockModel?: boolean;
  readonly spawn?: (entry: string, environment: NodeJS.ProcessEnv) => EveRuntimeProcessHandle;
  readonly reservePort?: () => Promise<number>;
  readonly waitHealthy?: (origin: string) => Promise<boolean>;
}

const LOG_CHECK_MS = 10 * 60_000;
const providerDiagnosticsLog = (stateRoot: string): string =>
  join(stateRoot, 'eve-provider-diagnostics.log');

const providerBaseUrlForEve = (endpoint: string | undefined): string | undefined => {
  if (endpoint === undefined) return undefined;
  try {
    const parsed = new URL(endpoint);
    return `${parsed.origin}${parsed.pathname.replace(/\/(?:responses|chat\/completions)$/u, '')}`;
  } catch {
    return undefined;
  }
};

export const eveRuntimeEnvironment = (
  options: StartEveRuntimeOptions,
  port: number,
): NodeJS.ProcessEnv => {
  const provider = options.provider ?? {};
  const baseUrl = providerBaseUrlForEve(provider.endpoint);
  return {
    PATH: process.env.PATH ?? '',
    SystemRoot: process.env.SystemRoot ?? '',
    NODE_ENV: 'production',
    HOME: options.stateRoot,
    USERPROFILE: options.stateRoot,
    NITRO_HOST: '127.0.0.1',
    PORT: String(port),
    NITRO_PORT: String(port),
    VPP_DESKTOP_RUNTIME: '1',
    VPP_EVE_ENDPOINT: `http://127.0.0.1:${String(port)}`,
    VPP_TOOL_CALLBACK_URL: options.toolCallbackUrl,
    VPP_TOOL_CALLBACK_TOKEN: options.toolCallbackToken,
    VPP_DESKTOP_HOST_TOKEN: options.hostToken,
    WORKFLOW_TARGET_WORLD: 'local',
    WORKFLOW_LOCAL_RECOVER_ACTIVE_RUNS: '0',
    WORKFLOW_LOCAL_BASE_URL: `http://127.0.0.1:${String(port)}`,
    // Eve keeps its memory of conversations under the folder it is started in.
    VPP_RUNTIME_DIRECTORY: options.stateRoot,
    WORKFLOW_LOCAL_DATA_DIR: join(options.stateRoot, '.eve', '.workflow-data'),
    // Screenshots sent with a message. The runtime bounds what is kept there.
    VPP_ATTACHMENT_ROOT: join(options.stateRoot, 'attachments'),
    VPP_EVE_DIAGNOSTICS_FILE: providerDiagnosticsLog(options.stateRoot),
    VPP_EVE_PROVIDER: provider.providerId ?? OPENCODE_GO_PROVIDER,
    ...(provider.apiKey === undefined ? {} : { OPENCODE_API_KEY: provider.apiKey }),
    ...(baseUrl === undefined ? {} : { VPP_EVE_BASE_URL: baseUrl }),
    ...(options.mockModel === true ? { VPP_EVE_MOCK_MODEL: '1' } : {}),
    ...(provider.model === undefined ? {} : { VPP_EVE_MODEL: provider.model }),
  };
};

const forkUtilityRuntime = (
  entry: string,
  environment: NodeJS.ProcessEnv,
): EveRuntimeProcessHandle => {
  // Imported lazily so this module stays testable outside an Electron runtime.

  const { utilityProcess } = require('electron') as typeof import('electron');
  const child = utilityProcess.fork(entry, [], {
    serviceName: 'VibeProductPal Product Pal runtime',
    env: environment as Record<string, string>,
    stdio: 'pipe',
  });
  return {
    kill: () => {
      child.kill();
    },
    onExit: (listener) => child.once('exit', listener),
    onDiagnostic: (listener) => {
      const forward = (chunk: Buffer | string) => listener(chunk.toString());
      child.stdout?.on('data', forward);
      child.stderr?.on('data', forward);
    },
  };
};

export const startPackagedEveRuntime = async (
  options: StartEveRuntimeOptions,
): Promise<EveRuntimeHandle> => {
  const entry = join(options.runtimeRoot, 'runtime-host.mjs');
  if (
    !existsSync(entry) ||
    !existsSync(join(options.runtimeRoot, '.output', 'server', 'index.mjs'))
  )
    throw new Error('EVE_RUNTIME_MISSING');
  mkdirSync(options.stateRoot, { recursive: true });
  // The runtime writes this one itself, for as long as it runs.
  const checkLog = () => setAsideWhenFull(providerDiagnosticsLog(options.stateRoot));
  checkLog();
  const port = await (options.reservePort ?? reserveLoopbackPort)();
  const origin = `http://127.0.0.1:${String(port)}`;
  const child = (options.spawn ?? forkUtilityRuntime)(entry, eveRuntimeEnvironment(options, port));
  let exited = false;
  child.onExit(() => {
    exited = true;
  });
  child.onDiagnostic((line) => {
    const trimmed = line.trim();
    if (trimmed.length > 0)
      reportProductPalDiagnostic('product pal runtime', trimmed.slice(0, 600));
  });
  const healthy = await (
    options.waitHealthy ??
    ((target: string) => waitUntilHealthy(`${target}/`, { timeoutMs: 120_000 }))
  )(origin);
  if (!healthy || exited) {
    child.kill();
    throw new Error('EVE_RUNTIME_UNHEALTHY');
  }
  const logTimer = setInterval(checkLog, LOG_CHECK_MS);
  logTimer.unref();
  return {
    port,
    origin,
    shutdown: async () => {
      clearInterval(logTimer);
      if (exited) return;
      child.kill();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5_000);
        child.onExit(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
};
