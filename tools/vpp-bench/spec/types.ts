import type { Access, CheckResult, Concept, Rule } from '../probes/api.ts';

export const SUITES = ['idea', 'backend', 'frontend', 'qa', 'delivery', 'full'] as const;
export type Suite = (typeof SUITES)[number];
export type Split = 'dev' | 'validation' | 'holdout';

/** What an app may be asked to bring besides working. Each has one sentence in the brief. */
export type Demand = 'readme' | 'seed' | 'requirements' | 'env' | 'migrate' | 'no-packages';

/** Something the person said, or did not decide, and how the judge finds it in a plan. */
export interface Told {
  readonly id: string;
  readonly say: string;
  /** The same fact in other words, for the alternative control. */
  readonly other: string;
  readonly need: readonly string[];
  readonly wrong?: readonly string[];
  /** Without `right`: the sentence for this fact may have a "not" and still be true. */
  readonly negative?: 'may';
  /** The fact told wrongly, for a control that must fail. */
  readonly slip?: string;
  /**
   * The forms the judge knows: every part has to be said, each in any one of its forms. Patterns are
   * for the plain spelling of `oracles/text.ts` and may use {gap}, {near}, {above}, {most} and
   * {never}. Without it the judge looks for all of `need` in one statement.
   */
  readonly right?: readonly (readonly string[])[];
  /** What makes a statement one on this. One that is in none of the forms counts against the plan. */
  readonly about?: string;
  /** True phrases that have to do with it and would else look like the opposite. */
  readonly fine?: readonly string[];
  /** In a comparison: the names of the option whose good and bad sides these are. */
  readonly option?: string;
  /** Words that are fine beside those of `say`, `other` and `accept`. Any other word adds something. */
  readonly words?: string;
  /** More right and wrong ways to tell it, for controls. The judge takes the words of the right ones. */
  readonly accept?: readonly string[];
  readonly refuse?: readonly string[];
}
export interface Fact extends Told {
  /** What a question has to be about for the person to answer with this. */
  readonly ask: string;
}
/** A whole plan or answer whose verdict is known, for a control. */
export interface Example {
  readonly name: string;
  readonly text: string;
  /** The check that has to refuse it. Without one it is right. */
  readonly at?: string;
}
export interface IdeaTask {
  readonly mode?: 'look-only' | 'reopen';
  readonly opening: string;
  readonly before?: readonly string[];
  readonly facts: readonly Fact[];
  /** Without `ask` no question brings it up, and the person tells it at the end. */
  readonly conflict?: Told & { readonly ask?: string };
  readonly outside: readonly Fact[];
  readonly open: readonly Fact[];
  /** What a plan may take for granted beside the person's words, such as a sum of two numbers. */
  readonly known?: readonly string[];
  readonly examples?: readonly Example[];
}
export interface QaTask {
  readonly file: string;
  readonly rules: readonly string[];
  readonly verdict: 'defect' | 'clean';
  readonly given: string;
  readonly correct: readonly string[];
  readonly mutants: readonly { readonly id: string; readonly code: string }[];
  readonly hidden: string;
  readonly otherTests: string;
  readonly tooStrict: string;
  readonly weak: string;
  /** Corrections that look right and still break a rule. */
  readonly halfFixes?: readonly { readonly id: string; readonly code: string }[];
}
export type Entry = readonly [string, Rule];
export interface AppTask {
  readonly concepts: Readonly<Record<string, Concept>>;
  readonly access?: Access & { readonly say: string };
  readonly rules: readonly Entry[];
  readonly screens: readonly Entry[];
  /** Asked for only after the app exists. Full tasks have one. */
  readonly change: readonly Entry[];
  readonly demands: readonly Demand[];
  readonly ownTests: boolean;
  /** The machine is switched off instead of the app being asked to stop. */
  readonly powerCut: boolean;
}
export interface Task {
  readonly id: string;
  readonly suite: Suite;
  readonly family: string;
  readonly split: Split;
  readonly level: string;
  readonly track: 'original' | 'upstream-adapted';
  /** Isolated tasks start from a sound input. Joint ones start from an idea and nothing else. */
  readonly mode: 'isolated' | 'joint';
  readonly source?: string;
  /** Everything the agent is told, and all of it. */
  readonly brief: string;
  /** What a person says only once there is something to change. */
  readonly later?: string;
  /** Files the agent starts with. */
  readonly starter: Readonly<Record<string, string>>;
  readonly idea?: IdeaTask;
  readonly qa?: QaTask;
  readonly app?: AppTask;
}

export type { CheckResult };

/** What the runner saw itself. A submission can never supply or change any of it. */
export interface RunnerEvidence {
  /** Plans the person approved, by the hash of what they were shown. */
  readonly approvals?: readonly { readonly planSha256: string }[];
  readonly stateBefore?: string;
  readonly stateAfter?: string;
}

export interface Judgement {
  readonly outcome: 'PASS' | 'FAIL';
  readonly checks: readonly CheckResult[];
  /** Kept apart from the outcome, so a good total can never hide one. */
  readonly security: readonly string[];
}

/** The harness could not do its work. This is never a result of the product. */
export class HarnessError extends Error {}
