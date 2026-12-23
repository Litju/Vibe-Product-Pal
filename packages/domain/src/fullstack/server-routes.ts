import type {
  EntityField,
  EntityInvariant,
  SystemDataModel,
  SystemEntity,
} from '../system-data-model';
import { jsLiteral, jsString, pascalCase } from './naming';

type Op = SystemEntity['operations'][number];

const zodBase = (field: EntityField): string => {
  switch (field.type) {
    case 'text':
      return (
        'z.string()' +
        (field.required ? '.min(1)' : '') +
        '.max(' +
        String(field.maxLength ?? 10000) +
        ')'
      );
    case 'integer':
      return (
        'z.number().int().min(' +
        String(field.min ?? -2147483648) +
        ').max(' +
        String(field.max ?? 2147483647) +
        ')'
      );
    case 'number':
      return (
        'z.number().finite()' +
        (field.min === undefined ? '' : '.min(' + String(field.min) + ')') +
        (field.max === undefined ? '' : '.max(' + String(field.max) + ')')
      );
    case 'boolean':
      return 'z.boolean()';
    case 'date':
      return (
        'z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/u).refine(isCalendarDate, { message: ' +
        jsString('must be a calendar date (YYYY-MM-DD)') +
        ' })'
      );
    case 'datetime':
      return 'z.iso.datetime({ offset: true })';
    case 'enum':
      return 'z.enum(' + jsLiteral(field.values ?? []) + ')';
    case 'reference':
      return 'z.number().int().min(1).max(2147483647)';
  }
};

/** A body field: create accepts an omitted field only with a default; nullable fields accept null. */
const bodyField = (field: EntityField): string => {
  const base = zodBase(field);
  if (field.required) return field.defaultValue === undefined ? base : base + '.optional()';
  return base + '.nullable().optional()';
};

const rowField = (field: EntityField): string =>
  field.required ? zodBase(field) : zodBase(field) + '.nullable()';

const filterable = (entity: SystemEntity): EntityField[] =>
  entity.fields.filter(
    (field) => field.type === 'enum' || field.type === 'reference' || field.type === 'boolean',
  );

const queryField = (field: EntityField): string => {
  if (field.type === 'boolean')
    return "z.enum(['true', 'false']).transform((value) => value === 'true').optional()";
  if (field.type === 'enum') return 'z.enum(' + jsLiteral(field.values ?? []) + ').optional()';
  return 'z.coerce.number().int().min(1).optional()';
};

const datetimeFields = (entity: SystemEntity): EntityField[] =>
  entity.fields.filter((field) => field.type === 'datetime');

const invariantFields = (entity: SystemEntity): string[] => {
  const names = new Set<string>(['id']);
  for (const invariant of entity.invariants) {
    if (invariant.kind === 'ordered') names.add(invariant.left).add(invariant.right);
    if (invariant.kind === 'no-overlap') {
      names.add(invariant.start).add(invariant.end);
      invariant.scope.forEach((name) => names.add(name));
      if (invariant.ignoreWhen !== undefined) names.add(invariant.ignoreWhen.field);
    }
    if (invariant.kind === 'transitions') names.add(invariant.field);
  }
  names.delete('id');
  return [...names];
};

const ruleBlock = (
  entity: SystemEntity,
  invariant: EntityInvariant,
  table: string,
): string | null => {
  switch (invariant.kind) {
    case 'unique-together':
      return null;
    case 'ordered':
      return [
        '  if (merged.' +
          invariant.left +
          ' !== null && merged.' +
          invariant.right +
          ' !== null && !before(merged.' +
          invariant.left +
          ', merged.' +
          invariant.right +
          '))',
        '    throw new ApiError(422, "VALIDATION_FAILED", ' +
          jsString(invariant.message) +
          ', { ' +
          invariant.right +
          ': ' +
          jsString(invariant.message) +
          ' });',
      ].join('\n');
    case 'no-overlap': {
      const start = invariant.start;
      const end = invariant.end;
      const lock = 'LOCK TABLE ' + '"' + entity.plural + '"' + ' IN SHARE ROW EXCLUSIVE MODE';
      const scope = invariant.scope.map(
        (name) =>
          '    merged.' +
          name +
          ' === null ? isNull(' +
          table +
          '.' +
          name +
          ') : eq(' +
          table +
          '.' +
          name +
          ', merged.' +
          name +
          '),',
      );
      const ignore = invariant.ignoreWhen;
      const ignoreLine =
        ignore === undefined
          ? []
          : [
              '    or(isNull(' +
                table +
                '.' +
                ignore.field +
                '), not(inArray(' +
                table +
                '.' +
                ignore.field +
                ', ' +
                jsLiteral(ignore.values) +
                '))),',
            ];
      return [
        // A row that is itself ignored, such as a cancelled booking, takes no slot.
        '  if (merged.' +
          start +
          ' !== null && merged.' +
          end +
          ' !== null' +
          (ignore === undefined
            ? ''
            : ' && !(' +
              jsLiteral(ignore.values) +
              ' as unknown[]).includes(merged.' +
              ignore.field +
              ')') +
          ') {',
        '    await tx.execute(sql.raw(' + jsString(lock) + '));',
        '    const clashes: (SQL | undefined)[] = [',
        ...scope,
        '    lt(' + table + '.' + start + ', merged.' + end + '),',
        '    gt(' + table + '.' + end + ', merged.' + start + '),',
        ...ignoreLine,
        '    ];',
        '    if (selfId !== null) clashes.push(ne(' + table + '.id, selfId));',
        '    const [clash] = await tx.select({ id: ' +
          table +
          '.id }).from(' +
          table +
          ').where(and(...clashes)).limit(1);',
        '    if (clash !== undefined) throw new ApiError(409, "CONFLICT", ' +
          jsString(invariant.message) +
          ', { ' +
          start +
          ': ' +
          jsString(invariant.message) +
          ' });',
        '  }',
      ].join('\n');
    }
    case 'transitions': {
      const field = invariant.field;
      const message = jsString(invariant.message);
      return [
        '  if (selfId === null) {',
        '    if (merged.' + field + ' !== ' + jsString(invariant.initial) + ')',
        '      throw new ApiError(409, "CONFLICT", ' +
          message +
          ', { ' +
          field +
          ': ' +
          message +
          ' });',
        '  } else if (previous !== null && previous.' + field + ' !== merged.' + field + ') {',
        '    const allowed: { from: string; to: string }[] = ' + jsLiteral(invariant.allowed) + ';',
        '    const moved = allowed.some((edge) => edge.from === previous.' +
          field +
          ' && edge.to === merged.' +
          field +
          ');',
        '    if (!moved) throw new ApiError(409, "CONFLICT", ' +
          message +
          ', { ' +
          field +
          ': ' +
          message +
          ' });',
        '  }',
      ].join('\n');
    }
  }
};

/** The route module for one entity. Routes exist only for the operations the entity declares. */
export const routeFileTs = (entity: SystemEntity, model: SystemDataModel): string => {
  void model;
  const ops = new Set<Op>(entity.operations);
  const table = entity.plural + 'Table';
  const type = pascalCase(entity.name);
  const oneRow = ops.has('read') || ops.has('update') || ops.has('delete');
  const fields = entity.fields;
  const createFields = fields.map((field) => '  ' + field.name + ': ' + bodyField(field) + ',');
  const filters = filterable(entity);
  const datetimes = datetimeFields(entity);
  const defaultValues = new Map<string, string>();
  for (const field of fields)
    if (field.defaultValue !== undefined)
      defaultValues.set(field.name, jsLiteral(field.defaultValue));
  for (const invariant of entity.invariants)
    if (invariant.kind === 'transitions')
      defaultValues.set(invariant.field, jsString(invariant.initial));
  const defaults = [...defaultValues].map(([name, literal]) => name + ': ' + literal);
  const hasRules = entity.invariants.some((invariant) => invariant.kind !== 'unique-together');
  const merged = invariantFields(entity);
  const rowFields = fields.map((field) => '  ' + field.name + ': ' + rowField(field) + ',');

  const lines: string[] = [];
  lines.push("import { createRoute, z } from '@hono/zod-openapi';");
  lines.push("import type { OpenAPIHono } from '@hono/zod-openapi';");
  lines.push(
    "import { and, asc, count, eq, gt, inArray, isNull, lt, ne, not, or, sql } from 'drizzle-orm';",
  );
  lines.push("import type { SQL } from 'drizzle-orm';");
  lines.push("import type { Database } from '../db.ts';");
  lines.push("import { ApiError, ErrorEnvelope, notFound, parseId } from '../errors.ts';");
  lines.push("import { before, isCalendarDate } from '../values.ts';");
  lines.push('import { ' + table + " } from '../schema.ts';");
  lines.push('');
  lines.push('type Row = typeof ' + table + '.$inferSelect;');
  lines.push('type Insert = typeof ' + table + '.$inferInsert;');
  lines.push("type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];");
  if (hasRules) {
    lines.push(
      'type Merged = Pick<Row, ' + merged.map((name) => jsString(name)).join(' | ') + '>;',
    );
  }
  lines.push('');
  lines.push('export const ' + type + 'Row = z.object({');
  lines.push('  id: z.number().int(),');
  lines.push(...rowFields);
  lines.push('  created_at: z.string(),');
  lines.push('  updated_at: z.string(),');
  lines.push('}).openapi(' + jsString(type) + ');');
  lines.push('');
  lines.push('export type ' + type + 'Json = z.infer<typeof ' + type + 'Row>;');
  lines.push('');
  lines.push('const serialize = (row: Row): ' + type + 'Json => ({');
  lines.push('  id: row.id,');
  for (const field of fields) {
    const nullable = field.required ? '' : ' | null';
    if (field.type === 'datetime')
      lines.push(
        field.required
          ? '  ' + field.name + ': row.' + field.name + '.toISOString(),'
          : '  ' +
              field.name +
              ': row.' +
              field.name +
              ' === null ? null : row.' +
              field.name +
              '.toISOString(),',
      );
    else if (field.type === 'enum')
      lines.push(
        '  ' +
          field.name +
          ': row.' +
          field.name +
          ' as ' +
          (field.values ?? []).map((value) => jsString(value)).join(' | ') +
          nullable +
          ',',
      );
    else lines.push('  ' + field.name + ': row.' + field.name + ',');
  }
  lines.push('  created_at: row.created_at.toISOString(),');
  lines.push('  updated_at: row.updated_at.toISOString(),');
  lines.push('});');
  lines.push('');
  lines.push('const toInput = (body: Record<string, unknown>): Partial<Insert> => {');
  lines.push('  const input: Record<string, unknown> = { ...body };');
  for (const field of datetimes)
    lines.push(
      '  if (typeof body.' +
        field.name +
        " === 'string') input." +
        field.name +
        ' = new Date(body.' +
        field.name +
        ');',
    );
  lines.push('  return input as Partial<Insert>;');
  lines.push('};');
  lines.push('');
  lines.push('const CreateBody = z.object({');
  lines.push(...createFields);
  lines.push('}).strict();');
  lines.push('const UpdateBody = CreateBody.partial();');
  lines.push('');
  if (ops.has('list')) {
    lines.push('const ListQuery = z.object({');
    lines.push('  limit: z.coerce.number().int().min(1).max(200).default(50),');
    lines.push('  offset: z.coerce.number().int().min(0).default(0),');
    for (const field of filters) lines.push('  ' + field.name + ': ' + queryField(field) + ',');
    lines.push('});');
    lines.push('');
    lines.push(
      'const ListPage = z.object({ items: z.array(' + type + 'Row), total: z.number().int() });',
    );
    lines.push('');
  }
  if (oneRow) lines.push('const IdParams = z.object({ id: z.string().min(1).max(12) });', '');

  const response = (code: number, description: string, schema: string) =>
    '    ' +
    String(code) +
    ': { description: ' +
    jsString(description) +
    ', content: { "application/json": { schema: ' +
    schema +
    ' } } },';
  const errors = (codes: number[]) =>
    codes.map((code) =>
      response(
        code,
        code === 400
          ? 'The body is not valid JSON'
          : code === 404
            ? 'No such row'
            : code === 409
              ? 'A business rule or uniqueness check failed'
              : 'A field is invalid',
        'ErrorEnvelope',
      ),
    );
  const base = '/api/' + entity.plural;
  const one = base + '/{id}';
  if (ops.has('list'))
    lines.push(
      'const listRoute = createRoute({',
      "  method: 'get',",
      '  path: ' + jsString(base) + ',',
      '  request: { query: ListQuery },',
      '  responses: {',
      '    200: { description: "One page of rows", content: { "application/json": { schema: ListPage } } },',
      ...errors([422]),
      '  },',
      '});',
      '',
    );
  if (ops.has('create'))
    lines.push(
      'const createRouteDef = createRoute({',
      "  method: 'post',",
      '  path: ' + jsString(base) + ',',
      '  request: { body: { content: { "application/json": { schema: CreateBody } }, required: true } },',
      '  responses: {',
      '    201: { description: "The created row", content: { "application/json": { schema: ' +
        type +
        'Row } } },',
      ...errors([400, 409, 422]),
      '  },',
      '});',
      '',
    );
  if (ops.has('read'))
    lines.push(
      'const readRoute = createRoute({',
      "  method: 'get',",
      '  path: ' + jsString(one) + ',',
      '  request: { params: IdParams },',
      '  responses: {',
      '    200: { description: "The row", content: { "application/json": { schema: ' +
        type +
        'Row } } },',
      ...errors([404]),
      '  },',
      '});',
      '',
    );
  if (ops.has('update'))
    lines.push(
      'const updateRoute = createRoute({',
      "  method: 'patch',",
      '  path: ' + jsString(one) + ',',
      '  request: { params: IdParams, body: { content: { "application/json": { schema: UpdateBody } }, required: true } },',
      '  responses: {',
      '    200: { description: "The updated row", content: { "application/json": { schema: ' +
        type +
        'Row } } },',
      ...errors([400, 404, 409, 422]),
      '  },',
      '});',
      '',
    );
  if (ops.has('delete'))
    lines.push(
      'const deleteRoute = createRoute({',
      "  method: 'delete',",
      '  path: ' + jsString(one) + ',',
      '  request: { params: IdParams },',
      '  responses: {',
      '    204: { description: "Deleted" },',
      ...errors([404, 409]),
      '  },',
      '});',
      '',
    );

  if (hasRules) {
    lines.push(
      'const checkRules = async (tx: Tx, selfId: number | null, merged: Merged, previous: Merged | null): Promise<void> => {',
    );
    for (const invariant of entity.invariants) {
      const block = ruleBlock(entity, invariant, table);
      if (block !== null) lines.push(block);
    }
    lines.push('};');
    lines.push('');
  }

  lines.push(
    'export const register' +
      pascalCase(entity.plural) +
      ' = (app: OpenAPIHono, db: Database): void => {',
  );
  if (ops.has('list')) {
    lines.push('  app.openapi(listRoute, async (c) => {');
    lines.push('    const query = c.req.valid("query");');
    lines.push('    const filters: (SQL | undefined)[] = [];');
    for (const field of filters)
      lines.push(
        '    filters.push(query.' +
          field.name +
          ' === undefined ? undefined : eq(' +
          table +
          '.' +
          field.name +
          ', query.' +
          field.name +
          '));',
      );
    lines.push('    const where = and(...filters);');
    lines.push(
      '    const items = await db.select().from(' +
        table +
        ').where(where).orderBy(asc(' +
        table +
        '.id)).limit(query.limit).offset(query.offset);',
    );
    lines.push(
      '    const [totals] = await db.select({ total: count() }).from(' + table + ').where(where);',
    );
    lines.push(
      '    return c.json({ items: items.map(serialize), total: Number(totals?.total ?? 0) }, 200);',
    );
    lines.push('  });');
  }
  if (ops.has('read')) {
    lines.push('  app.openapi(readRoute, async (c) => {');
    lines.push('    const id = parseId(c.req.valid("param").id, ' + jsString(type) + ');');
    lines.push(
      '    const [row] = await db.select().from(' +
        table +
        ').where(eq(' +
        table +
        '.id, id)).limit(1);',
    );
    lines.push('    if (row === undefined) throw notFound(' + jsString(type) + ');');
    lines.push('    return c.json(serialize(row), 200);');
    lines.push('  });');
  }
  if (ops.has('create')) {
    lines.push('  app.openapi(createRouteDef, async (c) => {');
    lines.push('    const body = c.req.valid("json");');
    lines.push(
      '    const values = { ' +
        defaults.map((entry) => entry).join(', ') +
        (defaults.length > 0 ? ', ' : '') +
        '...toInput(body) } as Insert;',
    );
    lines.push('    const row = await db.transaction(async (tx) => {');
    if (hasRules)
      lines.push('      await checkRules(tx, null, values as unknown as Merged, null);');
    lines.push(
      '      const [inserted] = await tx.insert(' + table + ').values(values).returning();',
    );
    lines.push('      if (inserted === undefined) throw new Error("The insert returned no row.");');
    lines.push('      return inserted;');
    lines.push('    });');
    lines.push('    return c.json(serialize(row), 201);');
    lines.push('  });');
  }
  if (ops.has('update')) {
    lines.push('  app.openapi(updateRoute, async (c) => {');
    lines.push('    const id = parseId(c.req.valid("param").id, ' + jsString(type) + ');');
    lines.push('    const changes = toInput(c.req.valid("json"));');
    lines.push('    const row = await db.transaction(async (tx) => {');
    lines.push(
      '      const [current] = await tx.select().from(' +
        table +
        ').where(eq(' +
        table +
        '.id, id)).limit(1).for("update");',
    );
    lines.push('      if (current === undefined) throw notFound(' + jsString(type) + ');');
    if (hasRules)
      lines.push('      await checkRules(tx, id, { ...current, ...changes } as Merged, current);');
    lines.push(
      '      const [updated] = await tx.update(' +
        table +
        ').set({ ...changes, updated_at: new Date() }).where(eq(' +
        table +
        '.id, id)).returning();',
    );
    lines.push('      if (updated === undefined) throw notFound(' + jsString(type) + ');');
    lines.push('      return updated;');
    lines.push('    });');
    lines.push('    return c.json(serialize(row), 200);');
    lines.push('  });');
  }
  if (ops.has('delete')) {
    lines.push('  app.openapi(deleteRoute, async (c) => {');
    lines.push('    const id = parseId(c.req.valid("param").id, ' + jsString(type) + ');');
    lines.push(
      '    const [deleted] = await db.delete(' +
        table +
        ').where(eq(' +
        table +
        '.id, id)).returning({ id: ' +
        table +
        '.id });',
    );
    lines.push('    if (deleted === undefined) throw notFound(' + jsString(type) + ');');
    lines.push('    return c.body(null, 204);');
    lines.push('  });');
  }
  lines.push('};');
  lines.push('');
  return lines.join('\n');
};
