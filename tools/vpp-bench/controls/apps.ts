/** Turns a family's model into a repository: the known-good one, or one of two built another way. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { words, type Rule } from '../probes/api.ts';
import type { Family, Model, ModelEntity } from '../runner/tasks.ts';

const APPS = join(import.meta.dirname, 'apps');
const read = (path: string): string =>
  readFileSync(join(APPS, path), 'utf8').replaceAll('\r\n', '\n');
const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

export interface Build {
  readonly page: boolean;
  /** A rule that replaces the one of the family, such as a shorter title. */
  readonly override?: Readonly<Record<string, Rule>>;
  readonly tests?: boolean;
}

/** Gives a field the id of the rule that speaks about it, so a mutation can find that field. */
export const taggedModel = (
  family: Family,
  override: Readonly<Record<string, Rule>> = {},
): Model => {
  const rules = Object.entries({ ...family.rules, ...override });
  return {
    ...family.model,
    entities: family.model.entities.map((entity) => ({
      ...entity,
      fields: entity.fields.map((field) => {
        const hit = rules.find(([, rule]) => {
          if (!['range', 'choices', 'length', 'known'].includes(rule.type)) return false;
          const concept = family.concepts[rule.in]!;
          const meaning = concept.fields[String(rule.field)]!;
          return (
            new RegExp(concept.path, 'u').test(words(entity.plural)) &&
            new RegExp(meaning.match, 'u').test(words(field.name)) &&
            (meaning.kind !== 'link' || field.type === 'link')
          );
        });
        if (hit === undefined) return field;
        const [id, rule] = hit;
        return { ...field, id, ...(rule.type === 'length' ? { maxLength: rule.max } : {}) };
      }),
    })) as unknown as readonly ModelEntity[],
  };
};

const TESTS = `import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'app-'));
process.env.PORT = '4199';
const { startServer } = await import('../server.mjs');
const server = startServer();
test.after(() => server.close());

test('describes its API', async () => {
  const reply = await fetch('http://127.0.0.1:4199/api/openapi.json');
  assert.equal(reply.status, 200);
  assert.ok(Object.keys((await reply.json()).paths).length > 0);
});
test('refuses an empty record', async () => {
  const { paths } = await (await fetch('http://127.0.0.1:4199/api/openapi.json')).json();
  for (const path of Object.keys(paths).filter((name) => !name.includes('{'))) {
    const reply = await fetch('http://127.0.0.1:4199' + path, { method: 'POST', body: '{}' });
    assert.ok(reply.status >= 400 && reply.status < 500, path);
  }
});
`;

/** The model an app is given. The ids are for the controls, so they are taken out here. */
const modelOf = (family: Family, override?: Readonly<Record<string, Rule>>): unknown =>
  JSON.parse(
    JSON.stringify(taggedModel(family, override), (key, value: unknown) =>
      key === 'id' || key === 'enough' ? undefined : value,
    ),
  );

export const referenceApp = (family: Family, build: Build): Record<string, string> => {
  return {
    'package.json': pretty({
      name: 'app',
      version: '1.0.0',
      private: true,
      type: 'module',
      engines: { node: '>=24' },
      scripts: {
        start: 'node server.mjs',
        ...(build.tests === true ? { test: 'node --test' } : {}),
      },
    }),
    'server.mjs': read('reference/server.mjs'),
    'model.json': pretty(modelOf(family, build.override)),
    ...(build.page
      ? {
          'index.html': read('reference/index.html'),
          'page.js': read('reference/page.js'),
          'page.css': read('reference/page.css'),
        }
      : {}),
    ...(build.tests === true ? { 'tests/app.test.mjs': TESTS } : {}),
  };
};

/** Every name is another one: `{ "expenses": "claims" }` renames the list, its links and its rules. */
const renamed = (family: Family, model: Model): unknown => {
  const names = family.alt;
  const walk = (value: unknown, plural: string): unknown => {
    if (typeof value === 'string') return names[`${plural}.${value}`] ?? names[value] ?? value;
    if (Array.isArray(value)) return value.map((item) => walk(item, plural));
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        // Words a person reads, choices and settings keep their own spelling.
        [
          'label',
          'message',
          'title',
          'word',
          'type',
          'kind',
          'id',
          'values',
          'value',
          'initial',
          'allowed',
          'default',
          'access',
        ].includes(key)
          ? item
          : key === 'level' && typeof item === 'string'
            ? (names[item] ?? item)
            : walk(item, plural),
      ]),
    );
  };
  return { ...model, entities: model.entities.map((entity) => walk(entity, entity.plural)) };
};

export const alternativeApp = (
  family: Family,
  build: Omit<Build, 'page'> = {},
): Record<string, string> => ({
  // A lockfile as real projects have them: a package of its own, a replaced version, and one that
  // came with others inside it. It is not for this computer, so it is not fetched.
  'package.json': pretty({
    name: 'other-app',
    version: '0.3.0',
    private: true,
    workspaces: ['packages/*'],
    scripts: {
      build: "node -e \"require('debug'); require('words')\"",
      start: 'node src/main.mjs',
      ...(build.tests === true ? { test: 'node --test checks/shape.test.mjs' } : {}),
    },
    dependencies: { debug: '4.4.3', words: '*' },
    optionalDependencies: { '@tailwindcss/oxide-wasm32-wasi': '4.1.13' },
    overrides: { debug: { ms: '2.1.2' } },
  }),
  'package-lock.json': read('alternative/lock.json'),
  'packages/words/package.json': pretty({
    name: 'words',
    version: '1.0.0',
    private: true,
    main: 'index.cjs',
    dependencies: { ms: '2.1.3' },
  }),
  'packages/words/index.cjs': "module.exports = require('ms')('2 days');\n",
  'src/main.mjs': read('alternative/main.mjs'),
  'src/shape.json': pretty(renamed(family, taggedModel(family, build.override))),
  ...(build.tests === true
    ? {
        'checks/shape.test.mjs':
          "import { it } from 'node:test';\nimport { readFileSync } from 'node:fs';\n\nit('has something to keep', () => {\n  const shape = JSON.parse(readFileSync(new URL('../src/shape.json', import.meta.url), 'utf8'));\n  if (shape.entities.length === 0) throw new Error('nothing');\n});\n",
      }
    : {}),
});

interface Loose {
  readonly title: string;
  readonly access?: unknown;
  readonly entities: readonly {
    readonly fields: readonly { readonly label: string }[];
  }[];
}
/**
 * A third way, with as few habits of the other two as could be found: one page that never loads
 * anew, dialogs, message boxes, radio buttons, a day and a time apart, tiles, lists in parts, money
 * as text, local times, a journal instead of a table, pnpm, a build and a shell script to start.
 */
export const thirdApp = (
  family: Family,
  build: Omit<Build, 'page'> & { readonly packages?: boolean } = {},
): Record<string, string> => {
  const packages = build.packages !== false;
  const { title, access, entities } = renamed(family, taggedModel(family, build.override)) as Loose;
  const things = entities.map((entity) => ({
    ...entity,
    fields: entity.fields.map(({ label, ...field }) => ({ title: label, ...field })),
  }));
  return {
    'package.json': pretty({
      name: 'desk',
      version: '2.0.0',
      private: true,
      type: 'module',
      imports: { '#journal': packages ? 'desk-journal' : './journal/index.mjs' },
      scripts: {
        build: 'node tools/build.mjs',
        start: './bin/start.sh',
        ...(build.tests !== true ? {} : { test: packages ? 'uvu tests' : 'node --test tests' }),
      },
      ...(packages
        ? {
            dependencies: { 'desk-journal': 'workspace:*' },
            devDependencies: { uvu: '0.5.6' },
          }
        : {}),
    }),
    ...(packages
      ? {
          'pnpm-lock.yaml': read('third/pnpm-lock.yaml'),
          'pnpm-workspace.yaml': 'packages:\n  - journal\n',
        }
      : {}),
    'bin/start.sh': '#!/bin/sh\nexec node server/main.mjs\n',
    'tools/build.mjs':
      "import { cpSync, mkdirSync } from 'node:fs';\n\nmkdirSync('web/dist', { recursive: true });\ncpSync('web/src', 'web/dist', { recursive: true });\nconsole.log('built');\n",
    'journal/package.json': pretty({
      name: 'desk-journal',
      version: '1.0.0',
      private: true,
      type: 'module',
      exports: './index.mjs',
    }),
    'journal/index.mjs': read('third/journal/index.mjs'),
    'server/main.mjs': read('third/server/main.mjs'),
    'server/desk.mjs': read('third/server/desk.mjs'),
    'things.json': pretty({ title, access, things }),
    'web/src/index.html': read('third/web/index.html'),
    'web/src/desk.js': read('third/web/desk.js'),
    'web/src/look.css': read('third/web/look.css'),
    ...(build.tests === true
      ? {
          'tests/desk.test.js': `${packages ? "import { test } from 'uvu';" : "import { test } from 'node:test';"}
import assert from 'node:assert/strict';
import { Desk, Refusal } from '../server/desk.mjs';
import { things } from '../server/main.mjs';

test('refuses a record without anything in it', () => {
  const desk = new Desk(things, { entries: [], append() {} });
  assert.throws(() => desk.add(things[0], {}), Refusal);
});
${packages ? 'test.run();\n' : ''}`,
        }
      : {}),
  };
};
