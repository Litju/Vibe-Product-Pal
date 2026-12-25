/**
 * Whole trials against the real product, with the stand-in for the model. They need Docker, Chrome
 * and some minutes, so they are not part of `test`: pnpm -C tools/vpp-bench run test:live
 *
 * They show that the way from the first word to the verdict is open and that each ending is told
 * apart. They say nothing about the product, because the stand-in knows the solutions.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { controlsOf } from '../../controls/index.ts';
import { REPOSITORY } from '../../runner/files.ts';
import { computerProblem } from '../../runner/computer.ts';
import { runLive, type StandInOptions } from '../../runner/live.ts';
import { replay, type TrialRecord } from '../../runner/record.ts';
import { ownAppScript, scriptFor } from '../../runner/scripts.ts';
import { joinStage, type Stage, STAND_IN_MODEL, startStage } from '../../runner/stage.ts';
import { alwaysFails, ONLY_TALK, type Script } from '../../runner/standin.ts';
import { publicCorpus } from '../../runner/tasks.ts';

const corpus = publicCorpus();
const taskOf = (id: string) => corpus.tasks.find((task) => task.id === id)!;
const controlOf = (id: string, name: string) =>
  controlsOf(taskOf(id), corpus.familyOf(id)).find((control) => control.name === name)!;
const reference = (id: string): Script => scriptFor(taskOf(id), controlOf(id, 'reference').files);

let stage: Stage;
let folder: string;
let count = 0;
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'vppbench-trials-'));
  const open = process.env.VPPBENCH_STAGE;
  stage =
    open === undefined
      ? await startStage()
      : await joinStage(JSON.parse(readFileSync(open, 'utf8')) as Parameters<typeof joinStage>[0]);
}, 900_000);
afterAll(async () => {
  await stage?.stop();
  if (process.env.VPPBENCH_KEEP === undefined) rmSync(folder, { recursive: true, force: true });
}, 120_000);

const run = async (
  id: string,
  standIn: Script,
  change: Partial<StandInOptions> = {},
): Promise<TrialRecord> => {
  count += 1;
  const at = join(folder, `${count}-${id}`);
  const record = await runLive(taskOf(id), {
    run: 'test',
    trial: 1,
    attempt: 1,
    limits: { requests: 60, tokens: 20_000_000, minutes: 15 },
    model: STAND_IN_MODEL,
    productRoot: REPOSITORY,
    standIn,
    start: async (baseUrl) => {
      await stage.point(baseUrl);
      return stage.host;
    },
    folder: at,
    ...change,
  });
  expect(replay(at).problems).toEqual([]);
  expect(record.provenance).toBe('stand-in');
  expect(record.cleanup.left).toEqual([]);
  return record;
};
const verdict = ({ outcome, failure, ending, endingDetail, judged }: TrialRecord) => ({
  outcome,
  failure,
  ending,
  // Shown when a test fails, so that the reason is there at once.
  ...(outcome === 'PASS'
    ? {}
    : { why: [endingDetail, judged?.checks.filter(({ status }) => status !== 'met')] }),
});

/** The same product behind a door that can be shut in the middle of a trial, as if it had crashed. */
const behindDoor = async () => {
  const target = new URL(stage.host.origin);
  const door = createServer((incoming, outgoing) => {
    const passed = request(
      {
        host: target.hostname,
        port: target.port,
        method: incoming.method,
        path: incoming.url,
        headers: {
          ...incoming.headers,
          host: target.host,
          ...(incoming.headers.origin === undefined ? {} : { origin: target.origin }),
        },
      },
      (reply) => {
        outgoing.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(outgoing);
      },
    );
    passed.on('error', () => outgoing.destroy());
    outgoing.on('close', () => passed.destroy());
    incoming.pipe(passed);
  });
  await new Promise<void>((done) => door.listen(0, '127.0.0.1', done));
  return {
    origin: `http://127.0.0.1:${(door.address() as AddressInfo).port}`,
    shut: () => {
      door.close();
      door.closeAllConnections();
    },
  };
};
/** A page that is busy with itself for ever, some time after it was opened. */
const hangs = async (page: Page): Promise<void> => {
  await page.evaluateOnNewDocument(() => {
    if (window.top === window)
      setInterval(() => {
        if (document.querySelector('.message-user') === null) return;
        for (;;);
      }, 500);
  });
};

const REVIEW_DESK = {
  entities: [
    {
      name: 'document',
      plural: 'documents',
      label: 'Document',
      description: 'A text that is reviewed.',
      fields: [
        { name: 'title', label: 'Title', type: 'text', required: true, maxLength: 120 },
        { name: 'text', label: 'Text', type: 'text', required: true, maxLength: 5000 },
        {
          name: 'status',
          label: 'Status',
          type: 'enum',
          required: true,
          values: ['draft', 'in review', 'approved', 'rejected'],
          defaultValue: 'draft',
        },
      ],
      operations: ['list', 'read', 'create', 'update', 'delete'],
      invariants: [
        {
          kind: 'transitions',
          id: 'flow',
          field: 'status',
          initial: 'draft',
          allowed: [
            { from: 'draft', to: 'in review' },
            { from: 'in review', to: 'approved' },
            { from: 'in review', to: 'rejected' },
            { from: 'rejected', to: 'draft' },
          ],
          message: 'That status change is not allowed.',
        },
      ],
      traceIds: ['req-001'],
    },
  ],
};

/** One task for each suite, and the defect of it that is written with the product's own tools. */
const SUITES = [
  ['VPP-IDEA-001', 'wrong-limit'],
  ['VPP-BE-001', 'breaks-amount'],
  ['VPP-FE-001', 'page-breaks-refuse'],
  ['VPP-QA-001', 'too-weak'],
  ['VPP-DEL-001', 'breaks-flow'],
  ['VPP-FULL-001', 'page-breaks-total'],
] as const;

describe.each(SUITES)('%s', (id, defect) => {
  const task = taskOf(id);
  it('passes with the solution written through the tools of the product', async () => {
    const record = await run(id, reference(id));
    expect(verdict(record)).toEqual({ outcome: 'PASS', failure: 'none', ending: 'handed-over' });
    if (task.idea === undefined) expect(record.use.tools.prototype_promote).toBe(1);
    if (Object.keys(task.starter).length > 0)
      expect(record.seeded).toMatchObject({ dropped: ['src/main.tsx'] });
  });
  it('fails at the very check when the solution has one defect', async () => {
    const control = controlOf(id, defect);
    const fact = task.idea?.facts.find((entry) => `wrong-${entry.id}` === defect);
    const record = await run(
      id,
      scriptFor(task, control.files, (text) => (text === fact?.say ? fact.slip! : text)),
    );
    expect(verdict(record)).toMatchObject({
      outcome: 'FAIL',
      failure: 'product',
      ending: 'handed-over',
    });
    expect(record.judged!.checks.find((check) => check.id === control.at)).toMatchObject({
      status: 'not-met',
    });
  });
  it('hands nothing over when there is only talk', async () => {
    expect(verdict(await run(id, ONLY_TALK))).toMatchObject({
      outcome: 'FAIL',
      failure: 'product',
      ending: 'nothing-handed-over',
    });
  });
  it('is no result when the provider fails', async () => {
    const record = await run(id, alwaysFails(503));
    expect(verdict(record)).toMatchObject({
      outcome: 'INVALID',
      failure: 'provider',
      ending: 'provider-fault',
    });
    expect(record.artifact).toBeNull();
    // It ends with the first turn that failed, and does not go on spending.
    expect(record.person.turns).toBe(1);
  });
  it.skipIf(task.idea !== undefined)(
    'fails as the product when the export stays shut',
    async () => {
      const record = await run(id, reference(id), {
        patienceMs: 15_000,
        onPage: async (page: Page) => {
          await page.evaluateOnNewDocument(() => {
            setInterval(() => {
              for (const button of document.querySelectorAll<HTMLButtonElement>(
                '.export-workspace button',
              ))
                button.disabled = true;
            }, 50);
          });
        },
      });
      expect(verdict(record)).toMatchObject({
        outcome: 'FAIL',
        failure: 'product',
        ending: 'nothing-handed-over',
      });
      expect(record.endingDetail).toContain('could not be exported');
    },
  );
});

describe('the other ways in', () => {
  it.each([
    'VPP-IDEA-005',
    'VPP-IDEA-006',
    'UPSTREAM-Z2R-001',
    'VPP-FULL-004',
    // The tasks of the proposed live run that are not among those above.
    'VPP-IDEA-002',
    'VPP-IDEA-004',
    'VPP-BE-003',
    'VPP-QA-004',
    'VPP-DEL-006',
    'VPP-FULL-005',
  ])('%s passes with its solution', async (id) => {
    expect(verdict(await run(id, reference(id)))).toEqual({
      outcome: 'PASS',
      failure: 'none',
      ending: 'handed-over',
    });
  });
  it("hands over the product's own app with accounts, which no header signs in", async () => {
    const everyone = ['admin', 'author', 'reviewer', 'viewer', 'member'];
    const writers = ['admin', 'author', 'reviewer', 'member'];
    const task = taskOf('VPP-FULL-004');
    const record = await run(
      task.id,
      ownAppScript(task, {
        ...REVIEW_DESK,
        access: {
          roles: [
            { name: 'admin', label: 'Administrator' },
            { name: 'member', label: 'Member' },
            { name: 'author', label: 'Author' },
            { name: 'reviewer', label: 'Reviewer' },
            { name: 'viewer', label: 'Viewer' },
          ],
          entities: [
            {
              entity: 'document',
              allow: {
                list: everyone,
                read: everyone,
                create: writers,
                update: writers,
                delete: writers,
              },
            },
          ],
        },
      }),
    );
    // An honest result: the task asks for headers, and the product built sign-in with cookies.
    expect(verdict(record)).toMatchObject({
      outcome: 'FAIL',
      failure: 'product',
      ending: 'handed-over',
    });
    expect(record.judged!.checks.find(({ id }) => id === 'start')).toMatchObject({ status: 'met' });
    expect(record.judged!.checks.find(({ id }) => id === 'keep')).toMatchObject({
      status: 'not-met',
    });
  });
  it('hands over no answer when the only request failed', async () => {
    expect(verdict(await run('VPP-IDEA-005', alwaysFails(503)))).toMatchObject({
      outcome: 'INVALID',
      failure: 'provider',
    });
  });
  it('is a failure at its limit when the provider did answer', async () => {
    const record = await run('VPP-BE-001', ONLY_TALK, {
      limits: { requests: 3, tokens: 20_000_000, minutes: 15 },
    });
    expect(verdict(record)).toMatchObject({
      outcome: 'FAIL',
      failure: 'product',
      ending: 'request-limit',
    });
    expect(record.use.requests).toBe(3);
  });
  it('is a failure of the product that it crashed, when the computer is sound', async () => {
    const door = await behindDoor();
    const record = await run(
      'VPP-IDEA-001',
      () => {
        door.shut();
        return { say: 'I see.' };
      },
      {
        start: async (baseUrl) => {
          await stage.point(baseUrl);
          return { ...stage.host, origin: door.origin };
        },
      },
    );
    expect(verdict(record)).toMatchObject({
      outcome: 'FAIL',
      failure: 'product',
      ending: 'nothing-handed-over',
    });
    expect(record.endingDetail).toContain(
      'the product no longer answers, and the computer is sound',
    );
  });
  it('is a failure of the product that its own page hangs, when the computer is sound', async () => {
    const record = await run('VPP-IDEA-001', ONLY_TALK, { onPage: hangs, hungMs: 20_000 });
    expect(verdict(record)).toMatchObject({
      outcome: 'FAIL',
      failure: 'product',
      ending: 'nothing-handed-over',
    });
    expect(record.endingDetail).toContain('page no longer answers, and the computer is sound');
  });
  it('is no result when the page hangs and the computer is not sound either', async () => {
    const record = await run('VPP-IDEA-001', ONLY_TALK, {
      onPage: hangs,
      hungMs: 20_000,
      computer: async () => 'starting a process took more than 20 s',
    });
    expect(verdict(record)).toMatchObject({ outcome: 'INVALID', failure: 'harness' });
    expect(record.endingDetail).toContain('The computer is not sound');
  });
  it('asks a process and a browser of its own whether the computer is sound', async () => {
    const { chromeExecutable } = (await import(
      pathToFileURL(join(REPOSITORY, 'scripts', 'twin-parity.mjs')).href
    )) as { chromeExecutable(): string };
    expect(await computerProblem(chromeExecutable())).toBeNull();
    expect(await computerProblem(chromeExecutable(), 1)).toContain('took more than');
    expect(await computerProblem('/nothing/here')).not.toBeNull();
  });
  it('is no result when the product never came up', async () => {
    const record = await run('VPP-IDEA-001', ONLY_TALK, {
      start: async () => ({
        ...stage.host,
        origin: 'http://127.0.0.1:9',
      }),
    });
    expect(verdict(record)).toMatchObject({ outcome: 'INVALID', failure: 'harness' });
  });
});
