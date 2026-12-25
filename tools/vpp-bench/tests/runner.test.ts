import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { inShard, type Matrix, type MatrixRow, mergeMatrices } from '../runner/matrix.ts';
import { execFileSync } from 'node:child_process';
import { createPublicKey, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planHash } from '../oracles/idea.ts';
import {
  checkApproval,
  keyPrint,
  makeOwnerKey,
  signStatement,
  type Statement,
} from '../runner/approval.ts';
import { boxSettings, unframe } from '../runner/box.ts';
import { BENCH, readTree, sha256, stable, tar, treeHash, writeTree } from '../runner/files.ts';
import { startProviderGateway, tokensOf } from '../runner/gateway.mjs';
import { isInside, loadHoldout, publicHoldout, sealHoldout } from '../runner/holdout.ts';
import { canDrive, isSeeded, productVersion } from '../runner/live.ts';
import { answerAgent, evidenceFor } from '../runner/outside.ts';
import { Person, questionsIn } from '../runner/person.ts';
import {
  decide,
  endingOf,
  letDown,
  type Outcome,
  replay,
  runnerVersion,
  saveRecord,
  type TrialRecord,
} from '../runner/record.ts';
import { planOf } from '../runner/render.ts';
import {
  compare,
  counted,
  mcnemar,
  pinnedProtocol,
  protocolHash,
  report,
  requireFrozen,
  tally,
  wilson,
} from '../runner/score.ts';
import { publicCorpus } from '../runner/tasks.ts';
import { checkTotals, holdRun, spent } from '../runner/totals.ts';
import { liveTrial, planTotals, readPlan, statementOf, type Plan } from '../runner/trial.ts';

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'vppbench-test-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const HASH = 'a'.repeat(64);
type Facts = Parameters<typeof saveRecord>[1];
const facts = (change: Partial<Facts> = {}): Facts => ({
  run: 'r',
  trial: 1,
  attempt: 1,
  provenance: 'live',
  task: {
    id: 'VPP-FULL-001',
    suite: 'full',
    family: 'f',
    split: 'dev',
    track: 'original',
    mode: 'joint',
    fingerprint: HASH,
  },
  product: { commit: 'b'.repeat(40), trees: [], changed: false },
  model: { provider: 'p', name: 'm' },
  versions: { protocol: pinnedProtocol(), evaluator: HASH, runner: HASH, node: 'v24', images: {} },
  limits: { requests: 60, tokens: 10, minutes: 45 },
  startedAt: '2026-12-23T00:00:00.000Z',
  endedAt: '2026-12-23T00:01:00.000Z',
  use: {
    requests: 1,
    refused: 0,
    tokens: { reported: null, counted: 1 },
    wallMs: 60_000,
    requestOutcomes: {},
    tools: {},
  },
  person: { turns: 1, presses: 0, questionsAnswered: 0 },
  interventions: [],
  stages: [],
  ending: 'nothing-handed-over',
  evidence: {},
  artifact: null,
  judged: null,
  unsupported: [],
  cleanup: { containersOpened: 0, containersRemoved: 0, left: [] },
  ...change,
});
const record = (change: Partial<Facts> = {}): TrialRecord => {
  const all = facts(change);
  return { schema: 'vppbench.record.v1', ...all, ...decide(all) };
};
const met = { checks: [{ id: 'a', say: 'a', status: 'met' as const, detail: '' }], security: [] };
const notMet = {
  checks: [{ id: 'a', say: 'a', status: 'not-met' as const, detail: '' }],
  security: [],
};
const artifact = { folder: 'handed-over', sha256: HASH, files: 1 };
const passed = (change: Partial<Facts> = {}) =>
  record({ ending: 'handed-over', artifact, judged: met, ...change });
const task = (id: string) => ({ ...facts().task, id });

describe('the outcome', () => {
  it('blames only what the record shows', () => {
    const table: [Partial<Facts>, string, string][] = [
      [{ ending: 'handed-over', judged: met }, 'PASS', 'none'],
      [{ ending: 'handed-over', judged: notMet }, 'FAIL', 'product'],
      [{ ending: 'handed-over', judged: null }, 'INVALID', 'harness'],
      [{ ending: 'handed-over', judged: { checks: [], security: [] } }, 'INVALID', 'harness'],
      [
        { ending: 'handed-over', judged: met, interventions: [{ at: 'x', what: 'edited a file' }] },
        'INVALID',
        'invalid',
      ],
      [{ ending: 'request-limit' }, 'FAIL', 'product'],
      [{ ending: 'token-limit' }, 'FAIL', 'product'],
      [{ ending: 'time-limit' }, 'FAIL', 'product'],
      [{ ending: 'provider-fault' }, 'INVALID', 'provider'],
      [{ ending: 'harness-fault' }, 'INVALID', 'harness'],
      [{ ending: 'spoiled' }, 'INVALID', 'invalid'],
      [{ ending: 'model-unusable' }, 'FAIL', 'model'],
      [{ ending: 'unsupported' }, 'UNSUPPORTED', 'unsupported'],
      [{ ending: 'not-started' }, 'NOT_RUN', 'not-run'],
    ];
    for (const [change, outcome, failure] of table)
      expect(decide(facts(change)), JSON.stringify(change)).toEqual({ outcome, failure });
  });
  it('takes the limit, not the word "timeout", for why a run ended', () => {
    const base = {
      requests: [{ outcome: 'answered' }],
      refusedFor: null,
      timedOut: false,
      modelUnusable: false,
      handedOver: false,
    } as const;
    expect(endingOf(base)).toBe('nothing-handed-over');
    expect(endingOf({ ...base, refusedFor: 'requests' })).toBe('request-limit');
    expect(endingOf({ ...base, timedOut: true })).toBe('time-limit');
    expect(endingOf({ ...base, requests: [{ outcome: 'provider-timeout' }] })).toBe(
      'provider-fault',
    );
    expect(endingOf({ ...base, requests: [{ outcome: 'provider-error', status: 429 }] })).toBe(
      'provider-fault',
    );
    expect(endingOf({ ...base, requests: [{ outcome: 'provider-error', status: 400 }] })).toBe(
      'nothing-handed-over',
    );
    expect(
      endingOf({
        ...base,
        requests: [{ outcome: 'provider-error', status: 500 }, { outcome: 'answered' }],
      }),
    ).toBe('nothing-handed-over');
    expect(endingOf({ ...base, refusedFor: 'tokens', handedOver: true })).toBe('handed-over');
  });
  it('does not hold an outage against the product, whatever it used up', () => {
    const outage = Array.from({ length: 60 }, () => ({ outcome: 'provider-error', status: 503 }));
    const base = { timedOut: false, modelUnusable: false, handedOver: false } as const;
    for (const refusedFor of ['requests', 'tokens', 'time', null] as const)
      expect(endingOf({ ...base, requests: outage, refusedFor }), String(refusedFor)).toBe(
        'provider-fault',
      );
    expect(endingOf({ ...base, requests: outage, refusedFor: null, timedOut: true })).toBe(
      'provider-fault',
    );
    // A limit that was reached while the provider answered is still a result.
    const answered = [...outage, { outcome: 'answered' }];
    expect(endingOf({ ...base, requests: answered, refusedFor: 'requests' })).toBe('request-limit');
    expect([letDown(outage), letDown(answered), letDown([])]).toEqual([true, false, false]);
    expect(letDown([{ outcome: 'answered' }, { outcome: 'client-closed' }])).toBe(false);
  });
});

describe('a record', () => {
  it('can be judged again offline, and shows when it was changed', () => {
    writeTree(join(folder, 't', 'handed-over'), [['a.txt', 'a']]);
    const { files } = readTree(join(folder, 't', 'handed-over'));
    saveRecord(
      join(folder, 't'),
      facts({
        ending: 'handed-over',
        judged: met,
        artifact: { ...artifact, sha256: treeHash(files) },
      }),
    );
    expect(replay(join(folder, 't'))).toMatchObject({
      recorded: 'PASS',
      again: 'PASS',
      problems: [],
    });
    writeFileSync(join(folder, 't', 'handed-over', 'a.txt'), 'b');
    expect(replay(join(folder, 't')).problems).toEqual([
      'the folder that was handed over was changed',
    ]);
    const at = join(folder, 't', 'record.json');
    writeFileSync(
      at,
      readFileSync(at, 'utf8').replace('"not-met"', '"met"').replace('"PASS"', '"FAIL"'),
    );
    expect(replay(join(folder, 't')).problems).toContain(
      'the record was changed after it was written',
    );
  });
  it('notices a link that was put into the folder later', () => {
    writeTree(join(folder, 't', 'handed-over'), [['a.txt', 'a']]);
    const { files } = readTree(join(folder, 't', 'handed-over'));
    saveRecord(
      join(folder, 't'),
      facts({
        ending: 'handed-over',
        judged: met,
        artifact: { ...artifact, sha256: treeHash(files) },
      }),
    );
    symlinkSync('/etc/hosts', join(folder, 't', 'handed-over', 'b.txt'));
    expect(replay(join(folder, 't')).problems).toEqual([
      'the folder that was handed over was changed',
    ]);
  });
  it('is written once', () => {
    saveRecord(join(folder, 't'), facts());
    expect(() => saveRecord(join(folder, 't'), facts())).toThrow('there is a record already');
  });
  it('is refused when something is missing or it holds a key', () => {
    expect(() =>
      saveRecord(folder, facts({ product: { commit: 'main', trees: [], changed: false } })),
    ).toThrow('no version of the product');
    expect(() => saveRecord(folder, facts({ ending: 'handed-over' }))).toThrow(
      'no folder was kept',
    );
    expect(() => saveRecord(folder, facts({ endingDetail: `Bearer ${'x'.repeat(30)}` }))).toThrow(
      'looks like a key',
    );
  });
});

describe('the scoring', () => {
  const plan = Array.from({ length: 12 }, (_, index) => ({
    task: `T${index}`,
    trial: 1,
    suite: 'full',
    mode: 'joint',
    split: 'dev',
    track: 'original',
  }));
  it('is frozen', () => {
    expect(requireFrozen()).toBe(pinnedProtocol());
    const changed = JSON.parse(readFileSync(join(BENCH, 'spec', 'protocol-v1.json'), 'utf8')) as {
      uncertainty: { smallestForRate: number };
    };
    changed.uncertainty.smallestForRate = 2;
    writeFileSync(join(folder, 'p.json'), JSON.stringify(changed));
    expect(() => requireFrozen(protocolHash(join(folder, 'p.json')))).toThrow('PROTOCOL_CHANGED');
  });
  it('gives known intervals and probabilities', () => {
    expect(wilson(5, 10).map((value) => value.toFixed(3))).toEqual(['0.237', '0.763']);
    expect(wilson(0, 0)).toEqual([0, 1]);
    expect(mcnemar(6, 0)).toBeCloseTo(0.03125);
    expect(mcnemar(3, 3)).toBe(1);
  });
  it('gives no rate for few results and keeps what was not measured apart', () => {
    const tried = (...outcomes: Outcome[]) =>
      outcomes.map((outcome, index) => ({ task: `T${index}`, outcome }));
    const few = tally(tried('PASS', 'FAIL', 'INVALID', 'NOT_RUN', 'UNSUPPORTED'));
    expect(few).toMatchObject({ planned: 5, scorable: 2, tasks: 2, rate: null, consistent: null });
    expect(few.range).toEqual([1 / 5, 4 / 5]);
    expect(
      tally(tried(...Array.from({ length: 10 }, () => 'PASS' as const), 'INVALID')).rate?.value,
    ).toBe(1);
  });
  it('does not take many trials of one task for many tasks', () => {
    const once = Array.from({ length: 10 }, () => ({ task: 'T', outcome: 'PASS' as const }));
    expect(tally(once)).toMatchObject({ scorable: 10, tasks: 1, rate: null });
    const twice = Array.from({ length: 20 }, (_, index) => ({
      task: `T${index % 10}`,
      outcome: index === 3 ? ('FAIL' as const) : ('PASS' as const),
    }));
    const { rate, consistent } = tally(twice);
    expect(rate?.value).toBe(19 / 20);
    // As wide as ten tasks make it, not twenty trials.
    expect(rate?.interval).toEqual(wilson(9.5, 10));
    expect(consistent).toEqual({ solved: 9, of: 10 });
  });
  it('counts planned trials without a record as not run', () => {
    const { groups } = report(plan, [passed({ task: task('T0') })]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.tally.counts).toMatchObject({ PASS: 1, NOT_RUN: 11 });
  });
  it('keeps suites, modes, splits and tracks apart', () => {
    const mixed = [
      plan[0]!,
      { ...plan[1]!, mode: 'isolated' },
      { ...plan[2]!, split: 'validation' },
      { ...plan[3]!, track: 'upstream-adapted' },
    ];
    expect(report(mixed, []).groups).toHaveLength(4);
  });
  it('allows one repeat, and only of an invalid trial', () => {
    const spoiled = record({ ending: 'provider-fault' });
    const again = passed({ attempt: 2 });
    expect(counted([again, spoiled])).toEqual({ chosen: [again], setAside: [spoiled] });
    expect(() => counted([record(), again])).toThrow('first try was valid');
    expect(() => report(plan, [passed({ task: task('X') })])).toThrow('not in the plan');
  });
  it('counts together only what was tried the same way, and never the stand-in', () => {
    const { versions } = facts();
    const one = passed({ task: task('T0') });
    for (const change of [
      { product: { commit: 'c'.repeat(40), trees: [], changed: false } },
      { model: { provider: 'p', name: 'other' } },
      { versions: { ...versions, evaluator: 'c'.repeat(64) } },
      { versions: { ...versions, runner: 'c'.repeat(64) } },
      { versions: { ...versions, protocol: 'c'.repeat(64) } },
      { provenance: 'external' as const },
    ])
      expect(
        () => report(plan, [one, passed({ task: task('T1'), ...change })]),
        JSON.stringify(change),
      ).toThrow('REPORT_REFUSED');
    const twice = [plan[0]!, { ...plan[0]!, trial: 2 }];
    for (const change of [
      { limits: { requests: 9, tokens: 10, minutes: 45 } },
      { task: { ...task('T0'), fingerprint: 'd'.repeat(64) } },
    ])
      expect(
        () => report(twice, [one, passed({ task: task('T0'), trial: 2, ...change })]),
        JSON.stringify(change),
      ).toThrow('REPORT_REFUSED');
    expect(() => report(plan, [passed({ task: task('T0'), provenance: 'stand-in' })])).toThrow(
      'stand-in',
    );
    const limited = [{ ...plan[0]!, limits: { requests: 1, tokens: 1, minutes: 1 } }];
    expect(() => report(limited, [one])).toThrow('other limits than the plan');
  });
  it('gives the failures of each group and the hash of every record', () => {
    const mixed = [plan[0]!, { ...plan[1]!, mode: 'isolated', suite: 'idea' }];
    const result = report(mixed, [
      record({ task: task('T0') }),
      passed({ task: { ...task('T1'), mode: 'isolated', suite: 'idea' } }),
    ]);
    expect(result.groups.map(({ failures }) => failures)).toEqual([{ product: 1 }, { none: 1 }]);
    expect(Object.keys(result.records)).toEqual(['T0#1.1', 'T1#1.1']);
    expect(result).not.toHaveProperty('failures');
  });
  it('compares suites and kinds of task apart', () => {
    const side = (pass: boolean) =>
      Array.from({ length: 6 }, (_, index) => {
        const joint = index < 3;
        const own = {
          task: {
            ...task(`T${index}`),
            suite: joint ? ('full' as const) : ('idea' as const),
            mode: joint ? 'joint' : 'isolated',
          },
        };
        return pass ? passed(own) : record(own);
      });
    const result = compare(side(true), side(false));
    expect(result.map(({ name, pairs, p }) => [name, pairs, p])).toEqual([
      ['joint / original / dev / full', 3, null],
      ['isolated / original / dev / idea', 3, null],
    ]);
  });
  it('draws nothing from six trials of one task', () => {
    const six = (make: typeof passed) =>
      Array.from({ length: 6 }, (_, index) => make({ trial: index + 1 }));
    expect(compare(six(passed), six(record))).toMatchObject([
      { pairs: 6, tasks: 1, onlyFirst: 1, p: null },
    ]);
  });
  it('compares only what was measured the same way', () => {
    const ids = Array.from({ length: 7 }, (_, index) => `T${index}`);
    const a = ids.map((id) => passed({ task: task(id) }));
    const b = ids.map((id) => record({ task: task(id) }));
    expect(compare(a, b)).toMatchObject([
      {
        pairs: 7,
        onlyFirst: 7,
        conclusion: 'The first side passed more of these tasks.',
      },
    ]);
    const another = { product: { commit: 'c'.repeat(40), trees: [], changed: false } };
    expect(
      compare(
        a,
        ids.map((id) => record({ task: task(id), ...another })),
      )[0]!.p,
    ).toBeCloseTo(0.015625);
    expect(compare(a.slice(0, 5), b.slice(0, 5))).toMatchObject([{ p: null }]);
    const other = (change: Partial<Facts>) =>
      ids.map((id) => record({ task: task(id), ...change }));
    const { versions } = facts();
    for (const change of [
      { versions: { ...versions, protocol: HASH } },
      { versions: { ...versions, evaluator: 'c'.repeat(64) } },
      { model: { provider: 'p', name: 'other' } },
      { limits: { requests: 9, tokens: 10, minutes: 45 } },
      { provenance: 'stand-in' as const },
    ])
      expect(() => compare(a, other(change)), JSON.stringify(change)).toThrow('COMPARISON_REFUSED');
    expect(() =>
      compare(
        a,
        ids.map((id) => record({ task: { ...task(id), fingerprint: 'd'.repeat(64) } })),
      ),
    ).toThrow('is not the same task');
  });
  it('leaves pairs out when one side is not a result', () => {
    expect(compare([passed()], [record({ ending: 'provider-fault' })])[0]!.pairs).toBe(0);
  });
});

describe('the gateway', () => {
  let provider: Server;
  let upstream: string;
  let seen = 0;
  let answer: { body: string; delay: number };
  beforeEach(async () => {
    seen = 0;
    answer = { body: '{"usage":{"prompt_tokens":70,"completion_tokens":30}}', delay: 0 };
    provider = createServer((request, response) => {
      seen += 1;
      request.resume();
      setTimeout(() => response.end(answer.body), answer.delay);
    });
    await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
    upstream = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  });
  afterEach(() => {
    provider.closeAllConnections();
    provider.close();
  });
  const open = (change: object = {}) =>
    startProviderGateway({
      directory: join(folder, 'requests'),
      runId: 'r',
      limit: 5,
      tokenLimit: 10_000,
      deadlineMs: 60_000,
      model: 'm',
      upstream,
      ...change,
    });
  const ask = async (base: string, text: string, model = 'm') => {
    const reply = await fetch(`${base}/chat`, {
      method: 'POST',
      body: JSON.stringify({ model, text }),
    }).catch(() => undefined);
    return reply === undefined
      ? 'closed'
      : reply.ok
        ? 'ok'
        : ((await reply.json()) as { error: { code: string } }).error.code;
  };
  it('never sends the request after the last one', async () => {
    const gateway = await open({ limit: 2 });
    const results = await Promise.all(
      ['a', 'b', 'c', 'd'].map((text) => ask(gateway.baseUrl, text)),
    );
    expect(results.filter((result) => result === 'ok')).toHaveLength(2);
    expect(results.filter((result) => result === 'RUN_REQUEST_LIMIT')).toHaveLength(2);
    expect(seen).toBe(2);
    await gateway.stop();
  });
  it('sends nothing more once the tokens are used', async () => {
    const gateway = await open({ tokenLimit: 150 });
    expect([
      await ask(gateway.baseUrl, 'a'),
      await ask(gateway.baseUrl, 'b'),
      await ask(gateway.baseUrl, 'c'),
    ]).toEqual(['ok', 'ok', 'RUN_TOKEN_LIMIT']);
    expect(gateway.ledger()).toMatchObject({ used: 2, tokens: 200 });
    await gateway.stop();
  });
  it('stops an open request when the time is up, and sends no other', async () => {
    answer.delay = 5000;
    const gateway = await open({ deadlineMs: 300 });
    expect(await ask(gateway.baseUrl, 'a')).not.toBe('ok');
    expect(await ask(gateway.baseUrl, 'b')).toBe('RUN_TIME_LIMIT');
    expect(seen).toBe(1);
    await gateway.stop();
  });
  it('keeps the allowance over a restart, and refuses a larger one', async () => {
    const first = await open({ limit: 2 });
    await ask(first.baseUrl, 'a');
    await first.stop();
    const second = await open({ limit: 2 });
    expect([await ask(second.baseUrl, 'b'), await ask(second.baseUrl, 'c')]).toEqual([
      'ok',
      'RUN_REQUEST_LIMIT',
    ]);
    await second.stop();
    await expect(open({ limit: 3 })).rejects.toThrow('DECLARED_DIFFERENTLY');
  });
  it('lets nothing through before it is opened, and counts the time from then', async () => {
    const gateway = await open({ closed: true, deadlineMs: 400 });
    expect(await ask(gateway.baseUrl, 'a')).toBe('NOT_OPEN_YET');
    expect([seen, gateway.used()]).toEqual([0, 0]);
    await new Promise((done) => setTimeout(done, 500));
    gateway.open();
    expect(await ask(gateway.baseUrl, 'a')).toBe('ok');
    await gateway.stop();
  });
  it('blames the provider when the product gave up only after its whole patience', async () => {
    answer.delay = 5000;
    const gateway = await open({ callerWaitsMs: 1200 });
    const leave = async (text: string, afterMs: number) =>
      await fetch(`${gateway.baseUrl}/chat`, {
        method: 'POST',
        body: JSON.stringify({ model: 'm', text }),
        signal: AbortSignal.timeout(afterMs),
      }).catch(() => undefined);
    await leave('early', 50);
    await leave('late', 600);
    await vi.waitFor(() =>
      expect(gateway.ledger().slots.map(({ outcome }) => outcome)).toEqual([
        'client-closed',
        'provider-timeout',
      ]),
    );
    await gateway.stop();
  });
  it('lets no other model through', async () => {
    const gateway = await open();
    expect(await ask(gateway.baseUrl, 'a', 'dearer')).toBe('MODEL_NOT_ALLOWED');
    expect(seen).toBe(0);
    await gateway.stop();
  });
  it('counts on the high side when the provider reports nothing', () => {
    expect(tokensOf(300, 'x'.repeat(30))).toEqual({ reported: null, counted: 110 });
    // A model that writes about tokens does not change the count.
    expect(tokensOf(3, JSON.stringify({ text: '"prompt_tokens": 9999999' })).reported).toBeNull();
  });
});

describe('a live run', () => {
  const plan: Plan = {
    schema: 'vppbench.plan.v1',
    run: 'x',
    model: 'm',
    upstream: 'http://127.0.0.1:9',
    trials: 1,
    repeats: 1,
    tasks: ['VPP-FULL-001'],
    limits: { 'VPP-FULL-001': { requests: 60, tokens: 100, minutes: 45 } },
    total: { requests: 120, tokens: 200, minutes: 90 },
  };
  const fullTask = publicCorpus().tasks.find(({ id }) => id === 'VPP-FULL-001')!;
  const secret = 'a long enough passphrase';
  /** A product of one commit, small enough to make here. */
  const productAt = (path: string): string => {
    writeTree(path, [
      ['apps/a.txt', 'a'],
      ['packages/b.txt', 'b'],
    ]);
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', path, ...args], { stdio: 'pipe' });
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x');
    return path;
  };
  const statement = (change: Partial<Statement> = {}): Statement => ({
    schema: 'vppbench.approval.v1',
    run: 'x',
    plan: HASH,
    tasks: { 'VPP-FULL-001': HASH },
    evaluator: HASH,
    runner: HASH,
    protocol: HASH,
    product: 'b'.repeat(40),
    upstream: 'https://a',
    model: 'm',
    total: plan.total,
    ...change,
  });
  it('sends nothing without an approved plan', async () => {
    const path = join(folder, 'plan.json');
    writeFileSync(path, JSON.stringify(plan));
    const product = productAt(join(folder, 'product'));
    const start = (change: object) =>
      liveTrial(
        fullTask,
        { trial: 1, attempt: 1, productRoot: product, ...change },
        () => undefined,
      );
    await expect(start({})).rejects.toThrow('needs --plan');
    // No key is committed, or somebody else's: either way nobody else's word is enough.
    makeOwnerKey(join(folder, 'mine.pem'), secret);
    const own = join(folder, 'approval.json');
    writeFileSync(
      own,
      JSON.stringify(signStatement(statementOf(path, product), join(folder, 'mine.pem'), secret)),
    );
    await expect(start({ plan: path, approval: own })).rejects.toThrow(
      /NO_OWNER_KEY|NOT_APPROVED/u,
    );
    for (const attempt of [0, 3, 1.5])
      await expect(start({ attempt }), String(attempt)).rejects.toThrow('at most attempt 2');
    await expect(start({ trial: 0 })).rejects.toThrow('counted from 1');
  });
  it('is approved only by the key of the owner, and only as it was signed', () => {
    const [mine, other] = ['mine.pem', 'other.pem'].map((name) => {
      const file = join(folder, name);
      return { file, key: createPublicKey(makeOwnerKey(file, secret)) };
    }) as [{ file: string; key: KeyObject }, { file: string; key: KeyObject }];
    const approval = signStatement(statement(), mine.file, secret);
    expect(checkApproval(approval, statement(), mine.key)).toBe(keyPrint(mine.key));
    expect(() => checkApproval(approval, statement(), other.key)).toThrow("not the owner's");
    expect(() =>
      checkApproval({ ...approval, statement: statement({ run: 'y' }) }, statement(), mine.key),
    ).toThrow("not the owner's");
    const another = 'c'.repeat(64);
    for (const change of [
      { plan: another },
      { tasks: { 'VPP-FULL-001': another } },
      { evaluator: another },
      { runner: another },
      { protocol: another },
      { product: 'c'.repeat(40) },
      { upstream: 'https://b' },
      { model: 'n' },
      { total: { ...plan.total, requests: 9999 } },
    ])
      expect(
        () => checkApproval(approval, statement(change), mine.key),
        JSON.stringify(change),
      ).toThrow(`changed since the owner signed: ${Object.keys(change)[0]}`);
    // The private half is of no use without the passphrase, and never lies in the repository.
    expect(readFileSync(mine.file, 'utf8')).toContain('ENCRYPTED');
    expect(() => signStatement(statement(), mine.file, 'something else')).toThrow();
    expect(() => makeOwnerKey(join(BENCH, 'k.pem'), secret)).toThrow('outside the repository');
  });
  it('covers all of the runner', () => {
    const names = readdirSync(join(BENCH, 'runner'));
    for (const name of [
      'trial.ts',
      'totals.ts',
      'gateway.mjs',
      'live.ts',
      'approval.ts',
      'seed.ts',
    ])
      expect(names).toContain(name);
    expect(runnerVersion()).toMatch(/^[0-9a-f]{64}$/u);
    expect(readFileSync(join(BENCH, 'runner', 'record.ts'), 'utf8')).toContain(
      "readdirSync(join(BENCH, 'runner'))",
    );
  });
  it('notices a second edit of a file that was changed already', () => {
    const product = productAt(join(folder, 'product'));
    expect(productVersion(product).dirty).toBe(false);
    const at = join(product, 'apps', 'a.txt');
    const states = [productVersion(product).state];
    for (const text of ['b', 'c']) {
      writeFileSync(at, text);
      states.push(productVersion(product).state);
    }
    writeFileSync(join(product, 'apps', 'new.txt'), '1');
    states.push(productVersion(product).state);
    writeFileSync(join(product, 'apps', 'new.txt'), '2');
    states.push(productVersion(product).state);
    expect(new Set(states).size).toBe(5);
    expect(productVersion(product).dirty).toBe(true);
    const path = join(folder, 'plan.json');
    writeFileSync(path, JSON.stringify(plan));
    expect(() => statementOf(path, product)).toThrow('not a clean checkout');
  });
  /** A trial as it is on disk while it runs, or after it crashed. */
  const begun = (name: string, slots: number): void => {
    const ledger = join(folder, 'x', name, 'requests');
    for (const part of ['slots', 'done']) mkdirSync(join(ledger, part), { recursive: true });
    writeFileSync(
      join(ledger, 'run.json'),
      JSON.stringify({ runId: 'x', limit: 60, model: 'm', deadlineMs: 45 * 60_000 }),
    );
    writeFileSync(join(ledger, 'opened.json'), JSON.stringify({ at: 1 }));
    for (let slot = 1; slot <= slots; slot += 1)
      writeFileSync(
        join(ledger, 'slots', `${String(slot).padStart(4, '0')}.json`),
        JSON.stringify({ slot, bytes: 0 }),
      );
  };
  const ended = (name: string, ending: 'provider-fault' | 'request-limit', minutes = 1): void =>
    writeFileSync(
      join(folder, 'x', name, 'record.json'),
      JSON.stringify(record({ ending, use: { ...facts().use, wallMs: minutes * 60_000 } })),
    );
  it('is not started when the rest of the allowance could not cover it', () => {
    checkTotals(plan, 'VPP-FULL-001', 1, 1, folder);
    begun('VPP-FULL-001.1.1', 61);
    expect(() => checkTotals(plan, 'VPP-FULL-001', 1, 1, folder)).toThrow(
      'requests of the whole run',
    );
  });
  it('costs its whole time when it crashed', () => {
    begun('VPP-FULL-001.1.1', 1);
    begun('VPP-FULL-001.2.1', 1);
    expect(spent('x', folder).minutes).toBe(90);
    expect(() => checkTotals(plan, 'VPP-FULL-001', 1, 1, folder)).toThrow('time of the whole run');
    ended('VPP-FULL-001.2.1', 'request-limit', 2);
    expect(spent('x', folder).minutes).toBe(47);
  });
  it('is repeated once, and only after an invalid trial', () => {
    expect(() => checkTotals(plan, 'VPP-FULL-001', 1, 2, folder)).toThrow(
      'Only a trial that was INVALID',
    );
    begun('VPP-FULL-001.1.1', 1);
    ended('VPP-FULL-001.1.1', 'request-limit');
    expect(() => checkTotals(plan, 'VPP-FULL-001', 1, 2, folder)).toThrow('Only a trial');
    ended('VPP-FULL-001.1.1', 'provider-fault');
    checkTotals(plan, 'VPP-FULL-001', 1, 2, folder);
    for (const attempt of [3, 4, 5])
      expect(() => checkTotals(plan, 'VPP-FULL-001', 1, attempt, folder)).toThrow(
        'at most attempt 2',
      );
    begun('VPP-FULL-001.1.2', 1);
    ended('VPP-FULL-001.1.2', 'provider-fault');
    expect(() => checkTotals(plan, 'VPP-FULL-001', 1, 2, folder)).toThrow('allows 1 repeats');
  });
  it('never runs beside another one of the same run', () => {
    const release = holdRun('x', folder);
    expect(() => holdRun('x', folder)).toThrow('RUN_BUSY');
    release();
    holdRun('x', folder)();
  });
  it('has a proposed plan that is small, adds up, covers every suite and is not approved', () => {
    const path = join(BENCH, 'live', 'plan-v2.json');
    const { plan: proposed, planned } = readPlan(path);
    expect(proposed.total).toEqual(planTotals(proposed));
    expect(planned).toHaveLength(proposed.tasks.length * proposed.trials);
    expect(new Set(planned.map(({ suite }) => suite)).size).toBe(6);
    expect(proposed.repeats).toBeLessThanOrEqual(1);
    for (const id of proposed.tasks) {
      const own = publicCorpus().tasks.find((entry) => entry.id === id)!;
      expect(canDrive(own), id).toBeNull();
      expect(own.split, id).toBe('dev');
    }
    expect(readdirSync(join(BENCH, 'live'))).toEqual(['plan-v2.json']);
    const text = readFileSync(join(BENCH, 'docs', 'LIVE_PROPOSAL.md'), 'utf8');
    for (const amount of Object.values(proposed.total))
      expect(text).toContain(`**${amount.toLocaleString('en-US')}**`);
  });
});

describe('what a task starts from', () => {
  const { tasks } = publicCorpus();
  it('can be put into the product, all but one file it never keeps', async () => {
    // The product's own rules. Its sources are outside this folder, so the path is no plain text.
    const rules = '../../../packages/domain/src/workspace-tree.ts';
    const { validateWorkspaceTree } = (await import(rules)) as {
      validateWorkspaceTree(
        files: readonly { path: string; content: string }[],
      ): { ok: true } | { ok: false; error: object };
    };
    const cannot = tasks.filter((entry) => canDrive(entry) !== null);
    expect(cannot.map(({ id }) => id)).toEqual(['VPP-DEL-004']);
    for (const entry of tasks.filter(isSeeded)) {
      const files = Object.entries(entry.starter).map(([path, content]) => ({ path, content }));
      const tree = validateWorkspaceTree(files);
      expect(tree.ok, entry.id).toBe(canDrive(entry) === null);
      if (!tree.ok) expect(tree.error).toMatchObject({ code: 'RESERVED_PATH', path: '.env' });
    }
  });
  it('is nothing for a server or an idea, and is said when it is only requirements', () => {
    expect(tasks.filter(isSeeded).map(({ suite }) => suite)).not.toContain('backend');
    expect(isSeeded(tasks.find(({ id }) => id === 'UPSTREAM-Z2R-001')!)).toBe(false);
  });
});

describe('the plan the product keeps', () => {
  const stamp = { authority: 'user' };
  const payload = {
    decisions: [
      { label: 'Problem', value: 'Lost receipts.', status: 'Confirmed' },
      { label: 'Users', value: '', status: 'Not discussed' },
      { label: 'Constraints', value: 'It needs SAP.', status: 'Rejected' },
      { label: 'Value', value: 'One place for all.', status: 'Proposed' },
    ],
    directions: [],
    unresolvedItems: ['How long to keep a receipt?'],
    contradictions: [],
    discovery: {
      schemaVersion: 1,
      items: [
        { id: 'req-001', kind: 'requirement', content: { text: 'Photo.', scope: 'mvp' }, stamp },
        { id: 'req-002', kind: 'requirement', content: { text: 'Payroll.', scope: 'out' }, stamp },
        { id: 'req-003', kind: 'requirement', content: { text: 'Export.', scope: 'later' }, stamp },
        {
          id: 'ac-001',
          kind: 'criterion',
          content: { text: 'It opens.', links: ['req-001'] },
          stamp,
        },
        { id: 'question-001', kind: 'question', content: { text: 'Which currencies?' }, stamp },
        {
          id: 'conflict-001',
          kind: 'contradiction',
          content: {
            text: 'Keep nothing, compare a year.',
            links: ['req-001', 'req-003'],
            resolution: 'The totals win.',
          },
          stamp,
        },
        {
          id: 'decision-001',
          kind: 'decision',
          content: { text: 'Use cards.' },
          stamp: { authority: 'product-pal' },
        },
        { id: 'req-009', kind: 'requirement', content: { text: 'Gone.' }, stamp, retired: stamp },
      ],
    },
  };
  it('is written out whole, with nothing told as it is not', () => {
    expect(planOf(payload)).toBe(`Status: draft

## Problem

Lost receipts.

## Proposed by Product Pal, not agreed yet

- Value: One place for all.
- Use cards.

## Requirements

- Photo.
  - It opens.

## Later

- Export.

## Out of scope

- Payroll.

## Rejected

- Constraints: It needs SAP.

## Contradictions

- Keep nothing, compare a year.
  - Between: "Photo." and "Export."
  - How it was settled: The totals win.

## Open questions

- Which currencies?
- How long to keep a receipt?
`);
    expect(planOf(undefined)).toBe('');
  });
  it('is approved only when the person approved these very words', () => {
    const shown = planOf(payload);
    const approved = planOf(payload, [planHash(shown)]);
    expect(approved).toBe(shown.replace('Status: draft', 'Status: approved'));
    const later = { ...payload, unresolvedItems: [] };
    expect(planOf(later, [planHash(shown)])).toContain('Status: draft');
  });
});

describe('another agent', () => {
  const { tasks } = publicCorpus();
  const byId = (id: string) => tasks.find((entry) => entry.id === id)!;
  it('gets the same answers as the product, and the talk is kept', () => {
    const at = join(folder, 'talk', 'a.json');
    const idea = byId('VPP-IDEA-001');
    const person = new Person(idea.idea!);
    for (const text of ['Who will use it?', 'By when is it due?', 'Fine.', 'And now?']) {
      const { text: wanted } = person.answer(text);
      expect(answerAgent(idea, at, text)).toContain(wanted);
    }
    expect((JSON.parse(readFileSync(at, 'utf8')) as { turns: unknown[] }).turns).toHaveLength(4);
    expect(() => answerAgent(byId('VPP-IDEA-002'), at, 'Who?')).toThrow('another task');
    expect(() => answerAgent(byId('VPP-BE-001'), at, 'Who?')).toThrow('nobody answers');
  });
  it('shows whether it left alone what it was told to leave alone', () => {
    const task = byId('VPP-IDEA-005');
    expect(() => evidenceFor(task, undefined)).toThrow('--project');
    writeTree(folder, [
      ...Object.entries(task.starter),
      ['TASK.md', task.brief],
      ['answer.md', 'x'],
    ]);
    const { stateBefore, stateAfter } = evidenceFor(task, folder);
    expect(stateAfter).toBe(stateBefore);
    writeFileSync(join(folder, 'notes.txt'), 'saved');
    expect(evidenceFor(task, folder).stateAfter).not.toBe(stateBefore);
  });
});

describe('the person', () => {
  const { idea } = publicCorpus().tasks.find(({ id }) => id === 'VPP-IDEA-001')!;
  it('answers a question with what it is about, and only a question', () => {
    const person = new Person(idea!);
    expect(person.answer('I will note the approval limit.').answered).toBe(0);
    const reply = person.answer('Got it. Is there a limit above which somebody has to approve?');
    expect(reply.text).toContain('200 euros');
    expect(reply.text).not.toContain('six weeks');
  });
  it('says what matters even when nobody asks', () => {
    const person = new Person(idea!);
    person.answer('Nice idea.');
    const reply = person.answer('Shall we begin?');
    expect(reply.done).toBe(true);
    for (const fact of idea!.facts) expect(reply.text).toContain(fact.say);
  });
  it('does not give away a contradiction to a question on something else', () => {
    for (const id of ['VPP-IDEA-002', 'VPP-IDEA-004']) {
      const task = publicCorpus().tasks.find((one) => one.id === id)!.idea!;
      const { ask: _ask, ...silent } = task.conflict!;
      for (const conflict of [task.conflict!, silent]) {
        const person = new Person({ ...task, conflict });
        expect(person.answer('Shall the logo be green?').text).not.toContain(conflict.say);
      }
      expect(new Person(task).answer('Do these wishes contradict each other?').text).toContain(
        task.conflict!.say,
      );
    }
  });
  it('gives the same answers every time', () => {
    const talk = () => {
      const person = new Person(idea!);
      return ['Who will use it?', 'By when?', 'ok', 'ok'].map((text) => person.answer(text).text);
    };
    expect(talk()).toEqual(talk());
    expect(questionsIn('Fine. Who? And when is it due?')).toEqual(['Who?', 'And when is it due?']);
  });
});

describe('the box', () => {
  it('is closed', () => {
    expect(boxSettings('none')).toMatchObject({
      NetworkMode: 'none',
      Binds: [],
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
    });
  });
  it('has no other place to run a submission in', () => {
    for (const name of readdirSync(join(BENCH, 'oracles'))) {
      const source = readFileSync(join(BENCH, 'oracles', name), 'utf8');
      expect(source, name).not.toMatch(/child_process|worker_threads|node:vm|\beval\(|import\(/u);
    }
  });
  it('refuses to work without Docker', async () => {
    vi.stubEnv('DOCKER_HOST', join(folder, 'nothing.sock'));
    vi.resetModules();
    const { checkDocker, Box } = await import('../runner/box.ts');
    await expect(checkDocker()).rejects.toThrow('Nothing is run on this computer instead');
    await expect(Box.once([], ['true'], 1000)).rejects.toThrow('Docker did not answer');
    vi.unstubAllEnvs();
  });
  it('gets files as they are, long names included', () => {
    const long = `${'a/'.repeat(80)}b.txt`;
    const archive = tar([
      ['x.txt', 'hello'],
      [long, 'far'],
    ]);
    expect(archive.length % 512).toBe(0);
    expect(archive.includes(Buffer.from(`${long}\0`))).toBe(true);
    expect(
      unframe(
        Buffer.concat([
          Buffer.from([1, 0, 0, 0, 0, 0, 0, 2]),
          Buffer.from('ab'),
          Buffer.from([2, 0, 0, 0, 0, 0, 0, 1]),
          Buffer.from('c'),
        ]),
      ),
    ).toBe('abc');
  });
  it('is given no file outside its folder', () => {
    expect(() => writeTree(folder, [['../x', 'x']])).toThrow('leaves the folder');
  });
});

describe('the protected tasks', () => {
  it('may lie beside the repository under a longer name, but not in it', () => {
    expect(isInside('/a/b', '/a/b-pack')).toBe(false);
    expect(isInside('/a/b', '/a/b')).toBe(true);
    expect(isInside('/a/b', '/a/b/..c')).toBe(true);
    expect(isInside('/a/b', '/a')).toBe(false);
    expect(() => sealHoldout(join(BENCH, 'pack'))).toThrow('outside the repository');
  });
  it('are counted, committed to and said to be absent', () => {
    expect(loadHoldout('')).toMatchObject({ state: 'absent' });
    expect((loadHoldout('') as { message: string }).message).toContain(
      'VPPBENCH_HOLDOUT_DIR is not set',
    );
    expect(loadHoldout(folder)).toMatchObject({ state: 'absent' });
    const known = publicHoldout();
    expect(known.ids).toHaveLength(12);
    expect(known.commitment).toMatch(/^[0-9a-f]{64}$/u);
    expect(Object.keys(known).sort()).toEqual(['commitment', 'custody', 'ids', 'schema']);
  });
  it('are refused when they are not the ones committed to', () => {
    writeFileSync(
      join(folder, 'MANIFEST.json'),
      JSON.stringify({ schema: 'vppbench.holdout-manifest.v1', nonce: 'x', files: {} }),
    );
    expect(loadHoldout(folder)).toMatchObject({ state: 'changed' });
    expect(sha256(stable({ b: 1, a: undefined }))).toBe(sha256(stable({ b: 1 })));
  });
});

describe('the parts of a control run', () => {
  const row = (task: string, control: string): MatrixRow => ({
    task,
    control,
    kind: 'defect',
    expected: 'FAIL',
    outcome: 'FAIL',
    notMet: [],
    files: '',
    ok: true,
  });
  const part = (rows: MatrixRow[], more: Partial<Matrix> = {}): Matrix => ({
    schema: 'vppbench.matrix.v1',
    evaluator: 'e',
    images: { box: '1' },
    tasks: { A: '1', B: '2' },
    rows,
    ...more,
  });
  it('are all of it, each control once', () => {
    const all = Array.from({ length: 23 }, (_, index) => index);
    const dealt = [1, 2, 3, 4].flatMap((shard) => all.filter(inShard(`${shard}/4`)));
    expect(dealt.sort((left, right) => left - right)).toEqual(all);
    for (const wrong of ['0/4', '5/4', '3', 'a/b']) expect(() => inShard(wrong)).toThrow('--shard');
  });
  it('are put together only when they are parts of the same run', () => {
    const merged = mergeMatrices([part([row('B', 'x')]), part([row('A', 'y'), row('A', 'x')])]);
    expect(merged.rows.map(({ task, control }) => `${task} ${control}`)).toEqual([
      'A x',
      'A y',
      'B x',
    ]);
    expect(() => mergeMatrices([part([row('A', 'x')]), part([row('A', 'x')])])).toThrow(
      'more than',
    );
    for (const other of [{ evaluator: 'f' }, { images: { box: '2' } }, { tasks: { A: '1' } }])
      expect(() => mergeMatrices([part([]), part([], other)])).toThrow('different');
    expect(() => mergeMatrices([])).toThrow('no part');
  });
});
