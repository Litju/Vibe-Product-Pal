import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const targetRoot = join(desktopRoot, 'preview-runtime', 'node_modules');
const copied = new Set();

const packageJsonPath = (name, from) => {
  try {
    return createRequire(from).resolve(`${name}/package.json`);
  } catch {
    return null;
  }
};

const copyPackage = async (name, from) => {
  if (copied.has(name)) return;
  const manifestPath = packageJsonPath(name, from);
  if (manifestPath === null) return;
  copied.add(name);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const destination = join(targetRoot, ...name.split('/'));
  await mkdir(dirname(destination), { recursive: true });
  await cp(dirname(manifestPath), destination, { recursive: true, dereference: true, force: true });
  const dependencies = {
    ...(manifest.dependencies ?? {}),
    ...(manifest.optionalDependencies ?? {}),
  };
  for (const dependency of Object.keys(dependencies).sort())
    await copyPackage(dependency, manifestPath);
};

await rm(join(desktopRoot, 'preview-runtime'), { recursive: true, force: true });
await mkdir(targetRoot, { recursive: true });
for (const dependency of ['vite', 'react', 'react-dom'])
  await copyPackage(dependency, join(desktopRoot, 'package.json'));
console.log(`Prepared bounded preview runtime with ${copied.size} packages.`);
