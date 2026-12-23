import { randomBytes } from 'node:crypto';
import { checkPersistence, runApiSteps, snapshotRows } from './api-checks.mjs';
import { coverageOf } from './coverage.mjs';
import { Ledger } from './ledger.mjs';

const NEEDS_BROWSER = new Set(['ui-screen', 'ui-navigation', 'ui-form-submit']);

/**
 * Observes a running app over HTTP, from outside, and says what was seen for each predicate of
 * the plan. It shares its checks with the standalone repository qualifier and none with the
 * generated tests. `complete` is false when the app could not be started again, so an app that
 * dies half-way proves nothing.
 */
export const observeRequirements = async ({ spec, target }) => {
  const ledger = new Ledger();
  const tag = randomBytes(3).toString('hex');
  const sampler = await runApiSteps({
    ledger,
    prefix: 'api',
    base: target.url,
    spec,
    tag,
    requires: [],
  });
  let rows = new Map();
  await ledger.step({
    id: 'rows',
    name: 'note every row before the restart',
    run: async () => {
      rows = await snapshotRows({ base: target.url, sampler });
      return { ok: true };
    },
  });
  let base = target.url;
  const restarted = await ledger.step({
    id: 'restart',
    name: 'start again on the same data',
    run: async () => {
      base = await target.restart();
      return { ok: true };
    },
  });
  await checkPersistence({
    ledger,
    prefix: 'api',
    base,
    entities: spec.dataModel.entities,
    rows,
    requires: ['rows', 'restart'],
  });
  const receipts = new Map(ledger.receipts.map((receipt) => [receipt.id, receipt]));
  const observations = coverageOf(spec, ledger.receipts).map(({ id, kind, status, evidence }) => {
    const failing = evidence.map((name) => receipts.get(name)).find((r) => r?.status === 'failed');
    return {
      predicateId: id,
      status: status === 'not-covered' ? 'not-observed' : status,
      detail:
        status === 'proved'
          ? evidence.join(', ')
          : (failing?.detail ??
            (NEEDS_BROWSER.has(kind)
              ? 'It needs a browser, which this check does not use.'
              : 'No check here can show it.')),
    };
  });
  return { complete: restarted === 'passed', observations };
};
