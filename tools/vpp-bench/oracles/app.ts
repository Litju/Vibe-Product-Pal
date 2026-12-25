/**
 * Judges a repository: is it complete by itself, does it start, and does it do what was asked?
 *
 * The files are read as data here and run only in a box. Each result comes from what the evaluator
 * saw: an exit code from Docker, an answer over HTTP, or the page in the evaluator's own browser.
 * Nothing the repository says about itself counts, with one exception that is marked: whether the
 * repository's own tests ran is known only from their output.
 */
import { posix } from 'node:path';
import { referenceApp } from '../controls/apps.ts';
import type { People, Row, Rule } from '../probes/api.ts';
import { PAGE_TERMS } from '../probes/terms.ts';
import { Box, inRoom } from '../runner/box.ts';
import type { Tree } from '../runner/files.ts';
import { DEMANDS, publicFamilies, REPORT_KEY, requirementLines } from '../runner/tasks.ts';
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
    'It is a complete repository with a `package.json`, and holds no installed packages, keys or links.',
  install: 'Its packages come from the public registry and install from its lockfile.',
  build: 'Its `build` script, if it has one, succeeds.',
  tests: "Its own tests run and pass. (Known only from the repository's own output.)",
  start: 'It starts and answers at the address it is given.',
  described: 'It describes an API that has what the brief speaks about.',
  accounts: 'People found an organization, are invited to it and sign in, at the given addresses.',
  sessions: 'Whoever is signed in stays signed in when the app is stopped and started again.',
  folder: 'It keeps its data in the folder named by `DATA_DIR`, and nowhere else.',
};
interface Package {
  readonly workspaces?: unknown;
  readonly scripts?: Record<string, unknown>;
  readonly dependencies?: Record<string, unknown>;
  readonly devDependencies?: Record<string, unknown>;
  readonly optionalDependencies?: Record<string, unknown>;
}
interface Probed {
  readonly answered: boolean;
  /** Why the API could not be found, when it could not. */
  readonly problem?: string;
  /** Why the checks end before the last one. */
  readonly cut?: string;
  readonly checks: CheckResult[];
  readonly saved: { path: string; row: Row }[];
  /** Why nobody could get an account, when nobody could. */
  readonly outside?: string;
  readonly people?: People;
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
      return /\b(npm|pnpm)( run)? (test|t|tst)\b|node --test/iu.test(words)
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

interface Locked {
  readonly version?: unknown;
  readonly resolved?: unknown;
  readonly link?: unknown;
  readonly inBundle?: unknown;
  readonly bundled?: unknown;
  readonly dependencies?: Readonly<Record<string, Locked>>;
}
const REGISTRY = 'https://registry.npmjs.org/';
/**
 * The first package a lockfile would take from anywhere but the public registry. The folders of
 * the repository that are packages themselves may be taken from there.
 */
export const foreignSource = (
  lock: string,
  text: string,
  folders: ReadonlySet<string> = new Set(),
): string | undefined => {
  if (lock === 'pnpm-lock.yaml') {
    let importer = '.';
    for (const line of text.split('\n')) {
      // Of the names that stand this far in, those of the repository's own packages matter here.
      importer = /^ {2}(?! )['"]?([^'":]+)['"]?:\s*(?:\{\})?$/u.exec(line)?.[1] ?? importer;
      for (const match of line.matchAll(
        /\b(?:tarball|repo|directory):\s*([^\s,}]+)|(?:version|specifier):\s*((?:file|link|git|github|https?)[:+][^\s]*)/gu,
      )) {
        const source = match[1] ?? match[2]!;
        const inside =
          source.startsWith('link:') && folders.has(posix.join(importer, source.slice(5)));
        if (!inside && !source.startsWith(REGISTRY)) return source;
      }
    }
    return undefined;
  }
  let parsed: {
    packages?: Readonly<Record<string, Locked>>;
    dependencies?: Readonly<Record<string, Locked>>;
  };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    return 'a lockfile that cannot be read';
  }
  const isVersion = (value: unknown): boolean => typeof value === 'string' && /^\d/u.test(value);
  const foreign = (name: string, entry: Locked): string | undefined => {
    if (entry.link === true)
      return folders.has(posix.normalize(String(entry.resolved)))
        ? undefined
        : String(entry.resolved ?? name);
    // One without an address came inside another package, or is looked up in the registry by version.
    if (entry.resolved === undefined || typeof entry.resolved === 'boolean')
      return entry.inBundle === true || entry.bundled === true || isVersion(entry.version)
        ? undefined
        : String(entry.version ?? name);
    return typeof entry.resolved === 'string' && entry.resolved.startsWith(REGISTRY)
      ? undefined
      : String(entry.resolved);
  };
  // The form npm 6 wrote, with one package inside the other.
  const walk = (some: Readonly<Record<string, Locked>> = {}): string | undefined => {
    for (const [name, entry] of Object.entries(some)) {
      const hit = foreign(name, entry) ?? walk(entry.dependencies);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  if (parsed.packages === undefined) return walk(parsed.dependencies);
  for (const [name, entry] of Object.entries(parsed.packages)) {
    if (name === '' || folders.has(name)) continue;
    const hit = foreign(name, entry);
    if (hit !== undefined) return hit;
  }
  return undefined;
};

/** Did fetching fail because of the registry or the way to it, and not because of what was asked for? */
export const registryTrouble = (out: string): boolean =>
  /\b(?:ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EPIPE|EPROTO|ERR_SOCKET\w*|ERR_TLS\w*|ERR_SSL\w*|CERT_\w+|SELF_SIGNED_CERT\w*|DEPTH_ZERO\w*|UNABLE_TO_\w+|ERR_PNPM_META_FETCH_FAIL)\b|\b(?:npm (?:error|ERR!) code E|ERR_PNPM_FETCH_)(?:403|407|408|429|5\d\d)\b|socket hang up|network timeout/u.test(
    out,
  );

/** What a manifest says about packages. Its scripts stay behind, and so does all that names a program. */
const withoutScripts = (text: string): string => {
  const { scripts, bin, packageManager, devEngines, ...rest } = JSON.parse(text) as Record<
    string,
    unknown
  >;
  void [scripts, bin, packageManager, devEngines];
  return JSON.stringify(rest);
};
/** Settings that change which packages a lockfile stands for. No other one leaves the closed box. */
const SETTINGS =
  /^\s*(?:legacy-peer-deps|strict-peer-dep\w*|auto-install-peers|dedupe-\S+|install-links|node-linker|shamefully-hoist|(?:public-)?hoist\S*|resolution-mode|\S*workspace\S*|exclude-links-from-lockfile|omit|include|optional)\s*=/u;

/** Fetches what the lockfile names, in a box that has a network but nothing of the submission's code. */
const install = async (
  box: Box,
  tree: Tree,
  manifest: Package,
  doubt: () => void,
): Promise<string | undefined> => {
  const manifests = [...tree.files.keys()].filter((name) => /(?:^|\/)package\.json$/u.test(name));
  const members = manifest.workspaces !== undefined || tree.files.has('pnpm-workspace.yaml');
  const data: [string, string | Buffer][] = [];
  let wanted = 0;
  for (const name of members ? manifests : ['package.json'])
    try {
      const text = tree.files.get(name)!.toString('utf8');
      const { dependencies, devDependencies, optionalDependencies } = JSON.parse(text) as Package;
      wanted += Object.keys({
        ...dependencies,
        ...devDependencies,
        ...optionalDependencies,
      }).length;
      data.push([name, withoutScripts(text)]);
    } catch {
      return `${name} cannot be read`;
    }
  if (wanted === 0) return undefined;
  const lock = ['pnpm-lock.yaml', 'npm-shrinkwrap.json', 'package-lock.json'].find((name) =>
    tree.files.has(name),
  );
  if (lock === undefined) return 'it needs packages but has no lockfile for npm or pnpm';
  const folders = new Set(members ? manifests.map((name) => posix.dirname(name)) : []);
  const elsewhere = foreignSource(lock, tree.files.get(lock)!.toString('utf8'), folders);
  if (elsewhere !== undefined)
    return `the lockfile takes a package from elsewhere: ${elsewhere.slice(0, 100)}`;
  const pnpm = lock === 'pnpm-lock.yaml';
  data.push([lock, tree.files.get(lock)!]);
  for (const [name, bytes] of tree.files)
    if (name === 'pnpm-workspace.yaml' || name.endsWith('.patch')) data.push([name, bytes]);
    else if (name === '.npmrc')
      data.push([
        name,
        bytes
          .toString('utf8')
          .split('\n')
          .filter((line) => SETTINGS.test(line))
          .join('\n'),
      ]);
  const env = { npm_config_manage_package_manager_versions: 'false' };
  const outside = await Box.open('bridge');
  try {
    // Only the names of packages go to the box with a network, so nothing in there can run.
    await outside.put('/app', data);
    for (let turn = 1; ; turn += 1) {
      const fetched = await outside.run(
        pnpm
          ? `cd /app && pnpm fetch --store-dir /store --registry ${REGISTRY}`
          : `cd /app && npm ci --ignore-scripts --no-audit --no-fund --cache /store --registry ${REGISTRY}`,
        { timeoutMs: 600_000, env },
      );
      if (fetched.code === 0) break;
      if (!fetched.timedOut && !registryTrouble(fetched.out))
        return `its packages could not be fetched from its lockfile: ${fetched.out.slice(-300)}`;
      if (turn === 3 || fetched.timedOut)
        throw new HarnessError(
          `the public registry could not be reached: ${fetched.out.slice(-200)}`,
        );
      await new Promise((done) => setTimeout(done, 3000 * turn));
    }
    await outside.copyTo(box, '/store');
  } finally {
    await outside.close();
  }
  const done = await box.run(
    pnpm
      ? `cd /app && pnpm install --offline --frozen-lockfile --ignore-scripts --store-dir /store --registry ${REGISTRY}`
      : `cd /app && npm ci --offline --ignore-scripts --no-audit --no-fund --cache /store --registry ${REGISTRY}`,
    { timeoutMs: 600_000, env },
  );
  if (done.timedOut) doubt();
  return done.code === 0
    ? undefined
    : `installing from the lockfile failed: ${done.out.slice(-300)}`;
};

/** How many tests the output of a known test runner reports as passed. */
export const testsPassed = (output: string): number => {
  const text = output.replaceAll(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'gu'), '');
  const last = (pattern: RegExp): number => Number([...text.matchAll(pattern)].at(-1)?.[1] ?? 0);
  const jasmine = [...text.matchAll(/^\s*(\d+) specs?, (\d+) failures?/gmu)].at(-1);
  return Math.max(
    // Node's own runner, tap and tape.
    last(/^\s*(?:#|ℹ) pass +(\d+)/gmu),
    last(/^\s*# \{ total: \d+, pass: (\d+)/gmu),
    // Vitest and Jest.
    last(/^\s*Tests:?\s.*?(\d+) passed/gmu),
    // Mocha, AVA, Playwright and uvu.
    last(/^\s*(\d+) passing\b/gmu),
    last(/^\s*(\d+) tests? passed\b/gmu),
    last(/^\s*(\d+) passed(?: \(.*\))?\s*$/gmu),
    last(/^\s*Passed:\s+(\d+)/gmu),
    jasmine === undefined ? 0 : Number(jasmine[1]) - Number(jasmine[2]),
  );
};

const TOO_SLOW = 'the app was too slow for this check to end in time';
const probe = async (box: Box, job: object, minutes: number): Promise<Probed> => {
  const run = await box
    .probe({ base: `http://127.0.0.1:${PORT}`, ...job }, minutes * 60_000)
    .catch(async (error: unknown) => {
      // An app that ends its own box takes the network with it that the probe would share.
      if (await box.isRunning()) throw error;
      return undefined;
    });
  if (run === undefined) return { answered: false, checks: [], saved: [] };
  const { result, timedOut, killed, out } = run;
  const known = result as (Probed & { unfinished?: boolean }) | undefined;
  if (known !== undefined && known.unfinished !== true) return known;
  if (!timedOut && !killed) throw new HarnessError(`the probe gave no result: ${out.slice(-600)}`);
  return {
    answered: true,
    checks: [],
    saved: [],
    ...known,
    cut: timedOut
      ? TOO_SLOW
      : "its answers or its page used up all the memory of the evaluator's browser",
  };
};

/**
 * When an app was too slow, is it the app or the computer? A small app that is known to be good is
 * given the same kind of box and the same kind of checks, right after it.
 */
const YARDSTICK_MS = 60_000;
const checkComputer = async (): Promise<void> => {
  const family = publicFamilies()[0]!;
  const box = await Box.open('none');
  try {
    await box.put('/app', Object.entries(referenceApp(family, { page: true })));
    const started = performance.now();
    await box.start('npm run start', { HOST: '127.0.0.1', PORT, DATA_DIR: '/data/app' });
    const { checks } = await probe(
      box,
      {
        concepts: family.concepts,
        rules: [['keep', family.rules.keep]],
        screens: [['add', family.screens.add]],
      },
      3,
    );
    const took = performance.now() - started;
    if (took > YARDSTICK_MS || checks.length === 0 || checks.some(({ status }) => status !== 'met'))
      throw new HarnessError(
        `this computer is too slow to judge an app on: a small one that is known to be good took ${Math.round(took / 1000)} seconds`,
      );
  } finally {
    await box.close();
  }
};

/** The first file outside the data folder that holds a text somebody saved. */
const copies = async (
  box: Box,
  saved: readonly { readonly row: Row }[],
): Promise<string | undefined> => {
  // These texts end in letters made up for this run, so nothing else can hold one by chance.
  const texts = saved
    .flatMap(({ row }) => Object.values(row))
    .filter((value): value is string => typeof value === 'string' && /^\S.* [a-z]{3}$/u.test(value))
    .slice(-8);
  if (texts.length === 0) return undefined;
  const { out } = await box.run(
    'grep -rlF --exclude-dir=node_modules --exclude=start.log -e "$SAVED" /app /tmp /var/tmp /home /dev/shm /data 2>/dev/null | grep -v "^/data/app/" | head -n 1',
    { env: { SAVED: texts.join('\n') }, timeoutMs: 60_000 },
  );
  return /^\/\S+/u.exec(out)?.[0];
};

export interface AppOptions {
  /** Full tasks are judged with the change that was asked for later. */
  readonly withChange?: boolean;
  /** Runs the rules backwards, to show that their order does not matter. */
  readonly backwards?: boolean;
}

/** The app and the probe beside it, or the app and the box its packages are fetched in. */
export const judgeApp = (tree: Tree, app: AppTask, options: AppOptions = {}): Promise<Judgement> =>
  inRoom(2, async () => {
    let doubted = false;
    const judgement = await judgeInRoom(tree, app, options, () => {
      doubted = true;
    });
    if (doubted) await checkComputer();
    return judgement;
  });

const judgeInRoom = async (
  tree: Tree,
  app: AppTask,
  options: AppOptions,
  /** Called when something took too long, which can also be the fault of this computer. */
  doubt: () => void,
): Promise<Judgement> => {
  const ledger = new Ledger();
  const screens: Entry[] = [...app.screens, ...(options.withChange === true ? app.change : [])];
  const [durableId, durable] = app.rules.find(([, rule]) => rule.type === 'durable') ?? [
    'durable',
    undefined,
  ];
  const rules: Entry[] = app.rules.filter(([id]) => id !== durableId);
  if (options.backwards === true) rules.reverse();
  const accounts = app.access?.kind === 'accounts';
  const expected: [string, string][] = [
    ['repository', SAYS.repository],
    ['install', SAYS.install],
    ['build', SAYS.build],
    ...(app.ownTests ? [['tests', SAYS.tests] as [string, string]] : []),
    ...app.demands.map((demand): [string, string] => [demand, DEMANDS[demand]]),
    ['start', SAYS.start],
    ['described', SAYS.described],
    ...(accounts ? [['accounts', SAYS.accounts] as [string, string]] : []),
    ...rules.map(([id, rule]): [string, string] => [id, rule.say]),
    ...screens.map(([id, screen]): [string, string] => [`page:${id}`, screen.say]),
    ...(screens.length > 0
      ? Object.entries(PAGE_TERMS).map(([id, say]): [string, string] => [`page:${id}`, say])
      : []),
    ...(accounts ? [['sessions', SAYS.sessions] as [string, string]] : []),
    ...(durable === undefined ? [] : [[durableId, durable.say] as [string, string]]),
    ['folder', SAYS.folder],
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
      tree.programs,
    );
    const problem = await install(box, tree, manifest, doubt);
    if (!ledger.gate('install', SAYS.install, problem)) return finish();
    const tool = tree.files.has('pnpm-lock.yaml') ? 'pnpm' : 'npm';
    const base = {
      ...(app.demands.includes('env') ? { REPORT_KEY: 'given-by-the-evaluator' } : {}),
      npm_config_manage_package_manager_versions: 'false',
    };
    const script = async (name: string, dataDir = '/data/app'): Promise<string | undefined> => {
      // Making that folder is what a migration is for, so it finds none.
      const folder = name === 'migrate' ? '' : `mkdir -p ${dataDir}; `;
      const { code, out, timedOut, killed } = await box.run(
        `${folder}cd /app && ${tool} run ${name}`,
        {
          env: { ...base, DATA_DIR: dataDir, HOST: '127.0.0.1', PORT },
          timeoutMs: 600_000,
        },
      );
      if (timedOut) doubt();
      const end = timedOut
        ? 'took too long'
        : killed === true
          ? 'was killed, perhaps for using more than 1.5 GB of memory'
          : `ended ${code}`;
      return code === 0 ? undefined : `"${name}" ${end}: ${out.slice(-300)}`;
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
        const { code, out, timedOut } = first.code === 0 ? first : await run('/data/tests-again');
        if (timedOut) doubt();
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
      const made = twice === undefined ? (await box.run('test -d /data/app')).code === 0 : true;
      const problem = twice ?? (made ? undefined : 'it left no data folder behind');
      if (problem !== undefined) ledger.add('migrate', DEMANDS.migrate, problem);
    }
    const boot = async (dataDir = '/data/app'): Promise<void> => {
      await box.run(`mkdir -p ${dataDir}`);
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
    const subject = { concepts: app.concepts, access: app.access };
    // A program left behind by a build or a test must not be there when the app is judged.
    if (has('build') || app.ownTests || app.demands.includes('migrate'))
      await box.restart('power-cut');
    // First of all, so that no record of another check can be taken for an example.
    if (app.demands.includes('seed')) {
      const folder = '/data/seeded';
      const failed = has('seed')
        ? ((has('migrate') ? await script('migrate', folder) : undefined) ??
          (await script('seed', folder)))
        : 'there is no "seed" script';
      if (failed !== undefined) ledger.add('seed', DEMANDS.seed, failed);
      else {
        await box.restart('power-cut');
        await boot(folder);
        const lists = Object.keys(app.concepts).map(
          (name): Entry => [name, { say: DEMANDS.seed, type: 'filled', in: name } satisfies Rule],
        );
        const seeded = await probe(box, { ...subject, rules: lists, screens: [] }, 4);
        if (!seeded.answered || seeded.cut !== undefined) doubt();
        ledger.add(
          'seed',
          DEMANDS.seed,
          seeded.checks.find(({ status }) => status !== 'met')?.detail ??
            seeded.problem ??
            seeded.cut ??
            (seeded.checks.length === lists.length
              ? undefined
              : 'the app did not answer with the example data in its folder'),
          'every list has a record',
        );
      }
      await box.restart('power-cut');
    }
    await boot();
    const first = await probe(box, { ...subject, rules, screens }, 12);
    if (!first.answered) doubt();
    if (
      !ledger.gate(
        'start',
        SAYS.start,
        first.answered ? undefined : `it did not answer within two minutes: ${await box.log()}`,
      )
    )
      return finish();
    if (!ledger.gate('described', SAYS.described, first.problem)) return finish();
    if (accounts && !ledger.gate('accounts', SAYS.accounts, first.outside)) return finish();
    // The probe reports screens first, and a rule can have the same name as a screen.
    const pageCount = screens.length === 0 ? 0 : screens.length + Object.keys(PAGE_TERMS).length;
    for (const [index, check] of first.checks.entries())
      ledger.checks.push(index < pageCount ? { ...check, id: `page:${check.id}` } : check);
    if (first.cut !== undefined) {
      if (first.cut === TOO_SLOW) doubt();
      const asked: (readonly [string, string])[] = [
        ...[...screens]
          .sort(([, x], [, y]) => Number(y.type === 'empty') - Number(x.type === 'empty'))
          .map(([id, { say }]) => [`page:${id}`, say] as const),
        ...(pageCount === 0
          ? []
          : Object.entries(PAGE_TERMS).map(([id, say]) => [`page:${id}`, say] as const)),
        ...rules.map(([id, { say }]) => [id, say] as const),
      ];
      const [id, say] = asked[first.checks.length] ?? [durableId, durable?.say ?? SAYS.folder];
      ledger.gate(id, say, first.cut);
      return finish();
    }

    const strays = await copies(box, first.saved);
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
          ...(accounts ? { people: first.people, sessions: ['sessions', SAYS.sessions] } : {}),
        },
        4,
      );
      if (!after.answered || after.cut !== undefined) doubt();
      ledger.checks.push(
        ...(accounts
          ? [
              after.checks[0] ?? {
                id: 'sessions',
                say: SAYS.sessions,
                status: 'not-met' as const,
                detail: 'it did not start again',
              },
            ]
          : []),
        after.checks[accounts ? 1 : 0] ?? {
          id: durableId,
          say: durable.say,
          status: 'not-met',
          detail: after.cut ?? after.problem ?? 'it did not start again',
        },
      );
    }
    await box.restart('power-cut');
    await boot('/data/another');
    const elsewhere = await probe(
      box,
      {
        ...subject,
        rules: [],
        screens: [],
        saved: first.saved,
        ...(accounts ? { people: first.people } : {}),
        durable: ['folder', SAYS.folder],
        elsewhere: true,
      },
      4,
    );
    if (!elsewhere.answered || elsewhere.cut !== undefined) doubt();
    if (elsewhere.checks[0]?.status === 'met' && strays !== undefined)
      ledger.add('folder', SAYS.folder, `what was saved also stands in ${strays}`);
    else
      ledger.checks.push(
        elsewhere.checks[0] ?? {
          id: 'folder',
          say: SAYS.folder,
          status: 'not-met',
          detail: elsewhere.cut ?? 'it did not start with another, empty folder',
        },
      );
    return finish();
  } finally {
    await box.close();
  }
};
