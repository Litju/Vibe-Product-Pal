import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

export const BENCH = resolve(import.meta.dirname, '..');
export const REPOSITORY = resolve(BENCH, '..', '..');

export const sha256 = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('hex');

/** The same text for the same value, whatever order its keys were written in. */
export const stable = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
    .join(',')}}`;
};

export interface Tree {
  readonly files: Map<string, Buffer>;
  readonly links: string[];
  /** Files the disk marks as programs. Not every disk can. */
  readonly programs?: ReadonlySet<string>;
}
/** Reads a folder without following a link. Links are reported, never opened. */
export const readTree = (root: string, skip: readonly string[] = []): Tree => {
  const programs = new Set<string>();
  const tree: Tree = { files: new Map(), links: [], programs };
  const walk = (folder: string, prefix: string): void => {
    for (const name of readdirSync(folder).sort()) {
      if (skip.includes(name)) continue;
      const path = join(folder, name);
      const at = prefix === '' ? name : `${prefix}/${name}`;
      const state = lstatSync(path);
      if (state.isSymbolicLink()) tree.links.push(at);
      else if (state.isDirectory()) walk(path, at);
      else if (state.isFile()) {
        tree.files.set(at, readFileSync(path));
        if ((state.mode & 0o100) !== 0) programs.add(at);
      }
    }
  };
  walk(root, '');
  return tree;
};
/** With the links it is given, so that adding or dropping one shows. Without any it is as it always was. */
export const treeHash = (
  files: ReadonlyMap<string, Buffer>,
  links: readonly string[] = [],
): string =>
  sha256(
    [
      ...[...files].map(([path, bytes]) => `${sha256(bytes)}  ${path}\n`),
      ...links.map((path) => `link  ${path}\n`),
    ].join(''),
  );

export const writeTree = (
  root: string,
  files: Iterable<readonly [string, string | Buffer]>,
): void => {
  const base = resolve(root);
  for (const [path, content] of files) {
    const target = resolve(base, path);
    if (!target.startsWith(base + sep)) throw new Error(`"${path}" leaves the folder`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
};

/**
 * A tar archive of files, so that a folder reaches a container without a mount. Its folders are
 * named too: those that are not would belong to root, and a build could write nothing beside its
 * own source. A file is a program when its disk says so, or when it begins the way a script does.
 */
export const tar = (
  files: Iterable<readonly [string, string | Buffer]>,
  programs: ReadonlySet<string> = new Set(),
): Buffer => {
  const blocks: Buffer[] = [];
  const add = (path: string, content: Buffer, type: string, program = false): void => {
    const header = Buffer.alloc(512);
    const field = (value: string, at: number, length: number): void => {
      header.write(value, at, length, 'utf8');
    };
    field(path, 0, 100);
    field(program ? '0000755\0' : '0000644\0', 100, 8);
    field('0001750\0', 108, 8);
    field('0001750\0', 116, 8);
    field(`${content.length.toString(8).padStart(11, '0')}\0`, 124, 12);
    field('00000000000\0', 136, 12);
    field('        ', 148, 8);
    field(type, 156, 1);
    field('ustar\0', 257, 6);
    field('00', 263, 2);
    let sum = 0;
    for (const byte of header) sum += byte;
    field(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
    blocks.push(header, content, Buffer.alloc((512 - (content.length % 512)) % 512));
  };
  const entry = (path: string, content: Buffer, type: string, program: boolean): void => {
    const long = Buffer.byteLength(path) > 99;
    // A name that does not fit the old header goes in a record of its own before the file.
    if (long) add('long-name', Buffer.from(`${path}\0`), 'L');
    add(long ? path.slice(0, 40) : path, content, type, program);
  };
  const folders = new Set<string>();
  for (const [path, value] of files) {
    for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1)) {
      const folder = path.slice(0, at + 1);
      if (folders.has(folder)) continue;
      folders.add(folder);
      entry(folder, Buffer.alloc(0), '5', true);
    }
    const content = Buffer.from(value);
    entry(path, content, '0', programs.has(path) || content.subarray(0, 2).toString() === '#!');
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
};
