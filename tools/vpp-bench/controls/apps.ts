/** Turns a family's model into a repository: the known-good one, or the one built another way. */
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
  // One small real package from the registry, so that installing from a lockfile is tried as well.
  'package.json': pretty({
    name: 'other-app',
    version: '0.3.0',
    private: true,
    scripts: {
      build: "node -e \"require('ms')('2 days')\"",
      start: 'node src/main.mjs',
      ...(build.tests === true ? { test: 'node --test checks/shape.test.mjs' } : {}),
    },
    dependencies: { ms: '2.1.3' },
  }),
  'package-lock.json': pretty({
    name: 'other-app',
    version: '0.3.0',
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: 'other-app', version: '0.3.0', dependencies: { ms: '2.1.3' } },
      'node_modules/ms': {
        version: '2.1.3',
        resolved: 'https://registry.npmjs.org/ms/-/ms-2.1.3.tgz',
        integrity:
          'sha512-6FlzubTLZG3J2a/NVCAleEhjzq5oxgHyaCU9yYXvcLsvoVaHJq/s5xXI6/XXP6tz7R9xAOtHnSO/tXtF3WRTlA==',
        license: 'MIT',
      },
    },
  }),
  'src/main.mjs': read('alternative/main.mjs'),
  'src/shape.json': pretty(renamed(family, taggedModel(family, build.override))),
  ...(build.tests === true
    ? {
        'checks/shape.test.mjs':
          "import { it } from 'node:test';\nimport { readFileSync } from 'node:fs';\n\nit('has something to keep', () => {\n  const shape = JSON.parse(readFileSync(new URL('../src/shape.json', import.meta.url), 'utf8'));\n  if (shape.entities.length === 0) throw new Error('nothing');\n});\n",
      }
    : {}),
});
