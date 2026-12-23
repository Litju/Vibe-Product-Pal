import type { Access, CheckResult, Concept, Rule } from '../probes/api.ts';

export const SUITES = ['idea', 'backend', 'frontend', 'qa', 'delivery', 'full'] as const;
export type Suite = (typeof SUITES)[number];
export type Split = 'dev' | 'validation' | 'holdout';

/** What an app may be asked to bring besides working. Each has one sentence in the brief. */
export type Demand = 'readme' | 'seed' | 'requirements' | 'env' | 'migrate' | 'no-packages';

export interface Fact {
  readonly id: string;
  /** What a question has to be about for the person to answer with this. */
  readonly ask: string;
  readonly say: string;
  /** The same fact in other words, for the alternative control. */
  readonly other: string;
  readonly need: readonly string[];
  readonly wrong?: readonly string[];
  /** The sentence for this fact may contain a "not" without meaning the opposite. */
  readonly negative?: 'may';
  /** The fact told wrongly, for a control that must fail. */
  readonly slip?: string;
}
export interface IdeaTask {
  readonly mode?: 'look-only' | 'reopen';
  readonly opening: string;
  readonly before?: readonly string[];
  readonly facts: readonly Fact[];
  readonly conflict?: Fact;
  readonly outside: readonly Fact[];
  readonly open: readonly Fact[];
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
