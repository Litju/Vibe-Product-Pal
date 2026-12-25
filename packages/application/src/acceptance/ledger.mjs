/**
 * Receipts for every qualification step. A step whose prerequisite did not pass
 * is `not-run`, never `failed`: the report then says what was not attempted.
 */
export class Ledger {
  /** No step begins after `until`, in milliseconds since 1970. It is `not-run` then. */
  constructor({ until = Infinity } = {}) {
    this.receipts = [];
    this.until = until;
  }

  get outOfTime() {
    return Date.now() > this.until;
  }

  statusOf(id) {
    const hit = this.receipts.findLast((receipt) => receipt.id === id);
    return hit ? hit.status : 'not-run';
  }

  /**
   * Run one step. `run` returns { ok, command?, exitCode?, detail? } and may throw;
   * a throw is a failure with its message as the detail. An error marked `uncovered` says that the
   * plan leaves no way to try it, so the step is `not-run`.
   */
  async step({ id, name, requires = [], command = null, run }) {
    const blockers = requires.filter((required) => this.statusOf(required) !== 'passed');
    if (blockers.length > 0) {
      this.receipts.push({
        id,
        name,
        status: 'not-run',
        command,
        exitCode: null,
        durationMs: 0,
        detail: `prerequisite did not pass: ${blockers.join(', ')}`,
      });
      return 'not-run';
    }
    if (this.outOfTime) {
      this.skip(id, name, 'the time for this check ran out');
      return 'not-run';
    }
    const started = performance.now();
    let outcome;
    try {
      outcome = await run();
    } catch (error) {
      outcome = {
        ok: false,
        detail: String(error?.message ?? error),
        trouble: error?.trouble === true,
        uncovered: error?.uncovered === true,
      };
    }
    const status = outcome.ok ? 'passed' : outcome.uncovered === true ? 'not-run' : 'failed';
    this.receipts.push({
      id,
      name,
      status,
      command: outcome.command ?? command,
      exitCode: outcome.exitCode ?? null,
      durationMs: Math.round(performance.now() - started),
      detail: String(outcome.detail ?? '').slice(0, 1200),
      // The evaluator's own tools gave way, so the step says nothing about the app.
      ...(outcome.trouble === true ? { trouble: true } : {}),
    });
    return status;
  }

  /** Record a step that was not attempted because the run has no basis for it. */
  skip(id, name, reason) {
    this.receipts.push({
      id,
      name,
      status: 'not-run',
      command: null,
      exitCode: null,
      durationMs: 0,
      detail: reason,
    });
  }

  counts() {
    const counts = { passed: 0, failed: 0, 'not-run': 0 };
    for (const receipt of this.receipts) counts[receipt.status] += 1;
    return counts;
  }

  /** Exit 0 only when every receipt passed and there is at least one. */
  allPassed() {
    return (
      this.receipts.length > 0 && this.receipts.every((receipt) => receipt.status === 'passed')
    );
  }
}
