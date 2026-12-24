import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPackagingEnvironment } from './packaging-environment.mjs';

const scriptRoot = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(scriptRoot, '..');
const agentRoot = path.resolve(desktopRoot, '..', 'product-pal-agent');
const output = path.join(agentRoot, '.output');
const host = path.join(agentRoot, 'runtime-host.mjs');
const destination = path.join(desktopRoot, 'product-pal-agent-runtime');
const packagingEnvironment = createPackagingEnvironment(process.env, desktopRoot);
const electronBinary = path.resolve(
  desktopRoot,
  '..',
  '..',
  'node_modules',
  'electron',
  'dist',
  process.platform === 'win32' ? 'electron.exe' : 'electron',
);
const eveCli = path.join(agentRoot, 'node_modules', 'eve', 'bin', 'eve.js');
const currentNodeIsSupported =
  Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10) >= 24;
const buildRuntime = currentNodeIsSupported ? process.execPath : electronBinary;

if ((!currentNodeIsSupported && !existsSync(electronBinary)) || !existsSync(eveCli))
  throw new Error('A pinned Node 24 and Eve build runtime are unavailable.');
const build = spawnSync(buildRuntime, [eveCli, 'build'], {
  cwd: agentRoot,
  env: {
    ...packagingEnvironment,
    ...(currentNodeIsSupported ? {} : { ELECTRON_RUN_AS_NODE: '1' }),
  },
  stdio: 'inherit',
});
if (build.status !== 0) throw new Error(`Pinned Eve build failed with status ${build.status}.`);

if (!existsSync(path.join(output, 'server', 'index.mjs')) || !existsSync(host))
  throw new Error('Build apps/product-pal-agent with pinned Eve before packaging the desktop app.');

// The Eve CLI's build hook and the explicit built-app prewarm below both
// resolve defaultBackend from this process environment. Constrain that probe
// to just-bash while creating the portable fallback cache. The packaged
// runtime starts in a separate process and retains Eve's normal host-based
// backend selection and isolation behavior.
process.env.EVE_DOCKER_PATH = packagingEnvironment.EVE_DOCKER_PATH;

/**
 * Replaces every unresolvable dependency link in the copied runtime with real
 * files, so the packaged app carries its own dependencies.
 *
 * Eve links the runtime's dependencies as junctions into
 * `.eve/builds/<build-id>/…` and then prunes old build directories, so a freshly
 * built `.output` can already contain links whose target no longer exists. Copied
 * verbatim into a package, those links leave the Electron utility process dying
 * with MODULE_NOT_FOUND: the gateway never becomes healthy, Product Pal reports
 * `not-configured`, and every packaged turn hangs forever.
 */
const materializeRuntimeDependencies = async (root) => {
  const repaired = [];
  const walk = async (dir) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        if (existsSync(full)) continue;
        const name = path.basename(path.dirname(full)).startsWith('@')
          ? `${path.basename(path.dirname(full))}/${entry.name}`
          : entry.name;
        const source = [
          path.join(agentRoot, 'node_modules', name),
          path.join(desktopRoot, 'node_modules', name),
          path.join(desktopRoot, '..', '..', 'node_modules', name),
        ].find((candidate) => existsSync(candidate));
        if (source === undefined)
          throw new Error(
            `The packaged Eve runtime needs "${name}", but no installed copy was found to materialize.`,
          );
        await rm(full, { recursive: true, force: true });
        await cp(source, full, { recursive: true, dereference: true });
        repaired.push(name);
        continue;
      }
      if (entry.isDirectory()) await walk(full);
    }
  };
  await walk(root);
  if (repaired.length > 0) console.log(`[prepare-eve-runtime] materialized ${repaired.join(', ')}`);
};

/*
 * Copy immediately after the build and before prewarming.
 *
 * Eve links the runtime's dependencies as junctions into
 * `.eve/builds/<build-id>/…`, and each build mints a new id and prunes the
 * previous one. Prewarming can produce a newer build, which deletes the
 * directory `.output` was just linked against, so copying afterwards raced a
 * disappearing target.
 *
 * `dereference` then matters for the same reason: copying the links verbatim
 * produced a packaged app whose `node_modules/tslib` pointed into a build
 * directory that no longer existed. The Electron utility process died with
 * MODULE_NOT_FOUND, the gateway never became healthy, Product Pal reported
 * `not-configured`, and every packaged turn hung forever. Copying real files
 * makes the packaged runtime self-contained.
 */
await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
await cp(output, path.join(destination, '.output'), { recursive: true, verbatimSymlinks: true });
for (const file of ['runtime-host.mjs', 'runtime-state.mjs'])
  await cp(path.join(agentRoot, file), path.join(destination, file), { dereference: true });
await materializeRuntimeDependencies(path.join(destination, '.output'));

const justBashSource = [
  path.join(agentRoot, 'node_modules', 'just-bash'),
  path.join(desktopRoot, 'node_modules', 'just-bash'),
  path.join(desktopRoot, '..', '..', 'node_modules', 'just-bash'),
].find((candidate) => existsSync(candidate));
if (justBashSource === undefined)
  throw new Error('The packaged Eve runtime needs the installed just-bash dependency.');
const justBashDestination = path.join(destination, '.output', 'node_modules', 'just-bash');
await mkdir(justBashDestination, { recursive: true });
await cp(path.join(justBashSource, 'package.json'), path.join(justBashDestination, 'package.json'));
await cp(
  path.join(justBashSource, 'dist', 'bundle'),
  path.join(justBashDestination, 'dist', 'bundle'),
  { recursive: true, dereference: true },
);
console.log('[prepare-eve-runtime] bundled just-bash for local attachment staging');

const prewarmModule = pathToFileURL(
  path.join(agentRoot, 'node_modules', 'eve', 'dist', 'src', 'execution', 'sandbox', 'prewarm.js'),
).href;
const { prewarmBuiltAppSandboxes } = await import(prewarmModule);
await prewarmBuiltAppSandboxes({
  appRoot: agentRoot,
  log: (message) => console.log(message),
});

const justBashTemplates = path.join(agentRoot, '.eve', 'sandbox-cache', 'just-bash', 'templates');
if (!existsSync(justBashTemplates))
  throw new Error('The packaged Eve runtime needs the prewarmed just-bash templates.');
const packagedJustBashTemplates = path.join(
  destination,
  '.eve',
  'sandbox-cache',
  'just-bash',
  'templates',
);
await mkdir(path.dirname(packagedJustBashTemplates), { recursive: true });
await cp(justBashTemplates, packagedJustBashTemplates, { recursive: true, dereference: true });
console.log('[prepare-eve-runtime] bundled prewarmed just-bash templates');
