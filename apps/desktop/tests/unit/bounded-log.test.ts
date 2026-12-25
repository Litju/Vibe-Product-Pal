import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendToLog } from '../../src/main/bounded-log';

describe('a log that is written for as long as the program runs', () => {
  const folder = mkdtempSync(join(tmpdir(), 'vpp-log-'));
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('stays within its limit and keeps the latest lines', () => {
    const path = join(folder, 'server.log');
    for (let index = 0; index < 1_000; index += 1) appendToLog(path, `line ${index}\n`, 500);
    expect(statSync(path).size).toBeLessThanOrEqual(500);
    expect(statSync(`${path}.1`).size).toBeLessThanOrEqual(500);
    expect(readFileSync(path, 'utf8')).toMatch(/line 999\n$/u);
    appendToLog(path, 'x'.repeat(5_000), 500);
    expect(statSync(path).size).toBe(500);
    expect(() => appendToLog(join(folder, 'no', 'such', 'place'), 'x')).not.toThrow();
  });
});
