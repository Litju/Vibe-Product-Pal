import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { QualifierSandbox } from './container.mjs';
import { resealExport } from './scan.mjs';
import { predicatesOwedBy, specFingerprintOf } from './spec.mjs';

/*
 * A stand-in for the docker client. Its plan is a list of [pattern, answer]: the first pattern
 * found in the arguments answers, and everything else succeeds silently.
 */
const FAKE = `#!${process.execPath}
const { readFileSync, appendFileSync } = require('node:fs');
const args = process.argv.slice(2).join(' ');
appendFileSync(__dirname + '/calls.log', args.replaceAll('\\n', ' ') + '\\n');
const plan = JSON.parse(readFileSync(__dirname + '/plan.json', 'utf8'));
const [, answer] = plan.find(([pattern]) => new RegExp(pattern).test(args)) ?? [, {}];
process.stdout.write(answer.out ?? '');
process.stderr.write(answer.err ?? '');
process.exitCode = answer.code ?? 0;
`;
const DOWN = {
  code: 125,
  err: 'docker: Cannot connect to the Docker daemon at unix:///var/run/docker.sock.\n',
};
const state = (change = {}) => ({
  out: JSON.stringify({
    Status: 'exited',
    Running: false,
    OOMKilled: false,
    ExitCode: 0,
    ...change,
  }),
});

let bin;
const path = process.env.PATH;
const plan = (...entries) => writeFile(join(bin, 'plan.json'), JSON.stringify(entries));
const calls = async () => (await readFile(join(bin, 'calls.log'), 'utf8')).split('\n');
before(async () => {
  bin = await mkdtemp(join(tmpdir(), 'vpp-fake-docker-'));
  // Without this the folder of a package.json above could make the script a module.
  await writeFile(join(bin, 'package.json'), '{"type":"commonjs"}');
  await writeFile(join(bin, 'docker'), FAKE);
  await chmod(join(bin, 'docker'), 0o755);
  process.env.PATH = `${bin}${delimiter}${path}`;
});
beforeEach(() => writeFile(join(bin, 'calls.log'), ''));
after(async () => {
  process.env.PATH = path;
  await rm(bin, { recursive: true, force: true });
});
const skip = process.platform === 'win32' ? 'the stand-in is a script with a first line' : false;

const running = () =>
  Object.assign(new QualifierSandbox(), {
    server: { app: 'app-1', forwarder: 'forwarder-1' },
    expected: new Map([['a.ts', 'hash']]),
  });
const isTrouble = (error) => error.trouble === true;

test('an engine that is gone is trouble in every step', { skip }, async () => {
  await plan(['', DOWN]);
  for (const attempt of [
    (box) => box.script('build'),
    (box) => box.typecheck(),
    (box) => box.install(),
    (box) => box.stop(),
    (box) => box.isRunning('app-1'),
    (box) => box.checkEngine(),
    (box) => box.changedSource(),
    (box) => box.checkIsolation(),
    (box) => box.startPostgres(),
    (box) => box.close(),
  ])
    await assert.rejects(attempt(running()), isTrouble, String(attempt));
});

test('an app cannot pass its own failure off as trouble', { skip }, async () => {
  await plan(['^run .*pnpm run', DOWN], ['^inspect', state({ ExitCode: 125 })]);
  const result = await running().script('build');
  assert.equal(result.exitCode, 125);
  assert.match(result.output, /Cannot connect to the Docker daemon/);
  // The same words when the container never ended that way are the engine's own.
  await plan(['^run ', DOWN], ['^inspect', state({ Status: 'created' })]);
  await assert.rejects(running().script('build'), isTrouble);
  // A client that lost a container which still runs knows nothing about its end.
  await plan(['^run ', { code: 1 }], ['^inspect', state({ Status: 'running', Running: true })]);
  await assert.rejects(running().script('build'), isTrouble);
});

test('a server that had to be killed did not stop, and that is its failure', { skip }, async () => {
  await plan(['^inspect', state({ ExitCode: 137 })]);
  assert.equal((await running().stop()).stopped, false);
  await plan(['^inspect', state({ ExitCode: 0 })]);
  assert.equal((await running().stop()).stopped, true);
  await plan(['^inspect', { out: 'no such format' }]);
  await assert.rejects(running().stop(), isTrouble);
});

test('an install that fails is an outage only when the registry is silent', { skip }, async () => {
  const failing = ['pnpm install', { code: 1, err: 'ERR_PNPM_FETCH_502 Bad Gateway\n' }];
  const ended = (code) => ['^inspect .*-install-', state({ ExitCode: code })];
  // The registry answers, so the repository is what stopped it, whatever it printed.
  await plan(failing, ended(1), ['^inspect', state()]);
  assert.equal((await running().install()).exitCode, 1);
  assert.equal((await calls()).filter((line) => line.includes('pnpm install')).length, 2);
  await plan(
    failing,
    ended(1),
    ['^run .*registry', { code: 1 }],
    ['^inspect .*-registry-', state({ ExitCode: 1 })],
  );
  await assert.rejects(running().install(), /registry cannot be reached/);
});

test(
  'source that cannot be read back is trouble, and a changed file is not',
  { skip },
  async () => {
    await plan(['^run ', { out: '{"a.ts":"unreadable"}' }], ['^inspect', state()]);
    assert.deepEqual(await running().changedSource(), ['a.ts']);
    await plan(['^run ', { out: 'not json' }], ['^inspect', state()]);
    await assert.rejects(running().changedSource(), isTrouble);
  },
);

test('the evaluator notices when its own forwarder ended', { skip }, async () => {
  const up = state({ Status: 'running', Running: true });
  await plan(['^inspect .*app-1', state({ ExitCode: 1 })], ['^inspect', up]);
  await running().checkEngine();
  assert.equal(await running().isRunning('app-1'), false);
  await plan(['^inspect .*forwarder', state()], ['^inspect', up]);
  await assert.rejects(running().checkEngine(), isTrouble);
});

test('what could not be listed was not cleaned up', { skip }, async () => {
  await plan(['^ps ', { out: '' }], ['^network ls', DOWN]);
  await assert.rejects(running().close(), isTrouble);
});

/* --- a whole run ------------------------------------------------------------- */

const qualifier = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'qualify-generated-repository.mjs',
);
const qualify = (args) =>
  new Promise((done) => {
    execFile(process.execPath, [qualifier, ...args], (error, stdout, stderr) =>
      done({ code: error?.code ?? 0, output: `${stdout}${stderr}` }),
    );
  });
const makeExport = async (folder) => {
  const model = {
    entities: [
      {
        name: 'room',
        plural: 'rooms',
        label: 'Room',
        fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
        operations: ['list', 'create'],
        invariants: [],
      },
    ],
  };
  const design = { screens: [], nodes: [] };
  const spec = {
    format: 'vpp-implementation-spec.v1',
    profile: 'fullstack-hono-pglite.v1',
    upstream: { brainstormSnapshotId: 'b', systemSnapshotId: 's', designSnapshotId: 'd' },
    requirements: [{ id: 'rooms', statement: 'Rooms are listed.' }],
    dataModel: model,
    endpoints: [],
    predicates: predicatesOwedBy(model).map((id) => ({
      id,
      kind: id.split(':')[0],
      target: id.split(':')[1],
      statement: 'It holds.',
      requirementIds: ['rooms'],
    })),
    traces: [],
    gaps: [],
  };
  spec.specFingerprint = specFingerprintOf(spec, design);
  const snapshots = { brainstorm: 'b', system: 's', design: 'd', product: 'p' };
  const files = {
    'package.json': '{"scripts":{"test":"x"}}\n',
    'src/a.ts': 'export {};\n',
    '.vpp/brainstorm.json': '{}',
    '.vpp/system.json': '{}',
    '.vpp/design.json': JSON.stringify(design),
    '.vpp/product.json': JSON.stringify({
      projectId: 'p',
      implementation: spec,
      source: { revision: 1, files: [] },
    }),
    '.vpp/provenance.json': JSON.stringify({
      format: 'vpp-provenance.v2',
      projectId: 'p',
      acceptedSnapshots: snapshots,
      sourceRevision: 1,
    }),
    '.vpp/manifest.json': JSON.stringify({
      format: 'vpp-export-manifest.v2',
      projectId: 'p',
      acceptedSnapshots: snapshots,
      materializationProfile: 'complete-project',
      entrypoint: 'src/a.ts',
    }),
    '.vpp/SHA256SUMS.txt': '',
  };
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), content);
  }
  await resealExport(folder);
  return spec;
};

test('a run that only the engine stopped is INVALID with exit 3', { skip }, async () => {
  const work = await mkdtemp(join(tmpdir(), 'vpp-run-'));
  try {
    const folder = join(work, 'app');
    const spec = await makeExport(folder);
    await writeFile(join(work, 'spec.json'), JSON.stringify(spec));
    const args = [folder, '--spec', join(work, 'spec.json'), '--json', join(work, 'out.json')];
    const verdict = async () => JSON.parse(await readFile(join(work, 'out.json'), 'utf8'));
    // It answers until something has to run.
    const opens = [['^version', { out: 'linux\n' }]];
    await plan(...opens, ['^(run|inspect)', DOWN]);
    const invalid = await qualify(args);
    assert.equal(invalid.code, 3, invalid.output);
    assert.match(invalid.output, /\nqualification INVALID/);
    assert.equal((await verdict()).plan.status, 'compared');

    // The leftovers cannot be listed any more, which must not end the run without a verdict.
    await plan(...opens, ['^(run|inspect|ps -aq)', DOWN]);
    const dirty = await qualify(args);
    assert.equal(dirty.code, 3, dirty.output);
    const cleanup = (await verdict()).receipts.find(({ id }) => id === 'cleanup');
    assert.equal(cleanup.trouble, true);

    // A failure of the app itself outweighs it.
    await writeFile(join(folder, 'src/a.ts'), 'changed\n');
    assert.equal((await qualify(args)).code, 1);

    // Without its metadata nothing says what it was built from.
    await writeFile(join(folder, 'src/a.ts'), 'export {};\n');
    await rm(join(folder, '.vpp'), { recursive: true });
    const text = [
      ['package.json', '{"scripts":{"test":"x"}}\n'],
      ['src/a.ts', 'export {};\n'],
    ];
    const source = createHash('sha256')
      .update(text.map((file) => file.join('\0')).join('\n'))
      .digest('hex');
    const clean = await qualify([...args, '--source-fingerprint', `sha256:${source}`]);
    assert.match(clean.output, /plan not-compared/);
    const said = await verdict();
    assert.equal(said.plan.status, 'not-compared');
    assert.equal(
      said.receipts.some(({ id }) => id === 'plan'),
      false,
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
