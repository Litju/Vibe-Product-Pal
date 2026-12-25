import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildLifecycleApp, lifecycleApp, type LifecycleApp } from './support/lifecycle-app';

/**
 * Apps whose data model has no `access` contract must be generated exactly as they were at
 * 833df5c, before sign-in existed. The fingerprints were recorded there. A deliberate change
 * to the generator needs a new recording: run this test once with VPP_RECORD_FINGERPRINTS=1.
 * Recorded again since: the tests an app carries, which now try values past each limit and
 * compare every value after a restart. server/errors.ts with the route files, which refuse blank
 * required text and text that cannot be stored, and run a deadlocked change again. And
 * server/dev.ts, which sends the browser only the page and no longer the database and every other
 * file. Everything else the app runs is still as it was.
 * tests/helpers.ts, which removes its database template when a test file ends.
 * Last, the tests of "everything", whose whole numbers must be in order: its own suite could not
 * add a single shift before.
 */
const RECORDED = new URL('./fixtures/fullstack-833df5c.json', import.meta.url);

/** Every field type, every kind of rule, optional fields and seed rows. */
const everything: LifecycleApp = {
  ...lifecycleApp('roomly'),
  id: 'everything',
  architecture: {
    ...lifecycleApp('roomly').architecture,
    dataModel: {
      entities: [
        {
          name: 'crew',
          plural: 'crews',
          label: 'Crew',
          description: 'A crew.',
          operations: ['list', 'read', 'create', 'update', 'delete'],
          invariants: [],
          traceIds: ['core-use-cases'],
          seed: [{ name: "O'Neil" }, { name: 'Second', active: false }],
          fields: [
            { name: 'name', label: 'Name', type: 'text', required: true, unique: true },
            {
              name: 'active',
              label: 'Active',
              type: 'boolean',
              required: true,
              defaultValue: true,
            },
          ],
        },
        {
          name: 'shift',
          plural: 'shifts',
          label: 'Shift',
          description: 'A shift.',
          operations: ['list', 'read', 'create', 'update'],
          traceIds: ['core-use-cases'],
          seed: [{ crew_id: 1, day: '2026-01-02', begins: 1, finishes: 4, state: 'open' }],
          fields: [
            {
              name: 'crew_id',
              label: 'Crew',
              type: 'reference',
              required: true,
              references: 'crew',
              onDelete: 'cascade',
            },
            { name: 'day', label: 'Day', type: 'date', required: true },
            { name: 'begins', label: 'Begins', type: 'integer', required: true, min: 0, max: 24 },
            { name: 'finishes', label: 'Finishes', type: 'integer', required: true },
            { name: 'pay', label: 'Pay', type: 'number', required: false, min: 0 },
            { name: 'closed_at', label: 'Closed at', type: 'datetime', required: false },
            {
              name: 'state',
              label: 'State',
              type: 'enum',
              required: true,
              values: ['open', 'closed'],
            },
          ],
          invariants: [
            {
              kind: 'unique-together',
              id: 'one_a_day',
              fields: ['crew_id', 'day'],
              message: 'One shift a day.',
            },
            {
              kind: 'ordered',
              id: 'range',
              left: 'begins',
              right: 'finishes',
              message: 'It must end later.',
            },
            {
              kind: 'no-overlap',
              id: 'free',
              start: 'begins',
              end: 'finishes',
              scope: ['crew_id', 'day'],
              ignoreWhen: { field: 'state', values: ['closed'] },
              message: 'The crew is busy.',
            },
            {
              kind: 'transitions',
              id: 'flow',
              field: 'state',
              initial: 'open',
              allowed: [{ from: 'open', to: 'closed' }],
              message: 'A closed shift stays closed.',
            },
          ],
        },
      ],
    },
  },
};

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

const fingerprints = (app: LifecycleApp): Record<string, string> => {
  const { spec, source } = buildLifecycleApp(app);
  return {
    'the specification': sha256(JSON.stringify(spec)),
    ...Object.fromEntries(source.files.map(({ path, content }) => [path, sha256(content)])),
  };
};

describe('an app without an access contract', () => {
  const apps = [lifecycleApp('roomly'), lifecycleApp('moveplan'), everything];
  if (process.env.VPP_RECORD_FINGERPRINTS === '1')
    writeFileSync(
      RECORDED,
      `${JSON.stringify(Object.fromEntries(apps.map((app) => [app.id, fingerprints(app)])), null, 2)}\n`,
    );
  const recorded = JSON.parse(readFileSync(RECORDED, 'utf8')) as Record<
    string,
    Record<string, string>
  >;
  it.each(apps.map((app) => [app.id, app] as const))('%s is byte for byte the same', (id, app) => {
    expect(Object.keys(recorded[id] ?? {}).length).toBeGreaterThan(30);
    expect(fingerprints(app)).toEqual(recorded[id]);
  });
});
