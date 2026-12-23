/**
 * The protected tasks live outside this repository. What is public is their number, their opaque
 * ids and one hash. The hash covers a manifest with a random value in it, so it binds the pack
 * without helping anybody to guess what is inside.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SUITES } from '../spec/types.ts';
import { BENCH, readTree, REPOSITORY, sha256, stable } from './files.ts';
import { type Family, taskId } from './tasks.ts';

export const HOLDOUT_VARIABLE = 'VPPBENCH_HOLDOUT_DIR';
const PUBLIC = join(BENCH, 'registry', 'holdout.json');
const NUMBERS = ['H1', 'H2'];

interface Manifest {
  readonly schema: 'vppbench.holdout-manifest.v1';
  readonly nonce: string;
  readonly files: Readonly<Record<string, string>>;
}
export interface PublicHoldout {
  readonly schema: 'vppbench.holdout.v1';
  readonly ids: readonly string[];
  readonly commitment: string;
  readonly custody: string;
}
export type Holdout =
  | { readonly state: 'absent'; readonly message: string }
  | { readonly state: 'changed'; readonly message: string }
  | { readonly state: 'present'; readonly folder: string; readonly families: readonly Family[] };

export const publicHoldout = (): PublicHoldout =>
  JSON.parse(readFileSync(PUBLIC, 'utf8')) as PublicHoldout;

const filesOf = (folder: string): Map<string, Buffer> => {
  const { files, links } = readTree(folder);
  if (links.length > 0) throw new Error('the holdout pack holds links');
  for (const own of ['MANIFEST.json', 'SHA256SUMS']) files.delete(own);
  return files;
};
const hashes = (files: ReadonlyMap<string, Buffer>): Record<string, string> =>
  Object.fromEntries([...files].map(([path, bytes]) => [path, sha256(bytes)]));

export const loadHoldout = (folder = process.env[HOLDOUT_VARIABLE]): Holdout => {
  const { commitment, ids } = publicHoldout();
  if (folder === undefined || folder === '')
    return {
      state: 'absent',
      message: `The ${ids.length} protected tasks are not here: ${HOLDOUT_VARIABLE} is not set. They are counted as not run.`,
    };
  const at = join(folder, 'MANIFEST.json');
  if (!existsSync(at))
    return {
      state: 'absent',
      message: `The ${ids.length} protected tasks are not here: ${HOLDOUT_VARIABLE} names a folder without a manifest. They are counted as not run.`,
    };
  const manifest = JSON.parse(readFileSync(at, 'utf8')) as Manifest;
  if (sha256(stable(manifest)) !== commitment)
    return {
      state: 'changed',
      message: 'The protected pack is not the one this repository commits to.',
    };
  const now = hashes(filesOf(folder));
  if (stable(now) !== stable(manifest.files))
    return { state: 'changed', message: 'A file of the protected pack differs from its manifest.' };
  return {
    state: 'present',
    folder: resolve(folder),
    families: NUMBERS.map(
      (number) =>
        JSON.parse(readFileSync(join(folder, 'families', `${number}.json`), 'utf8')) as Family,
    ),
  };
};

/** Seals a pack and writes what the public repository may know about it. */
export const sealHoldout = (folder: string): PublicHoldout => {
  if (resolve(folder).startsWith(REPOSITORY))
    throw new Error('the protected pack must be outside the repository');
  const files = hashes(filesOf(folder));
  const manifest: Manifest = {
    schema: 'vppbench.holdout-manifest.v1',
    nonce: randomBytes(32).toString('hex'),
    files,
  };
  writeFileSync(join(folder, 'MANIFEST.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(
    join(folder, 'SHA256SUMS'),
    Object.entries(files)
      .map(([path, hash]) => `${hash}  ${path}\n`)
      .join(''),
  );
  const known: PublicHoldout = {
    schema: 'vppbench.holdout.v1',
    ids: SUITES.flatMap((suite) => NUMBERS.map((number) => taskId(suite, number))),
    commitment: sha256(stable(manifest)),
    custody:
      'Weak. These tasks were visible to the agents that wrote them and sit on one computer. No result on them is a blind evaluation.',
  };
  writeFileSync(PUBLIC, `${JSON.stringify(known, null, 2)}\n`);
  return known;
};

/** Sentences and names that only the pack has. Common words would raise false alarms. */
const telling = (families: readonly Family[], shared: string): string[] => {
  const out = new Set<string>();
  const walk = (value: unknown, key: string): void => {
    if (typeof value === 'string') {
      const text = value.trim();
      if (
        [
          'say',
          'other',
          'slip',
          'opening',
          'intro',
          'hidden',
          'given',
          'code',
          'otherTests',
          'message',
          'product',
          'family',
        ].includes(key) &&
        text.length >= 9
      )
        out.add(text);
    } else if (Array.isArray(value))
      for (const item of value) walk(item, key === 'rules' ? 'say' : key);
    else if (value !== null && typeof value === 'object')
      for (const [name, item] of Object.entries(value)) walk(item, name);
  };
  for (const family of families) walk(family, '');
  return [...out].filter((text) => !shared.includes(text));
};

/** Looks for anything of the pack in the tree and in every commit of this branch since it began. */
export const findLeaks = (families: readonly Family[], from: string): string[] => {
  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', REPOSITORY, ...args], {
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
    });
  const tracked = git(
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    'tools/vpp-bench',
  )
    .split('\n')
    .filter(Boolean);
  // What both kinds of task say in the same words is public already, such as the sentence on restarts.
  const shared = tracked
    .filter((path) => path.includes('/families/'))
    .map((path) => JSON.stringify(JSON.parse(readFileSync(join(REPOSITORY, path), 'utf8'))))
    .join('\n');
  const plain = (text: string): string => text.replaceAll('\\"', '"').replaceAll('\\n', '\n');
  const marks = telling(families, plain(shared));
  const leaks: string[] = [];
  const search = (text: string, where: string): void => {
    const all = plain(text);
    for (const mark of marks)
      if (all.includes(mark)) leaks.push(`${where}: "${mark.slice(0, 12)}..."`);
  };
  for (const path of tracked)
    if (existsSync(join(REPOSITORY, path)))
      search(readFileSync(join(REPOSITORY, path), 'utf8'), path);
  search(git('log', '--patch', '--format=%B', `${from}..HEAD`), 'the history of this branch');
  return leaks;
};
