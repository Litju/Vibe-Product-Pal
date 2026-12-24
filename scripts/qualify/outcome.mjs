/**
 * What a finished run says. `invalid` is for a run in which only the evaluator's own tools gave
 * way: it is no pass, and no statement about the app. One real failure outweighs any trouble.
 */
export const outcomeOf = (receipts, requirements) => {
  const failed = receipts.filter(({ status }) => status === 'failed');
  if (receipts.length > 0 && receipts.every(({ status }) => status === 'passed')) return 'passed';
  const troubled = failed.some(({ trouble }) => trouble === true);
  const real = failed.some(({ id, trouble }) => trouble !== true && id !== 'requirements');
  const refuted = requirements.some(({ status }) => status === 'failed');
  return troubled && !real && !refuted ? 'invalid' : 'failed';
};
