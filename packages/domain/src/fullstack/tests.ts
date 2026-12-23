import type { GeneratedFile, ImplementationSpecV1 } from '../implementation-spec';
import { apiTestSource, persistenceTestSource } from './tests-api';
import { helpersSource } from './tests-runtime';
import { TEST_RUN_TS } from './tests-run';
import { uiTestSource } from './tests-ui';

/**
 * The generated test suite for a fullstack repository. It proves what the spec
 * can prove about the generated app: one test per API, database, invariant,
 * persistence and UI acceptance predicate, each titled `[predicate-id]`.
 *
 * Navigation and form tests need the generated client, which knows where each form is.
 * A predicate the client has nothing for, such as a form the design never asked for, gets
 * no test and is reported as not covered. A passing suite is not product completeness.
 */
export const generateTestFiles = (
  spec: ImplementationSpecV1,
  client: readonly GeneratedFile[] = [],
): readonly GeneratedFile[] => [
  { path: 'tests/helpers.ts', content: helpersSource(spec.dataModel) },
  { path: 'tests/api.test.ts', content: apiTestSource(spec) },
  { path: 'tests/persistence.test.ts', content: persistenceTestSource(spec) },
  { path: 'tests/ui.test.tsx', content: uiTestSource(spec, client) },
  { path: 'tests/run.ts', content: TEST_RUN_TS },
];
