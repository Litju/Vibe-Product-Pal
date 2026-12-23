import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { killProcessTree } from '../src';

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitUntil = async (condition: () => boolean, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return condition();
};

describe('killProcessTree', { timeout: 30_000 }, () => {
  it('ends a grandchild along with its parent, not just the direct child', async () => {
    // The parent starts a long-lived grandchild and reports its pid on stdout.
    const script = `
      const { spawn } = require('node:child_process');
      const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      console.log('GRANDCHILD=' + grandchild.pid);
      setInterval(() => {}, 1000);
    `;
    const parent = spawn(process.execPath, ['-e', script], {
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const grandchildPid = await new Promise<number>((resolvePid, reject) => {
      let text = '';
      parent.stdout.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8');
        const match = /GRANDCHILD=(\d+)/u.exec(text);
        if (match !== null) resolvePid(Number(match[1]));
      });
      parent.once('exit', () => reject(new Error('parent exited before reporting its grandchild')));
    });
    expect(isAlive(grandchildPid)).toBe(true);

    killProcessTree(parent);

    expect(await waitUntil(() => !isAlive(grandchildPid), 10_000)).toBe(true);
  });
});
