import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boxSettings, unframe } from '../runner/box.ts';
import { BENCH, readTree, sha256, stable, tar, treeHash, writeTree } from '../runner/files.ts';
import { startProviderGateway, tokensOf } from '../runner/gateway.mjs';
import { loadHoldout, publicHoldout } from '../runner/holdout.ts';
import { planOf } from '../runner/live.ts';
import { Person, questionsIn } from '../runner/person.ts';
import { decide, endingOf, replay, saveRecord, type TrialRecord } from '../runner/record.ts';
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
import { checkTotals } from '../runner/totals.ts';
import { approvalHash, liveTrial, planTotals, readPlan, type Plan } from '../runner/trial.ts';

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
    const few = tally(['PASS', 'FAIL', 'INVALID', 'NOT_RUN', 'UNSUPPORTED']);
    expect(few).toMatchObject({ planned: 5, scorable: 2, rate: null });
    expect(few.range).toEqual([1 / 5, 4 / 5]);
    expect(
      tally([...Array.from({ length: 10 }, () => 'PASS' as const), 'INVALID']).rate?.value,
    ).toBe(1);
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
  it('compares only what was measured the same way', () => {
    const ids = Array.from({ length: 7 }, (_, index) => `T${index}`);
    const a = ids.map((id) => passed({ task: task(id) }));
    const b = ids.map((id) => record({ task: task(id) }));
    expect(compare(a, b)).toMatchObject({
      pairs: 7,
      onlyFirst: 7,
      conclusion: 'The first side passed more of these tasks.',
    });
    expect(compare(a.slice(0, 5), b.slice(0, 5))).toMatchObject({ p: null });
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
    ).toThrow('not the same task');
  });
  it('leaves pairs out when one side is not a result', () => {
    expect(compare([passed()], [record({ ending: 'provider-fault' })]).pairs).toBe(0);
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
    trials: 1,
    repeats: 1,
    tasks: ['VPP-FULL-001'],
    limits: { 'VPP-FULL-001': { requests: 60, tokens: 100, minutes: 45 } },
    total: { requests: 100, tokens: 200, minutes: 90 },
  };
  const fullTask = publicCorpus().tasks.find(({ id }) => id === 'VPP-FULL-001')!;
  it('sends nothing without an approved plan', async () => {
    const path = join(folder, 'plan.json');
    writeFileSync(path, JSON.stringify(plan));
    const start = (change: object) =>
      liveTrial(
        fullTask,
        { standIn: false, trial: 1, attempt: 1, productRoot: folder, ...change },
        () => undefined,
      );
    await expect(start({})).rejects.toThrow('needs --plan');
    await expect(start({ plan: path, approve: 'yes' })).rejects.toThrow('was not approved');
    writeFileSync(path, JSON.stringify({ ...plan, trials: 2 }));
    await expect(start({ plan: path, approve: 'a'.repeat(64) })).rejects.toThrow(
      'was not approved',
    );
  });
  it('is not started when the rest of the allowance could not cover it', () => {
    const ledger = join(folder, 'x', 'VPP-FULL-001.1.1', 'requests');
    for (const name of ['slots', 'done']) mkdirSync(join(ledger, name), { recursive: true });
    writeFileSync(join(ledger, 'run.json'), JSON.stringify({ runId: 'x', limit: 60, model: 'm' }));
    checkTotals(plan, 'VPP-FULL-001', 1, 1, folder);
    for (let slot = 1; slot <= 41; slot += 1)
      writeFileSync(
        join(ledger, 'slots', `${String(slot).padStart(4, '0')}.json`),
        JSON.stringify({ slot, bytes: 0 }),
      );
    expect(() => checkTotals(plan, 'VPP-FULL-001', 1, 1, folder)).toThrow(
      'requests of the whole run',
    );
  });
  it('is repeated only after an invalid trial', () => {
    expect(() => checkTotals(plan, 'VPP-FULL-001', 1, 2, folder)).toThrow(
      'Only a trial that was INVALID',
    );
  });
  it('has a proposed plan whose totals add up', () => {
    const path = join(BENCH, 'live', 'plan-v1.json');
    const { plan: proposed, planned } = readPlan(path);
    expect(proposed.total).toEqual(planTotals(proposed));
    expect(planned).toHaveLength(proposed.tasks.length * proposed.trials);
    expect(approvalHash(path)).toMatch(/^[0-9a-f]{64}$/u);
  });
  it('turns the lines of the product into a plan and adds nothing', () => {
    const payload = {
      decisions: [
        { label: 'Problem', value: 'Lost receipts.', status: 'Confirmed' },
        { label: 'Users', value: '', status: 'Not discussed' },
      ],
    };
    expect(planOf(payload, false)).toBe('Status: draft\n\n## Problem\n\nLost receipts.\n');
    expect(planOf(undefined, true)).toBe('');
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
