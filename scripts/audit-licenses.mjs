/**
 * Checks the licence of everything the product installs in production, and of
 * everything a generated app installs, down to the last transitive package.
 *
 *   node scripts/audit-licenses.mjs
 *   node scripts/audit-licenses.mjs --record-generated <installed generated app>
 *
 * It fails on a licence nobody reviewed. Direct dependencies alone are not enough: the
 * two LGPL components in the platform's graph both arrive through another package.
 *
 * A lockfile names no licences, so the generated app's are recorded from an installed copy
 * (--record-generated) and the audit fails when that record and the lockfile disagree.
 *
 * THIRD_PARTY_NOTICES.md is maintained from this output. Run it after changing any
 * dependency, here or in packages/domain/src/fullstack.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNPM_LOCKFILE } from '../packages/domain/src/fullstack/lockfile.ts';

const repoRoot = resolve(fileURLToPath(import.meta.url), '..', '..');
const generatedRecord = join(repoRoot, 'scripts', 'generated-app-licenses.json');
const ALLOWED = new Set([
  'MIT',
  'MIT-0',
  'Apache-2.0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  // Offered under a choice that includes a permissive licence, which is the one taken.
  '(MIT OR WTFPL)',
  '(AFL-2.1 OR BSD-3-Clause)',
  '(BSD-2-Clause OR MIT OR Apache-2.0)',
]);
/** Reviewed one by one. Each has a paragraph in THIRD_PARTY_NOTICES.md. */
const REVIEWED = [
  { name: /^caniuse-lite$/u, licence: 'CC-BY-4.0' },
  { name: /^@img\/sharp-/u, licence: 'Apache-2.0 AND LGPL-3.0-or-later' },
  { name: /^@img\/sharp-libvips-/u, licence: 'LGPL-3.0-or-later' },
  { name: /^node-liblzma$/u, licence: 'LGPL-3.0' },
  { name: /^axe-core$/u, licence: 'MPL-2.0' },
];

const pnpm = (args, cwd) =>
  execFileSync(
    process.platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : 'pnpm',
    process.platform === 'win32' ? ['/d', '/s', '/c', `pnpm ${args.join(' ')}`] : args,
    { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] },
  );

/** name@version -> licence for an installed project's closure. */
const closure = (args, cwd) => {
  const listed = JSON.parse(pnpm(['licenses', 'list', ...args, '--json'], cwd));
  return Object.fromEntries(
    Object.entries(listed)
      .flatMap(([licence, packages]) =>
        packages.flatMap(({ name, versions }) =>
          versions.map((version) => [`${name}@${version}`, licence]),
        ),
      )
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
};
const generatedLockfile = () => {
  const source = PNPM_LOCKFILE;
  const packages = source.slice(source.indexOf('\npackages:\n'), source.indexOf('\nsnapshots:\n'));
  return [...packages.matchAll(/^ {2}'?(@?[^\s'@]+@[^\s':(]+)'?:$/gmu)].map(([, id]) => id);
};
/** Packages built for one platform are optional; an install holds only the host's own. */
const isPlatformBuild = (id) =>
  /(?:win32|darwin|linux|android|freebsd|netbsd|openbsd|openharmony|sunos|aix|wasm32|fsevents)/u.test(
    id,
  );

const record = process.argv.indexOf('--record-generated');
if (record > 0) {
  const licences = closure([], resolve(process.argv[record + 1]));
  writeFileSync(generatedRecord, `${JSON.stringify(licences, null, 2)}\n`);
  process.stdout.write(`recorded ${Object.keys(licences).length} generated-app packages\n`);
  process.exit(0);
}

const problems = [];
const review = (scope, licences) => {
  const counts = {};
  for (const [id, licence] of Object.entries(licences)) {
    counts[licence] = (counts[licence] ?? 0) + 1;
    const name = id.slice(0, id.lastIndexOf('@'));
    if (ALLOWED.has(licence)) continue;
    if (REVIEWED.some((item) => item.name.test(name) && item.licence === licence))
      process.stdout.write(`  reviewed exception: ${id} (${licence})\n`);
    else problems.push(`${scope}: ${id} is ${licence}, which nobody has reviewed`);
  }
  process.stdout.write(`${scope}: ${Object.keys(licences).length} packages\n`);
  for (const [licence, count] of Object.entries(counts).sort((a, b) => b[1] - a[1]))
    process.stdout.write(`  ${String(count).padStart(4)}  ${licence}\n`);
};

review('platform, production', closure(['--prod', '-r'], repoRoot));

const generated = JSON.parse(readFileSync(generatedRecord, 'utf8'));
review('generated app, all dependencies', generated);
const locked = generatedLockfile();
if (locked.length < 100) problems.push('the generated app lockfile could not be read');
for (const id of locked)
  if (generated[id] === undefined && !isPlatformBuild(id))
    problems.push(`generated app: ${id} is locked but its licence was never recorded`);
for (const id of Object.keys(generated))
  if (!locked.includes(id)) problems.push(`generated app: ${id} is recorded but not locked`);

if (problems.length > 0) {
  process.stdout.write(`\n${problems.join('\n')}\n`);
  process.exitCode = 1;
}
