import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { ImplementationSpecV1 } from '@vibeproductpal/domain';
import {
  observeScreens,
  type AppBrowserStep,
  type AppPageReport,
  type RunningAppBrowserPort,
} from '../src';

type Row = Record<string, unknown>;
const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

/** An app that keeps rooms, and answers like a generated one. */
const app = async () => {
  const rooms: Row[] = [{ id: 1, name: 'There already', seats: 1 }];
  const server = createServer((request, response) => {
    response
      .setHeader('content-type', 'application/json')
      .end(JSON.stringify(request.method === 'GET' ? { items: rooms, total: rooms.length } : {}));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  closers.push(() => server.close());
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { url: `http://127.0.0.1:${address.port}`, rooms };
};

const spec = {
  dataModel: {
    entities: [
      {
        name: 'room',
        plural: 'rooms',
        label: 'Room',
        description: 'A room.',
        operations: ['list', 'read', 'create'],
        invariants: [],
        brainstormRefs: [],
        fields: [
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'seats', label: 'Seats', type: 'integer', required: true, min: 1 },
        ],
      },
    ],
  },
  predicates: [
    {
      id: 'ui-screen:rooms',
      kind: 'ui-screen',
      statement: 'The "Rooms" screen renders at /rooms.',
      requirementIds: [],
      target: 'rooms',
    },
    {
      id: 'ui-form-submit:room.create',
      kind: 'ui-form-submit',
      statement: 'The form saves a Room.',
      requirementIds: [],
      target: 'room.create',
    },
  ],
} as unknown as ImplementationSpecV1;

/** The search field has the same name as one in the form, and comes first. */
const OUTLINE = [
  'heading "Rooms"',
  'search "Find"',
  '  textbox "Name"',
  '  button "Search"',
  'form "New room"',
  '  textbox "Name" (required)',
  '  spinbutton "Seats (required)" (required)',
  '  button "Cancel"',
  '  button "Save"',
].join('\n');

const observed = async (
  save: (typed: Row, rooms: Row[]) => void,
  outline = OUTLINE,
): Promise<{ readonly status: string; readonly steps: readonly AppBrowserStep[] }> => {
  const { url, rooms } = await app();
  let steps: readonly AppBrowserStep[] = [];
  const browser: RunningAppBrowserPort = {
    availability: async () => ({ available: true, browser: 'test' }),
    visit: async (input) => {
      if (input.steps.length > 0) {
        steps = input.steps;
        const typed = input.steps.flatMap((step) => (step.action === 'fill' ? [step.value] : []));
        save({ id: 2, name: typed[0], seats: Number(typed[1]) }, rooms);
      }
      return {
        steps: input.steps.map(({ action }) => ({ action, ok: true, detail: 'Done.' })),
        page: {
          path: '/rooms',
          title: 'Rooms',
          httpStatus: 200,
          outline,
          failedRequests: [],
        } as unknown as AppPageReport,
      };
    },
  };
  const seen = await observeScreens({ spec, url, browser, saveWithinMs: 1_000 });
  return {
    status: seen.find(({ predicateId }) => predicateId.startsWith('ui-form'))!.status,
    steps,
  };
};

describe('a form, filled in by the evaluator', () => {
  it('is proved by the row the evaluator reads back itself', async () => {
    const { status, steps } = await observed((typed, rooms) => rooms.push(typed));
    expect(status).toBe('proved');
    expect(steps).toMatchObject([
      { action: 'fill', target: { label: 'Name', nth: 2 } },
      { action: 'fill', target: { label: 'Seats (required)', nth: 1 } },
      { action: 'click', target: { role: 'button', name: 'Save', nth: 1 } },
    ]);
  });

  it('fails when nothing is saved, or something else than was typed', async () => {
    expect((await observed(() => undefined)).status).toBe('failed');
    expect(
      (await observed((typed, rooms) => rooms.push({ ...typed, name: 'Another' }))).status,
    ).toBe('failed');
  });

  it('waits for an app that is slow to save', async () => {
    const slow = await observed((typed, rooms) => void setTimeout(() => rooms.push(typed), 400));
    expect(slow.status).toBe('proved');
  });

  it('is only not observed when no screen shows all of it', async () => {
    const partial = OUTLINE.replace(/\n.*Seats.*/u, '');
    expect(await observed(() => undefined, partial)).toEqual({ status: 'not-observed', steps: [] });
  });
});
