/**
 * How a check's outcome is decided. Kept apart from the browser so the rules
 * themselves are tested (runner.test.mjs).
 *
 *   PASS    the check ran to the end and every expectation held.
 *   FAIL    an expectation about the product did not hold (CheckFailure), or a
 *           check stopped at its known defect's assertion but the evidence is
 *           not that defect.
 *   DEFECT  a check listed with a known defect stopped at that defect's own
 *           assertion (`t.reproduced`), after the operation under test was
 *           performed, and the evidence matches the defect's signature. It is
 *           not a pass: the run exits non-zero.
 *   ERROR   anything else: a seed that could not be written, a server that
 *           did not answer, a selector that threw, a bug in the harness. It is
 *           fatal — the run stops, the rest is reported NOT RUN, exit code 2.
 *
 * A known defect can therefore only be reported when the check proves it got
 * as far as the operation it claims to validate and the failure carries the
 * defect's own words; "some exception happened" is never enough.
 */

/** An expectation about the product that did not hold. */
export class CheckFailure extends Error {
  constructor(message) {
    super(message);
    this.name = 'CheckFailure';
  }
}

/** Thrown only by `t.reproduced`, at a known defect's own assertion. */
export class DefectReproduced extends Error {
  constructor(message, evidence, steps) {
    super(message);
    this.name = 'DefectReproduced';
    this.evidence = evidence;
    this.steps = steps;
  }
}

export const expect = (condition, message) => {
  if (!condition) throw new CheckFailure(message);
};

/** Context handed to every check: where it got to, and the defect assertion. */
const contextFor = (knownDefect) => {
  const steps = [];
  return {
    steps,
    /** Records that the check got this far (shown in the report). */
    step(name) {
      steps.push(name);
    },
    /**
     * The known defect's assertion. `requires` lists the steps that must
     * have been recorded before it: the operation under test, not just the
     * setup. `evidence` is what the product said (a server response, a
     * status line) and is matched against the defect's signature.
     */
    reproduced(message, evidence) {
      if (knownDefect === undefined || knownDefect === null)
        throw new CheckFailure(`${message} (no known defect is listed for this check)`);
      const missing = (knownDefect.requires ?? []).filter((name) => !steps.includes(name));
      if (missing.length > 0)
        throw new CheckFailure(`${message} — but the check never reached: ${missing.join(', ')}, so this is not the known defect`);
      throw new DefectReproduced(message, String(evidence ?? ''), [...steps]);
    },
  };
};

/** Decides one outcome from what a check threw (or did not). */
export const classify = (knownDefect, error) => {
  if (error === undefined) return { status: 'PASS', ...(knownDefect ? { note: 'listed as a known defect, but it did not reproduce — remove the listing' } : {}) };
  if (error instanceof DefectReproduced) {
    if (knownDefect?.signature?.test(error.evidence))
      return { status: 'DEFECT', message: error.message, evidence: error.evidence, steps: error.steps };
    return {
      status: 'FAIL',
      message: `${error.message} — the evidence does not match the known defect (${knownDefect?.signature ?? 'no signature'}): ${error.evidence.slice(0, 300)}`,
      steps: error.steps,
    };
  }
  if (error instanceof CheckFailure) return { status: 'FAIL', message: error.message };
  const cause = error?.cause ? ` (cause: ${error.cause.code ?? error.cause.message ?? error.cause})` : '';
  return { status: 'ERROR', message: `${error?.name ?? 'Error'}: ${error?.message ?? error}${cause}` };
};

/**
 * Runs checks in order. `open()` gives a fresh page for each, `close(page)`
 * disposes of it, `log` prints. Returns the results and the exit code.
 */
export const runChecks = async ({ checks, filter = '', open, close = async () => undefined, log = console.log, onFailure = async () => undefined }) => {
  const results = [];
  let fatal = null;
  for (const [name, entry] of Object.entries(checks)) {
    if (filter && !new RegExp(filter, 'iu').test(name)) continue;
    if (fatal !== null) {
      results.push({ name, status: 'NOT RUN', message: `stopped after the error in "${fatal}"` });
      continue;
    }
    const run = typeof entry === 'function' ? entry : entry.run;
    const knownDefect = typeof entry === 'function' ? null : (entry.knownDefect ?? null);
    const page = await open();
    const t = contextFor(knownDefect);
    let thrown;
    let detail;
    try {
      detail = await run(page, t);
    } catch (error) {
      thrown = error ?? new Error('undefined was thrown');
    }
    const outcome = classify(knownDefect, thrown);
    const result = { name, ...outcome, ...(detail === undefined ? {} : { detail }), steps: outcome.steps ?? t.steps, errors: page?.errors?.slice(0, 5) ?? [] };
    if (knownDefect) result.knownDefect = knownDefect.summary;
    results.push(result);
    if (outcome.status !== 'PASS') await onFailure(page, name).catch(() => undefined);
    await close(page).catch(() => undefined);
    if (outcome.status === 'PASS') log(`PASS   ${name}\n       ${detail ?? ''}${outcome.note ? `\n       note: ${outcome.note}` : ''}`);
    else if (outcome.status === 'DEFECT')
      log(`DEFECT ${name}\n       reached: ${outcome.steps.join(' → ')}\n       ${outcome.message}\n       evidence: ${outcome.evidence.slice(0, 400)}\n       known defect: ${knownDefect.summary}`);
    else if (outcome.status === 'FAIL') log(`FAIL   ${name}\n       ${outcome.message.slice(0, 600)}${t.steps.length ? `\n       reached: ${t.steps.join(' → ')}` : ''}`);
    else {
      log(`ERROR  ${name}\n       ${outcome.message.slice(0, 600)}${t.steps.length ? `\n       reached: ${t.steps.join(' → ')}` : '\n       reached: nothing (failed before the first step)'}\n       This is not a product verdict; the run stops here.`);
      fatal = name;
    }
  }
  const count = (status) => results.filter((result) => result.status === status).length;
  const summary = {
    passed: count('PASS'),
    failed: count('FAIL'),
    defects: count('DEFECT'),
    errors: count('ERROR'),
    notRun: count('NOT RUN'),
  };
  for (const result of results.filter((item) => item.status === 'NOT RUN')) log(`NOT RUN ${result.name}`);
  log(
    `\n${summary.passed} passed, ${summary.failed} failed, ${summary.defects} known defect(s) reproduced (not passes), ${summary.errors} error(s), ${summary.notRun} not run`,
  );
  const exitCode = summary.errors > 0 || summary.notRun > 0 ? 2 : summary.failed > 0 || summary.defects > 0 ? 1 : results.length === 0 ? 2 : 0;
  if (results.length === 0) log('No check matched the filter — nothing was verified.');
  return { results, summary, exitCode };
};
