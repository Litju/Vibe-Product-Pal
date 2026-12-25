import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Stages the canonical Next.js application for desktop packaging.
 *
 * The desktop host renders the same application the browser renders. Packaging
 * therefore ships the Next standalone server rather than a second frontend
 * build: Electron starts it on a loopback port and loads it into the window.
 */
const scriptRoot = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(scriptRoot, '..');
const repoRoot = path.resolve(desktopRoot, '..', '..');
const webRoot = path.resolve(repoRoot, 'apps', 'web');
const standalone = path.join(webRoot, '.next', 'standalone');
const staticAssets = path.join(webRoot, '.next', 'static');
const publicAssets = path.join(webRoot, 'public');
// Packaging stages into the desktop's own runtime directory. Harnesses that
// need a tree compiled against a different Eve port stage into a directory of
// their own instead, so a test run can never leave the packaged tree pointing
// at a port that died with it.
const destination =
  process.env.VPP_NEXT_RUNTIME_DESTINATION?.trim() || path.join(desktopRoot, 'next-runtime');

// Parity intentionally builds this same standalone tree against its temporary
// Eve port. Packaging must compile the desktop's fixed loopback destination
// instead, otherwise the packaged Next server keeps proxying to a dead parity
// process after the parity run has exited.
const embeddedEveRuntimePort = process.env.EVE_NEXT_PRODUCTION_PORT?.trim() || '4274';

const electronBinary = path.join(
  repoRoot,
  'node_modules',
  'electron',
  'dist',
  process.platform === 'win32' ? 'electron.exe' : 'electron',
);
const currentNodeIsSupported =
  Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10) >= 24;
const buildRuntime = currentNodeIsSupported ? process.execPath : electronBinary;
if (!currentNodeIsSupported && !existsSync(electronBinary))
  throw new Error('A Node 24 runtime is required to build the canonical Next application.');

const build = spawnSync(
  buildRuntime,
  [path.join(repoRoot, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build'],
  {
    cwd: webRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      EVE_NEXT_PRODUCTION_PORT: embeddedEveRuntimePort,
      ...(currentNodeIsSupported ? {} : { ELECTRON_RUN_AS_NODE: '1' }),
    },
    stdio: 'inherit',
  },
);
if (build.status !== 0) throw new Error(`Next build failed with status ${String(build.status)}.`);

if (!existsSync(path.join(standalone, 'apps', 'web', 'server.js')))
  throw new Error('Next did not emit a standalone server; check output: "standalone".');

await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
// The standalone tree carries its own minimal node_modules; static and public
// assets are copied alongside it exactly as Next documents for self-hosting.
await cp(standalone, destination, { recursive: true });
// Next links the packages it leaves unbundled, and the copy above turns those links into paths
// of the computer that built the package. The app needs the files themselves.
const unbundled = path.join('apps', 'web', '.next', 'node_modules');
if (existsSync(path.join(standalone, unbundled))) {
  await rm(path.join(destination, unbundled), { recursive: true, force: true });
  await cp(path.join(standalone, unbundled), path.join(destination, unbundled), {
    recursive: true,
    dereference: true,
  });
}
const links = (await readdir(destination, { recursive: true, withFileTypes: true })).filter(
  (entry) => entry.isSymbolicLink(),
);
if (links.length > 0)
  throw new Error(`The staged runtime links outside itself: ${links.map(({ name }) => name)}`);
await cp(staticAssets, path.join(destination, 'apps', 'web', '.next', 'static'), {
  recursive: true,
});
if (existsSync(publicAssets))
  await cp(publicAssets, path.join(destination, 'apps', 'web', 'public'), { recursive: true });

console.log(`Staged the canonical Next runtime at ${destination}`);
