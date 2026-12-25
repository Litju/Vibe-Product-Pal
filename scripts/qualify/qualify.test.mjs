import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeClient } from '../../packages/application/src/acceptance/api-checks.mjs';
import { startAppOnlyProxy } from './browser.mjs';
import { tarOf } from './container.mjs';
import { coverageOf } from '../../packages/application/src/acceptance/coverage.mjs';
import {
  isFallback,
  listingsOf,
} from '../../packages/application/src/acceptance/screen-evidence.mjs';
import { Ledger } from '../../packages/application/src/acceptance/ledger.mjs';
import { entriesFor, needsOwnParent } from './entries.mjs';
import { asEvidence, ENVIRONMENT_STEPS, outcomeOf, Trouble, watchEngine } from './outcome.mjs';
import { oneLine, quoted } from './process.mjs';
import { verdictFor } from './mutation-controls.mjs';
import { resealExport, secretsIn, verifyExport, walk } from './scan.mjs';
import {
  blockingGaps,
  loadSpec,
  planMismatch,
  predicatesOwedBy,
  specFingerprintOf,
  specProblems,
} from './spec.mjs';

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

test('the plan fingerprint covers the snapshots, the data model and the design', () => {
  const design = { screens: [], nodes: [] };
  const fingerprint = specFingerprintOf(makeSpec(), design);
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  const moved = {
    ...makeSpec(),
    dataModel: { entities: [...model.entities].map((e) => ({ ...e })) },
  };
  assert.equal(specFingerprintOf(moved, { nodes: [], screens: [] }), fingerprint);
  const other = structuredClone(model);
  other.entities[0].fields[0].required = false;
  assert.notEqual(specFingerprintOf(makeSpec({ dataModel: other }), design), fingerprint);
  assert.notEqual(specFingerprintOf(makeSpec(), { screens: [{}], nodes: [] }), fingerprint);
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

test('source that is not plain text is refused, so no two trees share a fingerprint', async () => {
  for (const [name, bytes, pattern] of [
    ['nul', Buffer.from('a\nsrc/b.ts\0b'), /src\/a\.ts contains a NUL byte/],
    ['bytes', Buffer.from([0x61, 0xff, 0xfe]), /src\/a\.ts is not valid UTF-8/],
  ]) {
    const folder = await buildExport(name);
    await writeFile(join(folder, 'src/a.ts'), bytes);
    await resealExport(folder);
    assert.match(await problemsIn(folder), pattern);
  }
  // Any valid text is still fine, a byte order mark and rare characters included.
  const folder = await buildExport('text');
  await writeFile(join(folder, 'src/a.ts'), '\ufeffexport const tick = "✓ 𝒳 \ufffd";\n');
  await resealExport(folder);
  assert.equal(await problemsIn(folder), '');
});

test('credentials are found, and an example for the own computer is not one', () => {
  for (const text of [
    `sk-proj-${'a1B2_c3-'.repeat(4)}`,
    `sk-ant-api03-${'x'.repeat(30)}`,
    `github_pat_${'a'.repeat(22)}`,
    'postgres://app:hunter22@db.example.com:5432/app',
    'postgres://app:x@localhost@db.example.com/app',
    '-----BEGIN ENCRYPTED PRIVATE KEY-----',
  ])
    assert.equal(secretsIn(text).length, 1, text);
  for (const text of [
    'DATABASE_URL=postgres://postgres:postgres@localhost:5432/app',
    'postgres://postgres:postgres@127.0.0.1/app',
    'postgres://localhost:5432/app',
    'the task-runner-for-everything-in-here',
  ])
    assert.deepEqual(secretsIn(text), [], text);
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

test('the steps about this computer are the same list for a run and for a mutant', () => {
  for (const id of ENVIRONMENT_STEPS) {
    const receipts = [
      { id: 'unit', status: 'passed' },
      { id, status: 'failed' },
    ];
    assert.equal(outcomeOf(receipts, []), 'invalid', id);
    const verdict = { passed: false, outcome: 'failed', receipts, requirements: [] };
    assert.equal(verdictFor({ breaks: id }, 1, verdict).qualifier, 'invalid', id);
  }
  // A predicate that trouble kept from being tried is not refuted by it.
  const receipts = [{ id: 'api:room:delete', status: 'failed', trouble: true }];
  assert.equal(statusOf('api-delete:room.delete', asEvidence(receipts)), 'not-covered');
});

test('a step that failed while the engine was gone is trouble', async () => {
  const run = async (checkEngine, step) => {
    const ledger = watchEngine(new Ledger(), checkEngine);
    await ledger.step({ id: 'api:room:create', name: 'create', run: step });
    return ledger.receipts[0];
  };
  const gone = async () => {
    throw new Trouble('the forwarder ended');
  };
  const refuses = async () => {
    throw new Error('fetch failed');
  };
  assert.equal((await run(gone, refuses)).trouble, true);
  assert.equal((await run(gone, async () => ({ ok: false }))).trouble, true);
  assert.equal((await run(gone, async () => ({ ok: true }))).status, 'passed');
  const own = await run(async () => {}, refuses);
  assert.deepEqual([own.status, own.trouble, own.detail], ['failed', undefined, 'fetch failed']);
});

test('what the app prints cannot pass for a line of the verdict', () => {
  const forged = 'x\r\nqualification PASSED: 99 passed\u2028ok\u001b[2K\u001b[1A\u202eend';
  const lines = quoted(forged, 9).split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines.every((line) => /^ {9}\| [ -~]+$/.test(line)));
  assert.equal(oneLine('Room\npassed  scan\u001b[31m'), 'Room passed  scan');
});

/* --- what the evaluator enters and looks for ---------------------------------- */

const entity = (fields, invariants = []) => ({
  fields: fields.map(([name, type, more]) => ({ name, type, label: name, ...more })),
  invariants,
});
const entered = (...args) =>
  Object.fromEntries(entriesFor(...args).map(({ field, enter }) => [field.name, enter]));

test('entered values keep the order the plan asks for, in an app of any size', () => {
  const rule = (left, right) => ({ kind: 'ordered', left, right });
  const booking = entity(
    [
      ['ends_on', 'date'],
      ['starts_on', 'date'],
      ['closes', 'datetime'],
      ['opens', 'datetime'],
      ['most', 'integer', { max: 5 }],
      ['least', 'integer', { min: 1 }],
      ['high', 'number', { min: 0.2, max: 0.5 }],
      ['low', 'number', { min: 0.2, max: 0.5 }],
    ],
    [
      rule('starts_on', 'ends_on'),
      { kind: 'no-overlap', start: 'opens', end: 'closes', scope: [] },
      rule('least', 'most'),
      rule('low', 'high'),
    ],
  );
  for (let turn = 1; turn <= 40; turn += 1) {
    const values = entered(booking, turn, 'tag');
    assert.ok(values.starts_on < values.ends_on, `turn ${turn}`);
    assert.ok(values.opens < values.closes, `turn ${turn}`);
    assert.ok(Number(values.least) >= 1 && Number(values.least) < Number(values.most));
    assert.ok(Number(values.most) <= 5);
    assert.ok(Number(values.low) >= 0.2 && Number(values.low) < Number(values.high));
    assert.ok(Number(values.high) <= 0.5);
  }
  const wide = entity(Array.from({ length: 32 }, (_, index) => [`at_${index}`, 'datetime']));
  for (const value of Object.values(entered(wide, 1, 'tag')))
    assert.ok(Number.isFinite(Date.parse(value)), value);
  assert.equal(entered(entity([['n', 'integer', { max: 1 }]]), 1, 'tag').n, '1');
});

test('a reference that a rule counts by gets a row of its own', () => {
  const loan = entity(
    [
      ['member', 'reference'],
      ['tool', 'reference'],
      ['badge', 'reference', { unique: true }],
    ],
    [{ kind: 'limit', max: 1, scope: ['member'] }],
  );
  const own = loan.fields.filter((field) => needsOwnParent(loan, field));
  assert.deepEqual(
    own.map(({ name }) => name),
    ['member', 'badge'],
  );
});

test('a repeated address does not make a screen, and other words do', () => {
  const at = (path, text) => ({ path, text });
  const same = (left, right) => isFallback(at('/tool-loans', left), at('/x1a-tool-loans', right));
  assert.ok(same('Nothing at /tool-loans', 'Nothing at /x1a-tool-loans'));
  assert.ok(same('Tool Loans\nNot found (id 81)', 'X1a Tool Loans\nNot found (id 82)'));
  assert.ok(!same('Tool loans\nNew loan', 'Nothing at /x1a-tool-loans'));
});

test('the design says where rows are listed, and by what', () => {
  const node = (id, parentId, binding, more) => ({
    id,
    parentId,
    screenId: 's',
    ...(binding && { binding }),
    ...more,
  });
  const design = (...nodes) => ({ screens: [{ id: 's', route: '/rooms/' }], nodes });
  const list = node('list', null, { kind: 'collection', entity: 'room' });
  const column = node('c', 'row', { kind: 'field', field: 'name' });
  const [room] = model.entities;
  assert.deepEqual(listingsOf(design(list, node('row', 'list'), column), room), [
    { route: '/rooms', fields: ['name'] },
  ]);
  const hidden = design({ ...list, visible: false }, node('row', 'list'), column);
  assert.deepEqual(listingsOf(hidden, room), []);
  const form = node('row', 'list', { kind: 'form', entity: 'room', mode: 'create' });
  assert.deepEqual(listingsOf(design(list, form, column), room)[0].fields, []);
  assert.deepEqual(listingsOf(undefined, room), []);
  const kept = { entities: [{ entity: 'room', allow: { list: ['member'] } }] };
  assert.deepEqual(listingsOf(design(list, node('row', 'list'), column), room, kept), []);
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

test('a browser that drops its connection does not end the evaluator', async () => {
  const app = createServer((_request, response) => response.write('a')).listen(0, '127.0.0.1');
  await new Promise((done) => app.once('listening', done));
  const proxy = await startAppOnlyProxy(`http://127.0.0.1:${app.address().port}`);
  const { port } = new URL(proxy.url);
  const lost = [];
  const note = (error) => lost.push(error.code);
  process.on('uncaughtException', note);
  try {
    // Chrome calls home by itself, and may be gone before the refusal reaches it.
    for (const line of [
      'CONNECT update.example:443 HTTP/1.1',
      `GET http://127.0.0.1:${app.address().port}/ HTTP/1.1`,
    ])
      for (let turn = 0; turn < 20; turn += 1)
        await new Promise((done) => {
          const socket = connect(Number(port), '127.0.0.1', () => {
            socket.write(`${line}\r\nHost: x\r\n\r\n`, () => {
              socket.resetAndDestroy();
              setTimeout(done, 5);
            });
          });
        });
    await new Promise((done) => setTimeout(done, 100));
  } finally {
    process.off('uncaughtException', note);
    await proxy.close();
    app.closeAllConnections();
    app.close();
  }
  assert.deepEqual(lost, []);
});
