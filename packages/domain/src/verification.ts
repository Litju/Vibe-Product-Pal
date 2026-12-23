import type {
  AcceptancePredicate,
  AcceptancePredicateKind,
  ImplementationSpecV1,
} from './implementation-spec';

/**
 * What was verified about a generated repository, and how strongly.
 *
 * A passing scaffold test must never read as a complete product. `verdict` only
 * returns `verified` when every applicable check passed and every acceptance
 * predicate has a passing test that really exercised it.
 */
export const VERIFICATION_CHECK_KINDS = [
  'install',
  'typecheck',
  'build',
  'unit',
  'api',
  'persistence',
  'ui',
  'clean-room',
] as const;
export type VerificationCheckKind = (typeof VERIFICATION_CHECK_KINDS)[number];

export const VERIFICATION_STATUSES = [
  'passed',
  'failed',
  'not-run',
  'unsupported',
  'invalid',
] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export interface VerificationCheck {
  readonly kind: VerificationCheckKind;
  readonly status: VerificationStatus;
  readonly command: string | null;
  readonly exitCode: number | null;
  readonly durationMs: number | null;
  readonly sourceFingerprint: string | null;
  readonly specFingerprint: string | null;
  /** Redacted tail of the command output. Never the full log. */
  readonly outputTail: string;
}

export const PREDICATE_STATUSES = ['passed', 'failed', 'not-covered', 'invalid'] as const;
export type PredicateStatus = (typeof PREDICATE_STATUSES)[number];

export interface PredicateCoverage {
  readonly id: string;
  readonly kind: AcceptancePredicateKind;
  readonly status: PredicateStatus;
  /** Test titles that carried the predicate id, for traceability. */
  readonly tests: readonly string[];
}

export interface VerificationReport {
  readonly format: 'vpp-verification.v1';
  readonly specFingerprint: string;
  readonly sourceFingerprint: string;
  readonly checks: readonly VerificationCheck[];
  readonly predicates: readonly PredicateCoverage[];
}

/** Predicates whose tests the generated suite is expected to carry. */
const PERSISTENCE_KINDS: readonly AcceptancePredicateKind[] = ['persistence-restart'];
const UI_KINDS: readonly AcceptancePredicateKind[] = [
  'ui-screen',
  'ui-navigation',
  'ui-form-submit',
  'ui-auth',
];

/** Which generated test file a predicate's tests must live in. */
export const expectedTestFileFor = (
  kind: AcceptancePredicateKind,
): 'api' | 'persistence' | 'ui' => {
  if (PERSISTENCE_KINDS.includes(kind)) return 'persistence';
  if (UI_KINDS.includes(kind)) return 'ui';
  return 'api';
};

/** The subset of Vitest's JSON reporter output this module reads. */
export interface VitestJsonResult {
  readonly testResults: readonly {
    readonly name: string;
    readonly status: string;
    readonly message?: string;
    readonly assertionResults: readonly {
      readonly title: string;
      readonly fullName?: string;
      readonly status: string;
    }[];
  }[];
}

const idFromTitle = (title: string): string | null => {
  const match = /^\[([^\]]+)\]/.exec(title);
  return match ? match[1]! : null;
};

/**
 * Map every acceptance predicate to passed, failed, not-covered or invalid.
 *
 * - A predicate with no test titled `[id] ...` is `not-covered`, never passed.
 * - A predicate whose expected test file failed to load (no assertions ran) is
 *   `invalid`: its result says nothing about the product.
 * - Skipped, pending or todo tests do not count as covering a predicate.
 */
export const summarizePredicates = (
  spec: Pick<ImplementationSpecV1, 'predicates'>,
  vitestJson: VitestJsonResult,
): readonly PredicateCoverage[] => {
  const byId = new Map<string, { status: string; title: string; file: string }[]>();
  const brokenFiles = new Set<'api' | 'persistence' | 'ui'>();

  for (const file of vitestJson.testResults) {
    const fileKind = fileKindOf(file.name);
    const loadFailed = file.status === 'failed' && file.assertionResults.length === 0;
    if (loadFailed && fileKind) brokenFiles.add(fileKind);
    for (const assertion of file.assertionResults) {
      const id = idFromTitle(assertion.title);
      if (!id) continue;
      const list = byId.get(id) ?? [];
      list.push({ status: assertion.status, title: assertion.title, file: fileKind ?? 'api' });
      byId.set(id, list);
    }
  }

  return spec.predicates.map((predicate: AcceptancePredicate): PredicateCoverage => {
    const expected = expectedTestFileFor(predicate.kind);
    const hits = byId.get(predicate.id) ?? [];
    const tests = hits.map((hit) => hit.title);
    if (brokenFiles.has(expected))
      return { id: predicate.id, kind: predicate.kind, status: 'invalid', tests };
    const counted = hits.filter((hit) => hit.status === 'passed' || hit.status === 'failed');
    if (counted.length === 0)
      return { id: predicate.id, kind: predicate.kind, status: 'not-covered', tests };
    if (counted.some((hit) => hit.status === 'failed'))
      return { id: predicate.id, kind: predicate.kind, status: 'failed', tests };
    if (counted.some((hit) => hit.status !== 'passed' && hit.status !== 'failed'))
      return { id: predicate.id, kind: predicate.kind, status: 'not-covered', tests };
    return { id: predicate.id, kind: predicate.kind, status: 'passed', tests };
  });
};

/** How much of what the plan asks for the generated tests proved in one run. */
export interface RequirementCoverage {
  readonly total: number;
  readonly passed: number;
  /** What no passing test proved, in the plan's own words. */
  readonly unproven: readonly string[];
}

/**
 * Reads the line the generated test script prints last. A run without that line, for example
 * because the script was replaced, proves nothing, whatever its exit code was.
 */
export const requirementCoverageFrom = (
  predicates: readonly Pick<AcceptancePredicate, 'id' | 'statement'>[],
  output: string,
): RequirementCoverage => {
  const line = output
    .split(/\r?\n/u)
    .reverse()
    .find((candidate) => candidate.includes('Requirement results: '));
  let passed: ReadonlySet<unknown> = new Set();
  try {
    const parsed = JSON.parse(line?.slice(line.indexOf('{')) ?? '{}') as { passed?: unknown };
    if (Array.isArray(parsed.passed)) passed = new Set(parsed.passed);
  } catch {
    // An unreadable line proves nothing either.
  }
  const unproven = predicates.filter(({ id }) => !passed.has(id));
  return {
    total: predicates.length,
    passed: predicates.length - unproven.length,
    unproven: unproven.map(({ statement }) => statement),
  };
};

const fileKindOf = (name: string): 'api' | 'persistence' | 'ui' | null => {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? '';
  if (/^api(-\d+)?\.test\.ts$/.test(base)) return 'api';
  if (base === 'persistence.test.ts') return 'persistence';
  if (base === 'ui.test.tsx') return 'ui';
  return null;
};

/** A report is stale when either fingerprint no longer matches what is on disk. */
export const isStale = (
  report: Pick<VerificationReport, 'sourceFingerprint' | 'specFingerprint' | 'checks'>,
  currentSourceFingerprint: string,
  currentSpecFingerprint: string,
): boolean => {
  if (report.sourceFingerprint !== currentSourceFingerprint) return true;
  if (report.specFingerprint !== currentSpecFingerprint) return true;
  return report.checks.some(
    (check) =>
      (check.sourceFingerprint !== null && check.sourceFingerprint !== currentSourceFingerprint) ||
      (check.specFingerprint !== null && check.specFingerprint !== currentSpecFingerprint),
  );
};

export type Verdict = 'verified' | 'not-verified';

/**
 * `verified` only when no check is failed, invalid or not-run (unsupported checks
 * are not applicable and are skipped), there is at least one passed check, and
 * every predicate is passed.
 */
export const verdict = (
  report: Pick<VerificationReport, 'checks' | 'predicates'>,
): { readonly verdict: Verdict; readonly reasons: readonly string[] } => {
  const reasons: string[] = [];
  const applicable = report.checks.filter((check) => check.status !== 'unsupported');
  for (const check of applicable) {
    if (check.status !== 'passed') reasons.push(`${check.kind}: ${check.status}`);
  }
  if (applicable.length === 0) reasons.push('no applicable checks ran');
  for (const predicate of report.predicates) {
    if (predicate.status !== 'passed')
      reasons.push(`predicate ${predicate.id}: ${predicate.status}`);
  }
  if (report.predicates.length === 0) reasons.push('no acceptance predicates to cover');
  return reasons.length === 0
    ? { verdict: 'verified', reasons }
    : { verdict: 'not-verified', reasons };
};

const SECRET_PATTERNS: readonly RegExp[] = [
  /postgres(?:ql)?:\/\/[^\s:@/]+:[^\s@/]+@/gi,
  /\b(?:sk|pk|ghp|gho|github_pat|xox[bp])[-_][A-Za-z0-9_-]{8,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(password|passwd|secret|token|api[_-]?key)(\s*[:=]\s*)\S+/gi,
];

/**
 * Keep the last `maxLines` lines and `maxChars` characters of command output,
 * with anything that looks like a credential replaced.
 */
export const redactOutputTail = (output: string, maxLines = 40, maxChars = 4000): string => {
  let text = output;
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (...args: unknown[]) => {
      const label = typeof args[1] === 'string' ? args[1] : null;
      const sep = typeof args[2] === 'string' ? args[2] : '';
      return label !== null ? `${label}${sep}[REDACTED]` : '[REDACTED]';
    });
  }
  const lines = text.split(/\r?\n/);
  const tail = lines.slice(-maxLines).join('\n');
  return tail.length > maxChars ? tail.slice(-maxChars) : tail;
};
