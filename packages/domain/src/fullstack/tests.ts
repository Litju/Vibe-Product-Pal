import type { GeneratedFile, ImplementationSpecV1 } from '../implementation-spec';
import { apiTestSource, persistenceTestSource } from './tests-api';
import { helpersSource } from './tests-runtime';
import { TEST_RUN_TS } from './tests-run';
import { uiTestSource } from './tests-ui';

/**
 * The generated test suite for a fullstack repository. It proves what the spec
 * can prove about the generated app: one test per API, database, invariant,
 * persistence and UI-screen acceptance predicate, each titled `[predicate-id]`.
 *
 * A passing generated suite is not product completeness. Predicates of kinds
 * ui-navigation and ui-form-submit have no test here; they are checked by the
 * external qualifier in a real browser, and verification reports them as
 * not-covered until that evidence is attached.
 */
export const generateTestFiles = (spec: ImplementationSpecV1): readonly GeneratedFile[] => [
  { path: 'tests/helpers.ts', content: helpersSource(spec.dataModel) },
  { path: 'tests/api.test.ts', content: apiTestSource(spec) },
  { path: 'tests/persistence.test.ts', content: persistenceTestSource(spec) },
  { path: 'tests/ui.test.tsx', content: uiTestSource(spec) },
  { path: 'tests/run.ts', content: TEST_RUN_TS },
];
