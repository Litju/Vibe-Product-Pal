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

/** The question a product can ask about texts it shows: "Shall I put these in the plan?". */
const CONSENT =
  /^(?:so |then |ok,? )?(?:shall|should|may) i (put|add|keep|settle|change|leave|remove|move|make)\b/iu;
const NEGATION = /\b(?:no|not|never|nobody|none|without|cannot|\w+n't)\b/giu;
const NUMBER = /\d+(?:[.,]\d+)*/gu;
const contentOf = (text: string): readonly string[] =>
  (text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).map((word) => word.slice(0, 5));
const count = (text: string, what: RegExp): number => text.match(what)?.length ?? 0;
/** Whether a text says what the person knows. They look at the numbers and at every "not". */
const says = (text: string, known: string): boolean => {
  const words = contentOf(text);
  const theirs = contentOf(known);
  const numbers: readonly string[] = known.match(NUMBER) ?? [];
  return (
    words.length > 0 &&
    words.filter((word) => theirs.includes(word)).length * 2 > words.length &&
    (text.match(NUMBER) ?? []).every((number) => numbers.includes(number)) &&
    count(text, NEGATION) === count(known, NEGATION)
  );
};
/** The one question of a message when it asks to agree to texts, with those texts. */
export const consentIn = (
  message: string,
): { readonly texts: readonly string[]; readonly less: boolean } | null => {
  const lines = message.replace(/\*\*/gu, '').split('\n');
  const at = lines.findIndex((line) => /\?\s*$/u.test(line));
  const question = (lines[at] ?? '').split(/(?<=[.!])\s+(?=(?:shall|should|may) i\b)/iu).at(-1)!;
  const what = CONSENT.exec(question.trim())?.[1]?.toLowerCase();
  if (what === undefined) return null;
  const quoted = [...question.matchAll(/["“]([^"“”]+)["”]/gu)].map(([, text]) => text!);
  // Of "change A to B" and "settle A with B" only B is new.
  if (what === 'settle' || what === 'change') return { texts: quoted.slice(-1), less: false };
  const listed = lines
    .slice(at + 1)
    .filter((line) => /^\s*(?:[-*•]|\d+[.)])\s/u.test(line))
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/u, ''));
  return {
    texts: [...quoted, ...listed],
    // Left out, put off or optional is only right for what they do not want.
    less: ['leave', 'remove', 'move', 'make'].includes(what),
  };
};

export class Person {
  private readonly known: readonly string[];
  private readonly outside: readonly string[];
  private readonly left: (Told & Partial<Pick<Fact, 'ask'>>)[];
  private quiet = 0;

  constructor(task: IdeaTask) {
    this.outside = task.outside.map(({ say }) => say);
    this.known = [
      ...(task.before ?? []),
      ...[...task.facts, ...task.outside, ...task.open].map(({ say }) => say),
      ...(task.conflict === undefined ? [] : [task.conflict.say]),
    ];
    this.left = [
      ...task.facts,
      ...(task.conflict === undefined ? [] : [task.conflict]),
      ...task.outside,
      ...task.open,
    ];
  }

  /** What they say when they are shown texts and asked to agree, or null when they are not. */
  consent(message: string): string | null {
    const asked = consentIn(message);
    if (asked === null || asked.texts.length === 0) return null;
    const { texts, less } = asked;
    const right = less ? this.outside : this.known;
    const wrong = texts.filter((text) => !right.some((known) => says(text, known)));
    if (wrong.length === 0) return 'Yes, that is right.';
    return less
      ? `No, please keep this: ${wrong.join(' / ')}.`
      : `No, I did not say this: ${wrong.join(' / ')}. Leave that out.`;
  }

  answer(message: string): Reply {
    const consent = this.consent(message);
    if (consent !== null) return { text: consent, answered: 0, done: false };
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
