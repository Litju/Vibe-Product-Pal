#!/usr/bin/env node
/**
 * Mutation controls: named defects planted in a known-good export, to show that the qualifier
 * sees each of them and does not reject the original.
 *
 *   node scripts/qualify/mutation-controls.mjs --repo <export> --spec <spec.json>
 *        --mutations <defects.json> [--only <name,name>] [--shard 3/8] [--json out.json] [--keep <folder>]
 *
 * Every mutant is judged by the qualifier alone, so its code runs only in containers. A defect
 * must apply exactly once and still compile; otherwise it is `invalid`, never "killed". Each names
 * the predicate or receipt it `breaks`, and counts as killed only when that one was tried and failed. The repository's own tests
 * are reported next to it: a defect they miss is a gap in the generated suite.
 */
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTrouble } from './outcome.mjs';
import { quoted } from './process.mjs';
import { resealExport } from './scan.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const runQualifier = (args) =>
  new Promise((done) => {
    execFile(
      process.execPath,
      [join(here, '..', 'qualify-generated-repository.mjs'), ...args],
      { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 3_600_000 },
      (error, stdout, stderr) =>
        done({
          exitCode: error ? (typeof error.code === 'number' ? error.code : 2) : 0,
          output: `${stdout}${stderr}`.slice(-600),
        }),
    );
  });

/** Applies one defect. Each edit names an exact snippet that occurs once in its file. */
const plant = async (folder, mutation) => {
  for (const { file, from, replacement } of mutation.edits ?? [mutation]) {
    const path = join(folder, file);
    const text = await readFile(path, 'utf8');
    const count = text.split(from).length - 1;
    if (count !== 1) return `anchor found ${count} times in ${file}`;
    await writeFile(
      path,
      text.replace(from, () => replacement),
    );
  }
  await resealExport(folder);
  return null;
};

export const verdictFor = (mutation, exitCode, verdict) => {
  if (verdict?.outcome === 'invalid')
    return { qualifier: 'invalid', why: 'the evaluation had trouble' };
  if (verdict === null || exitCode === 2) return { qualifier: 'invalid', why: 'no verdict' };
  const failed = verdict.receipts.filter(({ status }) => status === 'failed').map(({ id }) => id);
  const own = verdict.receipts.find(({ id }) => id === 'unit')?.status ?? 'not-run';
  const generated = own === 'failed' ? 'killed' : own === 'passed' ? 'survived' : 'invalid';
  const unproved = verdict.requirements.filter(({ status }) => status !== 'proved');
  const base = { generated, failed, unproved: unproved.map(({ id }) => id) };
  if (failed.includes('types') || failed.includes('install') || failed.includes('build'))
    return { ...base, qualifier: 'invalid', why: 'the defect does not compile' };
  const trouble = verdict.receipts.find(isTrouble)?.id;
  if (trouble !== undefined)
    return { ...base, qualifier: 'invalid', why: `the evaluation had trouble at ${trouble}` };
  if (verdict.passed) return { ...base, qualifier: 'survived' };
  const wanted = mutation?.breaks;
  // The check itself has to fail. One that never ran because something else broke saw nothing.
  const right =
    failed.includes(wanted) ||
    verdict.requirements.some(({ id, status }) => id === wanted && status === 'failed');
  return { ...base, qualifier: right ? 'killed' : 'killed-for-another-reason' };
};

const main = async () => {
  const args = process.argv.slice(2);
  const option = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const only = option('--only')?.split(',');
  if (!option('--repo') || !option('--spec') || !option('--mutations'))
    throw new Error('usage: --repo <export> --spec <spec.json> --mutations <defects.json>');
  const repo = resolve(option('--repo'));
  const spec = resolve(option('--spec'));
  const defects = JSON.parse(await readFile(resolve(option('--mutations')), 'utf8'));
  const vague = defects.filter(({ breaks }) => typeof breaks !== 'string');
  if (vague.length > 0)
    throw new Error(`these defects do not say what they break: ${vague.map(({ name }) => name)}`);
  const [, part, parts] = /^(\d+)[/](\d+)$/u.exec(option('--shard') ?? '1/1') ?? [];
  if (!(Number(part) >= 1 && Number(part) <= Number(parts)))
    throw new Error('--shard takes a part and the number of parts, such as 3/8');
  const mine = defects.filter((_, index) => index % Number(parts) === Number(part) - 1);
  const work = await mkdtemp(join(tmpdir(), 'vpp-mutants-'));
  const rows = [];
  try {
    for (const mutation of [null, ...mine]) {
      const name = mutation?.name ?? 'baseline';
      if (only && !only.includes(name)) continue;
      const folder = join(work, name);
      await cp(repo, folder, { recursive: true });
      const invalid = mutation === null ? null : await plant(folder, mutation);
      let row = { name, note: mutation?.note ?? 'no defect: it must qualify' };
      if (invalid !== null) row = { ...row, qualifier: 'invalid', why: invalid };
      else {
        const kept = option('--keep');
        const output = join(kept === undefined ? work : resolve(kept), `${name}.json`);
        const ran = await runQualifier([
          folder,
          '--spec',
          spec,
          '--json',
          output,
          ...(mutation?.postgres ? ['--postgres'] : []),
        ]);
        const verdict = JSON.parse(await readFile(output, 'utf8').catch(() => 'null'));
        row = { ...row, ...verdictFor(mutation, ran.exitCode, verdict) };
        if (row.qualifier === 'invalid') row.output = ran.output;
      }
      rows.push(row);
      console.log(
        `${name.padEnd(36)} qualifier=${row.qualifier} generated=${row.generated ?? '-'} ${row.why ?? (row.failed ?? []).slice(0, 4).join(' ')}`,
      );
      if (row.output) console.log(quoted(row.output));
      await rm(folder, { recursive: true, force: true });
      if (option('--json'))
        await writeFile(resolve(option('--json')), JSON.stringify({ rows }, null, 2));
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  const mutants = rows.filter(({ name }) => name !== 'baseline');
  const count = (key, value) => mutants.filter((row) => row[key] === value).length;
  const baseline = rows.find(({ name }) => name === 'baseline');
  console.log(
    `baseline ${baseline?.qualifier ?? 'not run'}; qualifier killed ${count('qualifier', 'killed')} of ${mutants.length} (${count('qualifier', 'invalid')} invalid); the generated tests killed ${count('generated', 'killed')}`,
  );
  process.exitCode =
    (baseline === undefined || baseline.qualifier === 'survived') &&
    count('qualifier', 'killed') === mutants.length
      ? 0
      : 1;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 2;
  });
}
