/**
 * The outcome rules, tested without a browser:
 *
 *   node --test tools/ui-verify/runner.test.mjs
 *
 * The negative cases are the point: a check listed with a known defect must
 * not be reported as that defect when it failed for an unrelated reason —
 * before the operation ran, with different evidence, or with a harness error.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CheckFailure, classify, DefectReproduced, expect, runChecks } from './runner.mjs';

const SANDBOX_DEFECT = {
  summary: 'installing for the checks fills the working tree',
  signature: /exceeds the bounded source-file limit|base hash is stale/u,
  requires: ['checks passed', 'edit saved'],
};

const run = async (checks, filter = '') => {
  const lines = [];
  const outcome = await runChecks({
    checks,
    filter,
    open: async () => ({ errors: [] }),
    log: (line) => lines.push(line),
  });
  return { ...outcome, output: lines.join('\n') };
};

describe('a check listed with a known defect', () => {
  it('is an ERROR, not the defect, when seeding fails with "fetch failed" before the operation', async () => {
    const { results, exitCode, output } = await run({
      'edit after checks': {
        knownDefect: SANDBOX_DEFECT,
        run: async () => {
          throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9'), { code: 'ECONNREFUSED' }) });
        },
      },
    });
    assert.equal(results[0].status, 'ERROR');
    assert.match(results[0].message, /fetch failed.*ECONNREFUSED/u);
    assert.equal(exitCode, 2);
    assert.doesNotMatch(output, /DEFECT/u);
  });

  it('is a FAIL when an unrelated expectation fails before the operation (checks did not pass)', async () => {
    const { results, exitCode } = await run({
      'edit after checks': {
        knownDefect: SANDBOX_DEFECT,
        run: async (_page, t) => {
          t.step('seeded');
          expect(false, 'Checks did not pass first ("2 problems")');
        },
      },
    });
    assert.equal(results[0].status, 'FAIL');
    assert.match(results[0].message, /Checks did not pass first/u);
    assert.equal(exitCode, 1);
  });

  it('is a FAIL when the defect assertion is reached without the operation having run', async () => {
    const { results } = await run({
      'edit after checks': {
        knownDefect: SANDBOX_DEFECT,
        run: async (_page, t) => {
          t.step('seeded');
          t.reproduced('The edit was not saved', 'Local working tree exceeds the bounded source-file limit');
        },
      },
    });
    assert.equal(results[0].status, 'FAIL');
    assert.match(results[0].message, /never reached: checks passed, edit saved/u);
  });

  it('is a FAIL when the operation ran but the evidence is a different failure', async () => {
    const { results, exitCode } = await run({
      'edit after checks': {
        knownDefect: SANDBOX_DEFECT,
        run: async (_page, t) => {
          t.step('checks passed');
          t.step('edit saved');
          t.reproduced('The edit was not saved', '{"code":"INTERNAL","message":"boom"}');
        },
      },
    });
    assert.equal(results[0].status, 'FAIL');
    assert.match(results[0].message, /does not match the known defect/u);
    assert.equal(exitCode, 1);
  });

  it('is a DEFECT only when the operation ran and the evidence carries the defect’s words — and the run is still red', async () => {
    const { results, exitCode, output } = await run({
      'edit after checks': {
        knownDefect: SANDBOX_DEFECT,
        run: async (_page, t) => {
          t.step('checks passed');
          t.step('edit saved');
          t.reproduced('The edit was not saved', '{"message":"Local working tree exceeds the bounded source-file limit."}');
        },
      },
    });
    assert.equal(results[0].status, 'DEFECT');
    assert.deepEqual(results[0].steps, ['checks passed', 'edit saved']);
    assert.equal(exitCode, 1);
    assert.match(output, /1 known defect\(s\) reproduced \(not passes\)/u);
  });

  it('is a PASS with a note when the defect no longer reproduces', async () => {
    const { results, exitCode } = await run({ 'edit after checks': { knownDefect: SANDBOX_DEFECT, run: async () => 'saved' } });
    assert.equal(results[0].status, 'PASS');
    assert.match(results[0].note, /did not reproduce/u);
    assert.equal(exitCode, 0);
  });
});

describe('a check with no known defect', () => {
  it('cannot call its failure a defect', async () => {
    const { results } = await run({
      plain: async (_page, t) => {
        t.step('did it');
        t.reproduced('not saved', 'Local working tree exceeds the bounded source-file limit');
      },
    });
    assert.equal(results[0].status, 'FAIL');
  });
});

describe('unexpected exceptions are fatal', () => {
  it('stops the run at the first ERROR and reports the rest as NOT RUN', async () => {
    const ran = [];
    const { results, exitCode, output } = await run({
      first: async () => {
        ran.push('first');
        return 'ok';
      },
      second: async () => {
        ran.push('second');
        throw new Error('SEED_FAILED:design-command:400:{"code":"INVALID"}');
      },
      third: async () => {
        ran.push('third');
        return 'ok';
      },
    });
    assert.deepEqual(ran, ['first', 'second']);
    assert.deepEqual(
      results.map((result) => result.status),
      ['PASS', 'ERROR', 'NOT RUN'],
    );
    assert.equal(exitCode, 2);
    assert.match(output, /1 passed, 0 failed, 0 known defect\(s\) reproduced \(not passes\), 1 error\(s\), 1 not run/u);
  });

  it('treats a harness TypeError (a bug in a check) as an ERROR, not a FAIL', () => {
    const outcome = classify(null, new TypeError("Cannot read properties of null (reading 'click')"));
    assert.equal(outcome.status, 'ERROR');
  });

  it('exits non-zero when the filter matches nothing', async () => {
    const { exitCode, output } = await run({ only: async () => 'ok' }, 'nothing-matches');
    assert.equal(exitCode, 2);
    assert.match(output, /nothing was verified/u);
  });
});

describe('the building blocks', () => {
  it('expect throws a CheckFailure', () => {
    assert.throws(() => expect(false, 'no'), CheckFailure);
  });
  it('a DefectReproduced with matching evidence but no listing on the check is a FAIL', () => {
    assert.equal(classify(null, new DefectReproduced('x', 'base hash is stale', [])).status, 'FAIL');
  });
});
