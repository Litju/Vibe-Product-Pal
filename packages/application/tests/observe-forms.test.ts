import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { DesignSceneArtifactV1, ImplementationSpecV1 } from '@vibeproductpal/domain';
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
const app = async (refuses: (read: number) => boolean) => {
  const rooms: Row[] = [{ id: 1, name: 'There already', seats: 1 }];
  let reads = 0;
  const server = createServer((request, response) => {
    if (request.method === 'GET') reads += 1;
    if (request.method === 'GET' && refuses(reads)) return void response.writeHead(503).end();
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

/** The same form, ending in a date, as Chrome's accessibility tree shows it while it is open. */
const DATED = OUTLINE.replace(
  /  spinbutton.*\n/u,
  [
    '  date "Seats (required)" = "2041-01-01"',
    '    spinbutton "Month Month" = "1"',
    '      text "01"',
    '    button "Show date picker Show date picker"',
    '    group',
    '      button "January 2041"',
    '        img',
    '      button "Today"',
    '',
  ].join('\n'),
);

interface Situation {
  readonly outline?: string;
  /** What the browser saw the last step send. */
  readonly sent?: readonly string[];
  /** Whether the app refuses to list its rows, at the n-th time it is asked. */
  readonly refuses?: (read: number) => boolean;
  /** What the visit with the form comes to, instead of every step being carried out. */
  readonly visit?: () => never;
  readonly failsAt?: number;
}

const observed = async (
  save: (typed: Row, rooms: Row[]) => void,
  { outline = OUTLINE, sent, refuses = () => false, visit, failsAt }: Situation = {},
) => {
  const { url, rooms } = await app(refuses);
  let steps: readonly AppBrowserStep[] = [];
  const browser: RunningAppBrowserPort = {
    availability: async () => ({ available: true, browser: 'test' }),
    visit: async (input) => {
      if (input.steps.length > 0) {
        visit?.();
        steps = input.steps;
        const typed = input.steps.flatMap((step) => (step.action === 'fill' ? [step.value] : []));
        if (failsAt === undefined) save({ id: 2, name: typed[0], seats: Number(typed[1]) }, rooms);
      }
      const last = input.steps.length - 1;
      return {
        steps: input.steps.slice(0, (failsAt ?? last) + 1).map(({ action }, index) => ({
          action,
          ok: index !== failsAt,
          detail: index === failsAt ? 'There is no such field on this page.' : 'Done.',
          ...(index === last && sent !== undefined ? { sent } : {}),
        })),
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
  const { status, detail } = seen.find(({ predicateId }) => predicateId.startsWith('ui-form'))!;
  return { status, detail, steps };
};

const saves = (typed: Row, rooms: Row[]) => void rooms.push(typed);
const nothing = () => undefined;
const POSTED = ['POST /api/rooms answered 201'];

describe('a form, filled in by the evaluator', () => {
  it('is proved by the row the evaluator reads back itself', async () => {
    const { status, steps } = await observed(saves);
    expect(status).toBe('proved');
    expect(steps).toMatchObject([
      { action: 'fill', target: { label: 'Name', nth: 2 } },
      { action: 'fill', target: { label: 'Seats (required)', nth: 1 } },
      { action: 'click', target: { role: 'button', name: 'Save', nth: 1 } },
    ]);
  });

  it('is sent with its own button, not with one that belongs to a date field', async () => {
    const { steps } = await observed(saves, { outline: DATED });
    expect(steps.at(-1)).toEqual({
      action: 'click',
      target: { role: 'button', name: 'Save', nth: 1 },
    });
  });

  it('is sent with a button whose name only contains a word such as back', async () => {
    const outline = OUTLINE.replace('"Save"', '"Send feedback"');
    const { status, steps } = await observed(saves, { outline });
    expect(status).toBe('proved');
    expect(steps.at(-1)).toMatchObject({ target: { name: 'Send feedback' } });
  });

  it('fails when it is sent and nothing is saved, or the page sends nothing', async () => {
    const refused = await observed(nothing, { sent: ['POST /api/rooms answered 422'] });
    expect(refused).toMatchObject({
      status: 'failed',
      detail: expect.stringMatching(/was sent and nothing was saved.*answered 422/u),
    });
    expect(await observed(nothing)).toMatchObject({
      status: 'failed',
      detail: expect.stringContaining('"Save" on /rooms sent nothing'),
    });
  });

  it('fails when something else is saved than was typed, or more than one row', async () => {
    const other = await observed((typed, rooms) => rooms.push({ ...typed, name: 'Another' }));
    expect(other).toMatchObject({ status: 'failed', detail: expect.stringContaining('Name') });
    const twice = await observed((typed, rooms) => rooms.push(typed, { ...typed, id: 3 }), {
      sent: [...POSTED, ...POSTED],
    });
    expect(twice).toMatchObject({ status: 'failed', detail: expect.stringContaining('2 rows') });
  });

  it('waits for an app that is slow to save, or that does not answer for a moment', async () => {
    const slow = await observed((typed, rooms) => void setTimeout(() => rooms.push(typed), 400));
    expect(slow.status).toBe('proved');
    // The first read comes before the form is sent.
    const busy = await observed(saves, { refuses: (read) => read === 2 || read === 3 });
    expect(busy.status).toBe('proved');
  });

  it('is only not observed when the rows cannot be read back', async () => {
    const after = await observed(saves, { sent: POSTED, refuses: (read) => read > 1 });
    expect(after).toMatchObject({
      status: 'not-observed',
      detail: expect.stringContaining('could not be read back'),
    });
    expect((await observed(saves, { refuses: () => true })).status).toBe('not-observed');
  });

  it('is only not observed when another button could be the one that sends it', async () => {
    const outline = OUTLINE.replace('  button "Save"', '  button "Help"\n  button "Save"');
    expect(await observed(nothing, { outline })).toMatchObject({
      status: 'not-observed',
      detail: expect.stringContaining('"Help" on /rooms sent nothing'),
    });
    // Something was sent, so it was the right button and the app is to blame.
    expect((await observed(nothing, { outline, sent: POSTED })).status).toBe('failed');
  });

  it('is only not observed when the browser gives up or lands on another page', async () => {
    const gaveUp = await observed(nothing, {
      visit: () => {
        throw new Error('The browser did not open in time.');
      },
    });
    expect(gaveUp).toMatchObject({
      status: 'not-observed',
      detail: 'The browser did not open in time.',
    });
    expect(await observed(nothing, { failsAt: 1 })).toMatchObject({
      status: 'not-observed',
      detail: expect.stringContaining('There is no such field'),
    });
  });

  it('is only not observed when no screen shows all of it', async () => {
    const partial = OUTLINE.replace(/\n.*Seats.*/u, '');
    expect(await observed(nothing, { outline: partial })).toMatchObject({
      status: 'not-observed',
      steps: [],
    });
  });
});

/** Pages by address. `pages` is what each visit shows, given the address and the steps so far. */
const seenOn = async (
  pages: (path: string, steps: readonly AppBrowserStep[], rooms: readonly Row[]) => string,
  options: { readonly listed?: boolean } = {},
) => {
  const { url, rooms } = await app(() => false);
  const browser: RunningAppBrowserPort = {
    availability: async () => ({ available: true, browser: 'test' }),
    visit: async ({ path, steps }) => {
      const typed = steps.flatMap((step) => (step.action === 'fill' ? [step.value] : []));
      const click = steps.at(-1);
      const name = click?.action === 'click' && 'name' in click.target ? click.target.name : '';
      if (typed.length > 0 && name !== 'Save changes')
        rooms.push({ id: rooms.length + 1, name: typed[0], seats: Number(typed[1]) });
      const sent = name === 'Save changes' ? ['PATCH /api/rooms/1 answered 200'] : undefined;
      return {
        steps: steps.map(({ action }, index) => ({
          action,
          ok: true,
          detail: 'Done.',
          ...(sent !== undefined && index === steps.length - 1 ? { sent } : {}),
        })),
        page: {
          path,
          title: 'Stub',
          httpStatus: 200,
          outline: pages(path, steps, rooms),
          failedRequests: [],
        } as unknown as AppPageReport,
      };
    },
  };
  const design = {
    screens: [{ id: 'rooms', name: 'Rooms', route: '/rooms', rootNodeId: 'root' }],
    nodes: [
      { id: 'list', parentId: null, binding: { kind: 'collection', entity: 'room' } },
      { id: 'column', parentId: 'list', binding: { kind: 'field', field: 'name' } },
    ].map((node) => ({ ...node, screenId: 'rooms' })),
  } as unknown as DesignSceneArtifactV1;
  const seen = await observeScreens({
    spec,
    url,
    browser,
    saveWithinMs: 500,
    ...(options.listed === true ? { design } : {}),
  });
  return {
    screen: seen.find(({ predicateId }) => predicateId.startsWith('ui-screen'))!,
    form: seen.find(({ predicateId }) => predicateId.startsWith('ui-form'))!,
  };
};
const cells = (rooms: readonly Row[]) =>
  rooms.map(({ name }) => `  cell "${String(name)}"`).join('\n');

describe('a screen, against what the app shows for an address nobody planned', () => {
  it('is not proved by a fallback that repeats the address', async () => {
    const { screen } = await seenOn((path) => `heading "Page not found: ${path}"`);
    expect(screen).toMatchObject({
      status: 'failed',
      detail: expect.stringContaining('shows for any address'),
    });
  });

  it('is proved when it shows more than its name', async () => {
    const { screen } = await seenOn((path) =>
      path === '/rooms' ? OUTLINE : `heading "Page not found: ${path}"`,
    );
    expect(screen.status).toBe('proved');
  });
});

describe('a saved row, where the design lists it', () => {
  const known = (path: string, outline: string) =>
    path === '/rooms' ? outline : 'heading "Not found"';

  it('is part of the proof', async () => {
    const { form } = await seenOn(
      (path, _steps, rooms) => known(path, `${OUTLINE}\n${cells(rooms)}`),
      {
        listed: true,
      },
    );
    expect(form).toMatchObject({ status: 'proved', detail: expect.stringContaining('lists it') });
  });

  it('fails the form when it is not there, or is only a choice of a list', async () => {
    const { form } = await seenOn(
      (path, _steps, rooms) =>
        known(path, `${OUTLINE}\ncombobox "Near"\n  option "${String(rooms.at(-1)!.name)}"`),
      { listed: true },
    );
    expect(form).toMatchObject({
      status: 'failed',
      detail: expect.stringContaining('/rooms should list it and does not'),
    });
  });

  it('is looked for on later pages', async () => {
    const page = (path: string, steps: readonly AppBrowserStep[], rooms: readonly Row[]) => {
      const at = steps.filter((step) => step.action === 'click').length;
      const next = `button "Next"${at + 1 >= rooms.length ? ' (disabled)' : ''}`;
      return known(path, `${OUTLINE}\n${cells(rooms.slice(at, at + 1))}\n${next}`);
    };
    expect((await seenOn(page, { listed: true })).form.status).toBe('proved');
  });

  it('is not looked for when the design does not say where it is listed', async () => {
    const { form } = await seenOn((path) => known(path, OUTLINE));
    expect(form).toMatchObject({
      status: 'proved',
      detail: expect.stringContaining('only the saving was looked at'),
    });
  });
});

describe('several forms with the same fields', () => {
  const edit = OUTLINE.split('\n')
    .slice(4)
    .join('\n')
    .replace('"New room"', '"Edit room"')
    .replace('"Save"', '"Save changes"');

  it('are told apart, and the one that adds a row is used', async () => {
    const both = OUTLINE.replace('form "New room"', `${edit}\nform "New room"`);
    const { form } = await seenOn((path) => (path === '/rooms' ? both : 'heading "Not found"'));
    expect(form.status, form.detail).toBe('proved');
  });

  it('are only not observed when all of them change a row', async () => {
    const { form } = await seenOn((path) => (path === '/rooms' ? edit : 'heading "Not found"'));
    expect(form).toMatchObject({
      status: 'not-observed',
      detail: expect.stringContaining('changes a row and adds none'),
    });
  });
});
