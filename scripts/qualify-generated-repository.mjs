#!/usr/bin/env node
/**
 * Independent black-box qualifier for an exported fullstack repository.
 *
 *   node scripts/qualify-generated-repository.mjs <folder> [--spec spec.json]
 *        [--postgres] [--json out.json] [--pnpm path/to/pnpm.cjs]
 *
 * It copies the folder to a fresh temp directory, runs with a scrubbed environment,
 * and drives the served app over real HTTP and a real browser. It shares no
 * assertion code with the generated tests. Every step is a receipt; exit 0 only
 * when every receipt passed.
 */
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ledger } from './qualify/ledger.mjs';
import {
  freePort,
  isAlive,
  killTree,
  portOpen,
  redact,
  run,
  scrubbedEnv,
  sleep,
  spawnLong,
} from './qualify/process.mjs';
import { scanSecrets, verifyChecksums, walk } from './qualify/scan.mjs';
import { checkPersistence, makeClient, runApiSteps } from './qualify/api.mjs';
import { runBrowserSteps } from './qualify/browser.mjs';
import { startDisposablePostgres } from './qualify/postgres.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

const parseArgs = (argv) => {
  const options = { folder: null, spec: null, postgres: false, json: null, pnpm: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--spec') options.spec = argv[++index];
    else if (arg === '--json') options.json = argv[++index];
    else if (arg === '--pnpm') options.pnpm = argv[++index];
    else if (arg === '--postgres') options.postgres = true;
    else if (!options.folder) options.folder = arg;
    else throw new Error(`unexpected argument ${arg}`);
  }
  if (!options.folder)
    throw new Error(
      'usage: qualify-generated-repository.mjs <folder> [--spec spec.json] [--postgres] [--json out.json]',
    );
  return options;
};

const loadSpec = async (path) => {
  if (!path) return null;
  const parsed = JSON.parse(await readFile(path, 'utf8'));
  // Accept a full ImplementationSpecV1 or a bare SystemDataModel.
  const model = parsed.dataModel ?? parsed;
  return { dataModel: model, predicates: parsed.predicates ?? [] };
};

const main = async () => {
  const options = parseArgs(process.argv.slice(2));
  const folder = resolve(options.folder);
  const spec = await loadSpec(options.spec ? resolve(options.spec) : null);
  const pnpm = options.pnpm ? `node "${resolve(options.pnpm)}"` : 'pnpm';
  const ledger = new Ledger();
  const tag = randomBytes(3).toString('hex');
  const secrets = [];
  const tmp = await mkdtemp(join(tmpdir(), 'vpp-qualify-'));
  const work = join(tmp, 'repo');
  const dataDir = join(tmp, 'data');
  const cleanups = [];
  let server = null;

  const startServer = async (extraEnv = {}) => {
    // A server left running by an earlier step would keep the process alive and be orphaned.
    if (server) await stopServer();
    const port = await freePort();
    const { child, state } = spawnLong(`${pnpm} run start`, {
      cwd: work,
      env: scrubbedEnv({ PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, ...extraEnv }),
    });
    const base = `http://127.0.0.1:${port}`;
    server = { child, state, port, base, pid: child.pid };
    return server;
  };

  const waitForHealth = async (label) => {
    const deadline = Date.now() + 120000;
    const client = makeClient(server.base);
    while (Date.now() < deadline) {
      if (server.state.exited)
        throw new Error(
          `${label}: server exited with ${server.state.exitCode}: ${server.state.output.slice(-400)}`,
        );
      try {
        const reply = await client('GET', '/api/health');
        if (reply.status === 200) return reply;
      } catch {
        /* not listening yet */
      }
      await sleep(500);
    }
    throw new Error(`${label}: /api/health did not answer within 120s`);
  };

  const stopServer = async () => {
    if (!server) return;
    const { pid, port } = server;
    await killTree(pid);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && (await portOpen(port))) await sleep(200);
    server = null;
    return { pid, port };
  };

  try {
    // --- static checks --------------------------------------------------
    let inventory = { files: [] };
    await ledger.step({
      id: 'scan',
      name: 'scan folder: symlinks, forbidden paths, checksums, secrets',
      run: async () => {
        inventory = await walk(folder);
        const checksums = await verifyChecksums(folder, inventory.files);
        const secretHits = await scanSecrets(folder, inventory.files);
        const problems = [
          ...inventory.symlinks.map((path) => `symlink ${path}`),
          ...inventory.forbidden.map((path) => `forbidden path ${path}`),
          ...checksums.mismatches,
          ...secretHits,
        ];
        if (!inventory.files.includes('package.json')) problems.push('package.json is missing');
        if (problems.length > 0) throw new Error(problems.join('; '));
        return {
          ok: true,
          detail: `${inventory.files.length} files; checksums ${checksums.present ? `${checksums.checked} verified` : 'absent'}`,
        };
      },
    });

    await ledger.step({
      id: 'copy',
      name: 'copy the folder to a fresh temp directory',
      requires: ['scan'],
      run: async () => {
        for (const path of inventory.files) {
          const target = join(work, path);
          await mkdir(dirname(target), { recursive: true });
          await copyFile(join(folder, path), target);
        }
        return { ok: true, detail: work };
      },
    });

    const shell = (id, name, commandLine, requires, extraEnv = {}) =>
      ledger.step({
        id,
        name,
        requires,
        command: commandLine,
        run: async () => {
          const outcome = await run(commandLine, {
            cwd: work,
            env: scrubbedEnv({ DATA_DIR: dataDir, ...extraEnv }),
          });
          return {
            ok: outcome.exitCode === 0,
            exitCode: outcome.exitCode,
            command: commandLine,
            detail: outcome.output.slice(-1200),
          };
        },
      });

    // This profile generates no access control, so an app that asks for it cannot qualify,
    // however well the rest works.
    if (spec !== null) {
      await ledger.step({
        id: 'supported-scope',
        name: 'the approved plan asks for nothing this profile leaves open',
        requires: ['copy'],
        command: 'read the gaps in the specification',
        run: async () => {
          const open = (spec.gaps ?? []).filter(({ id }) => id.endsWith('-access-control'));
          return {
            ok: open.length === 0,
            detail: open.map(({ reason }) => reason).join(' ') || 'no access control was asked for',
          };
        },
      });
    }
    await shell(
      'install',
      'pnpm install --frozen-lockfile --ignore-scripts',
      `${pnpm} install --frozen-lockfile --ignore-scripts`,
      ['copy'],
    );
    await shell('typecheck', 'typecheck', `${pnpm} run typecheck`, ['install']);
    // The exit code is not enough: a suite whose workers were killed has exited 0 with nothing run.
    // So the count of passed tests must cover every predicate that a generated test can carry.
    const carried = (spec?.predicates ?? []).filter(
      (predicate) => predicate.kind !== 'ui-navigation' && predicate.kind !== 'ui-form-submit',
    ).length;
    await ledger.step({
      id: 'unit',
      name: "the repository's own tests",
      requires: ['install'],
      command: `${pnpm} test`,
      run: async () => {
        const outcome = await run(`${pnpm} test`, {
          cwd: work,
          env: scrubbedEnv({ DATA_DIR: dataDir, NO_COLOR: '1' }),
        });
        const needed = Math.max(1, carried);
        const passed = Number(/^\s*Tests\s.*?(\d+) passed/mu.exec(outcome.output)?.[1] ?? 0);
        return {
          ok: outcome.exitCode === 0 && passed >= needed,
          exitCode: outcome.exitCode,
          command: `${pnpm} test`,
          detail: `${passed} passed, at least ${needed} needed; ${outcome.output.slice(-1200)}`,
        };
      },
    });
    await shell('build', 'build', `${pnpm} run build`, ['install']);
    await shell('migrate-1', 'migrate (first run)', `${pnpm} run migrate`, ['install']);
    await shell('migrate-2', 'migrate (second run, idempotent)', `${pnpm} run migrate`, [
      'migrate-1',
    ]);

    // --- served app over HTTP, PGlite ----------------------------------
    await ledger.step({
      id: 'start',
      name: 'start the server on a random loopback port',
      requires: ['build', 'migrate-2'],
      command: `${pnpm} run start`,
      run: async () => {
        await startServer();
        const reply = await waitForHealth('start');
        return { ok: reply.status === 200, detail: `${server.base} ${reply.text.slice(0, 120)}` };
      },
    });

    await ledger.step({
      id: 'health',
      name: 'GET /api/health answers ok with the database',
      requires: ['start'],
      run: async () => {
        const reply = await makeClient(server.base)('GET', '/api/health');
        if (reply.status !== 200 || reply.json?.status !== 'ok' || reply.json?.database !== 'ok')
          throw new Error(`health was ${reply.status} ${reply.text}`);
        return { ok: true, detail: reply.text };
      },
    });

    const sampler = await runApiSteps({
      ledger,
      prefix: 'api',
      base: server?.base ?? '',
      spec,
      tag,
      requires: ['health'],
    });

    await ledger.step({
      id: 'stop-1',
      name: 'stop the server and confirm the port is released',
      requires: ['start'],
      run: async () => {
        const stopped = await stopServer();
        if (await portOpen(stopped.port))
          throw new Error(`port ${stopped.port} still open after stop`);
        if (isAlive(stopped.pid))
          throw new Error(`server process ${stopped.pid} still alive after stop`);
        return { ok: true, detail: `pid ${stopped.pid} and port ${stopped.port} released` };
      },
    });

    await ledger.step({
      id: 'restart',
      name: 'restart on the same data directory',
      requires: ['stop-1'],
      run: async () => {
        await startServer();
        await waitForHealth('restart');
        return { ok: true, detail: server.base };
      },
    });

    await checkPersistence({
      ledger,
      prefix: 'api',
      base: server?.base ?? '',
      sampler,
      requires: ['restart'],
    });

    // --- browser --------------------------------------------------------
    const browserHandle = await runBrowserSteps({
      ledger,
      base: server?.base ?? '',
      spec,
      tag,
      requires: ['health', 'build'],
      repoRoot,
    });
    await browserHandle.close();

    // --- PostgreSQL -----------------------------------------------------
    if (options.postgres) {
      let postgres = null;
      try {
        const started = await startDisposablePostgres();
        postgres = started;
        await ledger.step({
          id: 'pg:container',
          name: `disposable PostgreSQL container (${started.name ?? 'none'})`,
          run: async () => {
            if (!started.ok) throw new Error(started.detail);
            secrets.push(started.password);
            return { ok: true, detail: `127.0.0.1:${started.port}` };
          },
        });
        if (started.ok) {
          const env = { DATABASE_URL: started.url };
          await ledger.step({
            id: 'pg:migrate',
            name: 'migrate against PostgreSQL',
            requires: ['pg:container', 'install'],
            run: async () => {
              const outcome = await run(`${pnpm} run migrate`, {
                cwd: work,
                env: scrubbedEnv(env),
              });
              return {
                ok: outcome.exitCode === 0,
                exitCode: outcome.exitCode,
                command: `${pnpm} run migrate`,
                detail: redact(outcome.output.slice(-600), secrets),
              };
            },
          });
          await ledger.step({
            id: 'pg:start',
            name: 'start the server against PostgreSQL',
            requires: ['pg:migrate', 'build'],
            run: async () => {
              await startServer(env);
              await waitForHealth('pg:start');
              return { ok: true, detail: server.base };
            },
          });
          await ledger.step({
            id: 'pg:health',
            name: 'health answers ok against PostgreSQL',
            requires: ['pg:start'],
            run: async () => {
              const reply = await makeClient(server.base)('GET', '/api/health');
              if (reply.status !== 200) throw new Error(`health was ${reply.status}`);
              return { ok: true, detail: reply.text };
            },
          });
          await runApiSteps({
            ledger,
            prefix: 'pg',
            base: server.base,
            spec,
            tag: `${tag}p`,
            requires: ['pg:health'],
          });
          await stopServer();
        }
      } finally {
        if (postgres?.remove) {
          const gone = await postgres.remove();
          await ledger.step({
            id: 'pg:cleanup',
            name: 'remove the disposable container',
            run: async () => ({
              ok: gone === true,
              detail: gone ? 'removed' : 'container still present',
            }),
          });
        }
      }
    }
  } finally {
    await stopServer();
    cleanups.push(rm(tmp, { recursive: true, force: true }).catch(() => {}));
    await Promise.all(cleanups);
  }

  const receipts = ledger.receipts.map((receipt) => ({
    ...receipt,
    command: receipt.command ? redact(receipt.command, secrets) : null,
    detail: redact(receipt.detail, secrets),
  }));
  const passed = ledger.allPassed();
  const verdict = {
    passed,
    counts: ledger.counts(),
    folder,
    spec: options.spec,
    postgres: options.postgres,
    receipts,
  };
  for (const receipt of receipts) {
    console.log(
      `${receipt.status.padEnd(8)} ${receipt.id.padEnd(34)} ${String(receipt.exitCode ?? '').padStart(4)} ${String(receipt.durationMs).padStart(7)}ms  ${receipt.name}${receipt.status === 'failed' ? `\n         ${receipt.detail.split('\n').slice(-3).join('\n         ')}` : ''}`,
    );
  }
  console.log(
    `\nqualification ${passed ? 'PASSED' : 'FAILED'}: ${verdict.counts.passed} passed, ${verdict.counts.failed} failed, ${verdict.counts['not-run']} not-run`,
  );
  if (options.json) await writeFile(resolve(options.json), JSON.stringify(verdict, null, 2));
  process.exitCode = passed ? 0 : 1;
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});
