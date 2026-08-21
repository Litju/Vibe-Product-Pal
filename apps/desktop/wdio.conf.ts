import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const configuredE2eRoot = process.env.VPP_E2E_PROJECT_ROOT?.trim();
const ownsE2eProjectRoot = configuredE2eRoot === undefined || configuredE2eRoot.length === 0;
const baseE2eProjectRoot = ownsE2eProjectRoot
  ? path.join(tmpdir(), `vpp-ml234-e2e-${process.pid}-${Date.now().toString(36)}`)
  : path.resolve(configuredE2eRoot);
const workerId = process.env.WDIO_WORKER_ID?.trim();
const e2eProjectRoot =
  workerId === undefined || workerId.length === 0
    ? baseE2eProjectRoot
    : path.join(baseE2eProjectRoot, `worker-${workerId.replace(/[^A-Za-z0-9_-]/g, '-')}`);
process.env.VPP_E2E_PROJECT_ROOT = e2eProjectRoot;

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const electronServiceEntryPoint = path.resolve(
  currentDir,
  '..',
  '..',
  'node_modules',
  '@wdio',
  'electron-service',
  'dist',
  'esm',
  'index.js',
);
const appBinaryPath =
  process.platform === 'win32'
    ? path.resolve(currentDir, 'out', 'VibeProductPal-win32-x64', 'VibeProductPal.exe')
    : path.resolve(currentDir, 'out', 'VibeProductPal-linux-x64', 'VibeProductPal');
const liveProviderEnabled = process.env.VPP_LIVE_PROVIDER_E2E === '1';
export const config = {
  runner: 'local',
  /*
   * The packaged application renders the canonical Next application, so the
   * only thing worth driving through a packaged window is what is true of this
   * host alone: that it launches, that its bridge carries host facts and no
   * project surface, and that the product inside it resolves against the one
   * canonical authority. Everything about an arena is the same code the browser
   * runs, and is proven where it can be proven quickly.
   */
  specs: ['./tests/e2e/**/*.spec.ts'],
  maxInstances: 1,
  capabilities: [
    {
      browserName: 'electron',
      maxInstances: 1,
      /*
       * The packaged app is a separate process, so the live-provider and diagnostics
       * switches must be handed to it explicitly. Without this the live-provider spec
       * silently exercises the deterministic fallback instead of the real provider.
       */
      'wdio:electronServiceOptions': {
        appBinaryPath,
        // Linux CI runs inside an isolated Firecracker microVM whose kernel blocks Chromium's
        // nested user namespace. This launch-only flag does not alter packaged production fuses.
        appArgs:
          process.platform === 'linux'
            ? ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
            : [],
        env: {
          VPP_E2E_PROJECT_ROOT: e2eProjectRoot,
          ...(liveProviderEnabled ? {} : { VPP_EVE_MOCK_MODEL: '1' }),
          ...(process.env.VPP_LIVE_PROVIDER_E2E === undefined
            ? {}
            : { VPP_LIVE_PROVIDER_E2E: process.env.VPP_LIVE_PROVIDER_E2E }),
          ...(process.env.VPP_E2E_RESTART_CONTINUITY === undefined
            ? {}
            : { VPP_E2E_RESTART_CONTINUITY: process.env.VPP_E2E_RESTART_CONTINUITY }),
          ...(process.env.VPP_DIAGNOSTICS_FILE === undefined
            ? {}
            : { VPP_DIAGNOSTICS_FILE: process.env.VPP_DIAGNOSTICS_FILE }),
        },
      },
    },
  ],
  logLevel: 'warn',
  framework: 'mocha',
  services: [electronServiceEntryPoint],
  reporters: ['spec'],
  mochaOpts: { timeout: liveProviderEnabled ? 600000 : 120000 },
  onComplete: async () => {
    if (ownsE2eProjectRoot && process.env.VPP_E2E_PRESERVE_ROOT !== '1')
      await rm(baseE2eProjectRoot, { recursive: true, force: true });
  },
};

export default config;
