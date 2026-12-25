import { randomBytes } from 'node:crypto';
import { checkPersistence, makeClient, runApiSteps, snapshotRows } from './api-checks.mjs';
import { Browser, runAuthSteps, signUpClient } from './auth-checks.mjs';
import { coverageOf } from './coverage.mjs';
import { Ledger } from './ledger.mjs';

const NEEDS_BROWSER = new Set(['ui-screen', 'ui-navigation', 'ui-form-submit', 'ui-auth']);

/**
 * Observes a running app over HTTP, from outside, and says what was seen for each predicate of
 * the plan. It shares its checks with the standalone repository qualifier and none with the
 * generated tests. `complete` is false when the app could not be started again, so an app that
 * dies half-way proves nothing.
 */
export const observeRequirements = async ({ spec, target, until }) => {
  const ledger = new Ledger({ until });
  const tag = randomBytes(3).toString('hex');
  const signedIn = spec.dataModel.access !== undefined;
  // An app with sign-in is used by the administrator of a new organization.
  let client = makeClient(target.url);
  if (signedIn)
    await ledger.step({
      id: 'signed-in',
      name: 'sign up',
      run: async () => {
        client = await signUpClient(target.url, tag);
        return { ok: true };
      },
    });
  const ready = signedIn ? ['signed-in'] : [];
  const sampler = await runApiSteps({
    client,
    ledger,
    prefix: 'api',
    base: target.url,
    spec,
    tag,
    requires: ready,
  });
  let rows = new Map();
  await ledger.step({
    id: 'rows',
    name: 'note every row before the restart',
    requires: ready,
    run: async () => {
      rows = await snapshotRows({ base: target.url, sampler, client });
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
    // The same person after the restart: a session is data the app has to keep too.
    client:
      signedIn && client.browser
        ? new Browser(base, client.browser.cookies).client
        : makeClient(base),
  });
  // Last, because it uses up what one address may try.
  if (signedIn)
    await runAuthSteps({ ledger, prefix: 'api', base, spec, tag, requires: ['restart'] });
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
              ? 'It needs a browser, which was not used here.'
              : (receipts.get(evidence.find((name) => receipts.get(name)?.status === 'not-run'))
                  ?.detail ?? 'No check here can show it.'))),
    };
  });
  // A step no predicate names, such as the API description, still has to hold.
  const failures = ledger.receipts
    .filter(({ status }) => status === 'failed')
    .map(({ id, detail }) => `${id}: ${detail}`);
  return {
    complete: restarted === 'passed' && !ledger.outOfTime,
    outOfTime: ledger.outOfTime,
    observations,
    failures,
  };
};
