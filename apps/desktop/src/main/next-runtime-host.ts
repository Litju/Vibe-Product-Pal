import { createServer } from 'node:net';
import { appendFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The desktop host does not implement a VPP frontend. It runs the same Next.js
 * application the browser runs, from the packaged standalone server, and loads
 * it into the BrowserWindow. Development points at the shared `next dev` server
 * so both hosts render byte-identical output from one build.
 */
export interface NextRuntimeHandle {
  readonly origin: string;
  /** The private channel to the server, when it runs as a child of this process. */
  readonly channel?: ServerChannel | undefined;
  readonly shutdown: () => Promise<void>;
}

export const DEVELOPMENT_ORIGIN = 'http://localhost:3000';

/** Reserve a free loopback port by binding and releasing it. */
export const reserveLoopbackPort = async (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.once('error', reject);
    // Bind to loopback only: the desktop server must never be reachable off-host.
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        probe.close(() => reject(new Error('NEXT_PORT_UNAVAILABLE')));
        return;
      }
      const { port } = address;
      probe.close(() => resolve(port));
    });
  });

export const standaloneServerEntry = (resourcesPath: string): string =>
  join(resourcesPath, 'next-runtime', 'apps', 'web', 'server.js');

/** Poll the server until it answers, so the window never loads a dead origin. */
export const waitUntilHealthy = async (
  origin: string,
  {
    timeoutMs = 60_000,
    intervalMs = 150,
    now = () => Date.now(),
    probe = async (target: string) => {
      // Never let the readiness probe populate Electron's shared HTTP cache.
      // A cached 200 makes the window's first navigation conditional, the server
      // answers 304, and the renderer has no body to show -- which surfaces as
      // Electron's "this page couldn't load" instead of the application.
      const response = await fetch(target, { redirect: 'manual', cache: 'no-store' });
      return response.status > 0;
    },
    sleep = async (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  } = {},
): Promise<boolean> => {
  const deadline = now() + timeoutMs;
  for (;;) {
    try {
      if (await probe(origin)) return true;
    } catch {
      /* the server is still starting; retry until the deadline */
    }
    if (now() >= deadline) return false;
    await sleep(intervalMs);
  }
};

/**
 * A running application server, reduced to what the host needs from it.
 *
 * The packaged app runs the Next server through Electron's utilityProcess.
 * The alternative -- re-running the app binary with ELECTRON_RUN_AS_NODE -- is
 * deliberately unavailable here: the RunAsNode fuse is off, and turning it on
 * to start our own server would weaken the packaged app's hardening.
 */
export interface ServerChannel {
  readonly post: (message: unknown) => void;
  readonly onMessage: (listener: (message: unknown) => void) => void;
}

export interface ServerProcessHandle {
  readonly channel?: ServerChannel;
  readonly kill: () => void;
  readonly onExit: (listener: () => void) => void;
}

export const startPackagedNextRuntime = async (options: {
  readonly resourcesPath: string;
  readonly execPath: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly logPath?: string;
  readonly spawnServer?: (
    entry: string,
    env: NodeJS.ProcessEnv,
    logPath?: string,
  ) => ServerProcessHandle;
}): Promise<NextRuntimeHandle> => {
  const entry = standaloneServerEntry(options.resourcesPath);
  if (!existsSync(entry)) throw new Error('NEXT_RUNTIME_MISSING');
  const port = await reserveLoopbackPort();
  const origin = `http://127.0.0.1:${String(port)}`;
  const env: NodeJS.ProcessEnv = {
    ...(options.environment ?? process.env),
    PORT: String(port),
    HOSTNAME: '127.0.0.1',
    NODE_ENV: 'production',
  };
  const child = (options.spawnServer ?? forkUtilityServer)(entry, env, options.logPath);
  let exited = false;
  child.onExit(() => {
    exited = true;
  });
  const healthy = await waitUntilHealthy(origin);
  if (!healthy || exited) {
    child.kill();
    throw new Error('NEXT_RUNTIME_UNHEALTHY');
  }
  return {
    origin,
    channel: child.channel,
    shutdown: async () => {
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

/**
 * Runs the packaged server as an Electron utility process.
 *
 * Its output is appended to a log the person can send us, because a server that
 * fails to start is otherwise invisible: the window simply never appears.
 */
const forkUtilityServer = (
  entry: string,
  env: NodeJS.ProcessEnv,
  logPath?: string,
): ServerProcessHandle => {
  // Imported lazily so this module stays testable outside an Electron runtime.

  const { utilityProcess } = require('electron') as typeof import('electron');
  const child = utilityProcess.fork(entry, [], {
    env: env as Record<string, string>,
    stdio: logPath === undefined ? 'ignore' : 'pipe',
    serviceName: 'VibeProductPal application server',
  });
  if (logPath !== undefined) {
    const append = (chunk: Buffer | string) => {
      try {
        appendFileSync(logPath, chunk.toString());
      } catch {
        /* diagnostics must never take the application down */
      }
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
  }
  return {
    channel: {
      post: (message) => child.postMessage(message),
      onMessage: (listener) => child.on('message', listener),
    },
    kill: () => {
      child.kill();
    },
    onExit: (listener) => child.once('exit', listener),
  };
};

/**
 * The environment the packaged application server runs under.
 *
 * This is where the desktop host selects its infrastructure adapters: local
 * durable storage in the app's own data directory, and the launch token that
 * identifies this window. The application itself is unchanged.
 */
export const desktopServerEnvironment = (
  hostToken: string,
  userDataDirectory: string,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv => ({
  ...base,
  VPP_SERVER_PLATFORM: 'desktop',
  VPP_DESKTOP_DATA_DIR: userDataDirectory,
  VPP_DESKTOP_HOST_TOKEN: hostToken,
});
