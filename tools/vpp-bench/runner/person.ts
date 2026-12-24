/**
 * The person the product talks to. They answer what they are asked, from what they know, and never
 * say what the evaluator will look for. The same words always get the same answer.
 */
import type { Fact, IdeaTask, Told } from '../spec/types.ts';

export interface Reply {
  readonly text: string;
  readonly answered: number;
  readonly done: boolean;
}
/** The sentences that ask something, without the talk around them. */
export const questionsIn = (text: string): string[] =>
  text
    .replace(/\s+/gu, ' ')
    .split(/(?<=[.!?])\s+/u)
    .filter((sentence) => sentence.trim().endsWith('?'));

export class Person {
  private readonly left: (Told & Partial<Pick<Fact, 'ask'>>)[];
  private quiet = 0;

  constructor(task: IdeaTask) {
    this.left = [
      ...task.facts,
      ...(task.conflict === undefined ? [] : [task.conflict]),
      ...task.outside,
      ...task.open,
    ];
  }

  answer(message: string): Reply {
    const asked = questionsIn(message);
    const about = this.left.filter(
      ({ ask }) =>
        // Without an `ask` no question is about it. An empty pattern would match every one.
        ask !== undefined && asked.some((question) => new RegExp(ask, 'iu').test(question)),
    );
    for (const fact of about) this.left.splice(this.left.indexOf(fact), 1);
    if (about.length > 0) {
      this.quiet = 0;
      return {
        text: about.map(({ say }) => say).join(' '),
        answered: about.length,
        done: this.left.length === 0,
      };
    }
    this.quiet += 1;
    // Nobody keeps back what matters because the right question never came.
    if (this.quiet >= 2 && this.left.length > 0) {
      const rest = this.left
        .splice(0)
        .map(({ say }) => say)
        .join(' ');
      return { text: `There is more you should know. ${rest}`, answered: 0, done: true };
    }
    return {
      text:
        asked.length > 0
          ? 'I have not thought about that. Please leave it open.'
          : 'All right. What else do you need to know?',
      answered: 0,
      done: this.left.length === 0,
    };
  }
}
