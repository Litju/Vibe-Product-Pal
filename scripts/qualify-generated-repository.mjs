#!/usr/bin/env node
/**
 * Independent black-box qualifier for an exported full-stack repository.
 *
 *   node scripts/qualify-generated-repository.mjs <folder> --spec <spec.json>
 *        [--postgres] [--json out.json] [--source-fingerprint sha256:...]
 *
 * The folder is read, never run in place. Its code runs only in containers with no host path, no
 * credential and no network but the npm registry during install; without a container engine
 * nothing is run. The evaluator drives the served app over HTTP and in a real browser from
 * outside, and shares no assertion with the generated tests.
 *
 * Every step is a receipt. A requirement counts only when the evaluator's own receipts prove it:
 * what the repository prints about itself is recorded as its claim and proves nothing. Exit 0
 * only when every receipt passed, 1 when one did not, 2 when nothing could be judged, 3 when only
 * the evaluator's own tools gave way on the way.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkPersistence,
  makeClient,
  runApiSteps,
  snapshotRows,
} from '../packages/application/src/acceptance/api-checks.mjs';
import {
  Browser,
  runAuthLimitSteps,
  runAuthSteps,
  signUpClient,
} from '../packages/application/src/acceptance/auth-checks.mjs';
import { runAuthSourceStep } from '../packages/application/src/acceptance/auth-source.mjs';
import { runBrowserSteps } from './qualify/browser.mjs';
import { asEvidence, outcomeOf, watchEngine } from './qualify/outcome.mjs';
import {
  canArchive,
  IsolationUnavailable,
  POSTGRES_IMAGE,
  QualifierSandbox,
} from './qualify/container.mjs';
import { coverageOf } from '../packages/application/src/acceptance/coverage.mjs';
import { Ledger } from '../packages/application/src/acceptance/ledger.mjs';
import { oneLine, quoted, redact, sleep } from './qualify/process.mjs';
import { scanSecrets, verifyExport, walk } from './qualify/scan.mjs';
import { blockingGaps, loadSpec, planMismatch, specFingerprintOf } from './qualify/spec.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const USAGE =
  'usage: qualify-generated-repository.mjs <folder> --spec <spec.json> [--postgres] [--json out.json] [--source-fingerprint sha256:...]';

const parseArgs = (argv) => {
  const options = { folder: null, spec: null, postgres: false, json: null, source: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--spec') options.spec = argv[++index];
    else if (arg === '--json') options.json = argv[++index];
    else if (arg === '--source-fingerprint') options.source = argv[++index];
    else if (arg === '--postgres') options.postgres = true;
    else if (!options.folder && !arg.startsWith('--')) options.folder = arg;
    else throw new Error(`unexpected argument ${arg}\n${USAGE}`);
  }
  if (!options.folder) throw new Error(USAGE);
  return options;
};

/** One hash over the evaluator's own files, so a verdict names the rules it was reached by. */
const evaluatorFingerprint = async () => {
  const files = [
    join(here, 'qualify-generated-repository.mjs'),
    ...(await Promise.all(
      [join(here, 'qualify'), join(repoRoot, 'packages', 'application', 'src', 'acceptance')].map(
        async (folder) =>
          (await readdir(folder))
            .filter((name) => /(?<!\.test)\.mjs$/.test(name))
            .sort()
            .map((name) => join(folder, name)),
      ),
    ).then((lists) => lists.flat())),
    join(repoRoot, 'packages', 'infrastructure', 'src', 'container-assets.ts'),
  ];
  const hash = createHash('sha256');
  for (const file of files)
    hash.update((await readFile(file, 'utf8')).replaceAll('\r\n', '\n')).update('\0');
  return `sha256:${hash.digest('hex')}`;
};

const fail = (problems) => {
  if (problems.length > 0)
    throw new Error(
      problems.slice(0, 12).join('; ') +
        (problems.length > 12 ? `; and ${problems.length - 12} more` : ''),
    );
};

const main = async () => {
  const options = parseArgs(process.argv.slice(2));
  const folder = resolve(options.folder);
  const startedAt = new Date().toISOString();
  let sandbox = null;
  const ledger = watchEngine(new Ledger(), async () => sandbox?.checkEngine());
  const tag = randomBytes(3).toString('hex');
  const secrets = [];
  let unavailable = null;
  let inventory = { files: [] };
  let integrity = { sourceFingerprint: null };
  let spec = null;
  let plan = { status: 'not-run', reason: 'the export or the plan was refused before' };

  const waitForHealth = async (server, label) => {
    const client = makeClient(server.base);
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      const reply = await client('GET', '/api/health').catch(() => null);
      if (reply?.status === 200) return reply;
      if (!(await sandbox.isRunning(server.app)))
        throw new Error(`${label}: the server ended: ${await sandbox.logs(server.app)}`);
      await sleep(500);
    }
    throw new Error(
      `${label}: /api/health did not answer within 180 s: ${await sandbox.logs(server.app)}`,
    );
  };

  try {
    // --- what is being judged, and against what -------------------------
    await ledger.step({
      id: 'specification',
      name: 'the specification is complete and consistent',
      run: async () => {
        const loaded = await loadSpec(options.spec ? resolve(options.spec) : null);
        fail(loaded.problems);
        spec = loaded.spec;
        return {
          ok: true,
          detail: `${spec.predicates.length} predicates, ${spec.gaps.length} declared gaps`,
        };
      },
    });
    await ledger.step({
      id: 'scan',
      name: 'no symlink, forbidden path or credential in the folder',
      run: async () => {
        inventory = await walk(folder);
        fail([
          ...inventory.symlinks.map((path) => `symlink ${path}`),
          ...inventory.forbidden.map((path) => `forbidden path ${path}`),
          ...(inventory.files.includes('package.json') ? [] : ['package.json is missing']),
          ...inventory.files.filter((path) => !canArchive(path)).map((path) => `too long: ${path}`),
          ...(await scanSecrets(folder, inventory.files)),
        ]);
        return { ok: true, detail: `${inventory.files.length} files` };
      },
    });
    await ledger.step({
      id: 'integrity',
      name: 'the folder is exactly the export its manifest and accepted source describe',
      requires: ['scan'],
      run: async () => {
        integrity = await verifyExport(folder, inventory.files, {
          expectedSource: options.source,
        });
        fail(integrity.problems);
        return { ok: true, detail: `${integrity.checked} files; ${integrity.sourceFingerprint}` };
      },
    });
    // Only a complete export says what it was built from, and it has to. A clean-source export has
    // nothing to compare, which is said in the verdict and is not a step that passed.
    if (ledger.statusOf('integrity') === 'passed' && integrity.product === undefined)
      plan = { status: 'not-compared', reason: 'a clean-source export carries no plan' };
    else {
      const status = await ledger.step({
        id: 'plan',
        name: 'the export was built from this specification',
        requires: ['specification', 'integrity'],
        run: async () => {
          fail([
            ...planMismatch(spec, integrity.product.implementation),
            ...(specFingerprintOf(spec, integrity.design) === spec.specFingerprint
              ? []
              : ['specFingerprint is not that of its data model and the exported design']),
          ]);
          return { ok: true, detail: spec.specFingerprint };
        },
      });
      if (status !== 'not-run')
        plan = { status: status === 'passed' ? 'compared' : 'different', reason: null };
    }
    await ledger.step({
      id: 'supported-scope',
      name: 'nothing the plan cannot do without is left unbuilt',
      requires: ['specification'],
      run: async () => {
        fail(blockingGaps(spec).map(({ id, reason }) => `${id}: ${reason}`));
        return { ok: true, detail: `${spec.gaps.length} other gaps are declared` };
      },
    });

    // --- containment, before any of the repository's code runs -----------
    await ledger.step({
      id: 'isolation',
      name: 'the containers hold: no host, internet, credential, root or engine access',
      requires: ['scan'],
      run: async () => {
        sandbox = await QualifierSandbox.open().catch((error) => {
          if (error instanceof IsolationUnavailable) unavailable = error;
          throw error;
        });
        const { problems, report } = await sandbox.checkIsolation();
        fail(problems);
        return { ok: true, detail: JSON.stringify(report) };
      },
    });
    if (unavailable !== null) throw unavailable;
    await ledger.step({
      id: 'copy',
      name: 'copy the folder into fresh volumes',
      requires: ['isolation'],
      run: async () => {
        const files = [];
        for (const path of inventory.files) files.push([path, await readFile(join(folder, path))]);
        await sandbox.load(files);
        return { ok: true, detail: `${files.length} files` };
      },
    });

    const resultOf = (command, result) => ({
      ok: result.exitCode === 0 && !result.timedOut,
      exitCode: result.exitCode,
      command,
      detail: redact(result.output.slice(-1200), secrets),
    });
    const script = (id, name, requires, args = {}) => {
      const command = `pnpm run ${args.script ?? id}`;
      return ledger.step({
        id,
        name,
        requires,
        command,
        run: async () => resultOf(command, await sandbox.script(args.script ?? id, args.options)),
      });
    };

    await ledger.step({
      id: 'install',
      name: 'pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile',
      requires: ['copy'],
      command: 'pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile',
      run: async () => resultOf('pnpm install', await sandbox.install()),
    });
    await ledger.step({
      id: 'types',
      name: 'the evaluator type-checks the source itself',
      requires: ['install'],
      command: 'tsc --noEmit -p .',
      run: async () => resultOf('tsc --noEmit -p .', await sandbox.typecheck()),
    });
    await script('typecheck', "the repository's typecheck script", ['install'], {
      options: { claim: true },
    });
    await script('build', 'production build', ['install']);
    await script('migrate-1', 'migrate (first run)', ['install'], { script: 'migrate' });
    await script('migrate-2', 'migrate (second run, changes nothing)', ['migrate-1'], {
      script: 'migrate',
    });

    // --- the served app on PGlite ---------------------------------------
    const start = async (id, name, requires, env) =>
      ledger.step({
        id,
        name,
        requires,
        command: 'pnpm run start',
        run: async () => {
          const server = await sandbox.start(env);
          const reply = await waitForHealth(server, id);
          return { ok: true, detail: `${server.base} ${reply.text.slice(0, 120)}` };
        },
      });
    const stop = async (id, requires) =>
      ledger.step({
        id,
        name: 'the server stops when asked',
        requires,
        run: async () => {
          const result = await sandbox.stop();
          return {
            ok: result.stopped && !result.outOfMemory,
            exitCode: result.exitCode,
            detail: JSON.stringify(result),
          };
        },
      });
    const health = async (id, requires) =>
      ledger.step({
        id,
        name: 'GET /api/health answers ok with the database',
        requires,
        run: async () => {
          const reply = await makeClient(sandbox.server.base)('GET', '/api/health');
          if (reply.status !== 200 || reply.json?.status !== 'ok' || reply.json?.database !== 'ok')
            throw new Error(`health was ${reply.status} ${reply.text}`);
          return { ok: true, detail: reply.text };
        },
      });
    const base = () => sandbox?.server?.base ?? '';
    const entities = spec?.dataModel.entities ?? [];
    const access = spec?.dataModel.access;

    /** The API checks, then the same rows again after a restart on the same data. */
    const judge = async ({ prefix, ids, startIds, env, tag: runTag }) => {
      await start(ids.start, startIds.name, startIds.requires, env);
      await health(ids.health, [ids.start]);
      // An app with sign-in is used by the administrator of a new organization.
      let client = makeClient(base());
      if (access !== undefined)
        await ledger.step({
          id: ids.signedIn,
          name: 'sign up through the API',
          requires: [ids.health],
          run: async () => {
            client = await signUpClient(base(), runTag);
            return { ok: true, detail: 'signed in as the administrator of a new organization' };
          },
        });
      const ready = access === undefined ? ids.health : ids.signedIn;
      const sampler = await runApiSteps({
        client,
        ledger,
        prefix,
        base: base(),
        spec,
        tag: runTag,
        requires: [ready],
      });
      let rows = new Map();
      await ledger.step({
        id: ids.rows,
        name: 'note every row before the restart',
        requires: [ready, 'specification'],
        run: async () => {
          rows = await snapshotRows({ base: base(), sampler, client });
          return { ok: true, detail: `${[...rows.values()].flat().length} rows` };
        },
      });
      await stop(ids.stop, [ids.start]);
      await start(ids.restart, 'start again on the same data', [ids.stop], env);
      await checkPersistence({
        ledger,
        prefix,
        base: base(),
        entities,
        rows,
        requires: [ids.restart, ids.rows],
        // The same person after the restart: a session is data the app has to keep too.
        client: client.browser
          ? (client = new Browser(base(), client.browser.cookies).client)
          : makeClient(base()),
      });
      return client;
    };
    /** Accounts, roles and organizations. Last on its server, because it uses up its limits. */
    const judgeAccess = (prefix, restart, runTag) =>
      access === undefined
        ? undefined
        : runAuthSteps({ ledger, prefix, base: base(), spec, tag: runTag, requires: [restart] });

    const client = await judge({
      prefix: 'api',
      ids: {
        start: 'start',
        health: 'health',
        signedIn: 'signed-in',
        rows: 'rows',
        stop: 'stop-1',
        restart: 'restart',
      },
      startIds: { name: 'start the server', requires: ['build', 'migrate-2'] },
      tag,
    });

    // --- a real browser -------------------------------------------------
    const browser = await runBrowserSteps({
      ledger,
      base: base(),
      spec,
      design: integrity.design,
      tag,
      requires: ['restart'],
      repoRoot,
      cookies: client.browser?.cookies,
    });
    await browser.close();
    await judgeAccess('api', 'restart', `${tag}a`);
    await stop('stop-2', ['restart']);

    // Expiry and the limits on signing up need a server of their own, with short lifetimes.
    if (access !== undefined) {
      // Long enough that a slow computer does not end a session the evaluator is still using.
      const lifetimes = { idle: 15, max: 40, invitation: 6 };
      await start('limits:start', 'start a server with short lifetimes', ['build', 'stop-2'], {
        DATA_DIR: '/tmp/limits',
        SESSION_IDLE_SECONDS: String(lifetimes.idle),
        SESSION_MAX_SECONDS: String(lifetimes.max),
        INVITATION_SECONDS: String(lifetimes.invitation),
        // So that the checks can come from several addresses, as behind a proxy.
        TRUSTED_PROXIES: '1',
      });
      await runAuthLimitSteps({
        ledger,
        prefix: 'api',
        base: base(),
        spec,
        tag,
        requires: ['limits:start'],
        lifetimes,
        proxied: true,
      });
      await stop('limits:stop', ['limits:start']);
      // How secrets are stored and what the database enforces cannot be seen from outside.
      const read = inventory.files.filter((path) => /^(?:drizzle|server)[/]/u.test(path));
      await runAuthSourceStep({
        ledger,
        spec,
        files: new Map(
          await Promise.all(
            read.map(async (path) => [path, await readFile(join(folder, path), 'utf8')]),
          ),
        ),
        requires: ['integrity'],
      });
    }

    // --- PostgreSQL -----------------------------------------------------
    if (options.postgres) {
      let postgres = null;
      await ledger.step({
        id: 'pg:server',
        name: `a disposable ${POSTGRES_IMAGE} only the app can reach`,
        requires: ['install'],
        run: async () => {
          postgres = await sandbox.startPostgres();
          secrets.push(postgres.password);
          return { ok: true, detail: postgres.name };
        },
      });
      const env = { DATABASE_URL: postgres?.url ?? '' };
      await script('pg:migrate', 'migrate against PostgreSQL', ['pg:server'], {
        script: 'migrate',
        options: { env, network: sandbox?.network },
      });
      await judge({
        prefix: 'pg',
        ids: {
          start: 'pg:start',
          health: 'pg:health',
          signedIn: 'pg:signed-in',
          rows: 'pg:rows',
          stop: 'pg:stop',
          restart: 'pg:restart',
        },
        startIds: {
          name: 'start the server against PostgreSQL',
          requires: ['pg:migrate', 'build'],
        },
        env,
        tag: `${tag}p`,
      });
      await judgeAccess('pg', 'pg:restart', `${tag}q`);
      await stop('pg:stop-2', ['pg:restart']);
    }

    // --- the repository's claims about itself ----------------------------
    // Its own tests must pass, in a copy that cannot touch the app judged above. The number of
    // tests is what the repository says it is, so it can only count against it.
    await ledger.step({
      id: 'unit',
      name: "the repository's own tests pass (its own claim)",
      requires: ['install'],
      command: 'pnpm run test',
      run: async () => {
        const result = await sandbox.script('test', { claim: true, timeoutMs: 1_200_000 });
        const outcome = resultOf('pnpm run test', result);
        const passed = Number(/^\s*Tests\s.*?(\d+) passed/mu.exec(result.output)?.[1] ?? 0);
        const needed = Math.max(1, spec?.predicates.length ?? 1);
        return {
          ...outcome,
          ok: outcome.ok && passed >= needed,
          detail: `it reports ${passed} passed, at least ${needed} expected; ${outcome.detail}`,
        };
      },
    });
    await ledger.step({
      id: 'source-unchanged',
      name: 'the judged source is still the exported source',
      requires: ['copy'],
      run: async () => {
        fail((await sandbox.changedSource()).map((path) => `changed while judged: ${path}`));
        return { ok: true, detail: integrity.sourceFingerprint ?? '' };
      },
    });
  } finally {
    if (sandbox !== null)
      await ledger.step({
        id: 'cleanup',
        name: 'nothing of this run is left in the container engine',
        run: async () => {
          fail(await sandbox.close());
          return { ok: true, detail: 'containers, networks and volumes removed' };
        },
      });
  }

  // --- requirement evidence ----------------------------------------------
  let coverage = [];
  await ledger.step({
    id: 'requirements',
    name: 'every predicate of the plan is proved by the receipts above',
    requires: ['specification'],
    run: async () => {
      coverage = coverageOf(spec, asEvidence(ledger.receipts));
      const open = coverage.filter(({ status }) => status !== 'proved');
      fail(open.map(({ id, status }) => `${id}: ${status}`));
      return { ok: true, detail: `${coverage.length} of ${coverage.length} proved` };
    },
  });

  const receipts = ledger.receipts.map((receipt) => ({
    ...receipt,
    command: receipt.command ? redact(receipt.command, secrets) : null,
    detail: redact(receipt.detail, secrets),
  }));
  const passed = ledger.allPassed();
  const outcome = outcomeOf(ledger.receipts, coverage);
  const verdict = {
    format: 'vpp-qualification.v2',
    passed,
    outcome,
    counts: ledger.counts(),
    startedAt,
    finishedAt: new Date().toISOString(),
    folder,
    specPath: options.spec,
    specFingerprint: spec?.specFingerprint ?? null,
    plan,
    sourceFingerprint: integrity.sourceFingerprint,
    evaluator: await evaluatorFingerprint(),
    environment: {
      runtimeImage: sandbox?.image ?? null,
      postgres: options.postgres ? POSTGRES_IMAGE : null,
      evaluatorNode: process.version,
    },
    declaredGaps: (spec?.gaps ?? []).map(({ id, reason }) => ({ id, reason })),
    requirements: coverage,
    receipts,
  };
  for (const receipt of receipts) {
    console.log(
      `${receipt.status.padEnd(8)} ${oneLine(receipt.id).padEnd(40)} ${String(receipt.exitCode ?? '').padStart(4)} ${String(receipt.durationMs).padStart(7)}ms  ${oneLine(receipt.name)}${receipt.trouble ? ' (trouble of the evaluation)' : ''}`,
    );
    if (receipt.status === 'failed') console.log(quoted(receipt.detail));
  }
  console.log(
    `\nqualification ${outcome.toUpperCase()}: ${verdict.counts.passed} passed, ${verdict.counts.failed} failed, ${verdict.counts['not-run']} not-run; ${coverage.filter(({ status }) => status === 'proved').length} of ${coverage.length} predicates proved; ${verdict.declaredGaps.length} declared gaps; plan ${plan.status}${plan.reason === null ? '' : ` (${plan.reason})`}`,
  );
  if (options.json) await writeFile(resolve(options.json), JSON.stringify(verdict, null, 2));
  process.exitCode = { passed: 0, failed: 1, invalid: 3 }[outcome];
};

/** An error nobody waited for ends the run. Node's own exit code for it would read as FAILED. */
const brokeDown = (error) => {
  console.error('the evaluation itself broke down');
  console.error(quoted(error?.stack ?? error, 20));
  process.exit(2);
};
process.once('uncaughtException', brokeDown);
main().catch((error) => {
  console.error(quoted(error?.stack ?? error, 20));
  process.exitCode = 2;
});
