/**
 * tests/run.ts, the generated repository's `test` script.
 *
 * Vitest has been seen to exit 0 with no result at all: the system ended its worker for
 * using too much memory, and a suite that never ran read as a pass. So the exit code is
 * believed only next to a finished report that covers every test file.
 */
export const TEST_RUN_TS = `import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Report {
  readonly success: boolean;
  readonly numTotalTests: number;
  readonly testResults: readonly {
    readonly name: string;
    readonly assertionResults?: readonly { readonly title: string; readonly status: string }[];
  }[];
}

const root = fileURLToPath(new URL('..', import.meta.url));
const filters = process.argv.slice(2);
const directory = mkdtempSync(join(tmpdir(), 'test-report-'));
const reportFile = join(directory, 'report.json');

const readReport = (): Report | null => {
  try {
    return JSON.parse(readFileSync(reportFile, 'utf8')) as Report;
  } catch {
    return null;
  }
};

const problemWith = (report: Report | null): string | null => {
  if (report === null) return 'the run ended before it reported a result (it may have run out of memory)';
  if (report.numTotalTests === 0) return 'no test ran';
  if (!report.success) return 'a test failed';
  if (filters.length > 0) return null;
  const reported = report.testResults.map((result) => result.name.replaceAll(String.fromCharCode(92), '/'));
  const missing = readdirSync(join(root, 'tests'))
    .filter((name) => /[.]test[.]tsx?$/.test(name))
    .filter((name) => !reported.some((path) => path.endsWith('/tests/' + name)));
  return missing.length === 0 ? null : 'these test files never reported: ' + missing.join(', ');
};

// One worker: each file holds its own database of about one gigabyte while it starts.
const run = spawnSync(
  process.execPath,
  [
    join(root, 'node_modules', 'vitest', 'vitest.mjs'),
    'run',
    '--maxWorkers=1',
    '--reporter=default',
    '--reporter=json',
    '--outputFile.json=' + reportFile,
    ...filters,
  ],
  // Under NODE_ENV=production React leaves out what component tests need.
  { cwd: root, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test' } },
);
const report = readReport();
const problem = problemWith(report);
// Tests that prove a requirement carry its id: '[id] what it says'.
const proven = new Map<string, boolean>();
for (const { title, status } of (report?.testResults ?? []).flatMap((file) => file.assertionResults ?? [])) {
  const id = title.startsWith('[') ? title.slice(1, title.indexOf(']')) : '';
  if (id !== '') proven.set(id, status === 'passed' && proven.get(id) !== false);
}
const idsWhere = (wanted: boolean) => [...proven].filter(([, passed]) => passed === wanted).map(([id]) => id);
rmSync(directory, { recursive: true, force: true });
if (problem !== null) console.error('Tests did not pass: ' + problem + '.');
// On the error stream, which is printed last and so survives when long output is shortened.
console.error('Requirement results: ' + JSON.stringify({ passed: idsWhere(true), failed: idsWhere(false) }));
process.exitCode = problem === null ? (run.status ?? 1) : run.status || 1;
`;
