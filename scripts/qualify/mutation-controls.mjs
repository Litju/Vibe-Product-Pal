#!/usr/bin/env node
/**
 * Mutation controls: named defects applied to a known-good repository.
 *
 *   node scripts/qualify/mutation-controls.mjs --repo <clean export> --spec <spec.json>
 *        --deps <dir with node_modules> --pnpm <pnpm.cjs> [--only <name>] [--json out.json]
 *
 * A mutation must apply exactly once and typecheck; otherwise it is `invalid` and
 * never counted as killed. Each valid mutant is judged twice: by the generated
 * test suite (vitest, in a copy that has the repo's dependencies linked) and by
 * the external qualifier run as a child process.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const esbuildBin = join(repoRoot, 'node_modules', 'esbuild', 'bin', 'esbuild');
const generatorSource = join(repoRoot, 'packages', 'domain', 'src', 'fullstack', 'tests.ts');

/**
 * Each mutation names one file and an exact snippet that occurs once in it.
 * `replacement` is what the defective build contains instead.
 */
export const MUTATIONS = [
  {
    name: 'unique-not-mapped-to-409',
    file: 'server/errors.ts',
    from: 'if (code === "23505") return new ApiError(409, "CONFLICT", "A row with the same unique value already exists.");',
    replacement: 'if (code === "23505") return null;',
    note: 'a duplicate unique value falls through to a 500',
  },
  {
    name: 'patch-ignores-no-overlap',
    file: 'server/app.ts',
    from: "      if (status !== 'cancelled') {",
    replacement: '      if (false) {',
    note: 'PATCH skips the no-overlap check',
  },
  {
    name: 'delete-204-without-delete',
    file: 'server/app.ts',
    from: 'const [gone] = id < 0 ? [] : await db.delete(rooms).where(eq(rooms.id, id)).returning({ id: rooms.id });',
    replacement:
      'const [gone] = id < 0 ? [] : await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, id));',
    note: 'DELETE answers 204 and keeps the row',
  },
  {
    name: 'list-ignores-filters',
    file: 'server/app.ts',
    from: "const where = query.active === undefined ? undefined : eq(rooms.active, query.active === 'true');",
    replacement: 'const where = query.active === undefined ? undefined : undefined;',
    note: 'GET /api/rooms?active= returns every row',
  },
  {
    name: 'validation-removed-for-one-field',
    file: 'server/app.ts',
    from: '    capacity: z.number().int().min(1).max(500),',
    replacement: '    capacity: z.number().int().min(1),',
    note: 'capacity has no upper bound',
  },
  {
    name: 'data-kept-in-memory-only',
    file: 'server/db.ts',
    from: 'const client = new PGlite(dataDir);',
    replacement: 'const client = new PGlite();',
    note: 'PGlite ignores DATA_DIR',
  },
  {
    name: 'form-submit-does-nothing',
    file: 'src/screens/EntityScreen.tsx',
    from: '      await api.create(entity.plural, body);',
    replacement: '      void body;',
    note: 'the create form never calls the API',
  },
  {
    name: 'wrong-status-for-missing-row',
    file: 'server/app.ts',
    from: "    if (!found) throw notFound('room');",
    replacement: '    if (!found) return c.json({}, 200);',
    note: 'GET of a missing room answers 200',
  },
  {
    name: 'transitions-not-enforced-on-update',
    file: 'server/app.ts',
    from: 'if (status !== existing.status && !(TRANSITIONS[existing.status] ?? []).includes(status))',
    replacement: 'if (false)',
    note: 'PATCH moves a booking along any edge',
  },
];

/** Qualifier receipts that come from the repo's own static checks, not black-box evidence. */
const STATIC_STEPS = new Set([
  'scan',
  'copy',
  'install',
  'typecheck',
  'unit',
  'build',
  'migrate-1',
  'migrate-2',
]);

const run = (command, args, options = {}) =>
  new Promise((resolveRun) => {
    execFile(
      command,
      args,
      { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 900000, ...options },
      (error, stdout, stderr) => {
        resolveRun({
          exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          output: `${stdout}${stderr}`.slice(-2000),
        });
      },
    );
  });

/**
 * A defect is judged as a re-exported build, so its manifest entry is recomputed. Otherwise
 * the qualifier's checksum step would reject every mutant and take the credit from the checks
 * that actually see the defect.
 */
const refreshChecksum = async (folder, file) => {
  const manifest = join(folder, '.vpp', 'SHA256SUMS.txt');
  let listing;
  try {
    listing = await readFile(manifest, 'utf8');
  } catch {
    return;
  }
  const hash = createHash('sha256')
    .update(await readFile(join(folder, file)))
    .digest('hex');
  const next = listing
    .split(/\r?\n/)
    .map((line) => (line.endsWith('  ' + file) ? `${hash}  ${file}` : line))
    .join('\n');
  await writeFile(manifest, next);
};

const copyClean = async (from, to) => {
  await rm(to, { recursive: true, force: true });
  await cp(from, to, {
    recursive: true,
    filter: (src) =>
      !['node_modules', 'dist', 'data', '.git'].includes(src.split(/[\\/]/).pop() ?? ''),
  });
};

const writeGeneratedTests = async (generator, specPath, folder) => {
  const { generateTestFiles } = await import(pathToFileURL(generator).href);
  const spec = JSON.parse(await readFile(specPath, 'utf8'));
  for (const file of generateTestFiles(spec)) {
    await mkdir(join(folder, dirname(file.path)), { recursive: true });
    await writeFile(join(folder, file.path), file.content);
  }
};

const judge = async ({ mutation, repo, spec, deps, pnpmPath, work, generator, keepTests }) => {
  const result = {
    name: mutation?.name ?? 'baseline',
    applied: false,
    typecheck: null,
    generated: null,
    qualifier: null,
  };
  const folder = join(work, result.name);
  await copyClean(repo, folder);

  if (mutation) {
    const path = join(folder, mutation.file);
    const text = await readFile(path, 'utf8');
    const count = text.split(mutation.from).length - 1;
    if (count !== 1) {
      result.invalid = `anchor found ${count} times in ${mutation.file}`;
      return result;
    }
    await writeFile(path, text.split(mutation.from).join(mutation.replacement));
    await refreshChecksum(folder, mutation.file);
  }
  result.applied = true;
  // A generated app is judged with the tests it was built with; the reference judges its regenerated suite.
  if (!keepTests) await writeGeneratedTests(generator, spec, folder);

  // Typecheck with the repo's dependencies linked in, in a separate copy.
  const linked = `${folder}-typed`;
  await copyClean(folder, linked);
  await symlink(deps, join(linked, 'node_modules'), 'junction');
  const typed = await run(
    process.execPath,
    [join(deps, 'typescript', 'bin', 'tsc'), '--noEmit', '-p', '.'],
    { cwd: linked },
  );
  result.typecheck = typed.exitCode === 0 ? 'passed' : 'failed';
  if (typed.exitCode !== 0) {
    result.invalid = `typecheck failed: ${typed.output.slice(-300)}`;
    return result;
  }

  // Generated suite: the repo's dependencies are linked into the typed copy.
  const generated = await run(process.execPath, [join(deps, 'vitest', 'vitest.mjs'), 'run'], {
    cwd: linked,
  });
  result.generated = generated.exitCode === 0 ? 'survived' : 'killed';
  // Remove the junction itself, never what it points at.
  await rmdir(join(linked, 'node_modules')).catch(() => {});

  // Qualifier: a folder with no node_modules, exactly as an export would be.
  const qualifierOutput = join(work, `${result.name}.qualifier.json`);
  const qualified = await run(
    process.execPath,
    [
      join(repoRoot, 'scripts', 'qualify-generated-repository.mjs'),
      folder,
      '--spec',
      spec,
      '--json',
      qualifierOutput,
      ...(pnpmPath ? ['--pnpm', pnpmPath] : []),
    ],
    { cwd: repoRoot, timeout: 1200000 },
  );
  let receipts = [];
  try {
    receipts = JSON.parse(await readFile(qualifierOutput, 'utf8')).receipts;
  } catch {
    receipts = [];
  }
  const failed = receipts.filter((receipt) => receipt.status === 'failed');
  const blackBox = failed.some((receipt) => !STATIC_STEPS.has(receipt.id));
  if (qualified.exitCode === 2 || receipts.length === 0) {
    result.qualifier = 'invalid';
    result.invalid = `qualifier did not produce receipts: ${qualified.output.slice(-300)}`;
  } else if (failed.length === 0) {
    result.qualifier = 'survived';
  } else {
    result.qualifier = blackBox ? 'killed' : 'killed-static-only';
  }
  result.failedReceipts = failed.map((receipt) => receipt.id);
  return result;
};

const main = async () => {
  const args = process.argv.slice(2);
  const option = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const repo = resolve(option('--repo') ?? '');
  const spec = resolve(option('--spec') ?? '');
  const deps = resolve(option('--deps') ?? '');
  const pnpmPath = option('--pnpm') ? resolve(option('--pnpm')) : null;
  const only = option('--only');
  const jsonOut = option('--json');
  if (!repo || !spec || !deps)
    throw new Error('usage: --repo <export> --spec <spec.json> --deps <node_modules dir>');

  const work = await mkdtemp(join(tmpdir(), 'vpp-mutants-'));
  const generator = join(work, 'tests-generator.mjs');
  const bundled = await run(process.execPath, [
    esbuildBin,
    generatorSource,
    '--bundle',
    '--format=esm',
    '--platform=node',
    `--outfile=${generator}`,
    '--log-level=warning',
  ]);
  if (bundled.exitCode !== 0)
    throw new Error(`could not bundle the test generator: ${bundled.output}`);

  // A generated app has its own code, so its defects are anchored in its own files: --mutations loads them.
  const mutationsFile = option('--mutations');
  const defects = mutationsFile
    ? JSON.parse(await readFile(resolve(mutationsFile), 'utf8'))
    : MUTATIONS;
  const selected = [{ mutation: null }, ...defects.map((mutation) => ({ mutation }))].filter(
    ({ mutation }) => !only || (mutation?.name ?? 'baseline') === only,
  );
  const rows = [];
  for (const { mutation } of selected) {
    const outcome = await judge({
      mutation,
      repo,
      spec,
      deps,
      pnpmPath,
      work,
      generator,
      keepTests: args.includes('--keep-tests'),
    });
    rows.push({ ...outcome, note: mutation?.note ?? 'no defect (must not be killed)' });
    console.log(
      `${outcome.name.padEnd(36)} generated=${outcome.generated ?? '-'} qualifier=${outcome.qualifier ?? '-'}${outcome.invalid ? `  INVALID: ${outcome.invalid.slice(0, 120)}` : ''}`,
    );
  }

  const tally = (key) => {
    const counts = { killed: 0, survived: 0, invalid: 0, 'killed-static-only': 0 };
    for (const row of rows.filter((entry) => entry.name !== 'baseline')) {
      const value = row.invalid ? 'invalid' : row[key];
      counts[value] = (counts[value] ?? 0) + 1;
    }
    return counts;
  };
  const baseline = rows.find((row) => row.name === 'baseline');
  const summary = {
    baseline: {
      generated: baseline?.generated,
      qualifier: baseline?.qualifier,
      invalid: baseline?.invalid ?? null,
    },
    generatedTests: tally('generated'),
    qualifier: tally('qualifier'),
    rows,
  };
  console.log(
    JSON.stringify(
      {
        baseline: summary.baseline,
        generatedTests: summary.generatedTests,
        qualifier: summary.qualifier,
      },
      null,
      2,
    ),
  );
  if (jsonOut) await writeFile(resolve(jsonOut), JSON.stringify(summary, null, 2));
  await rm(work, { recursive: true, force: true }).catch(() => {});
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 2;
  });
}
