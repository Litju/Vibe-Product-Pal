import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * What Eve remembers of conversations on a desktop: every step of every turn, the pictures
 * sent with them included. Eve removes none of it. The project itself, with what was said,
 * is kept elsewhere, so a conversation whose steps are gone simply starts afresh.
 */
export const RUNTIME_STATE_LIMITS = {
  maxRuns: 1_000,
  maxBytes: 300 * 1024 * 1024,
  maxAgeMs: 14 * 24 * 60 * 60_000,
};
/** While the runtime works, a run used this recently may be in use and is never removed. */
export const RUN_IN_USE_MS = 60 * 60_000;
/** A run is named wrun_<id>, and its stream strm_<id>_user. */
const RUN = /(?:wrun|strm)_([0-9A-Z]{26})/u;
/** Small index files that name their run inside, not in their own name. */
const MAX_INDEX_BYTES = 64 * 1024;

const filesUnder = async (directory) => {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return filesUnder(path);
      return entry.isFile() ? [path] : [];
    }),
  );
  return found.flat();
};

/**
 * Removes whole runs, the ones used longest ago first, until the rest is within the limits.
 * Before the runtime starts nothing is in use; while it runs, `inUseMs` says what may be.
 */
export const pruneRuntimeState = async (
  root,
  { now = Date.now(), limits = RUNTIME_STATE_LIMITS, inUseMs = 0 } = {},
) => {
  const runs = new Map();
  for (const path of await filesUnder(root)) {
    const details = await stat(path).catch(() => null);
    if (details === null) continue;
    const inside = path.slice(root.length);
    const id =
      RUN.exec(inside)?.[1] ??
      (/^[\\/]hooks[\\/]/u.test(inside) && details.size <= MAX_INDEX_BYTES
        ? RUN.exec(await readFile(path, 'utf8').catch(() => ''))?.[1]
        : undefined);
    if (id === undefined) continue;
    const run = runs.get(id) ?? { paths: [], bytes: 0, usedAt: 0 };
    run.paths.push(path);
    run.bytes += details.size;
    run.usedAt = Math.max(run.usedAt, details.mtimeMs);
    runs.set(id, run);
  }
  let kept = 0;
  let bytes = 0;
  let removed = 0;
  for (const run of [...runs.values()].sort((left, right) => right.usedAt - left.usedAt)) {
    const age = now - run.usedAt;
    if (
      age < inUseMs ||
      (age <= limits.maxAgeMs && kept < limits.maxRuns && bytes + run.bytes <= limits.maxBytes)
    ) {
      kept += 1;
      bytes += run.bytes;
      continue;
    }
    removed += 1;
    for (const path of run.paths) await rm(path, { force: true }).catch(() => undefined);
  }
  return { removed, kept, bytes };
};
