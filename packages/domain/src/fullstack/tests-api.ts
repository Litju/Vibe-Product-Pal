import type { AcceptancePredicate, ImplementationSpecV1 } from '../implementation-spec';
import type {
  EntityField,
  EntityInvariant,
  SystemDataModel,
  SystemEntity,
} from '../system-data-model';

import { blankAsNull, changeTo, unorderedRange, wayTo } from '../rule-support';
import { authTestLines, isAuthKind } from './access-tests';
import { filledFields } from './tests-runtime';

const lit = (value: unknown): string => JSON.stringify(value);

const HEADER = [
  "import { describe, expect, it } from 'vitest';",
  "import { buildBody, call, disposeTestApp, expectRowMatches, makeRow, openTestApp, restartTestApp } from './helpers.ts';",
  '',
].join('\n');

const ACCESS_HEADER = [
  "import { sql } from 'drizzle-orm';",
  "import { describe, expect, it } from 'vitest';",
  "import { createApp } from '../server/app.ts';",
  "import { addMember, bodyFor, buildBody, call, disposeTestApp, expectRowMatches, makeRow, makeRowAs, openTestApp, PASSWORD, ROLES, signIn, signUp, visitor } from './helpers.ts';",
  '',
].join('\n');

export const entityFor = (model: SystemDataModel, target: string): SystemEntity | undefined => {
  const head = target.split('.')[0];
  return model.entities.find(
    (entity) => entity.name === head || entity.plural === head || entity.name === target,
  );
};

/** Derived invariant targets are `<entity>.<invariantId>`, for example `booking.free`. */
const invariantFor = (
  model: SystemDataModel,
  target: string,
): { entity: SystemEntity; invariant: EntityInvariant } | undefined => {
  const [head, ...rest] = target.split('.');
  const id = rest.join('.');
  const entity = model.entities.find(
    (candidate) => candidate.name === head || candidate.plural === head,
  );
  const invariant = entity?.invariants.find((candidate) => candidate.id === id);
  return entity && invariant ? { entity, invariant } : undefined;
};

const fieldOf = (entity: SystemEntity, name: string | undefined): EntityField | undefined =>
  entity.fields.find((field) => field.name === name);

const invariantFieldNames = (entity: SystemEntity): Set<string> => {
  const names = new Set<string>();
  for (const invariant of entity.invariants) {
    if (invariant.kind === 'unique-together') invariant.fields.forEach((name) => names.add(name));
    if (invariant.kind === 'ordered') {
      names.add(invariant.left);
      names.add(invariant.right);
    }
    if (invariant.kind === 'no-overlap') {
      names.add(invariant.start);
      names.add(invariant.end);
      invariant.scope.forEach((name) => names.add(name));
      if (invariant.ignoreWhen) names.add(invariant.ignoreWhen.field);
    }
    if (invariant.kind === 'transitions') names.add(invariant.field);
    if (invariant.kind === 'required-when') names.add(invariant.field).add(invariant.when.field);
    if (invariant.kind === 'locked-when') names.add(invariant.when.field);
    if (invariant.kind === 'limit') {
      invariant.scope.forEach((name) => names.add(name));
      if (invariant.ignoreWhen) names.add(invariant.ignoreWhen.field);
    }
  }
  return names;
};

const UPDATABLE = ['text', 'integer', 'number', 'boolean', 'date', 'datetime'];

/** Whether a field ends a range that only its no-overlap rule keeps in order. */
const endsLooseRange = (entity: SystemEntity, field: EntityField): boolean =>
  entity.invariants.some(
    (rule) => rule.kind === 'no-overlap' && rule.end === field.name && unorderedRange(entity, rule),
  );

/** A field an update test may change without tripping an invariant. */
export const mutableFieldOf = (entity: SystemEntity): EntityField | undefined => {
  const reserved = invariantFieldNames(entity);
  const typed = entity.fields.filter((field) => UPDATABLE.includes(field.type));
  const free = (field: EntityField): boolean => !reserved.has(field.name);
  // A text value is always a safe change; other involved fields may break an ordering or a uniqueness rule.
  return (
    typed.find((field) => field.type === 'text' && !field.unique && free(field)) ??
    typed.find((field) => !field.unique && free(field)) ??
    typed.find((field) => field.type === 'text' && !field.unique) ??
    // The end of a range may move further away; its start may not pass the end.
    typed.find((field) => endsLooseRange(entity, field)) ??
    typed[0]
  );
};

export const updateValue = (field: EntityField): unknown => {
  switch (field.type) {
    case 'text':
      return 'Updated value'.slice(0, field.maxLength ?? 60);
    case 'integer':
    case 'number': {
      const sample = Math.min(Math.max(field.min ?? 1, 1), field.max ?? Number.MAX_SAFE_INTEGER);
      return field.max !== undefined && sample + 1 > field.max ? sample - 1 : sample + 1;
    }
    case 'boolean':
      return false;
    case 'date':
      return '2032-06-01';
    case 'datetime':
      return '2032-06-01T10:00:00.000Z';
    default:
      return undefined;
  }
};

const base = (entity: SystemEntity): string => lit('/api/' + entity.plural);

/** A list filter must keep the matching row and drop it for any other value. */
const filterChecks = (entity: SystemEntity): string[] => {
  const field = entity.fields.find(
    ({ type, values, required }) =>
      required && (type === 'reference' || type === 'boolean' || (values?.length ?? 0) > 1),
  );
  if (field === undefined) return [];
  const value = 'read.body[' + lit(field.name) + ']';
  const other =
    field.type === 'reference'
      ? value + ' + 100000'
      : field.type === 'boolean'
        ? '!' + value
        : lit(field.values) + '.find((option: string) => option !== ' + value + ')';
  const query = (wanted: string) =>
    "await call(ctx, 'GET', " +
    base(entity) +
    ' + ' +
    lit('?limit=200&' + field.name + '=') +
    ' + encodeURIComponent(String(' +
    wanted +
    ')))';
  return [
    'const matching = ' + query(value) + ';',
    'expect(matching.status).toBe(200);',
    'expect(matching.body.items.some((row: any) => row.id === created.body.id)).toBe(true);',
    'const others = ' + query(other) + ';',
    'expect(others.status).toBe(200);',
    'expect(others.body.items.some((row: any) => row.id === created.body.id)).toBe(false);',
  ];
};

const createRead = (entity: SystemEntity): string[] => [
  'const sent = await buildBody(ctx, ' + lit(entity.name) + ');',
  "const created = await call(ctx, 'POST', " + base(entity) + ', sent);',
  'expect(created.status).toBe(201);',
  "expect(typeof created.body.id).toBe('number');",
  'expectRowMatches(created.body, sent, ' + lit(entity.name) + ');',
  "const read = await call(ctx, 'GET', " + base(entity) + " + '/' + created.body.id);",
  'expect(read.status).toBe(200);',
  'expect(read.body.id).toBe(created.body.id);',
  'expectRowMatches(read.body, sent, ' + lit(entity.name) + ');',
  "expect(typeof read.body.created_at).toBe('string');",
  "expect(typeof read.body.updated_at).toBe('string');",
  "const listed = await call(ctx, 'GET', " + base(entity) + " + '?limit=200');",
  'expect(listed.status).toBe(200);',
  'expect(listed.body.items.some((row: any) => row.id === created.body.id)).toBe(true);',
  'expect(listed.body.total).toBeGreaterThanOrEqual(1);',
  ...filterChecks(entity),
];

const update = (entity: SystemEntity): string[] => {
  const field = mutableFieldOf(entity);
  if (!field) return ['throw new Error(' + lit('no updatable field on ' + entity.name) + ');'];
  const patch = { [field.name]: updateValue(field) };
  const further =
    endsLooseRange(entity, field) && (field.type === 'integer' || field.type === 'number');
  return [
    'const row = await makeRow(ctx, ' + lit(entity.name) + ');',
    'const patch = ' +
      (further ? `{ ${lit(field.name)}: row[${lit(field.name)}] + 1 }` : lit(patch)) +
      ';',
    "const reply = await call(ctx, 'PATCH', " + base(entity) + " + '/' + row.id, patch);",
    'expect(reply.status).toBe(200);',
    'expectRowMatches(reply.body, patch, ' + lit(entity.name) + ');',
    "const read = await call(ctx, 'GET', " + base(entity) + " + '/' + row.id);",
    'expect(read.status).toBe(200);',
    'expectRowMatches(read.body, patch, ' + lit(entity.name) + ');',
  ];
};

const remove = (entity: SystemEntity): string[] => [
  'const row = await makeRow(ctx, ' + lit(entity.name) + ');',
  "const reply = await call(ctx, 'DELETE', " + base(entity) + " + '/' + row.id);",
  'expect(reply.status).toBe(204);',
  "const gone = await call(ctx, 'GET', " + base(entity) + " + '/' + row.id);",
  'expect(gone.status).toBe(404);',
  "expect(gone.body.error.code).toBe('NOT_FOUND');",
];

const validation = (entity: SystemEntity): string[] => {
  const lines = ['const valid = await buildBody(ctx, ' + lit(entity.name) + ');'];
  const required = entity.fields.find((field) => field.required);
  if (required) {
    lines.push(
      'const missing: Record<string, any> = { ...valid };',
      'delete missing[' + lit(required.name) + '];',
      "const reply = await call(ctx, 'POST', " + base(entity) + ', missing);',
      'expect(reply.status).toBe(422);',
      "expect(reply.body.error.code).toBe('VALIDATION_FAILED');",
      'expect(typeof reply.body.error.fields[' +
        lit(required.name) +
        ']).toBe(' +
        lit('string') +
        ');',
    );
  }
  for (const { name, min, max, maxLength } of entity.fields)
    for (const outside of [
      ...(min === undefined ? [] : [lit(min - 1)]),
      ...(max === undefined ? [] : [lit(max + 1)]),
      ...(maxLength === undefined ? [] : [`'x'.repeat(${maxLength + 1})`]),
    ])
      lines.push(
        `const past_${lines.length} = await call(ctx, 'POST', ${base(entity)}, { ...valid, ${lit(name)}: ${outside} });`,
        `expect(past_${lines.length}.status).toBe(422);`,
        `expect(typeof past_${lines.length}.body.error.fields[${lit(name)}]).toBe('string');`,
      );
  lines.push(
    "const unknown = await call(ctx, 'POST', " + base(entity) + ', { ...valid, not_a_field: 1 });',
    'expect(unknown.status).toBe(422);',
    "expect(unknown.body.error.code).toBe('VALIDATION_FAILED');",
    "const malformed = await call(ctx, 'POST', " + base(entity) + ', undefined, \'{"broken":\');',
    'expect(malformed.status).toBe(400);',
    "expect(malformed.body.error.code).toBe('MALFORMED_REQUEST');",
  );
  return lines;
};

const notFound = (entity: SystemEntity): string[] => [
  'const sample = await buildBody(ctx, ' + lit(entity.name) + ');',
  'const someKey = Object.keys(sample)[0];',
  "const missingGet = await call(ctx, 'GET', " + base(entity) + " + '/999999');",
  'expect(missingGet.status).toBe(404);',
  "expect(missingGet.body.error.code).toBe('NOT_FOUND');",
  "const missingPatch = await call(ctx, 'PATCH', " +
    base(entity) +
    " + '/999999', { [someKey]: sample[someKey] });",
  'expect(missingPatch.status).toBe(404);',
  "const missingDelete = await call(ctx, 'DELETE', " + base(entity) + " + '/999999');",
  'expect(missingDelete.status).toBe(404);',
  "const unknownPath = await call(ctx, 'GET', '/api/no-such-route-anywhere');",
  'expect(unknownPath.status).toBe(404);',
  "expect(unknownPath.body.error.code).toBe('NOT_FOUND');",
];

const uniqueField = (entity: SystemEntity, field: EntityField): string[] => [
  'const first = await makeRow(ctx, ' + lit(entity.name) + ');',
  'const second = await buildBody(ctx, ' +
    lit(entity.name) +
    ', { ' +
    lit(field.name) +
    ': first[' +
    lit(field.name) +
    '] });',
  "const reply = await call(ctx, 'POST', " + base(entity) + ', second);',
  'expect(reply.status).toBe(409);',
  "expect(reply.body.error.code).toBe('CONFLICT');",
  "const listed = await call(ctx, 'GET', " + base(entity) + " + '?limit=200');",
  'expect(listed.body.total).toBe(1);',
];

const referenceField = (
  model: SystemDataModel,
  entity: SystemEntity,
  field: EntityField,
): string[] => {
  const parent = model.entities.find((candidate) => candidate.name === field.references);
  if (!parent)
    return ['throw new Error(' + lit('reference target missing: ' + field.references) + ');'];
  const key = lit(field.name);
  const lines = [
    'const dangling = await buildBody(ctx, ' + lit(entity.name) + ', { ' + key + ': 999999 });',
    "const reply = await call(ctx, 'POST', " + base(entity) + ', dangling);',
    'expect(reply.status).toBe(422);',
    "expect(reply.body.error.code).toBe('VALIDATION_FAILED');",
    'expect(typeof reply.body.error.fields[' + key + ']).toBe(' + lit('string') + ');',
    'const parent = await makeRow(ctx, ' + lit(parent.name) + ');',
    'const child = await makeRow(ctx, ' + lit(entity.name) + ', { ' + key + ': parent.id });',
    "const del = await call(ctx, 'DELETE', " +
      lit('/api/' + parent.plural) +
      " + '/' + parent.id);",
  ];
  if (field.onDelete === 'cascade') {
    lines.push(
      'expect(del.status).toBe(204);',
      "const orphan = await call(ctx, 'GET', " + base(entity) + " + '/' + child.id);",
      'expect(orphan.status).toBe(404);',
    );
  } else {
    lines.push(
      'expect(del.status).toBe(409);',
      "expect(del.body.error.code).toBe('CONFLICT');",
      "const still = await call(ctx, 'GET', " +
        lit('/api/' + parent.plural) +
        " + '/' + parent.id);",
      'expect(still.status).toBe(200);',
    );
  }
  return lines;
};

/** Takes `row` along the allowed way to a value, up to but not including the last step. */
const stepsBefore = (entity: SystemEntity, field: string, way: readonly string[]): string[] =>
  way
    .slice(0, -1)
    .map(
      (value) =>
        `expect((await call(ctx, 'PATCH', ${base(entity)} + '/' + row.id, ${lit(changeTo(entity, field, value))})).status).toBe(200);`,
    );

/** The body that sets a state, written out in full only when a rule needs more fields with it. */
const stateLiteral = (entity: SystemEntity, field: string, value: string): string => {
  const change = changeTo(entity, field, value);
  return Object.keys(change).length > 1
    ? lit(change)
    : '{ [' + lit(field) + ']: ' + lit(value) + ' }';
};

const lockedAt = (entity: SystemEntity, field: string, value: string): boolean =>
  entity.invariants.some(
    (rule) =>
      rule.kind === 'locked-when' && rule.when.field === field && rule.when.values.includes(value),
  );

/** Blank text in a field that groups rows is the same as nothing, so it finds the same group. */
const blankLines = (entity: SystemEntity, fields: readonly string[], same: string): string[] => {
  const texts = blankAsNull(entity).filter(({ name }) => fields.includes(name));
  return texts.length === 0
    ? []
    : [
        "for (const blank of ['', '  ']) {",
        `  const body = await buildBody(ctx, ${lit(entity.name)}, ${same});`,
        ...texts.map(({ name }) => `  body[${lit(name)}] = ${same}[${lit(name)}] ?? blank;`),
        `  expect((await call(ctx, 'POST', ${base(entity)}, body)).status).toBe(409);`,
        '}',
      ];
};

/** Fields of a unique-together rule that may be empty: empty is one value, however it is sent. */
const emptyLines = (entity: SystemEntity, fields: readonly string[]): string[] => {
  const optional = entity.fields
    .filter(({ name, required }) => !required && fields.includes(name))
    .map(({ name }) => name);
  if (optional.length === 0) return [];
  const nothing = lit(Object.fromEntries(optional.map((name) => [name, null])));
  return [
    ...(filledFields(entity).length === 0
      ? ['const empty = first;']
      : [`const empty = await makeRow(ctx, ${lit(entity.name)}, ${nothing});`]),
    'const again: Record<string, any> = {};',
    `for (const key of ${lit(fields)}) again[key] = empty[key];`,
    `const leftOut = await buildBody(ctx, ${lit(entity.name)}, again);`,
    `expect((await call(ctx, 'POST', ${base(entity)}, leftOut)).status).toBe(409);`,
    `for (const key of ${lit(optional)}) if (leftOut[key] === null) delete leftOut[key];`,
    `expect((await call(ctx, 'POST', ${base(entity)}, leftOut)).status).toBe(409);`,
    ...blankLines(entity, fields, 'again'),
  ];
};

const rangeLines = (
  entity: SystemEntity,
  { start, end }: Extract<EntityInvariant, { readonly kind: 'no-overlap' }>,
): string[] => [
  '// A range that is empty or ends before it starts is no range.',
  `const sound = await buildBody(ctx, ${lit(entity.name)});`,
  `for (const [from, to] of [[sound[${lit(end)}], sound[${lit(start)}]], [sound[${lit(start)}], sound[${lit(start)}]]]) {`,
  `  const refused = await call(ctx, 'POST', ${base(entity)}, { ...sound, ${lit(start)}: from, ${lit(end)}: to });`,
  '  expect(refused.status).toBe(422);',
  "  expect(refused.body.error.code).toBe('VALIDATION_FAILED');",
  '}',
  `expect((await call(ctx, 'PATCH', ${base(entity)} + '/' + apart.body.id, { ${lit(end)}: apart.body[${lit(start)}] })).status).toBe(422);`,
];

const invariantTests = (entity: SystemEntity, invariant: EntityInvariant): string[] => {
  const name = lit(entity.name);
  switch (invariant.kind) {
    case 'required-when': {
      const { field, when } = invariant;
      const way = wayTo(entity, when.field, when.values)!;
      const one = `${base(entity)} + '/' + row.id`;
      return [
        `const row = await makeRow(ctx, ${name}, { ${lit(field)}: null });`,
        ...stepsBefore(entity, when.field, way),
        // Blank text says no more than nothing.
        ...(fieldOf(entity, field)?.type === 'text'
          ? [
              `const blank = await call(ctx, 'PATCH', ${one}, { ...${lit(changeTo(entity, when.field, way.at(-1)!, field))}, ${lit(field)}: '  ' });`,
              'expect(blank.status).toBe(422);',
            ]
          : []),
        `const without = await call(ctx, 'PATCH', ${one}, ${lit(changeTo(entity, when.field, way.at(-1)!, field))});`,
        'expect(without.status).toBe(422);',
        `expect(without.body.error.fields[${lit(field)}]).toBe(${lit(invariant.message)});`,
        `const complete = await call(ctx, 'PATCH', ${one}, ${lit(changeTo(entity, when.field, way.at(-1)!))});`,
        'expect(complete.status).toBe(200);',
        `const emptied = await call(ctx, 'PATCH', ${one}, { ${lit(field)}: null });`,
        // Another rule may have closed the row by now; either way the field stays filled in.
        'expect([409, 422]).toContain(emptied.status);',
        // Without a fixed start, a new row may be added in that state directly.
        ...(entity.invariants.some(
          (rule) => rule.kind === 'transitions' && rule.field === when.field,
        )
          ? []
          : [
              `const direct = await buildBody(ctx, ${name}, { ...${lit(changeTo(entity, when.field, when.values[0]!, field))}, ${lit(field)}: null });`,
              `expect((await call(ctx, 'POST', ${base(entity)}, direct)).status).toBe(422);`,
            ]),
        `expect((await call(ctx, 'GET', ${one})).body[${lit(field)}]).not.toBeNull();`,
      ];
    }
    case 'locked-when': {
      const { when } = invariant;
      const way = wayTo(entity, when.field, when.values)!;
      const one = `${base(entity)} + '/' + row.id`;
      const others = entity.fields.filter(
        (field) => field.name !== when.field && updateValue(field) !== undefined,
      );
      return [
        `const row = await makeRow(ctx, ${name});`,
        ...stepsBefore(entity, when.field, way),
        `expect((await call(ctx, 'PATCH', ${one}, ${lit(changeTo(entity, when.field, way.at(-1)!))})).status).toBe(200);`,
        `const closed = (await call(ctx, 'GET', ${one})).body;`,
        `expect((await call(ctx, 'PATCH', ${one}, {})).status).toBe(409);`,
        // Optional fields too: a closed row is closed as a whole.
        ...others.flatMap((field) => [
          '{',
          `  const changed = await call(ctx, 'PATCH', ${one}, ${lit({ [field.name]: updateValue(field) })});`,
          '  expect(changed.status).toBe(409);',
          `  expect(changed.body.error.message).toBe(${lit(invariant.message)});`,
          '}',
        ]),
        ...(entity.operations.includes('delete')
          ? [`expect((await call(ctx, 'DELETE', ${one})).status).toBe(409);`]
          : []),
        `expect((await call(ctx, 'GET', ${one})).body).toEqual(closed);`,
      ];
    }
    case 'limit': {
      const { scope, max, ignoreWhen } = invariant;
      const freeing =
        ignoreWhen === undefined ? null : wayTo(entity, ignoreWhen.field, ignoreWhen.values);
      return [
        `const row = await makeRow(ctx, ${name});`,
        'const same: Record<string, unknown> = {};',
        `for (const key of ${lit(scope)}) same[key] = row[key];`,
        `for (let count = 1; count < ${max}; count += 1) await makeRow(ctx, ${name}, same);`,
        // An optional field of the scope that was left out counts as empty, the same as null.
        `const leftOut = Object.fromEntries(Object.entries(same).filter(([, value]) => value !== null));`,
        `expect((await call(ctx, 'POST', ${base(entity)}, await buildBody(ctx, ${name}, leftOut))).status).toBe(409);`,
        ...blankLines(entity, scope, 'same'),
        `const over = await call(ctx, 'POST', ${base(entity)}, await buildBody(ctx, ${name}, same));`,
        'expect(over.status).toBe(409);',
        `expect(over.body.error.message).toBe(${lit(invariant.message)});`,
        ...(entity.operations.includes('update')
          ? [
              `const apart = await makeRow(ctx, ${name});`,
              `expect((await call(ctx, 'PATCH', ${base(entity)} + '/' + apart.id, same)).status).toBe(409);`,
            ]
          : []),
        ...(freeing === null || !entity.operations.includes('update')
          ? []
          : [
              ...stepsBefore(entity, ignoreWhen!.field, freeing),
              `expect((await call(ctx, 'PATCH', ${base(entity)} + '/' + row.id, ${lit(changeTo(entity, ignoreWhen!.field, freeing.at(-1)!))})).status).toBe(200);`,
              `expect((await call(ctx, 'POST', ${base(entity)}, await buildBody(ctx, ${name}, same))).status).toBe(201);`,
            ]),
      ];
    }
    case 'ordered':
      return [
        'const valid = await buildBody(ctx, ' + name + ');',
        'const bad = { ...valid, [' +
          lit(invariant.left) +
          ']: valid[' +
          lit(invariant.right) +
          '] };',
        "const reply = await call(ctx, 'POST', " + base(entity) + ', bad);',
        'expect(reply.status).toBe(422);',
        "expect(reply.body.error.code).toBe('VALIDATION_FAILED');",
        "const listed = await call(ctx, 'GET', " + base(entity) + " + '?limit=200');",
        'expect(listed.body.total).toBe(0);',
        'const row = await makeRow(ctx, ' + name + ');',
        "const patched = await call(ctx, 'PATCH', " +
          base(entity) +
          " + '/' + row.id, { [" +
          lit(invariant.left) +
          ']: row[' +
          lit(invariant.right) +
          '] });',
        'expect(patched.status).toBe(422);',
        "const read = await call(ctx, 'GET', " + base(entity) + " + '/' + row.id);",
        'expect(read.body[' + lit(invariant.left) + ']).toEqual(row[' + lit(invariant.left) + ']);',
      ];
    case 'unique-together':
      return [
        'const first = await makeRow(ctx, ' + name + ');',
        'const overrides: Record<string, unknown> = {};',
        'for (const key of ' + lit(invariant.fields) + ') overrides[key] = first[key];',
        'const second = await buildBody(ctx, ' + name + ', overrides);',
        "const reply = await call(ctx, 'POST', " + base(entity) + ', second);',
        'expect(reply.status).toBe(409);',
        "expect(reply.body.error.code).toBe('CONFLICT');",
        'expect(reply.body.error.message).toBe(' + lit(invariant.message) + ');',
        ...emptyLines(entity, invariant.fields),
      ];
    case 'no-overlap': {
      const lines = [
        'const first = await makeRow(ctx, ' + name + ');',
        'const overrides: Record<string, unknown> = { ' +
          lit(invariant.start) +
          ': first[' +
          lit(invariant.start) +
          '], ' +
          lit(invariant.end) +
          ': first[' +
          lit(invariant.end) +
          '] };',
        'for (const key of ' + lit(invariant.scope) + ') overrides[key] = first[key];',
        'const clash = await buildBody(ctx, ' + name + ', overrides);',
        "const reply = await call(ctx, 'POST', " + base(entity) + ', clash);',
        'expect(reply.status).toBe(409);',
        "expect(reply.body.error.code).toBe('CONFLICT');",
        ...blankLines(entity, invariant.scope, 'overrides'),
        // An update must be refused too: move a separate row in the same scope onto the occupied range.
        'const scopeOnly: Record<string, unknown> = {};',
        'for (const key of ' + lit(invariant.scope) + ') scopeOnly[key] = first[key];',
        'const apart = await call(ctx, "POST", ' +
          base(entity) +
          ', await buildBody(ctx, ' +
          name +
          ', scopeOnly));',
        'expect(apart.status).toBe(201);',
        'const onto = await call(ctx, "PATCH", ' +
          base(entity) +
          " + '/' + apart.body.id, { [" +
          lit(invariant.start) +
          ']: first[' +
          lit(invariant.start) +
          '], [' +
          lit(invariant.end) +
          ']: first[' +
          lit(invariant.end) +
          '] });',
        'expect(onto.status).toBe(409);',
        "expect(onto.body.error.code).toBe('CONFLICT');",
        ...(unorderedRange(entity, invariant) ? rangeLines(entity, invariant) : []),
      ];
      if (invariant.ignoreWhen) {
        const transition = entity.invariants.find(
          (candidate) =>
            candidate.kind === 'transitions' && candidate.field === invariant.ignoreWhen?.field,
        );
        const freeing =
          transition && transition.kind === 'transitions'
            ? transition.allowed.find(
                (edge) =>
                  edge.from === transition.initial &&
                  invariant.ignoreWhen?.values.includes(edge.to),
              )
            : undefined;
        if (freeing) {
          lines.push(
            "const freed = await call(ctx, 'PATCH', " +
              base(entity) +
              " + '/' + first.id, " +
              stateLiteral(entity, invariant.ignoreWhen.field, freeing.to) +
              ');',
            'expect(freed.status).toBe(200);',
            "const retry = await call(ctx, 'POST', " + base(entity) + ', clash);',
            'expect(retry.status).toBe(201);',
          );
          if (!lockedAt(entity, invariant.ignoreWhen.field, freeing.to))
            lines.push(
              // The freed row takes no slot, so it can still be edited while another row holds it.
              "const kept = await call(ctx, 'PATCH', " +
                base(entity) +
                " + '/' + first.id, { [" +
                lit(invariant.start) +
                ']: first[' +
                lit(invariant.start) +
                '] });',
              'expect(kept.status).toBe(200);',
            );
        }
      }
      return lines;
    }
    case 'transitions': {
      const lines = [
        'const row = await makeRow(ctx, ' + name + ');',
        'expect(row[' + lit(invariant.field) + ']).toBe(' + lit(invariant.initial) + ');',
      ];
      const edge = invariant.allowed.find((candidate) => candidate.from === invariant.initial);
      if (edge) {
        lines.push(
          "const moved = await call(ctx, 'PATCH', " +
            base(entity) +
            " + '/' + row.id, " +
            stateLiteral(entity, invariant.field, edge.to) +
            ');',
          'expect(moved.status).toBe(200);',
          'expect(moved.body[' + lit(invariant.field) + ']).toBe(' + lit(edge.to) + ');',
        );
      }
      const values = fieldOf(entity, invariant.field)?.values ?? [];
      const direct = values.find(
        (value) =>
          value !== invariant.initial &&
          !invariant.allowed.some(
            (candidate) => candidate.from === invariant.initial && candidate.to === value,
          ),
      );
      if (direct !== undefined) {
        lines.push(
          'const fresh = await makeRow(ctx, ' + name + ');',
          "const blocked = await call(ctx, 'PATCH', " +
            base(entity) +
            " + '/' + fresh.id, " +
            stateLiteral(entity, invariant.field, direct) +
            ');',
          'expect(blocked.status).toBe(409);',
          "expect(blocked.body.error.code).toBe('CONFLICT');",
          "const unchanged = await call(ctx, 'GET', " + base(entity) + " + '/' + fresh.id);",
          'expect(unchanged.body[' +
            lit(invariant.field) +
            ']).toBe(' +
            lit(invariant.initial) +
            ');',
        );
        return lines;
      }
      // Nothing is refused from the initial state: probe from the state the row has just reached.
      const reached = edge?.to;
      const later =
        reached === undefined
          ? undefined
          : values.find(
              (value) =>
                value !== reached &&
                !invariant.allowed.some(
                  (candidate) => candidate.from === reached && candidate.to === value,
                ),
            );
      if (reached === undefined || later === undefined) {
        lines.push(
          'throw new Error(' + lit('no refused transition to probe for ' + invariant.id) + ');',
        );
        return lines;
      }
      lines.push(
        "const refused = await call(ctx, 'PATCH', " +
          base(entity) +
          " + '/' + row.id, " +
          stateLiteral(entity, invariant.field, later) +
          ');',
        'expect(refused.status).toBe(409);',
        "expect(refused.body.error.code).toBe('CONFLICT');",
        "const stays = await call(ctx, 'GET', " + base(entity) + " + '/' + row.id);",
        'expect(stays.body[' + lit(invariant.field) + ']).toBe(' + lit(reached) + ');',
      );
      return lines;
    }
  }
};

const bodyFor = (
  model: SystemDataModel,
  predicate: AcceptancePredicate,
): { entity: SystemEntity; lines: string[] } | { error: string } => {
  const unresolved = (): { error: string } => ({
    error: 'predicate ' + predicate.id + ' target does not resolve: ' + predicate.target,
  });
  if (predicate.kind === 'invariant') {
    const found = invariantFor(model, predicate.target);
    if (!found) return unresolved();
    return { entity: found.entity, lines: invariantTests(found.entity, found.invariant) };
  }
  if (predicate.kind === 'db-unique' && predicate.target.split('.').length > 1) {
    // A unique-together rule is targeted by its invariant id; a unique field by its name.
    const shared = invariantFor(model, predicate.target);
    if (shared && shared.invariant.kind === 'unique-together') {
      return { entity: shared.entity, lines: invariantTests(shared.entity, shared.invariant) };
    }
  }
  const entity = entityFor(model, predicate.target);
  if (!entity) return unresolved();
  switch (predicate.kind) {
    case 'api-create-read':
      return { entity, lines: createRead(entity) };
    case 'api-update':
      return { entity, lines: update(entity) };
    case 'api-delete':
      return { entity, lines: remove(entity) };
    case 'api-validation':
      return { entity, lines: validation(entity) };
    case 'api-not-found':
      return { entity, lines: notFound(entity) };
    case 'db-unique': {
      const field = fieldOf(entity, predicate.target.split('.')[1]);
      if (!field) return unresolved();
      return { entity, lines: uniqueField(entity, field) };
    }
    case 'db-reference': {
      const field = fieldOf(entity, predicate.target.split('.')[1]);
      if (!field || field.type !== 'reference') return unresolved();
      return { entity, lines: referenceField(model, entity, field) };
    }
    case 'persistence-restart':
      return {
        entity,
        lines: [
          'const row = await makeRow(ctx, ' + lit(entity.name) + ');',
          'await restartTestApp(ctx);',
          "const read = await call(ctx, 'GET', " + base(entity) + " + '/' + row.id);",
          'expect(read.status).toBe(200);',
          '// Every value, not only that a row is still there.',
          'expect(read.body).toEqual(row);',
          "const listed = await call(ctx, 'GET', " + base(entity) + " + '?limit=200');",
          'expect(listed.body.total).toBeGreaterThanOrEqual(1);',
        ],
      };
    default:
      return { error: 'predicate kind ' + predicate.kind + ' is not an API or persistence kind' };
  }
};

export const predicateTest = (model: SystemDataModel, predicate: AcceptancePredicate): string => {
  const title = lit('[' + predicate.id + '] ' + predicate.statement);
  const auth = isAuthKind(predicate.kind) ? authTestLines(model, predicate) : null;
  const resolved = auth === null ? bodyFor(model, predicate) : { lines: [...auth] };
  const body =
    'error' in resolved ? ['throw new Error(' + lit(resolved.error) + ');'] : resolved.lines;
  return [
    '  it(' + title + ', async () => {',
    '    const ctx = await openTestApp();',
    '    try {',
    ...body.map((line) => '      ' + line),
    '    } finally {',
    '      await disposeTestApp(ctx);',
    '    }',
    '  }, 60000);',
  ].join('\n');
};

const baseline = (model: SystemDataModel): string => {
  const paths = model.entities.map(
    (entity) => "    expect(doc.body.paths['/api/" + entity.plural + "']).toBeDefined();",
  );
  return [
    "  it('serves the health endpoint and an OpenAPI 3.1 document', async () => {",
    '    const ctx = await openTestApp();',
    '    try {',
    "      const health = await call(ctx, 'GET', '/api/health');",
    '      expect(health.status).toBe(200);',
    '      expect(health.body.status).toBe(' + lit('ok') + ');',
    "      const doc = await call(ctx, 'GET', '/api/openapi.json');",
    '      expect(doc.status).toBe(200);',
    '      expect(String(doc.body.openapi)).toMatch(/^3\\.1/);',
    ...paths,
    '    } finally {',
    '      await disposeTestApp(ctx);',
    '    }',
    '  }, 60000);',
  ].join('\n');
};

const suite = (name: string, blocks: readonly string[], header = HEADER): string =>
  [header, 'describe(' + lit(name) + ', () => {', ...blocks, '});', ''].join('\n');

/** One file, so the suite starts one database for all of these and copies it for each test. */
export const apiTestSource = (spec: ImplementationSpecV1): string => {
  const predicates = spec.predicates.filter(
    (predicate) => predicate.kind !== 'persistence-restart' && !predicate.kind.startsWith('ui-'),
  );
  return suite(
    'generated API contract',
    [
      baseline(spec.dataModel),
      ...predicates.map((predicate) => predicateTest(spec.dataModel, predicate)),
    ],
    spec.dataModel.access === undefined ? HEADER : ACCESS_HEADER,
  );
};

export const persistenceTestSource = (spec: ImplementationSpecV1): string => {
  const predicates = spec.predicates.filter(
    (predicate) => predicate.kind === 'persistence-restart',
  );
  const healthAfterRestart = [
    "  it('answers health after the database is reopened from DATA_DIR', async () => {",
    '    const ctx = await openTestApp();',
    '    try {',
    '      await restartTestApp(ctx);',
    "      const health = await call(ctx, 'GET', '/api/health');",
    '      expect(health.status).toBe(200);',
    '    } finally {',
    '      await disposeTestApp(ctx);',
    '    }',
    '  }, 60000);',
  ].join('\n');
  return suite('generated persistence', [
    healthAfterRestart,
    ...predicates.map((predicate) => predicateTest(spec.dataModel, predicate)),
  ]);
};
