import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeClient } from '../../packages/application/src/acceptance/api-checks.mjs';
import { startAppOnlyProxy } from './browser.mjs';
import { tarOf } from './container.mjs';
import { coverageOf } from '../../packages/application/src/acceptance/coverage.mjs';
import { outcomeOf } from './outcome.mjs';
import { verdictFor } from './mutation-controls.mjs';
import { resealExport, verifyExport, walk } from './scan.mjs';
import { blockingGaps, loadSpec, planMismatch, predicatesOwedBy, specProblems } from './spec.mjs';

/* --- the specification ---------------------------------------------------- */

const model = {
  entities: [
    {
      name: 'room',
      plural: 'rooms',
      label: 'Room',
      fields: [{ name: 'name', label: 'Name', type: 'text', required: true, unique: true }],
      operations: ['list', 'read', 'create', 'update', 'delete'],
      invariants: [],
    },
  ],
};
const makeSpec = (change = {}) => ({
  format: 'vpp-implementation-spec.v1',
  profile: 'fullstack-hono-pglite.v1',
  projectId: 'p',
  productName: 'P',
  specFingerprint: 'a'.repeat(64),
  upstream: { brainstormSnapshotId: 'b', systemSnapshotId: 's', designSnapshotId: 'd' },
  requirements: [{ id: 'rooms', title: 'Rooms', statement: 'Rooms are listed.' }],
  dataModel: model,
  endpoints: [],
  predicates: [
    ...predicatesOwedBy(model).map((id) => ({
      id,
      kind: id.split(':')[0],
      target: id.slice(id.indexOf(':') + 1),
      statement: 'It holds.',
      requirementIds: ['rooms'],
    })),
    ...['ui-screen', 'ui-navigation'].map((kind) => ({
      id: `${kind}:home`,
      kind,
      target: 'home',
      statement: `"Home" is at /home.`,
      requirementIds: [],
    })),
  ],
  traces: [],
  gaps: [],
  ...change,
});

test('a whole specification is kept whole', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'vpp-spec-'));
  try {
    const gaps = [
      {
        id: 'gap-requirement-rooms-access-control',
        source: 'requirement',
        sourceId: 'rooms-access-control',
        reason: 'It asks for sign-in.',
      },
    ];
    await writeFile(join(folder, 'spec.json'), JSON.stringify(makeSpec({ gaps })));
    const { spec, problems } = await loadSpec(join(folder, 'spec.json'));
    assert.deepEqual(problems, []);
    // The defect this guards against: the loader dropped the gaps the next gate depends on.
    assert.deepEqual(
      blockingGaps(spec).map(({ id }) => id),
      [gaps[0].id],
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('a missing, partial or contradictory specification is refused', async () => {
  assert.equal((await loadSpec(null)).problems.length, 1);
  assert.equal((await loadSpec('/no/such/spec.json')).problems.length, 1);
  const refused = (change, pattern) =>
    assert.match(specProblems({ ...makeSpec(), ...change }).join('\n'), pattern);
  assert.match(specProblems(model).join(), /not a whole plan/);
  refused({ gaps: undefined }, /gaps is missing/);
  refused({ predicates: makeSpec().predicates.slice(1) }, /calls for api-create-read:room.create/);
  refused({ predicates: [...makeSpec().predicates, makeSpec().predicates[0]] }, /is repeated/);
  refused({ gaps: [{ id: 'g' }] }, /gap g is incomplete/);
  refused({ specFingerprint: 'none' }, /not a SHA-256/);
  refused(
    { requirements: [...makeSpec().requirements, { id: 'pay', statement: 'Take payments.' }] },
    /pay has neither a predicate nor a declared gap/,
  );
  const unknown = structuredClone(model);
  unknown.entities[0].fields[0].type = 'photo';
  refused({ dataModel: unknown }, /unknown field type photo/);
});

test('a requirement the plan cannot do without blocks when it is a gap', () => {
  const gap = { id: 'gap-requirement-pay', source: 'requirement', sourceId: 'pay', reason: 'No.' };
  const pay = { id: 'pay', statement: 'Take payments.' };
  const asked = (priority) =>
    blockingGaps(makeSpec({ requirements: [{ ...pay, priority }], gaps: [gap] })).length;
  assert.equal(asked('must'), 1);
  assert.equal(asked('could'), 0);
});

test('a plan that differs from the one in the export is reported by part', () => {
  const gaps = [{ id: 'g', source: 'system', sourceId: 'x', reason: 'Not built.' }];
  assert.deepEqual(planMismatch(makeSpec(), structuredClone(makeSpec())), []);
  assert.match(planMismatch(makeSpec(), makeSpec({ gaps })).join(), /^gaps differs/);
  assert.equal(planMismatch(makeSpec(), undefined).length, 1);
});

/* --- the export ------------------------------------------------------------ */

let root;
const source = { 'package.json': '{"scripts":{"test":"x"}}\n', 'src/a.ts': 'export {};\n' };
const put = async (folder, path, content) => {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), content);
};
const buildExport = async (name) => {
  const folder = join(root, name);
  for (const [path, content] of Object.entries(source)) await put(folder, path, content);
  const snapshots = { brainstorm: 'b', system: 's', design: 'd', product: 'p' };
  const files = Object.entries(source).map(([path, content]) => ({ path, content }));
  const metadata = {
    brainstorm: {},
    system: {},
    design: {},
    product: { projectId: 'p', source: { revision: 3, files } },
    provenance: {
      format: 'vpp-provenance.v2',
      projectId: 'p',
      acceptedSnapshots: snapshots,
      sourceRevision: 3,
    },
    manifest: {
      format: 'vpp-export-manifest.v2',
      projectId: 'p',
      acceptedSnapshots: snapshots,
      materializationProfile: 'complete-project',
      entrypoint: 'src/a.ts',
    },
  };
  for (const [key, value] of Object.entries(metadata))
    await put(folder, `.vpp/${key}.json`, JSON.stringify(value));
  await put(folder, '.vpp/SHA256SUMS.txt', '');
  await resealExport(folder);
  return folder;
};
const problemsIn = async (folder, options) =>
  (await verifyExport(folder, (await walk(folder)).files, options)).problems.join('\n');
const sha = (text) => createHash('sha256').update(text).digest('hex');

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'vpp-export-'));
});
after(() => rm(root, { recursive: true, force: true }));

test('an untouched export is accepted', async () => {
  assert.equal(await problemsIn(await buildExport('sound')), '');
});

test('an empty, absent or partial checksum list is refused', async () => {
  const folder = await buildExport('sums');
  const list = join(folder, '.vpp', 'SHA256SUMS.txt');
  const whole = await readFile(list, 'utf8');
  const lines = whole.trimEnd().split('\n');
  const withList = async (text, pattern) => {
    await writeFile(list, text);
    assert.match(await problemsIn(folder), pattern);
  };
  await withList('', /not listed: src\/a\.ts/);
  await withList('\n', /malformed line/);
  await withList(`${lines.slice(1).join('\n')}\n`, /checksums: not listed/);
  await withList(`${whole}${lines[0]}\n`, /listed twice/);
  await withList(`${whole}${'0'.repeat(64)}  src/ghost.ts\n`, /not in the folder: src\/ghost\.ts/);
  await withList(whole.replace('src/a.ts', 'src/../src/a.ts'), /not canonical/);
  await withList(whole.replace('src/a.ts', 'src\\a.ts'), /not canonical/);
  await withList(whole.replace(/^./, 'g'), /malformed line/);
  await withList(whole.replace(/^[a-f0-9]{64}/, '0'.repeat(64)), /hash differs/);
  await withList(whole.trimEnd(), /not finished/);
  await rm(list);
  assert.match(await problemsIn(folder), /metadata is missing: \.vpp\/SHA256SUMS\.txt/);
  await rm(join(folder, '.vpp'), { recursive: true });
  assert.match(await problemsIn(folder), /no \.vpp manifest/);
});

test('a changed, added or removed file is refused even when the checksums were rewritten', async () => {
  const reseal = async (folder) => {
    const { files } = await walk(folder);
    const lines = [];
    for (const path of files.filter((name) => name !== '.vpp/SHA256SUMS.txt'))
      lines.push(`${sha(await readFile(join(folder, path)))}  ${path}\n`);
    await writeFile(join(folder, '.vpp', 'SHA256SUMS.txt'), lines.join(''));
  };
  const changed = await buildExport('changed');
  await put(changed, 'src/a.ts', 'export const x = 1;\n');
  await reseal(changed);
  assert.match(await problemsIn(changed), /accepted source: content differs: src\/a\.ts/);
  const added = await buildExport('added');
  await put(added, 'src/b.ts', 'x');
  await reseal(added);
  assert.match(await problemsIn(added), /manifest: not listed: src\/b\.ts/);
  const removed = await buildExport('removed');
  await rm(join(removed, 'src/a.ts'));
  await reseal(removed);
  assert.match(await problemsIn(removed), /not in the folder: src\/a\.ts/);
  const extra = await buildExport('extra');
  await put(extra, '.vpp/notes.json', '{}');
  assert.match(await problemsIn(extra), /unknown metadata/);
});

test('a clean-source export is accepted only against a known fingerprint', async () => {
  const folder = await buildExport('clean');
  const { sourceFingerprint } = await verifyExport(folder, (await walk(folder)).files);
  await rm(join(folder, '.vpp'), { recursive: true });
  assert.equal(await problemsIn(folder, { expectedSource: sourceFingerprint }), '');
  await put(folder, 'src/a.ts', 'other');
  assert.match(await problemsIn(folder, { expectedSource: sourceFingerprint }), /the source is/);
});

/* --- evidence --------------------------------------------------------------- */

const passed = (ids) => ids.map((id) => ({ id, status: 'passed' }));
const everyReceipt = () =>
  passed([
    ...['create', 'read', 'list-and-pagination', 'update', 'delete', 'validation'].map(
      (name) => `api:room:${name}`,
    ),
    ...['not-found', 'unique:name', 'persistence'].map((name) => `api:room:${name}`),
    'browser:form:room',
    'browser:screen:home',
    'browser:navigation:home',
  ]);
const statusOf = (id, receipts, spec = makeSpec()) =>
  coverageOf(spec, receipts).find((entry) => entry.id === id).status;

test('a predicate is proved only by its own passing receipts', () => {
  assert.ok(coverageOf(makeSpec(), everyReceipt()).every(({ status }) => status === 'proved'));
  // The app's own checks passing, however many, prove nothing.
  const claims = passed(['unit', 'typecheck', 'build', 'health', 'browser:load']);
  assert.ok(coverageOf(makeSpec(), claims).every(({ status }) => status === 'not-covered'));
  const id = 'api-delete:room.delete';
  const set = (status) => [
    ...everyReceipt().filter((receipt) => receipt.id !== 'api:room:delete'),
    ...(status ? [{ id: 'api:room:delete', status }] : []),
  ];
  assert.equal(statusOf(id, set('failed')), 'failed');
  assert.equal(statusOf(id, set('not-run')), 'not-covered');
  assert.equal(statusOf(id, set(null)), 'not-covered');
  // A later pass does not hide an earlier failure of the same step.
  assert.equal(
    statusOf(id, [...set('failed'), { id: 'api:room:delete', status: 'passed' }]),
    'failed',
  );
});

test('a predicate of an unknown kind is never proved', () => {
  const spec = makeSpec();
  spec.predicates.push({
    id: 'new',
    kind: 'pays-invoice',
    target: 'room.pay',
    statement: 'It pays.',
    requirementIds: ['rooms'],
  });
  assert.equal(statusOf('new', everyReceipt(), spec), 'not-covered');
});

test('a mutant is killed only for the defect it carries', () => {
  const verdict = (failed, unproved = []) => ({
    passed: failed.length === 0,
    receipts: [{ id: 'unit', status: 'passed' }, ...failed.map((id) => ({ id, status: 'failed' }))],
    requirements: unproved.map((id) => ({ id, status: 'failed' })),
  });
  const defect = { breaks: 'api-delete:room.delete' };
  const judge = (...args) => verdictFor(defect, 1, verdict(...args)).qualifier;
  assert.equal(judge(['api:room:delete'], ['api-delete:room.delete']), 'killed');
  assert.equal(judge(['browser:widths']), 'killed-for-another-reason');
  // Left untried because the server never started: nobody saw the defect.
  const untried = {
    passed: false,
    receipts: [{ id: 'start', status: 'failed' }],
    requirements: [{ id: defect.breaks, status: 'not-covered' }],
  };
  assert.equal(verdictFor(defect, 1, untried).qualifier, 'killed-for-another-reason');
  assert.equal(judge(['types']), 'invalid');
  // Trouble with the container engine is not a defect found.
  assert.equal(judge(['isolation'], ['api-delete:room.delete']), 'invalid');
  assert.equal(judge([]), 'survived');
  assert.equal(verdictFor(defect, 2, null).qualifier, 'invalid');
});

test('trouble with the container engine is neither a pass nor a failure of the app', () => {
  const ok = { id: 'start', status: 'passed' };
  const trouble = { id: 'pg:restart', status: 'failed', trouble: true };
  const waiting = { id: 'pg:room:persistence', status: 'not-run' };
  const summary = { id: 'requirements', status: 'failed' };
  const open = [{ status: 'not-covered' }];
  assert.equal(outcomeOf([ok], []), 'passed');
  assert.equal(outcomeOf([], []), 'failed');
  assert.equal(outcomeOf([ok, waiting], []), 'failed');
  assert.equal(outcomeOf([ok, trouble, waiting, summary], open), 'invalid');
  assert.equal(outcomeOf([trouble, { id: 'unit', status: 'failed' }], open), 'failed');
  assert.equal(outcomeOf([trouble, summary], [{ status: 'failed' }]), 'failed');
  assert.equal(
    verdictFor({ breaks: 'x' }, 3, { outcome: 'invalid', receipts: [], requirements: [] })
      .qualifier,
    'invalid',
  );
});

/* --- the evaluator's own boundary -------------------------------------------- */

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { base: `http://127.0.0.1:${server.address().port}`, server };
};

test('the browser proxy reaches the app and nothing else on this computer', async () => {
  const app = await listen((_request, response) => response.end('app'));
  const other = await listen((_request, response) => response.end('private'));
  const proxy = await startAppOnlyProxy(app.base);
  const through = (url) =>
    new Promise((done, failed) => {
      const { hostname, port } = new URL(proxy.url);
      get({ hostname, port, path: url }, (response) => {
        let body = '';
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () => done([response.statusCode, body]));
      }).on('error', failed);
    });
  try {
    assert.deepEqual(await through(`${app.base}/`), [200, 'app']);
    assert.deepEqual(await through(`${other.base}/`), [403, '']);
    assert.equal(proxy.refused.length, 1);
  } finally {
    await proxy.close();
    app.server.close();
    other.server.close();
  }
});

test('the HTTP client follows no redirect and reads no endless answer', async () => {
  const app = await listen((request, response) => {
    if (request.url === '/away') response.writeHead(302, { location: 'http://127.0.0.1:1/' }).end();
    else response.end(Buffer.alloc(9 * 1024 * 1024, 'x'));
  });
  const client = makeClient(app.base);
  try {
    assert.equal((await client('GET', '/away')).status, 302);
    await assert.rejects(client('GET', '/endless'), /larger than 8 MB/);
  } finally {
    app.server.close();
  }
});

test('the workspace archive holds each file once, owned by the unprivileged user', () => {
  const long = `${'folder/'.repeat(16)}file.ts`;
  const archive = tarOf([
    ['a.txt', Buffer.from('hello')],
    [long, Buffer.from('x')],
  ]);
  assert.equal(archive.length % 512, 0);
  const names = [];
  for (let at = 0; archive[at] !== 0; ) {
    const text = (from, length) =>
      archive.toString('utf8', at + from, at + from + length).replace(/\0.*$/s, '');
    const prefix = text(345, 155);
    names.push(prefix === '' ? text(0, 100) : `${prefix}/${text(0, 100)}`);
    assert.equal(parseInt(text(108, 8), 8), 1000);
    const size = parseInt(text(124, 12), 8);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  assert.equal(names.filter((name) => !name.endsWith('/')).join(), `a.txt,${long}`);
});
