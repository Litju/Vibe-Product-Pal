import { describe, expect, it } from 'vitest';
import {
  isStale,
  redactOutputTail,
  requirementCoverageFrom,
  summarizePredicates,
  verdict,
  type VerificationCheck,
  type VerificationReport,
} from '../src/verification';
import type { AcceptancePredicate } from '../src/implementation-spec';

const predicate = (id: string, kind: AcceptancePredicate['kind']): AcceptancePredicate => ({
  id,
  kind,
  statement: `${id} statement`,
  requirementIds: ['req-1'],
  target: 'room',
});

const spec = {
  predicates: [
    predicate('p-api', 'api-create-read'),
    predicate('p-missing', 'api-update'),
    predicate('p-fail', 'db-unique'),
    predicate('p-persist', 'persistence-restart'),
    predicate('p-ui', 'ui-screen'),
  ],
};

const testFile = (
  name: string,
  status: string,
  assertions: { title: string; status: string }[],
) => ({
  name,
  status,
  assertionResults: assertions,
});

describe('summarizePredicates', () => {
  it('maps passed, failed and missing predicates, never counting a missing test as passed', () => {
    const coverage = summarizePredicates(spec, {
      testResults: [
        testFile('/work/tests/api.test.ts', 'failed', [
          { title: '[p-api] creates and reads', status: 'passed' },
          { title: '[p-fail] duplicate name conflicts', status: 'failed' },
        ]),
        testFile('/work/tests/persistence.test.ts', 'passed', [
          { title: '[p-persist] survives restart', status: 'passed' },
        ]),
        testFile('/work/tests/ui.test.tsx', 'passed', [
          { title: '[p-ui] lists rooms', status: 'passed' },
        ]),
      ],
    });
    const status = Object.fromEntries(coverage.map((row) => [row.id, row.status]));
    expect(status).toEqual({
      'p-api': 'passed',
      'p-missing': 'not-covered',
      'p-fail': 'failed',
      'p-persist': 'passed',
      'p-ui': 'passed',
    });
  });

  it('marks predicates invalid when their expected test file failed to load', () => {
    const coverage = summarizePredicates(spec, {
      testResults: [
        testFile('/work/tests/api.test.ts', 'failed', []),
        testFile('/work/tests/persistence.test.ts', 'passed', [
          { title: '[p-persist] survives restart', status: 'passed' },
        ]),
        testFile('/work/tests/ui.test.tsx', 'passed', [
          { title: '[p-ui] lists rooms', status: 'passed' },
        ]),
      ],
    });
    const status = Object.fromEntries(coverage.map((row) => [row.id, row.status]));
    expect(status['p-api']).toBe('invalid');
    expect(status['p-fail']).toBe('invalid');
    expect(status['p-persist']).toBe('passed');
  });

  it('does not count skipped or pending tests as covering a predicate', () => {
    const coverage = summarizePredicates(
      { predicates: [predicate('p-api', 'api-create-read')] },
      {
        testResults: [
          testFile('/work/tests/api.test.ts', 'passed', [
            { title: '[p-api] creates and reads', status: 'pending' },
          ]),
        ],
      },
    );
    expect(coverage[0]?.status).toBe('not-covered');
  });
});

const check = (
  kind: VerificationCheck['kind'],
  status: VerificationCheck['status'],
  overrides: Partial<VerificationCheck> = {},
): VerificationCheck => ({
  kind,
  status,
  command: null,
  exitCode: status === 'passed' ? 0 : null,
  durationMs: null,
  sourceFingerprint: 'src-1',
  specFingerprint: 'spec-1',
  outputTail: '',
  ...overrides,
});

const passingPredicate = {
  id: 'p-api',
  kind: 'api-create-read' as const,
  status: 'passed' as const,
  tests: [],
};

describe('verdict', () => {
  it('is verified only when every applicable check passed and every predicate passed', () => {
    const report = {
      checks: [check('install', 'passed'), check('unit', 'passed'), check('ui', 'unsupported')],
      predicates: [passingPredicate],
    };
    expect(verdict(report).verdict).toBe('verified');
  });

  it('is not verified when a scaffold test passes but a predicate is not covered', () => {
    const report = {
      checks: [check('unit', 'passed'), check('api', 'passed')],
      predicates: [
        passingPredicate,
        { id: 'p-x', kind: 'api-update' as const, status: 'not-covered' as const, tests: [] },
      ],
    };
    const result = verdict(report);
    expect(result.verdict).toBe('not-verified');
    expect(result.reasons).toContain('predicate p-x: not-covered');
  });

  it('is not verified when any applicable check is not run, failed or invalid', () => {
    for (const status of ['not-run', 'failed', 'invalid'] as const) {
      const result = verdict({
        checks: [check('typecheck', 'passed'), check('build', status)],
        predicates: [passingPredicate],
      });
      expect(result.verdict).toBe('not-verified');
    }
  });

  it('is not verified without any predicate to cover', () => {
    expect(verdict({ checks: [check('unit', 'passed')], predicates: [] }).verdict).toBe(
      'not-verified',
    );
  });
});

describe('isStale', () => {
  const report: Pick<VerificationReport, 'sourceFingerprint' | 'specFingerprint' | 'checks'> = {
    sourceFingerprint: 'src-1',
    specFingerprint: 'spec-1',
    checks: [check('unit', 'passed')],
  };

  it('is false only when every fingerprint still matches', () => {
    expect(isStale(report, 'src-1', 'spec-1')).toBe(false);
  });

  it('is true when the source changed, the spec changed, or one check is out of date', () => {
    expect(isStale(report, 'src-2', 'spec-1')).toBe(true);
    expect(isStale(report, 'src-1', 'spec-2')).toBe(true);
    expect(
      isStale(
        { ...report, checks: [check('unit', 'passed', { sourceFingerprint: 'old' })] },
        'src-1',
        'spec-1',
      ),
    ).toBe(true);
  });
});

describe('redactOutputTail', () => {
  it('keeps only the tail and removes credentials', () => {
    const lines = Array.from({ length: 100 }, (_, index) => `line ${index}`);
    lines.push('DATABASE_URL=postgres://admin:hunter2@db.example:5432/app');
    lines.push('api_key = sk-live-abcdef123456');
    const tail = redactOutputTail(lines.join('\n'), 5);
    expect(tail.split('\n')).toHaveLength(5);
    expect(tail).not.toContain('hunter2');
    expect(tail).not.toContain('sk-live-abcdef123456');
    expect(tail).toContain('[REDACTED]');
  });
});

describe('requirementCoverageFrom', () => {
  const wanted = [
    { id: 'a', statement: 'A holds.' },
    { id: 'b', statement: 'B holds.' },
  ];

  it('counts only requirements the run says a passing test proved', () => {
    const output = 'noise\nRequirement results: {"passed":["a","other"],"failed":["b"]}\n';
    expect(requirementCoverageFrom(wanted, output)).toEqual({
      total: 2,
      passed: 1,
      unproven: ['B holds.'],
    });
  });

  it('proves nothing when the line is missing or unreadable, whatever else was printed', () => {
    for (const output of ['', 'all good', 'Requirement results: {oops'])
      expect(requirementCoverageFrom(wanted, output).passed).toBe(0);
  });
});
