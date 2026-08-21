/**
 * Prints the licence of every production dependency, and fails if any of them
 * is missing a declaration or is not on the permissive allow-list.
 *
 * THIRD_PARTY_NOTICES.md is maintained from this output. Run it after changing
 * any dependency.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(import.meta.url), '..', '..');
const ALLOWED = new Set(['MIT', 'Apache-2.0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD']);

const manifests = [
  'package.json',
  'apps/web/package.json',
  'apps/desktop/package.json',
  'apps/product-pal-agent/package.json',
  ...readdirSync(join(repoRoot, 'packages')).map((name) => `packages/${name}/package.json`),
];

const names = new Set();
for (const relative of manifests) {
  const path = join(repoRoot, relative);
  if (!existsSync(path)) continue;
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  for (const dependency of Object.keys(manifest.dependencies ?? {}))
    if (!dependency.startsWith('@vibeproductpal/')) names.add(dependency);
}

const problems = [];
for (const name of [...names].sort()) {
  const path = join(repoRoot, 'node_modules', name, 'package.json');
  if (!existsSync(path)) {
    problems.push(`${name}: not installed; run pnpm install first`);
    continue;
  }
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const licence = typeof manifest.license === 'string' ? manifest.license : 'UNDECLARED';
  process.stdout.write(`${name}  ${manifest.version}  ${licence}\n`);
  if (!ALLOWED.has(licence))
    problems.push(`${name}: ${licence} is not on the permissive allow-list`);
}

process.stdout.write(`\n${String(names.size)} production dependencies\n`);
if (problems.length > 0) {
  process.stdout.write(`\n${problems.join('\n')}\n`);
  process.exitCode = 1;
}
