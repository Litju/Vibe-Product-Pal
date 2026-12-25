/** Something the evaluation needs gave way. The judged app has no part in that. */
export class Trouble extends Error {
  trouble = true;
}

/** Steps about this computer, its container engine or its browser. The app cannot fail them. */
export const ENVIRONMENT_STEPS = ['isolation', 'copy', 'cleanup', 'browser:launch', 'pg:server'];

/** Whether a failed step says nothing about the app. */
export const isTrouble = ({ id, status, trouble }) =>
  status === 'failed' && (trouble === true || ENVIRONMENT_STEPS.includes(id));

/** The receipts as evidence: what only trouble stopped was not tried. */
export const asEvidence = (receipts) =>
  receipts.map((receipt) => (isTrouble(receipt) ? { ...receipt, status: 'not-run' } : receipt));

/**
 * What a finished run says. `invalid` is for a run in which only the evaluator's own tools gave
 * way: it is no pass, and no statement about the app. One real failure outweighs any trouble.
 */
export const outcomeOf = (receipts, requirements) => {
  const failed = receipts.filter(({ status }) => status === 'failed');
  if (receipts.length > 0 && receipts.every(({ status }) => status === 'passed')) return 'passed';
  const real = failed.some((receipt) => !isTrouble(receipt) && receipt.id !== 'requirements');
  const refuted = requirements.some(({ status }) => status === 'failed');
  return failed.some(isTrouble) && !real && !refuted ? 'invalid' : 'failed';
};

/**
 * Asks the engine after every step that failed whether what serves the app is still there.
 * An app whose network or database was taken away answers nothing, and that is not its failure.
 */
export const watchEngine = (ledger, checkEngine) => {
  const step = ledger.step.bind(ledger);
  ledger.step = (spec) =>
    step({
      ...spec,
      run: async () => {
        let result;
        let thrown = null;
        try {
          result = await spec.run();
          if (result.ok) return result;
        } catch (error) {
          if (error?.trouble === true) throw error;
          thrown = { error };
        }
        await checkEngine();
        if (thrown !== null) throw thrown.error;
        return result;
      },
    });
  return ledger;
};
