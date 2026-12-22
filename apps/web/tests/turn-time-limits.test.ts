import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PRODUCT_PAL_TURN_LEASE_MS } from '@vibeproductpal/application';

const read = (...path: string[]) =>
  readFileSync(join(import.meta.dirname, '..', ...path), 'utf8');
const minutes = (source: string, name: RegExp): number => {
  const match = name.exec(source);
  if (match === null) throw new Error(`No limit matches ${name.source}.`);
  return Number(match[1]) * 60_000;
};

/**
 * One quiet step crosses four limits. If any inner layer gives up before the
 * outer one, the person is told nothing happened while the work carries on.
 */
describe('the time limits a long step passes through', () => {
  const longestSandboxStep = 300_000;
  const chat = minutes(
    read('src', 'product', 'components', 'ProductPalRail.tsx'),
    /PRODUCT_PAL_UI_TURN_TIMEOUT_MS = (\d+) \* 60_000/u,
  );
  const proxy = minutes(read('next.config.ts'), /proxyTimeout: (\d+) \* 60_000/u);
  const queue = minutes(
    read('..', 'product-pal-agent', 'runtime-host.mjs'),
    /LONGEST_TURN_STEP_MS = String\((\d+) \* 60_000\)/u,
  );

  it('waits longer than the longest sandbox step, and never cuts the stream first', () => {
    expect(chat).toBeGreaterThan(longestSandboxStep);
    expect(proxy).toBeGreaterThan(chat);
    expect(queue).toBeGreaterThan(chat);
  });

  it('keeps the turn reserved for as long as the chat may still be waiting', () => {
    expect(PRODUCT_PAL_TURN_LEASE_MS).toBeGreaterThan(chat + 30_000);
  });
});
