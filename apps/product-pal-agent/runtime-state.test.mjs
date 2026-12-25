import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pruneRuntimeState } from './runtime-state.mjs';

const NOW = Date.UTC(2026, 11, 23);
const HOUR = 3_600_000;
const id = (letter) => letter.repeat(26);

test('whole runs go, the longest unused first, with everything that names them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vpp-runtime-state-'));
  try {
    const put = async (path, content, ageHours) => {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
      const at = new Date(NOW - ageHours * HOUR);
      await utimes(target, at, at);
      return target;
    };
    const run = async (letter, bytes, ageHours) => [
      await put(`runs/wrun_${id(letter)}.json`, 'x'.repeat(bytes), ageHours + 5),
      await put(`events/wrun_${id(letter)}-evnt_1.json`, '{}', ageHours),
      await put(`streams/chunks/strm_${id(letter)}_user/chnk_1.bin`, 'x', ageHours + 1),
      await put(`hooks/tokens/${letter}.json`, `{"runId":"wrun_${id(letter)}"}`, ageHours + 2),
    ];
    const busy = await run('G', 5_000, 0.5);
    await pruneRuntimeState(root, {
      now: NOW,
      limits: { maxRuns: 0, maxBytes: 0, maxAgeMs: 0 },
      inUseMs: HOUR,
    });
    for (const path of busy) assert.ok(existsSync(path), path);
    await pruneRuntimeState(root, { now: NOW, limits: { maxRuns: 0, maxBytes: 0, maxAgeMs: 0 } });
    for (const path of busy) assert.ok(!existsSync(path), path);
    const newest = await run('A', 10, 1);
    const second = await run('B', 10, 2);
    const large = await run('C', 5_000, 3);
    const third = await run('D', 10, 4);
    const surplus = await run('E', 10, 5);
    const expired = await run('F', 10, 49);
    const version = await put('version.txt', '1', 999);
    const limits = { maxRuns: 3, maxBytes: 1_000, maxAgeMs: 48 * HOUR };
    const result = await pruneRuntimeState(root, { now: NOW, limits });
    assert.deepEqual([result.removed, result.kept], [3, 3]);
    for (const path of [...newest, ...second, ...third, version]) assert.ok(existsSync(path), path);
    for (const path of [...large, ...surplus, ...expired]) assert.ok(!existsSync(path), path);
    assert.equal((await pruneRuntimeState(join(root, 'absent'))).kept, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
