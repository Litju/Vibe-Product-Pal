import { blankAsNull, unorderedRange } from '../rule-support';
import type { EntityInvariant, SystemDataModel, SystemEntity } from '../system-data-model';
import { actsAlone, isTight, wayFromStart } from './sample-rows';

/**
 * The tests of a plan that plain sample values do not suit. They ask the helpers for rows, states
 * and changes that keep the rules, and send only requests the entity has.
 */
type Rule<K extends EntityInvariant['kind']> = Extract<EntityInvariant, { readonly kind: K }>;
type Operation = SystemEntity['operations'][number];

const lit = (value: unknown): string => JSON.stringify(value);
const base = (entity: SystemEntity): string => lit('/api/' + entity.plural);
const one = (entity: SystemEntity, id: string): string => `${base(entity)} + '/' + ${id}`;
const can = (entity: SystemEntity, operation: Operation): boolean =>
  entity.operations.includes(operation);
const writes = (entity: SystemEntity): boolean => can(entity, 'create') || can(entity, 'update');
const optionalOf = (entity: SystemEntity, names: readonly string[]): string[] =>
  entity.fields.filter((it) => !it.required && names.includes(it.name)).map(({ name }) => name);
const moves = (entity: SystemEntity, field: string): boolean =>
  entity.invariants.some((it) => it.kind === 'transitions' && it.field === field);

const refused = (reply: string, status: number, code: string): string[] => [
  `expect(${reply}.status).toBe(${status});`,
  `expect(${reply}.body.error.code).toBe(${lit(code)});`,
];

/** Makes a row for a test. Where the rules may leave no place for it, there is nothing left to test. */
const made = (as: string, of: SystemEntity, values: string): string[] =>
  isTight(of)
    ? [
        `const ${as} = await addRow(ctx, ${lit(of.name)}${values});`,
        `if (${as} === null) return; // The rules leave no place for one more.`,
      ]
    : [`const ${as} = await makeRow(ctx, ${lit(of.name)}${values});`];

/** No request can break a rule of rows that the app neither adds nor changes. */
const closed = (entity: SystemEntity): string[] => [
  `const row = await makeRow(ctx, ${lit(entity.name)});`,
  ...(can(entity, 'create')
    ? []
    : [`expect((await call(ctx, 'POST', ${base(entity)}, {})).status).toBe(404);`]),
  ...(can(entity, 'update')
    ? []
    : [`expect((await call(ctx, 'PATCH', ${one(entity, 'row.id')}, {})).status).toBe(404);`]),
  `expect((await readBack(ctx, ${lit(entity.name)}, row.id)).body).toEqual(row);`,
];

export const carefulCreateRead = (entity: SystemEntity, filters: readonly string[]): string[] => {
  const name = lit(entity.name);
  return [
    ...(can(entity, 'create')
      ? [
          `const sent = await buildBody(ctx, ${name});`,
          `const created = await call(ctx, 'POST', ${base(entity)}, sent);`,
          'expect(created.status).toBe(201);',
          "expect(typeof created.body.id).toBe('number');",
          `expectRowMatches(created.body, sent, ${name});`,
        ]
      : [`const created = { body: await makeRow(ctx, ${name}) };`]),
    `const read = await readBack(ctx, ${name}, created.body.id);`,
    'expect(read.status).toBe(200);',
    'expect(read.body).toEqual(created.body);',
    "expect(typeof read.body.created_at).toBe('string');",
    "expect(typeof read.body.updated_at).toBe('string');",
    ...(can(entity, 'list')
      ? [
          `const listed = await listAll(ctx, ${name});`,
          'expect(listed.status).toBe(200);',
          'expect(listed.body.items).toContainEqual(created.body);',
          'expect(listed.body.total).toBeGreaterThanOrEqual(1);',
          ...filters,
        ]
      : []),
  ];
};

export const carefulUpdate = (entity: SystemEntity): string[] => {
  const name = lit(entity.name);
  return [
    `const row = await makeRow(ctx, ${name});`,
    `const patch = await changeOf(ctx, ${name}, row);`,
    `const reply = await call(ctx, 'PATCH', ${one(entity, 'row.id')}, patch);`,
    'expect(reply.status).toBe(200);',
    `expectRowMatches(reply.body, { ...row, ...patch, updated_at: reply.body.updated_at }, ${name});`,
    `const read = await readBack(ctx, ${name}, row.id);`,
    'expect(read.status).toBe(200);',
    'expect(read.body).toEqual(reply.body);',
  ];
};

export const carefulDelete = (entity: SystemEntity): string[] => [
  `const row = await makeRow(ctx, ${lit(entity.name)});`,
  `expect((await call(ctx, 'DELETE', ${one(entity, 'row.id')})).status).toBe(204);`,
  `const gone = await readBack(ctx, ${lit(entity.name)}, row.id);`,
  ...refused('gone', 404, 'NOT_FOUND'),
];

export const carefulValidation = (entity: SystemEntity): string[] => {
  const adds = can(entity, 'create');
  const lines = [
    adds
      ? `const valid = await buildBody(ctx, ${lit(entity.name)});`
      : `const row = await makeRow(ctx, ${lit(entity.name)});`,
    adds
      ? `const send = (values: Record<string, unknown>) => call(ctx, 'POST', ${base(entity)}, { ...valid, ...values });`
      : `const send = (values: Record<string, unknown>) => call(ctx, 'PATCH', ${one(entity, 'row.id')}, values);`,
  ];
  const refuses = (field: string, value: string): void => {
    lines.push(
      '{',
      `  const reply = await send({ ${lit(field)}: ${value} });`,
      ...refused('reply', 422, 'VALIDATION_FAILED').map((line) => '  ' + line),
      `  expect(typeof reply.body.error.fields[${lit(field)}]).toBe('string');`,
      '}',
    );
  };
  const required = entity.fields.find((field) => field.required);
  if (required !== undefined) refuses(required.name, 'null');
  const needed = entity.fields.find(
    (field) => field.required && field.defaultValue === undefined && !moves(entity, field.name),
  );
  // Left out of the JSON altogether.
  if (adds && needed !== undefined) refuses(needed.name, 'undefined');
  for (const { name, min, max, maxLength } of entity.fields) {
    // Next to a very large limit there is no next number to try.
    if (min !== undefined && min - 1 < min) refuses(name, lit(min - 1));
    if (max !== undefined && max + 1 > max) refuses(name, lit(max + 1));
    if (maxLength !== undefined) refuses(name, `'x'.repeat(${maxLength + 1})`);
  }
  return [
    ...lines,
    'const unknown = await send({ not_a_field: 1 });',
    ...refused('unknown', 422, 'VALIDATION_FAILED'),
    adds
      ? `const malformed = await call(ctx, 'POST', ${base(entity)}, undefined, '{"broken":');`
      : `const malformed = await call(ctx, 'PATCH', ${one(entity, 'row.id')}, undefined, '{"broken":');`,
    ...refused('malformed', 400, 'MALFORMED_REQUEST'),
  ];
};

export const carefulUnique = (entity: SystemEntity, field: string): string[] => {
  if (!writes(entity)) return closed(entity);
  const name = lit(entity.name);
  return [
    ...made('first', entity, `, {}, [${lit(field)}]`),
    ...needsSecond(entity),
    `const second = await buildBody(ctx, ${name}, { ${lit(field)}: first[${lit(field)}] });`,
    `const before = (await listAll(ctx, ${name})).body.total;`,
    `const reply = await submit(ctx, ${name}, second);`,
    ...refused('reply', 409, 'CONFLICT'),
    ...(can(entity, 'create')
      ? [`expect((await listAll(ctx, ${name})).body.total).toBe(before);`]
      : []),
  ];
};

export const carefulReference = (
  model: SystemDataModel,
  entity: SystemEntity,
  field: SystemEntity['fields'][number],
): string[] => {
  const parent = model.entities.find(({ name }) => name === field.references)!;
  const [name, key] = [lit(entity.name), lit(field.name)];
  const still = `expect((await readBack(ctx, ${lit(parent.name)}, parent.id)).status).toBe(200);`;
  return [
    ...(writes(entity)
      ? [
          `const reply = await submit(ctx, ${name}, await buildBody(ctx, ${name}, { ${key}: 999999 }));`,
          ...refused('reply', 422, 'VALIDATION_FAILED'),
          `expect(typeof reply.body.error.fields[${key}]).toBe('string');`,
        ]
      : []),
    ...made('parent', parent, ''),
    ...made('child', entity, `, { ${key}: parent.id }`),
    `const del = await call(ctx, 'DELETE', ${one(parent, 'parent.id')});`,
    ...(!can(parent, 'delete')
      ? ['expect(del.status).toBe(404);', still]
      : field.onDelete === 'cascade'
        ? [
            'expect(del.status).toBe(204);',
            `expect((await readBack(ctx, ${name}, child.id)).status).toBe(404);`,
          ]
        : [...refused('del', 409, 'CONFLICT'), still]),
    ...(can(parent, 'delete') && field.onDelete === 'cascade'
      ? []
      : [`expect((await readBack(ctx, ${name}, child.id)).body).toEqual(child);`]),
  ];
};

/** Sends the same values with blank text where there is nothing. */
const blanks = (entity: SystemEntity, names: readonly string[], same: string): string[] => {
  const texts = blankAsNull(entity).filter(({ name }) => names.includes(name));
  return texts.length === 0
    ? []
    : [
        `for (const blank of ['', ${lit(' '.repeat(Math.min(2, ...texts.map((it) => it.maxLength ?? 2))))}]) {`,
        `  const body = await buildBody(ctx, ${lit(entity.name)}, ${same});`,
        ...texts.map(({ name }) => `  body[${lit(name)}] = ${same}[${lit(name)}] ?? blank;`),
        `  expect((await submit(ctx, ${lit(entity.name)}, body)).status).toBe(409);`,
        '}',
      ];
};

/** Sends the same values and leaves out what is empty. Only a new row can leave something out. */
const omissions = (entity: SystemEntity, names: readonly string[], same: string): string[] => {
  const optional = optionalOf(entity, names).filter(
    (name) =>
      !moves(entity, name) &&
      entity.fields.find((it) => it.name === name)?.defaultValue === undefined,
  );
  return optional.length === 0 || !can(entity, 'create')
    ? []
    : [
        '{',
        `  const body = await buildBody(ctx, ${lit(entity.name)}, ${same});`,
        `  for (const key of ${lit(optional)}) if (body[key] === null) delete body[key];`,
        `  expect((await submit(ctx, ${lit(entity.name)}, body)).status).toBe(409);`,
        '}',
      ];
};

/** The plan's words are certain only when no other rule could have answered first. */
const says = (entity: SystemEntity, reply: string, rule: EntityInvariant): string[] =>
  actsAlone(entity, rule) &&
  (can(entity, 'create') || !entity.invariants.some(({ kind }) => kind === 'transitions'))
    ? [`expect(${reply}.body.error.message).toBe(${lit(rule.message)});`]
    : [];

/** A changed row must differ from the first one, and the rules may leave place for only one. */
const needsSecond = (entity: SystemEntity): string[] =>
  can(entity, 'create') || !isTight(entity)
    ? []
    : [`if ((await addRow(ctx, ${lit(entity.name)})) === null) return;`];

const pins = (from: string, to: string, names: readonly string[]): string[] => [
  `const ${to}: Record<string, unknown> = {};`,
  `for (const key of ${lit([...new Set(names)])}) ${to}[key] = ${from}[key];`,
];

/** The field that decides whether a row counts. Rows that are to clash hold the same value there. */
const stateOf = (ignore: { readonly field: string } | undefined): string[] =>
  ignore === undefined ? [] : [ignore.field];

const requiredWhen = (entity: SystemEntity, rule: Rule<'required-when'>): string[] => {
  const [name, key, state] = [lit(entity.name), lit(rule.field), lit(rule.when.field)];
  const way = wayFromStart(entity, rule.when.field, rule.when.values);
  const patch = (body: string): string =>
    `await call(ctx, 'PATCH', ${one(entity, 'row.id')}, ${body})`;
  // Without a fixed start, a new row may be in that state from the beginning.
  const direct = moves(entity, rule.when.field)
    ? []
    : rule.when.values.flatMap((value, index) => [
        `const direct_${index} = await submit(ctx, ${name}, await buildBody(ctx, ${name}, { ${state}: ${lit(value)}, ${key}: null }));`,
        ...refused(`direct_${index}`, 422, 'VALIDATION_FAILED'),
      ]);
  if (!can(entity, 'update') || way === null)
    return direct.length > 0 && can(entity, 'create') ? direct : closed(entity);
  return [
    `const start = await makeRow(ctx, ${name}, { ${key}: null });`,
    `const row = await advance(ctx, ${name}, start, ${state}, ${lit(way.slice(0, -1))});`,
    `const complete = await stateChange(ctx, ${name}, row, ${state}, ${lit(way.at(-1))});`,
    'const without = { ...complete };',
    `delete without[${key}];`,
    `const bare = ${patch('without')};`,
    ...refused('bare', 422, 'VALIDATION_FAILED'),
    `expect(typeof bare.body.error.fields[${key}]).toBe('string');`,
    ...(entity.fields.find((it) => it.name === rule.field)?.type === 'text'
      ? [`expect((${patch(`{ ...complete, ${key}: '  ' }`)}).status).toBe(422);`]
      : []),
    `expect((${patch('complete')}).status).toBe(200);`,
    // Another rule may have closed the row by now; either way the field stays filled in.
    `expect([409, 422]).toContain((${patch(`{ ${key}: null }`)}).status);`,
    `expect((await readBack(ctx, ${name}, row.id)).body[${key}]).toEqual(complete[${key}]);`,
    ...direct,
  ];
};

const lockedWhen = (entity: SystemEntity, { when }: Rule<'locked-when'>): string[] => {
  const [name, state] = [lit(entity.name), lit(when.field)];
  const way = wayFromStart(entity, when.field, when.values);
  const changes = can(entity, 'update');
  if (!changes && (moves(entity, when.field) || !can(entity, 'create'))) return closed(entity);
  return [
    ...(changes
      ? [
          `const row = await advance(ctx, ${name}, await makeRow(ctx, ${name}), ${state}, ${lit(way)});`,
          `expect((await call(ctx, 'PATCH', ${one(entity, 'row.id')}, {})).status).toBe(409);`,
          // Optional fields too: a closed row is closed as a whole.
          `for (const key of ${lit(entity.fields.map((it) => it.name).filter((it) => it !== when.field))}) {`,
          `  const changed = await call(ctx, 'PATCH', ${one(entity, 'row.id')}, { [key]: otherValue(${name}, key, row) });`,
          ...refused('changed', 409, 'CONFLICT').map((line) => '  ' + line),
          '}',
        ]
      : [`const row = await makeRow(ctx, ${name}, { ${state}: ${lit(when.values[0])} });`]),
    ...(can(entity, 'delete')
      ? [`expect((await call(ctx, 'DELETE', ${one(entity, 'row.id')})).status).toBe(409);`]
      : []),
    `expect((await readBack(ctx, ${name}, row.id)).body).toEqual(row);`,
  ];
};

/** Whether rows can be in a state that the rule does not ignore, and how a new one gets there. */
const occupying = (
  entity: SystemEntity,
  ignore: { readonly field: string; readonly values: readonly string[] } | undefined,
): readonly string[] | null => {
  if (ignore === undefined || !moves(entity, ignore.field)) {
    const field = entity.fields.find((it) => it.name === ignore?.field);
    return field?.required && (field.values ?? []).every((it) => ignore!.values.includes(it))
      ? null
      : [];
  }
  const values = entity.fields.find((it) => it.name === ignore.field)?.values ?? [];
  const counted = values.filter((it) => !ignore.values.includes(it));
  const way = counted.length === 0 ? null : wayFromStart(entity, ignore.field, counted);
  return way === null || way.length === 0 || can(entity, 'update') ? way : null;
};

const limit = (entity: SystemEntity, rule: Rule<'limit'>): string[] => {
  if (!writes(entity)) return closed(entity);
  const { scope, max, ignoreWhen: ignore } = rule;
  const name = lit(entity.name);
  const alone = actsAlone(entity, rule);
  if (occupying(entity, ignore) === null)
    return [
      '// No row can be in a state that counts, so the limit is never reached.',
      `const row = await makeRow(ctx, ${name});`,
      ...pins('row', 'same', [...scope, ...stateOf(ignore)]),
      ...(alone
        ? [`for (let count = 0; count < ${max}; count += 1) await makeRow(ctx, ${name}, same);`]
        : []),
      `expect((await readBack(ctx, ${name}, row.id)).body).toEqual(row);`,
    ];
  const freeing = ignore === undefined ? null : wayFromStart(entity, ignore.field, ignore.values);
  return [
    `const row = await makeRow(ctx, ${name});`,
    ...pins('row', 'same', [...scope, ...stateOf(ignore)]),
    `for (let count = 1; count < ${max}; count += 1)`,
    ...(alone
      ? [`  await makeRow(ctx, ${name}, same);`]
      : [
          '  // Another rule may leave place for fewer rows than this limit.',
          `  if ((await addRow(ctx, ${name}, same)) === null) return;`,
        ]),
    `const over = await submit(ctx, ${name}, await buildBody(ctx, ${name}, same));`,
    ...refused('over', 409, 'CONFLICT'),
    ...says(entity, 'over', rule),
    ...omissions(entity, scope, 'same'),
    ...blanks(entity, scope, 'same'),
    ...(can(entity, 'update')
      ? [
          `const apart = await addRow(ctx, ${name});`,
          `if (apart !== null) expect((await submit(ctx, ${name}, await buildBody(ctx, ${name}, same), apart)).status).toBe(409);`,
        ]
      : []),
    ...(freeing === null || !can(entity, 'update') || !alone
      ? []
      : [
          `await advance(ctx, ${name}, row, ${lit(ignore!.field)}, ${lit(freeing)});`,
          `expect((await submit(ctx, ${name}, await buildBody(ctx, ${name}, same))).status).toBe(201);`,
        ]),
  ];
};

const ordered = (entity: SystemEntity, { left, right }: Rule<'ordered'>): string[] => {
  if (!writes(entity)) return closed(entity);
  const name = lit(entity.name);
  return [
    `const valid = await buildBody(ctx, ${name}, {}, ${lit([left, right])});`,
    `const before = (await listAll(ctx, ${name})).body.total;`,
    `const reply = await submit(ctx, ${name}, { ...valid, ${lit(left)}: valid[${lit(right)}] });`,
    ...refused('reply', 422, 'VALIDATION_FAILED'),
    ...(can(entity, 'create')
      ? [`expect((await listAll(ctx, ${name})).body.total).toBe(before);`]
      : []),
    ...(can(entity, 'update')
      ? [
          `const row = await makeRow(ctx, ${name}, {}, ${lit([left, right])});`,
          `const patched = await call(ctx, 'PATCH', ${one(entity, 'row.id')}, { ${lit(left)}: row[${lit(right)}] });`,
          ...refused('patched', 422, 'VALIDATION_FAILED'),
          `expect((await readBack(ctx, ${name}, row.id)).body).toEqual(row);`,
        ]
      : []),
  ];
};

const uniqueTogether = (entity: SystemEntity, rule: Rule<'unique-together'>): string[] => {
  if (!writes(entity)) return closed(entity);
  const name = lit(entity.name);
  const optional = optionalOf(entity, rule.fields);
  const empty = optional.filter((it) => !moves(entity, it));
  return [
    ...made('first', entity, `, {}, ${lit(optional)}`),
    ...needsSecond(entity),
    ...pins('first', 'same', rule.fields),
    `const reply = await submit(ctx, ${name}, await buildBody(ctx, ${name}, same));`,
    ...refused('reply', 409, 'CONFLICT'),
    ...says(entity, 'reply', rule),
    ...(empty.length === 0
      ? []
      : [
          '// Nothing is one value too, however it is sent.',
          `const empty = await addRow(ctx, ${name}, ${lit(Object.fromEntries(empty.map((it) => [it, null])))});`,
          'if (empty !== null) {',
          ...[
            ...pins('empty', 'again', rule.fields),
            `expect((await submit(ctx, ${name}, await buildBody(ctx, ${name}, again))).status).toBe(409);`,
            ...omissions(entity, rule.fields, 'again'),
            ...blanks(entity, rule.fields, 'again'),
          ].map((line) => '  ' + line),
          '}',
        ]),
  ];
};

const noOverlap = (entity: SystemEntity, rule: Rule<'no-overlap'>): string[] => {
  if (!writes(entity)) return closed(entity);
  const { start, end, scope, ignoreWhen: ignore } = rule;
  const name = lit(entity.name);
  const range = lit([start, end]);
  const alone = actsAlone(entity, rule);
  const way = occupying(entity, ignore);
  const ranges = !unorderedRange(entity, rule)
    ? []
    : [
        '// A range that is empty or ends before it starts is no range.',
        `const sound = await buildBody(ctx, ${name}, {}, ${range});`,
        `for (const from of [sound[${lit(end)}], sound[${lit(start)}]]) {`,
        `  const backwards = await submit(ctx, ${name}, { ...sound, ${lit(start)}: from, ${lit(end)}: sound[${lit(start)}] });`,
        ...refused('backwards', 422, 'VALIDATION_FAILED').map((line) => '  ' + line),
        '}',
      ];
  if (way === null)
    return [
      '// No row can be in a state that takes its range, so two may have the same one.',
      `const first = await makeRow(ctx, ${name}, {}, ${range});`,
      ...pins('first', 'same', [start, end, ...scope]),
      ...(alone
        ? [
            `expect((await submit(ctx, ${name}, await buildBody(ctx, ${name}, same))).status).toBe(201);`,
          ]
        : [`expect((await readBack(ctx, ${name}, first.id)).status).toBe(200);`]),
      ...ranges,
    ];
  if (way.length > 0)
    return [
      '// A new row does not take its range yet. The second one is stopped when it would.',
      `const first = await makeRow(ctx, ${name}, {}, ${range});`,
      ...pins('first', 'same', [start, end, ...scope]),
      `await advance(ctx, ${name}, first, ${lit(ignore!.field)}, ${lit(way)});`,
      `const second = await addRow(ctx, ${name}, same);`,
      ...(alone ? ['expect(second).not.toBeNull();'] : []),
      'if (second !== null) {',
      `  const near = await advance(ctx, ${name}, second, ${lit(ignore!.field)}, ${lit(way.slice(0, -1))});`,
      `  const reply = await call(ctx, 'PATCH', ${one(entity, 'near.id')}, await stateChange(ctx, ${name}, near, ${lit(ignore!.field)}, ${lit(way.at(-1))}));`,
      ...refused('reply', 409, 'CONFLICT').map((line) => '  ' + line),
      '}',
      ...ranges,
    ];
  const freeing = ignore === undefined ? null : wayFromStart(entity, ignore.field, ignore.values);
  const freed = freeing?.at(-1);
  const locked = entity.invariants.some(
    (it) =>
      it.kind === 'locked-when' &&
      it.when.field === ignore?.field &&
      it.when.values.includes(freed ?? ''),
  );
  return [
    `const first = await makeRow(ctx, ${name}, {}, ${range});`,
    ...pins('first', 'same', [start, end, ...scope, ...stateOf(ignore)]),
    `const reply = await submit(ctx, ${name}, await buildBody(ctx, ${name}, same));`,
    ...refused('reply', 409, 'CONFLICT'),
    ...says(entity, 'reply', rule),
    ...omissions(entity, scope, 'same'),
    ...blanks(entity, scope, 'same'),
    ...(can(entity, 'update')
      ? [
          '// An update must be refused too: move a separate row in the same scope onto the range.',
          ...pins('first', 'near', [...scope, ...stateOf(ignore)]),
          `const apart = await addRow(ctx, ${name}, near, ${range});`,
          'if (apart !== null) {',
          `  const onto = await submit(ctx, ${name}, await buildBody(ctx, ${name}, same), apart);`,
          ...refused('onto', 409, 'CONFLICT').map((line) => '  ' + line),
          '}',
        ]
      : []),
    ...ranges,
    ...(freeing === null || !can(entity, 'update') || !alone
      ? []
      : [
          `await advance(ctx, ${name}, first, ${lit(ignore!.field)}, ${lit(freeing)});`,
          `expect((await submit(ctx, ${name}, await buildBody(ctx, ${name}, same))).status).toBe(201);`,
          ...(locked
            ? []
            : [
                '// The freed row takes no slot, so it can still be edited while another row holds it.',
                `expect((await call(ctx, 'PATCH', ${one(entity, 'first.id')}, { ${lit(start)}: first[${lit(start)}] })).status).toBe(200);`,
              ]),
        ]),
  ];
};

const transitions = (entity: SystemEntity, rule: Rule<'transitions'>): string[] => {
  if (!writes(entity)) return closed(entity);
  const { field, initial, allowed } = rule;
  const [name, key] = [lit(entity.name), lit(field)];
  const values = entity.fields.find((it) => it.name === field)?.values ?? [];
  const states = [initial];
  for (const state of states)
    for (const { from, to } of allowed) if (from === state && !states.includes(to)) states.push(to);
  // The nearest state from which some other one is out of reach.
  const probe = states.flatMap((from) => {
    const to = values.find(
      (value) => value !== from && !allowed.some((edge) => edge.from === from && edge.to === value),
    );
    return to === undefined ? [] : [{ from, to }];
  })[0];
  const way = probe === undefined ? [] : wayFromStart(entity, field, [probe.from])!;
  const elsewhere = values.find((value) => value !== initial);
  return [
    `const row = await makeRow(ctx, ${name});`,
    `expect(row[${key}]).toBe(${lit(initial)});`,
    ...(can(entity, 'create') && elsewhere !== undefined
      ? [
          `const early = await submit(ctx, ${name}, await buildBody(ctx, ${name}, { ${key}: ${lit(elsewhere)} }));`,
          ...refused('early', 409, 'CONFLICT'),
        ]
      : []),
    ...(can(entity, 'update') && probe !== undefined
      ? [
          `const there = await advance(ctx, ${name}, row, ${key}, ${lit(way)});`,
          `const blocked = await call(ctx, 'PATCH', ${one(entity, 'there.id')}, await stateChange(ctx, ${name}, there, ${key}, ${lit(probe.to)}));`,
          ...refused('blocked', 409, 'CONFLICT'),
          `expect((await readBack(ctx, ${name}, there.id)).body).toEqual(there);`,
        ]
      : []),
    ...(can(entity, 'update') && way.length === 0 && states[1] !== undefined
      ? [
          `const moved = await advance(ctx, ${name}, row, ${key}, ${lit([states[1]])});`,
          `expect(moved[${key}]).toBe(${lit(states[1])});`,
        ]
      : []),
  ];
};

export const carefulInvariant = (entity: SystemEntity, rule: EntityInvariant): string[] => {
  switch (rule.kind) {
    case 'required-when':
      return requiredWhen(entity, rule);
    case 'locked-when':
      return lockedWhen(entity, rule);
    case 'limit':
      return limit(entity, rule);
    case 'ordered':
      return ordered(entity, rule);
    case 'unique-together':
      return uniqueTogether(entity, rule);
    case 'no-overlap':
      return noOverlap(entity, rule);
    case 'transitions':
      return transitions(entity, rule);
  }
};

export const carefulPersistence = (entity: SystemEntity): string[] => [
  `const row = await makeRow(ctx, ${lit(entity.name)});`,
  'await restartTestApp(ctx);',
  `const read = await readBack(ctx, ${lit(entity.name)}, row.id);`,
  'expect(read.status).toBe(200);',
  '// Every value, not only that a row is still there.',
  'expect(read.body).toEqual(row);',
  `expect((await listAll(ctx, ${lit(entity.name)})).body.total).toBeGreaterThanOrEqual(1);`,
];
