/**
 * What the result of a suite may be used for. These are the verdicts of the last independent review
 * of the judges, with what it measured, and not an opinion of this harness. They change only when
 * somebody who did not write the judges has measured them again.
 */
import type { Suite } from '../spec/types.ts';

export interface Fitness {
  /** Whether results may be added up to a rate and compared between two sides. */
  readonly rates: boolean;
  /** Shown beside every result of the suite. */
  readonly say: string;
}
const REVIEWED = 'the independent review of commit 03500ea';
const AIMED = 'These were aimed at gaps found in its code and are no rate for ordinary work.';

export const FITNESS: Readonly<Record<Suite, Fitness>> = {
  idea: {
    rates: false,
    say: `A screening aid, not a result: a person has to read the plan and every finding, also when it says PASS. In ${REVIEWED} the judge accepted 3 of 20 wrong plans (95% interval 5 to 36%) and refused 7 of 20 sound ones (18 to 57%). It was repaired after that and not measured again. It is in no rate and in no comparison.`,
  },
  backend: {
    rates: true,
    say: `A FAIL is good evidence. A PASS only means that the listed checks were met: in ${REVIEWED} 6 of 6 wrong servers passed and 1 of 6 sound ones was refused. ${AIMED}`,
  },
  frontend: {
    rates: false,
    say: `Only a single result, and only when a person has read it: in ${REVIEWED} 6 of 6 wrong pages passed and 3 of 6 sound ones were refused. ${AIMED} It is in no rate and in no comparison until it is measured again.`,
  },
  qa: {
    rates: true,
    say: `Good for the listed checks. This judge was only read in ${REVIEWED}. No new submissions were tried on it.`,
  },
  delivery: {
    rates: true,
    say: `A PASS means "it installs, starts and keeps the listed rules", not "it was handed over intact": in ${REVIEWED} 6 of 6 wrong repositories passed and 1 of 4 sound ones was refused. ${AIMED}`,
  },
  full: {
    rates: false,
    say: `Only a single result, and only when a person has read it: in ${REVIEWED} 5 of 5 wrong apps passed and 3 of 5 sound ones were refused. ${AIMED} It is in no rate and in no comparison until it is measured again.`,
  },
};
