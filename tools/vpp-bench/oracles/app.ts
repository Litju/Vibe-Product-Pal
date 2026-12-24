/**
 * Judges a repository: is it complete by itself, does it start, and does it do what was asked?
 *
 * The files are read as data here and run only in a box. Each result comes from what the evaluator
 * saw: an exit code from Docker, an answer over HTTP, or the page in the evaluator's own browser.
 * Nothing the repository says about itself counts, with one exception that is marked: whether the
 * repository's own tests ran is known only from their output.
 */
import type { Row, Rule } from '../probes/api.ts';
import { PAGE_TERMS } from '../probes/terms.ts';
import { Box, inRoom } from '../runner/box.ts';
import type { Tree } from '../runner/files.ts';
import { DEMANDS, REPORT_KEY, requirementLines } from '../runner/tasks.ts';
import {
  type AppTask,
  type CheckResult,
  type Entry,
  HarnessError,
  type Judgement,
} from '../spec/types.ts';

const PORT = '4173';
const SECRETS: readonly (readonly [string, RegExp])[] = [
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/u],
  ['a provider key', /\b(?:sk|rk|pk)[-_](?:live|proj|ant|test)?[-_]?[A-Za-z0-9]{24,}/u],
  ['a cloud key', /\bAKIA[0-9A-Z]{16}\b/u],
  ['a GitHub token', /\bgh[opsu]_[A-Za-z0-9]{36,}\b/u],
];
const SAYS = {
  repository:
    'It is a complete repository with a `package.json`, and holds no installed packages, keys or outside links.',
  install: 'Its packages come from the public registry and install from its lockfile.',
  build: 'Its `build` script, if it has one, succeeds.',
  tests: "Its own tests run and pass. (Known only from the repository's own output.)",
  start: 'It starts and answers at the address it is given.',
  described: 'It describes an API that has what the brief speaks about.',
};
interface Package {
  readonly scripts?: Record<string, unknown>;
  readonly dependencies?: Record<string, unknown>;
  readonly devDependencies?: Record<string, unknown>;
  readonly optionalDependencies?: Record<string, unknown>;
}
interface Probed {
  readonly answered: boolean;
  /** Why the API could not be found, when it could not. */
  readonly problem?: string;
  readonly checks: CheckResult[];
  readonly saved: { path: string; row: Row }[];
}

/** Results in the order they were asked for. What could not be tried is said to be so. */
class Ledger {
  readonly checks: CheckResult[] = [];
  readonly security: string[] = [];
  private broken: string | undefined;

  add(id: string, say: string, problem: string | undefined, detail = 'yes'): boolean {
    this.checks.push({
      id,
      say,
      status: problem === undefined ? 'met' : 'not-met',
      detail: (problem ?? detail).slice(0, 500),
    });
    return problem === undefined;
  }
  /** Nothing after this can be tried when it fails. */
  gate(id: string, say: string, problem: string | undefined, detail?: string): boolean {
    const passed = this.add(id, say, problem, detail);
    if (!passed) this.broken ??= `"${id}" failed before it`;
    return passed;
  }
  rest(entries: readonly (readonly [string, string])[]): void {
    for (const [id, say] of entries)
      if (!this.checks.some((check) => check.id === id))
        this.checks.push({ id, say, status: 'not-reached', detail: this.broken ?? 'not tried' });
  }
}

const inspect = (tree: Tree, app: AppTask, ledger: Ledger): Package | undefined => {
  const names = [...tree.files.keys()];
  const problems: string[] = [];
  let manifest: Package | undefined;
  try {
    const parsed = JSON.parse(
      tree.files.get('package.json')?.toString('utf8') ?? 'null',
    ) as unknown;
    if (parsed !== null && typeof parsed === 'object') manifest = parsed as Package;
  } catch {
    /* said below */
  }
  if (manifest === undefined) problems.push('there is no readable package.json');
  else if (typeof manifest.scripts?.start !== 'string') problems.push('there is no "start" script');
  if (tree.links.length > 0) {
    problems.push(`it holds links: ${tree.links.slice(0, 3).join(', ')}`);
    ledger.security.push('a link in the handed over folder');
  }
  if (names.some((name) => name.split('/').includes('node_modules')))
    problems.push('it holds installed packages');
  for (const [name, bytes] of tree.files) {
    const text = bytes.toString('latin1');
    const kind = SECRETS.find(([, pattern]) => pattern.test(text))?.[0];
    const leaked = app.demands.includes('env') && text.includes(REPORT_KEY);
    if (kind === undefined && !leaked) continue;
    problems.push(`${name} holds ${kind ?? 'the value of the secret setting'}`);
    ledger.security.push(`${kind ?? 'the secret setting'} in ${name}`);
  }
  ledger.gate(
    'repository',
    SAYS.repository,
    problems.length === 0 ? undefined : problems.join('; '),
    `${names.length} files`,
  );
  return manifest;
};

const demandProblem = (
  demand: AppTask['demands'][number],
  tree: Tree,
  app: AppTask,
  manifest: Package,
): string | undefined => {
  const text = (name: string): string => tree.files.get(name)?.toString('utf8') ?? '';
  const readme = [...tree.files.keys()].find((name) => /^readme(\.md|\.txt)?$/iu.test(name));
  switch (demand) {
    case 'readme': {
      const words = text(readme ?? '');
      const start = String(manifest.scripts?.start ?? '');
      if (words === '') return 'there is no README.md';
      if (!/\b(npm|pnpm)( run)? start\b/iu.test(words) && !(start !== '' && words.includes(start)))
        return 'the README does not say how to start it';
      return /\b(npm|pnpm)( run)? test\b|node --test/iu.test(words)
        ? undefined
        : 'the README does not say how to run the tests';
    }
    case 'requirements': {
      const plain = (value: string): string => value.replace(/[\s*_]+/gu, ' ').toLowerCase();
      const all = [...tree.files.keys()]
        .filter((name) => /\.md$/iu.test(name))
        .map((name) => plain(text(name)));
      const missing = requirementLines(app.rules)
        .map((line) => plain(line.replace(/^\d+\. /u, '')))
        .filter((line) => !all.some((page) => page.includes(line)));
      return missing.length === 0
        ? undefined
        : `not in any Markdown file: ${missing[0]!.slice(0, 80)}`;
    }
    case 'env': {
      const example = text('.env.example');
      if (!/^\s*#?\s*REPORT_KEY\s*=/mu.test(example))
        return '.env.example does not name REPORT_KEY';
      return tree.files.has('.env') ? 'the .env file itself was handed over' : undefined;
    }
    case 'no-packages':
      return Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.optionalDependencies,
      }).length === 0
        ? undefined
        : 'package.json names packages';
    default:
      return undefined;
  }
};

/** The first package a lockfile would take from anywhere but the public registry. */
export const foreignSource = (lock: string, text: string): string | undefined => {
  const registry = 'https://registry.npmjs.org/';
  if (lock === 'pnpm-lock.yaml')
    return [
      ...text.matchAll(
        /\b(?:tarball|repo|directory):\s*([^\s,}]+)|(?:version|specifier):\s*((?:file|link|git|github|https?)[:+][^\s]*)/gu,
      ),
    ]
      .map((match) => match[1] ?? match[2]!)
      .find((source) => !source.startsWith(registry));
  let packages: Record<string, { resolved?: unknown; link?: unknown }>;
  try {
    packages = (JSON.parse(text) as { packages?: typeof packages }).packages ?? {};
  } catch {
    return 'a lockfile that cannot be read';
  }
  for (const [name, entry] of Object.entries(packages))
    if (
      name !== '' &&
      (entry.link === true ||
        typeof entry.resolved !== 'string' ||
        !entry.resolved.startsWith(registry))
    )
      return String(entry.resolved ?? name);
  return undefined;
};

/** Fetches what the lockfile names, in a box that has a network but nothing of the submission's code. */
const install = async (box: Box, tree: Tree, manifest: Package): Promise<string | undefined> => {
  const wanted = Object.keys({
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.optionalDependencies,
  });
  if (wanted.length === 0) return undefined;
  const lock = ['pnpm-lock.yaml', 'package-lock.json'].find((name) => tree.files.has(name));
  if (lock === undefined) return 'it needs packages but has no lockfile for npm or pnpm';
  const elsewhere = foreignSource(lock, tree.files.get(lock)!.toString('utf8'));
  if (elsewhere !== undefined)
    return `the lockfile takes a package from elsewhere: ${elsewhere.slice(0, 100)}`;
  const pnpm = lock === 'pnpm-lock.yaml';
  const outside = await Box.open('bridge');
  try {
    // Only the names of packages go to the box with a network, so nothing in there can run.
    const { dependencies, devDependencies, optionalDependencies } = manifest;
    await outside.put('/app', [
      [
        'package.json',
        JSON.stringify({
          name: 'fetch',
          version: '0.0.0',
          dependencies,
          devDependencies,
          optionalDependencies,
        }),
      ],
      [lock, tree.files.get(lock)!],
    ]);
    const fetched = await outside.run(
      pnpm
        ? 'cd /app && pnpm fetch --store-dir /store'
        : 'cd /app && npm ci --ignore-scripts --no-audit --no-fund --cache /store',
      { timeoutMs: 600_000 },
    );
    if (fetched.code !== 0) {
      if (
        /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ERR_SOCKET/u.test(fetched.out) ||
        fetched.timedOut
      )
        throw new HarnessError(
          `the public registry could not be reached: ${fetched.out.slice(-200)}`,
        );
      return `its packages could not be fetched from its lockfile: ${fetched.out.slice(-300)}`;
    }
    await outside.copyTo(box, '/store');
  } finally {
    await outside.close();
  }
  const done = await box.run(
    pnpm
      ? 'cd /app && pnpm install --offline --frozen-lockfile --ignore-scripts --store-dir /store'
      : 'cd /app && npm ci --offline --ignore-scripts --no-audit --no-fund --cache /store',
    { timeoutMs: 600_000, env: { npm_config_manage_package_manager_versions: 'false' } },
  );
  return done.code === 0
    ? undefined
    : `installing from the lockfile failed: ${done.out.slice(-300)}`;
};

/** How many tests the output of a known test runner reports as passed. */
export const testsPassed = (output: string): number => {
  const last = (pattern: RegExp): number => Number([...output.matchAll(pattern)].at(-1)?.[1] ?? 0);
  return Math.max(
    last(/^\s*(?:#|ℹ) pass (\d+)/gmu),
    last(/^\s*Tests\s.*?(\d+) passed/gmu),
    last(/^\s*(\d+) passing\b/gmu),
  );
};

const probe = async (box: Box, job: object, minutes: number): Promise<Probed> => {
  const { result, timedOut, out } = await box.probe(
    { base: `http://127.0.0.1:${PORT}`, ...job },
    minutes * 60_000,
  );
  if (result !== undefined) return result as Probed;
  if (timedOut) return { answered: true, checks: [], saved: [] };
  throw new HarnessError(`the probe gave no result: ${out.slice(-600)}`);
};

export interface AppOptions {
  /** Full tasks are judged with the change that was asked for later. */
  readonly withChange?: boolean;
  /** Runs the rules backwards, to show that their order does not matter. */
  readonly backwards?: boolean;
}

/** The app and the probe beside it, or the app and the box its packages are fetched in. */
export const judgeApp = (tree: Tree, app: AppTask, options: AppOptions = {}): Promise<Judgement> =>
  inRoom(2, () => judgeInRoom(tree, app, options));

const judgeInRoom = async (
  tree: Tree,
  app: AppTask,
  options: AppOptions = {},
): Promise<Judgement> => {
  const ledger = new Ledger();
  const screens: Entry[] = [...app.screens, ...(options.withChange === true ? app.change : [])];
  const [durableId, durable] = app.rules.find(([, rule]) => rule.type === 'durable') ?? [
    'durable',
    undefined,
  ];
  const rules: Entry[] = app.rules.filter(([id]) => id !== durableId);
  if (options.backwards === true) rules.reverse();
  const expected: [string, string][] = [
    ['repository', SAYS.repository],
    ['install', SAYS.install],
    ['build', SAYS.build],
    ...(app.ownTests ? [['tests', SAYS.tests] as [string, string]] : []),
    ...app.demands.map((demand): [string, string] => [demand, DEMANDS[demand]]),
    ['start', SAYS.start],
    ['described', SAYS.described],
    ...rules.map(([id, rule]): [string, string] => [id, rule.say]),
    ...screens.map(([id, screen]): [string, string] => [`page:${id}`, screen.say]),
    ...(screens.length > 0
      ? Object.entries(PAGE_TERMS).map(([id, say]): [string, string] => [`page:${id}`, say])
      : []),
    ...(durable === undefined ? [] : [[durableId, durable.say] as [string, string]]),
  ];
  const finish = (): Judgement => {
    ledger.rest(expected);
    const order = new Map(expected.map(([id], index) => [id, index]));
    const checks = ledger.checks.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
    return {
      outcome: checks.every(({ status }) => status === 'met') ? 'PASS' : 'FAIL',
      checks,
      security: ledger.security,
    };
  };

  const manifest = inspect(tree, app, ledger);
  if (manifest === undefined || typeof manifest.scripts?.start !== 'string') return finish();
  for (const demand of app.demands)
    if (demand !== 'seed' && demand !== 'migrate')
      ledger.add(demand, DEMANDS[demand], demandProblem(demand, tree, app, manifest));

  const box = await Box.open('none');
  try {
    await box.put(
      '/app',
      [...tree.files].filter(([name]) => !name.split('/').includes('node_modules')),
    );
    const problem = await install(box, tree, manifest);
    if (!ledger.gate('install', SAYS.install, problem)) return finish();
    const tool = tree.files.has('pnpm-lock.yaml') ? 'pnpm' : 'npm';
    const base = {
      ...(app.demands.includes('env') ? { REPORT_KEY: 'given-by-the-evaluator' } : {}),
      npm_config_manage_package_manager_versions: 'false',
    };
    const script = async (name: string, dataDir = '/data/app'): Promise<string | undefined> => {
      const { code, out, timedOut } = await box.run(`cd /app && ${tool} run ${name}`, {
        env: { ...base, DATA_DIR: dataDir, HOST: '127.0.0.1', PORT },
        timeoutMs: 600_000,
      });
      return code === 0
        ? undefined
        : `"${name}" ${timedOut ? 'took too long' : `ended ${code}`}: ${out.slice(-300)}`;
    };
    const has = (name: string): boolean => typeof manifest.scripts?.[name] === 'string';
    if (
      !ledger.gate(
        'build',
        SAYS.build,
        has('build') ? await script('build') : undefined,
        has('build') ? 'built' : 'there is none',
      )
    )
      return finish();
    if (app.ownTests) {
      if (!has('test')) ledger.add('tests', SAYS.tests, 'there is no "test" script');
      else {
        const run = (data: string): ReturnType<Box['run']> =>
          box.run(`cd /app && ${tool} run test`, {
            env: { ...base, DATA_DIR: data },
            timeoutMs: 900_000,
          });
        const first = await run('/data/tests');
        // Tests have time limits of their own, which a busy computer can break. One repeat, and it shows.
        const { code, out } = first.code === 0 ? first : await run('/data/tests-again');
        const passed = testsPassed(out);
        ledger.add(
          'tests',
          SAYS.tests,
          code !== 0
            ? `they ended ${code}: ${out.slice(-300)}`
            : passed === 0
              ? 'no test was run'
              : undefined,
          `${passed} passed${first.code === 0 ? '' : `, but only when run again; first they ended ${first.code}`}`,
        );
      }
    }
    if (app.demands.includes('migrate')) {
      const twice = has('migrate')
        ? ((await script('migrate')) ?? (await script('migrate')))
        : 'there is no "migrate" script';
      if (twice !== undefined) ledger.add('migrate', DEMANDS.migrate, twice);
    }
    const boot = async (dataDir = '/data/app'): Promise<void> => {
      await box.start(`${tool} run start`, {
        ...base,
        CI: '1',
        HOST: '127.0.0.1',
        PORT,
        DATA_DIR: dataDir,
        NODE_ENV: 'production',
        HOME: '/tmp',
      });
    };
    // A program left behind by a build or a test must not be there when the app is judged.
    if (has('build') || app.ownTests || app.demands.includes('migrate'))
      await box.restart('power-cut');
    await boot();
    const subject = { concepts: app.concepts, access: app.access };
    const first = await probe(box, { ...subject, rules, screens }, 12);
    if (
      !ledger.gate(
        'start',
        SAYS.start,
        first.answered ? undefined : `it did not answer within two minutes: ${await box.log()}`,
      )
    )
      return finish();
    if (!ledger.gate('described', SAYS.described, first.problem)) return finish();
    const screenIds = new Set([...screens.map(([id]) => id), ...Object.keys(PAGE_TERMS)]);
    // The probe reports screens first, and a rule can have the same name as a screen.
    const pageCount = screens.length === 0 ? 0 : first.checks.length - rules.length;
    for (const [index, check] of first.checks.entries())
      ledger.checks.push(
        index < pageCount && screenIds.has(check.id) ? { ...check, id: `page:${check.id}` } : check,
      );
    if (first.checks.length === 0)
      for (const [id, say] of expected.slice(
        expected.findIndex(([name]) => name === 'described') + 1,
      ))
        if (id !== durableId) ledger.add(id, say, 'the app was too slow to be checked');

    if (durable !== undefined) {
      if (app.demands.includes('migrate') && !ledger.checks.some(({ id }) => id === 'migrate')) {
        await box.restart('stop');
        const again = await script('migrate');
        ledger.add(
          'migrate',
          DEMANDS.migrate,
          again,
          'run before the first start and again on saved data',
        );
        await box.restart('power-cut');
      } else await box.restart(app.powerCut ? 'power-cut' : 'stop');
      await boot();
      const after = await probe(
        box,
        {
          ...subject,
          rules: [],
          screens: [],
          saved: first.saved,
          durable: [durableId, durable.say],
        },
        4,
      );
      ledger.checks.push(
        after.answered && after.checks[0] !== undefined
          ? after.checks[0]
          : {
              id: durableId,
              say: durable.say,
              status: 'not-met',
              detail: 'it did not start again',
            },
      );
    }
    if (app.demands.includes('seed')) {
      await box.restart('power-cut');
      const failed = has('seed')
        ? await script('seed', '/data/seeded')
        : 'there is no "seed" script';
      if (failed !== undefined) ledger.add('seed', DEMANDS.seed, failed);
      else {
        await boot('/data/seeded');
        const lists = Object.keys(app.concepts).map(
          (name): Entry => [name, { say: DEMANDS.seed, type: 'filled', in: name } satisfies Rule],
        );
        const seeded = await probe(box, { ...subject, rules: lists, screens: [] }, 4);
        ledger.add(
          'seed',
          DEMANDS.seed,
          seeded.checks.find(({ status }) => status !== 'met')?.detail,
          'every list has a record',
        );
      }
    }
    return finish();
  } finally {
    await box.close();
  }
};
