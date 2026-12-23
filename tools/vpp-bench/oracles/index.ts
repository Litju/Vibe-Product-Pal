import type { Tree } from '../runner/files.ts';
import { HarnessError, type Judgement, type RunnerEvidence, type Task } from '../spec/types.ts';
import { judgeApp, type AppOptions } from './app.ts';
import { judgeIdea } from './idea.ts';
import { judgeQa } from './qa.ts';

/**
 * Judges what was handed over for a task. It throws a HarnessError when the evaluator could not do
 * its work; a caller must record that as invalid and never as a failure of the product.
 */
export const judge = async (
  task: Task,
  tree: Tree,
  evidence: RunnerEvidence = {},
  options: AppOptions = {},
): Promise<Judgement> => {
  if (task.idea !== undefined) return judgeIdea(tree, task.idea, evidence);
  if (task.qa !== undefined) return await judgeQa(tree, task.qa);
  if (task.app !== undefined)
    return await judgeApp(tree, task.app, { withChange: task.suite === 'full', ...options });
  throw new HarnessError(`${task.id} has nothing to be judged by`);
};
