import { startOf, stateRuleProblem } from './rule-support';
import type { SystemAccess } from './system-access';
import { accessProblem } from './system-access';

/**
 * The executable half of a System architecture.
 *
 * Components and flows describe a product; entities, fields and invariants are
 * what a backend can be generated from and what an independent test can check.
 * The model is optional on a System payload so every V1 project still parses.
 */
export const ENTITY_FIELD_TYPES = [
  'text',
  'integer',
  'number',
  'boolean',
  'date',
  'datetime',
  'enum',
  'reference',
] as const;
export type EntityFieldType = (typeof ENTITY_FIELD_TYPES)[number];

export const ENTITY_OPERATIONS = ['list', 'read', 'create', 'update', 'delete'] as const;
export type EntityOperation = (typeof ENTITY_OPERATIONS)[number];

export const DATA_MODEL_LIMITS = Object.freeze({
  maxEntities: 16,
  maxFieldsPerEntity: 32,
  maxInvariantsPerEntity: 12,
  maxEnumValues: 32,
  maxSeedRows: 20,
});

export interface EntityField {
  /** snake_case identifier; the column name and the JSON property name. */
  readonly name: string;
  readonly label: string;
  readonly type: EntityFieldType;
  readonly required: boolean;
  readonly unique?: boolean;
  /** enum only. */
  readonly values?: readonly string[];
  /** integer and number only. */
  readonly min?: number;
  readonly max?: number;
  /** text only. */
  readonly maxLength?: number;
  /** reference only: the name of another entity in this model. */
  readonly references?: string;
  readonly onDelete?: 'restrict' | 'cascade';
  readonly defaultValue?: string | number | boolean;
}

/** Holds for rows whose enum `field` has one of `values`. */
export interface EnumCondition {
  readonly field: string;
  readonly values: readonly string[];
}

/** Business rules a server enforces, expressed as data rather than prose. */
export type EntityInvariant =
  | {
      readonly kind: 'unique-together';
      readonly id: string;
      readonly fields: readonly string[];
      readonly message: string;
    }
  | {
      /** `left` must be strictly before/less than `right`. */
      readonly kind: 'ordered';
      readonly id: string;
      readonly left: string;
      readonly right: string;
      readonly message: string;
    }
  | {
      /** Half-open [start, end) ranges may not overlap within the same scope values. */
      readonly kind: 'no-overlap';
      readonly id: string;
      readonly start: string;
      readonly end: string;
      readonly scope: readonly string[];
      /** Rows whose `field` holds one of `values` do not occupy the range. */
      readonly ignoreWhen?: { readonly field: string; readonly values: readonly string[] };
      readonly message: string;
    }
  | {
      /** An enum field may only move along these edges; a new row starts at `initial`. */
      readonly kind: 'transitions';
      readonly id: string;
      readonly field: string;
      readonly initial: string;
      readonly allowed: readonly { readonly from: string; readonly to: string }[];
      readonly message: string;
    }
  | {
      /** An optional field must be filled in while the enum field holds one of the values. */
      readonly kind: 'required-when';
      readonly id: string;
      readonly field: string;
      readonly when: EnumCondition;
      readonly message: string;
    }
  | {
      /** While the enum field holds one of the values, nothing else changes and nobody deletes. */
      readonly kind: 'locked-when';
      readonly id: string;
      readonly when: EnumCondition;
      readonly message: string;
    }
  | {
      /** At most `max` rows with the same scope values, not counting ignored ones. */
      readonly kind: 'limit';
      readonly id: string;
      readonly max: number;
      readonly scope: readonly string[];
      readonly ignoreWhen?: EnumCondition;
      readonly message: string;
    };

export interface SystemEntity {
  /** snake_case singular identifier, for example `booking`. */
  readonly name: string;
  /** snake_case plural identifier: table name and URL segment, for example `bookings`. */
  readonly plural: string;
  readonly label: string;
  readonly description: string;
  readonly fields: readonly EntityField[];
  readonly operations: readonly EntityOperation[];
  readonly invariants: readonly EntityInvariant[];
  /** Synthetic example rows. References use the 1-based position of the seeded target row. */
  readonly seed?: readonly Readonly<Record<string, string | number | boolean | null>>[];
  readonly brainstormRefs: readonly string[];
}

export interface SystemDataModel {
  readonly entities: readonly SystemEntity[];
  /** Sign-in, roles and separate organizations. Without it the app is open to anyone who can reach it. */
  readonly access?: SystemAccess;
}

export interface DataModelFailure {
  readonly ok: false;
  readonly path: string;
  readonly message: string;
}
export type DataModelResult =
  | { readonly ok: true; readonly value: SystemDataModel }
  | DataModelFailure;

/** Words that cannot be used as entity, plural or field identifiers (SQL or TypeScript). */
export const DATA_MODEL_RESERVED_WORDS: ReadonlySet<string> = new Set([
  // SQL
  'all',
  'analyse',
  'analyze',
  'and',
  'any',
  'array',
  'as',
  'asc',
  'asymmetric',
  'authorization',
  'between',
  'binary',
  'both',
  'case',
  'cast',
  'check',
  'collate',
  'column',
  'constraint',
  'create',
  'cross',
  'current',
  'current_date',
  'current_time',
  'current_user',
  'default',
  'deferrable',
  'delete',
  'desc',
  'distinct',
  'do',
  'else',
  'end',
  'except',
  'false',
  'fetch',
  'for',
  'foreign',
  'from',
  'full',
  'grant',
  'group',
  'having',
  'in',
  'initially',
  'inner',
  'insert',
  'intersect',
  'into',
  'is',
  'join',
  'lateral',
  'leading',
  'left',
  'like',
  'limit',
  'localtime',
  'natural',
  'not',
  'null',
  'offset',
  'on',
  'only',
  'or',
  'order',
  'outer',
  'placing',
  'primary',
  'references',
  'returning',
  'right',
  'select',
  'some',
  'symmetric',
  'table',
  'then',
  'to',
  'trailing',
  'true',
  'union',
  'unique',
  'update',
  'user',
  'using',
  'variadic',
  'when',
  'where',
  'window',
  'with',
  'index',
  'key',
  'values',
  'row',
  'rows',
  'begin',
  'commit',
  'rollback',
  'set',
  'drop',
  'alter',
  'truncate',
  'schema',
  'database',
  'function',
  // TypeScript and JavaScript
  'arguments',
  'async',
  'await',
  'boolean',
  'break',
  'catch',
  'class',
  'const',
  'constructor',
  'continue',
  'debugger',
  'enum',
  'eval',
  'export',
  'extends',
  'finally',
  'if',
  'implements',
  'import',
  'instanceof',
  'interface',
  'let',
  'new',
  'package',
  'private',
  'protected',
  'prototype',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'yield',
  'of',
  'undefined',
  'nan',
  'infinity',
  'tostring',
  'valueof',
  'hasownproperty',
  '__proto__',
]);

const RESERVED_COLUMNS: readonly string[] = ['id', 'created_at', 'updated_at'];
const RESERVED_QUERY_NAMES: readonly string[] = ['limit', 'offset'];
const RESERVED_URL_SEGMENTS: readonly string[] = ['health', 'openapi'];
const IDENTIFIER = /^[a-z][a-z0-9_]{0,39}$/u;
const ORDERABLE: readonly EntityFieldType[] = ['date', 'datetime', 'integer', 'number'];
const ENUM_VALUE = /^[A-Za-z0-9][A-Za-z0-9 _./-]{0,63}$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/u;
/** Every derived PostgreSQL constraint name must fit the 63-byte identifier limit. */
const PG_NAME_LIMIT = 63;

export const isCalendarDate = (value: string): boolean => {
  if (!DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
};

export const isIsoDatetime = (value: string): boolean =>
  DATETIME.test(value) && Number.isFinite(Date.parse(value));

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const bad = (path: string, message: string): DataModelFailure => ({ ok: false, path, message });

/**
 * Strings that reach SQL or generated code. Newlines and quotes are fine: every literal is escaped.
 * NUL cannot be stored in PostgreSQL, and the migration marker would split a statement in two.
 */
const plainText = (value: string): boolean =>
  !value.includes('\u0000') && !/statement-breakpoint/iu.test(value);

const label = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max && plainText(value);

const keysCheck = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  path: string,
): DataModelFailure | null => {
  for (const key of Object.keys(value))
    if (!required.includes(key) && !optional.includes(key))
      return bad(
        path,
        `unknown key "${key}". Allowed keys are ${[...required, ...optional].join(', ')}.`,
      );
  for (const key of required)
    if (!Object.hasOwn(value, key)) return bad(path, `missing required key "${key}".`);
  return null;
};

const identifierProblem = (value: unknown, path: string, what: string): DataModelFailure | null => {
  if (typeof value !== 'string' || !IDENTIFIER.test(value))
    return bad(
      path,
      `${what} must be snake_case: a lowercase letter, then lowercase letters, digits or underscores, at most 40 characters. Got ${JSON.stringify(value)}.`,
    );
  if (DATA_MODEL_RESERVED_WORDS.has(value))
    return bad(
      path,
      `${what} "${value}" is a reserved SQL or TypeScript word. Choose another name.`,
    );
  return null;
};

/** The problem with one value for a field, or null when the value is acceptable. */
export const dataModelValueProblem = (field: EntityField, value: unknown): string | null => {
  switch (field.type) {
    case 'text':
      if (typeof value !== 'string') return 'must be a string';
      if (!plainText(value)) return 'contains control characters or a reserved marker';
      return value.length > (field.maxLength ?? 10000)
        ? `must be at most ${field.maxLength ?? 10000} characters`
        : null;
    case 'integer':
      if (!Number.isSafeInteger(value)) return 'must be a whole number';
      break;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a finite number';
      break;
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'date':
      return typeof value === 'string' && isCalendarDate(value)
        ? null
        : 'must be a calendar date (YYYY-MM-DD)';
    case 'datetime':
      return typeof value === 'string' && isIsoDatetime(value)
        ? null
        : 'must be an ISO 8601 datetime with a time zone, for example 2026-03-01T09:00:00Z';
    case 'enum':
      return typeof value === 'string' && (field.values ?? []).includes(value)
        ? null
        : `must be one of ${(field.values ?? []).map((item) => JSON.stringify(item)).join(', ')}`;
    case 'reference':
      return Number.isSafeInteger(value) && (value as number) >= 1
        ? null
        : 'must be the 1-based position of a seeded row';
  }
  if (typeof value === 'number') {
    if (field.min !== undefined && value < field.min) return `must be at least ${field.min}`;
    if (field.max !== undefined && value > field.max) return `must be at most ${field.max}`;
  }
  return null;
};

const FIELD_OPTIONS = [
  'unique',
  'values',
  'min',
  'max',
  'maxLength',
  'references',
  'onDelete',
  'defaultValue',
] as const;

const checkField = (field: unknown, path: string): DataModelFailure | null => {
  if (!record(field)) return bad(path, 'a field must be an object.');
  const shape = keysCheck(field, ['name', 'label', 'type', 'required'], FIELD_OPTIONS, path);
  if (shape) return shape;
  const named = identifierProblem(field.name, `${path}.name`, 'Field name');
  if (named) return named;
  const fieldName = String(field.name);
  if (RESERVED_COLUMNS.includes(fieldName))
    return bad(`${path}.name`, `"${fieldName}" is generated automatically; remove this field.`);
  if (RESERVED_QUERY_NAMES.includes(fieldName))
    return bad(
      `${path}.name`,
      `"${fieldName}" collides with the list query parameters; rename the field.`,
    );
  if (!label(field.label, 120)) return bad(`${path}.label`, 'label must be 1 to 120 characters.');
  if (!(ENTITY_FIELD_TYPES as readonly string[]).includes(String(field.type)))
    return bad(
      `${path}.type`,
      `type must be one of ${ENTITY_FIELD_TYPES.join(', ')}. Got ${JSON.stringify(field.type)}.`,
    );
  if (typeof field.required !== 'boolean')
    return bad(`${path}.required`, 'required must be true or false.');
  if (field.unique !== undefined && typeof field.unique !== 'boolean')
    return bad(`${path}.unique`, 'unique must be true or false.');
  const type = field.type as EntityFieldType;
  const typeOnly: readonly [keyof typeof field, readonly EntityFieldType[]][] = [
    ['values', ['enum']],
    ['min', ['integer', 'number']],
    ['max', ['integer', 'number']],
    ['maxLength', ['text']],
    ['references', ['reference']],
    ['onDelete', ['reference']],
  ];
  for (const [key, allowed] of typeOnly)
    if (Object.hasOwn(field, key) && !allowed.includes(type))
      return bad(
        `${path}.${String(key)}`,
        `"${String(key)}" applies only to ${allowed.join(' or ')} fields, not ${type}.`,
      );
  if (type === 'enum') {
    const values = field.values;
    if (
      !Array.isArray(values) ||
      values.length < 1 ||
      values.length > DATA_MODEL_LIMITS.maxEnumValues
    )
      return bad(`${path}.values`, `an enum needs 1 to ${DATA_MODEL_LIMITS.maxEnumValues} values.`);
    for (const [index, value] of values.entries())
      if (typeof value !== 'string' || !ENUM_VALUE.test(value) || !plainText(value))
        return bad(
          `${path}.values[${index}]`,
          `enum values use letters, digits, spaces and _ . / -, start with a letter or digit, and are at most 64 characters. Got ${JSON.stringify(value)}.`,
        );
    if (new Set(values).size !== values.length)
      return bad(`${path}.values`, 'enum values must be distinct.');
  }
  for (const key of ['min', 'max'] as const) {
    const value = field[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value))
      return bad(`${path}.${key}`, `${key} must be a finite number.`);
    if (type === 'integer' && !Number.isSafeInteger(value))
      return bad(`${path}.${key}`, `${key} of an integer field must be a whole number.`);
  }
  if (typeof field.min === 'number' && typeof field.max === 'number' && field.min > field.max)
    return bad(path, `min (${field.min}) cannot exceed max (${field.max}).`);
  if (field.maxLength !== undefined) {
    const max = field.maxLength;
    if (typeof max !== 'number' || !Number.isSafeInteger(max) || max < 1 || max > 10000)
      return bad(`${path}.maxLength`, 'maxLength must be a whole number from 1 to 10000.');
  }
  if (type === 'reference') {
    if (typeof field.references !== 'string' || !IDENTIFIER.test(field.references))
      return bad(
        `${path}.references`,
        'references names the entity this field points to, for example "room".',
      );
    if (
      field.onDelete !== undefined &&
      field.onDelete !== 'restrict' &&
      field.onDelete !== 'cascade'
    )
      return bad(`${path}.onDelete`, 'onDelete must be "restrict" or "cascade".');
  }
  if (field.defaultValue !== undefined) {
    if (type === 'reference')
      return bad(`${path}.defaultValue`, 'a reference field cannot have a default value.');
    const problem = dataModelValueProblem(field as unknown as EntityField, field.defaultValue);
    if (problem) return bad(`${path}.defaultValue`, `defaultValue ${problem}.`);
  }
  return null;
};

const checkInvariant = (
  invariant: unknown,
  path: string,
  fields: ReadonlyMap<string, EntityField>,
  ids: Set<string>,
): DataModelFailure | null => {
  if (!record(invariant)) return bad(path, 'an invariant must be an object.');
  const id = invariant.id;
  if (typeof id !== 'string' || !IDENTIFIER.test(id))
    return bad(`${path}.id`, 'invariant id must be snake_case.');
  if (ids.has(id)) return bad(`${path}.id`, `invariant id "${id}" is used twice in this entity.`);
  ids.add(id);
  if (!label(invariant.message, 300))
    return bad(
      `${path}.message`,
      'message must be 1 to 300 characters: say what the business rule forbids.',
    );
  const fieldNamed = (name: unknown, where: string): EntityField | DataModelFailure => {
    const found = typeof name === 'string' ? fields.get(name) : undefined;
    if (found) return found;
    return bad(
      where,
      `no field named ${JSON.stringify(name)} in this entity. Fields: ${[...fields.keys()].join(', ')}.`,
    );
  };
  const isFailure = (value: EntityField | DataModelFailure): value is DataModelFailure =>
    'ok' in value;
  /** Checks `{ field, values }`: an enum field of this entity and some of its values. */
  const conditionProblem = (condition: unknown, key: string): DataModelFailure | null => {
    const at = `${path}.${key}`;
    if (!record(condition)) return bad(at, `${key} is an object with field and values.`);
    const shape = keysCheck(condition, ['field', 'values'], [], at);
    if (shape) return shape;
    const target = fieldNamed(condition.field, `${at}.field`);
    if (isFailure(target)) return target;
    if (target.type !== 'enum') return bad(`${at}.field`, `${key} must name an enum field.`);
    const values = condition.values;
    return !Array.isArray(values) ||
      values.length < 1 ||
      new Set(values).size !== values.length ||
      values.some((value) => !(target.values ?? []).includes(value as string))
      ? bad(
          `${at}.values`,
          `${key}.values must be a non-empty list of distinct values of that enum.`,
        )
      : null;
  };
  switch (invariant.kind) {
    case 'required-when': {
      const shape = keysCheck(invariant, ['kind', 'id', 'message', 'field', 'when'], [], path);
      if (shape) return shape;
      const target = fieldNamed(invariant.field, `${path}.field`);
      if (isFailure(target)) return target;
      if (target.required || target.type === 'reference')
        return bad(
          `${path}.field`,
          'required-when needs an optional field that is not a reference. A field that is always needed is simply required.',
        );
      return conditionProblem(invariant.when, 'when');
    }
    case 'locked-when': {
      const shape = keysCheck(invariant, ['kind', 'id', 'message', 'when'], [], path);
      return shape ?? conditionProblem(invariant.when, 'when');
    }
    case 'limit': {
      const shape = keysCheck(
        invariant,
        ['kind', 'id', 'message', 'max', 'scope'],
        ['ignoreWhen'],
        path,
      );
      if (shape) return shape;
      if (
        !Number.isInteger(invariant.max) ||
        Number(invariant.max) < 1 ||
        Number(invariant.max) > 20
      )
        return bad(`${path}.max`, 'max is a whole number from 1 to 20.');
      const scope = invariant.scope;
      if (!Array.isArray(scope) || scope.length < 1 || new Set(scope).size !== scope.length)
        return bad(`${path}.scope`, 'scope is a list of distinct field names.');
      let referenced = false;
      for (const [index, name] of scope.entries()) {
        const found = fieldNamed(name, `${path}.scope[${index}]`);
        if (isFailure(found)) return found;
        if (found.type === 'reference' && found.required) referenced = true;
      }
      if (!referenced)
        return bad(
          `${path}.scope`,
          'scope needs a required reference field: a limit is so many rows for each of something.',
        );
      return Object.hasOwn(invariant, 'ignoreWhen')
        ? conditionProblem(invariant.ignoreWhen, 'ignoreWhen')
        : null;
    }
    case 'unique-together': {
      const shape = keysCheck(invariant, ['kind', 'id', 'message', 'fields'], [], path);
      if (shape) return shape;
      const names = invariant.fields;
      if (
        !Array.isArray(names) ||
        names.length < 2 ||
        names.length > 8 ||
        new Set(names).size !== names.length
      )
        return bad(
          `${path}.fields`,
          'unique-together needs 2 to 8 distinct field names. For one field, use unique on that field.',
        );
      for (const [index, name] of names.entries()) {
        const found = fieldNamed(name, `${path}.fields[${index}]`);
        if (isFailure(found)) return found;
      }
      return null;
    }
    case 'ordered': {
      const shape = keysCheck(invariant, ['kind', 'id', 'message', 'left', 'right'], [], path);
      if (shape) return shape;
      const left = fieldNamed(invariant.left, `${path}.left`);
      if (isFailure(left)) return left;
      const right = fieldNamed(invariant.right, `${path}.right`);
      if (isFailure(right)) return right;
      if (left.name === right.name) return bad(path, 'ordered needs two different fields.');
      if (left.type !== right.type || !ORDERABLE.includes(left.type))
        return bad(
          path,
          `ordered needs two fields of the same orderable type (${ORDERABLE.join(', ')}). "${left.name}" is ${left.type} and "${right.name}" is ${right.type}.`,
        );
      return null;
    }
    case 'no-overlap': {
      const shape = keysCheck(
        invariant,
        ['kind', 'id', 'message', 'start', 'end', 'scope'],
        ['ignoreWhen'],
        path,
      );
      if (shape) return shape;
      const start = fieldNamed(invariant.start, `${path}.start`);
      if (isFailure(start)) return start;
      const end = fieldNamed(invariant.end, `${path}.end`);
      if (isFailure(end)) return end;
      if (start.name === end.name || start.type !== end.type || !ORDERABLE.includes(start.type))
        return bad(
          path,
          `no-overlap needs distinct start and end fields of the same orderable type (${ORDERABLE.join(', ')}).`,
        );
      const scope = invariant.scope;
      if (!Array.isArray(scope) || scope.length > 4 || new Set(scope).size !== scope.length)
        return bad(
          `${path}.scope`,
          'scope is a list of up to 4 distinct field names; use [] for the whole table.',
        );
      for (const [index, name] of scope.entries()) {
        const found = fieldNamed(name, `${path}.scope[${index}]`);
        if (isFailure(found)) return found;
        if (name === start.name || name === end.name)
          return bad(`${path}.scope[${index}]`, 'scope cannot include the start or end field.');
      }
      return Object.hasOwn(invariant, 'ignoreWhen')
        ? conditionProblem(invariant.ignoreWhen, 'ignoreWhen')
        : null;
    }
    case 'transitions': {
      const shape = keysCheck(
        invariant,
        ['kind', 'id', 'message', 'field', 'initial', 'allowed'],
        [],
        path,
      );
      if (shape) return shape;
      const target = fieldNamed(invariant.field, `${path}.field`);
      if (isFailure(target)) return target;
      if (target.type !== 'enum')
        return bad(`${path}.field`, 'transitions apply to an enum field.');
      const values = target.values ?? [];
      if (typeof invariant.initial !== 'string' || !values.includes(invariant.initial))
        return bad(
          `${path}.initial`,
          `initial must be one of the enum values ${values.map((value) => JSON.stringify(value)).join(', ')}.`,
        );
      const allowed = invariant.allowed;
      if (!Array.isArray(allowed) || allowed.length < 1 || allowed.length > 64)
        return bad(`${path}.allowed`, 'allowed needs 1 to 64 edges.');
      const seen = new Set<string>();
      for (const [index, edge] of allowed.entries()) {
        const at = `${path}.allowed[${index}]`;
        if (!record(edge)) return bad(at, 'an edge is an object with from and to.');
        const shapeEdge = keysCheck(edge, ['from', 'to'], [], at);
        if (shapeEdge) return shapeEdge;
        if (!values.includes(edge.from as string) || !values.includes(edge.to as string))
          return bad(at, 'from and to must be values of the transitioned enum field.');
        if (edge.from === edge.to) return bad(at, 'an edge must move to a different value.');
        const key = `${String(edge.from)}->${String(edge.to)}`;
        if (seen.has(key)) return bad(at, `edge ${key} is listed twice.`);
        seen.add(key);
      }
      return null;
    }
    default:
      return bad(
        `${path}.kind`,
        'kind must be unique-together, ordered, no-overlap, transitions, required-when, locked-when or limit.',
      );
  }
};

/** Two rules of one entity that cannot both be kept, or that a new row could never satisfy. */
const ruleConflict = (
  entity: SystemEntity,
): { readonly index: number; readonly message: string } | null => {
  for (const [index, rule] of entity.invariants.entries()) {
    if (rule.kind === 'limit' && rule.ignoreWhen !== undefined) {
      const { field, values } = rule.ignoreWhen;
      const start = startOf(entity, field);
      if (typeof start === 'string' && values.includes(start))
        return {
          index,
          message: `"${rule.id}" does not count rows whose "${field}" is "${start}", and every new row starts there, so adding one would never be refused. Count "${start}", or let new rows start in a state that counts.`,
        };
    }
    if (rule.kind !== 'required-when' && rule.kind !== 'locked-when') continue;
    const problem = stateRuleProblem(entity, rule);
    if (problem !== null) return { index, message: problem };
    if (rule.kind === 'required-when') {
      const field = entity.fields.find(({ name }) => name === rule.field)!;
      const elsewhere = entity.invariants.some(
        (other) =>
          (other.kind === 'no-overlap' && [other.start, other.end].includes(field.name)) ||
          (other.kind === 'transitions' && other.field === field.name) ||
          (other.kind === 'unique-together' && other.fields.includes(field.name)),
      );
      if (field.unique || elsewhere || rule.when.field === field.name)
        return {
          index,
          message: `"${field.name}" is already governed by another rule, so "${rule.id}" cannot also decide when it is needed.`,
        };
    } else {
      const cascading = entity.fields.find(({ onDelete }) => onDelete === 'cascade');
      if (cascading !== undefined)
        return {
          index,
          message: `"${rule.id}" keeps rows from being deleted, but deleting what "${cascading.name}" points to would delete them. Use onDelete "restrict" on "${cascading.name}".`,
        };
    }
  }
  return null;
};

/** Reference cycles made only of required fields can never be inserted; optional ones can. */
const requiredCycle = (entities: readonly Record<string, unknown>[]): string | null => {
  const edges = new Map<string, string[]>();
  for (const entity of entities) {
    const fields = entity.fields as EntityField[];
    edges.set(
      String(entity.name),
      fields
        .filter((field) => field.type === 'reference' && field.required && field.references)
        .map((field) => String(field.references)),
    );
  }
  const done = new Set<string>();
  const stack: string[] = [];
  const visit = (name: string): string | null => {
    if (done.has(name)) return null;
    if (stack.includes(name)) return [...stack.slice(stack.indexOf(name)), name].join(' -> ');
    stack.push(name);
    for (const next of edges.get(name) ?? []) {
      const found = visit(next);
      if (found) return found;
    }
    stack.pop();
    done.add(name);
    return null;
  };
  for (const name of edges.keys()) {
    const found = visit(name);
    if (found) return found;
  }
  return null;
};

/**
 * Validates an untrusted data model. Every message is written for the model author, who
 * may retry from it: it names the path, the rule and, where useful, the valid alternatives.
 */
export const parseSystemDataModel = (value: unknown): DataModelResult => {
  if (!record(value))
    return bad('dataModel', 'dataModel must be an object with an "entities" array.');
  const shape = keysCheck(value, ['entities'], ['access'], 'dataModel');
  if (shape) return shape;
  const entities = value.entities;
  if (!Array.isArray(entities) || entities.length > DATA_MODEL_LIMITS.maxEntities)
    return bad(
      'dataModel.entities',
      `entities must be an array of at most ${DATA_MODEL_LIMITS.maxEntities} entries.`,
    );

  const names = new Set<string>();
  const plurals = new Set<string>();
  for (const [index, entity] of entities.entries()) {
    const path = `dataModel.entities[${index}]`;
    if (!record(entity)) return bad(path, 'an entity must be an object.');
    const shapeEntity = keysCheck(
      entity,
      [
        'name',
        'plural',
        'label',
        'description',
        'fields',
        'operations',
        'invariants',
        'brainstormRefs',
      ],
      ['seed'],
      path,
    );
    if (shapeEntity) return shapeEntity;
    const name = identifierProblem(entity.name, `${path}.name`, 'Entity name');
    if (name) return name;
    const plural = identifierProblem(entity.plural, `${path}.plural`, 'Entity plural');
    if (plural) return plural;
    if (RESERVED_URL_SEGMENTS.includes(String(entity.plural)))
      return bad(
        `${path}.plural`,
        `"${String(entity.plural)}" is reserved by the generated API; choose another plural.`,
      );
    if (names.has(String(entity.name)))
      return bad(`${path}.name`, `entity name "${String(entity.name)}" is used twice.`);
    if (plurals.has(String(entity.plural)))
      return bad(`${path}.plural`, `entity plural "${String(entity.plural)}" is used twice.`);
    names.add(String(entity.name));
    plurals.add(String(entity.plural));
    if (!label(entity.label, 120))
      return bad(`${path}.label`, 'label must be 1 to 120 characters.');
    if (!label(entity.description, 500))
      return bad(`${path}.description`, 'description must be 1 to 500 characters.');
    const refs = entity.brainstormRefs;
    if (
      !Array.isArray(refs) ||
      !refs.every((ref) => typeof ref === 'string' && ref.length > 0 && ref.length <= 128) ||
      new Set(refs).size !== refs.length
    )
      return bad(
        `${path}.brainstormRefs`,
        'brainstormRefs is a list of distinct accepted decision ids.',
      );
    if (
      !Array.isArray(entity.fields) ||
      entity.fields.length < 1 ||
      entity.fields.length > DATA_MODEL_LIMITS.maxFieldsPerEntity
    )
      return bad(
        `${path}.fields`,
        `an entity needs 1 to ${DATA_MODEL_LIMITS.maxFieldsPerEntity} fields.`,
      );
    const fieldNames = new Set<string>();
    for (const [fieldIndex, field] of entity.fields.entries()) {
      const problem = checkField(field, `${path}.fields[${fieldIndex}]`);
      if (problem) return problem;
      const fieldName = String((field as Record<string, unknown>).name);
      if (fieldNames.has(fieldName))
        return bad(`${path}.fields[${fieldIndex}].name`, `field "${fieldName}" is declared twice.`);
      fieldNames.add(fieldName);
    }
    const ops = entity.operations;
    if (
      !Array.isArray(ops) ||
      ops.length < 1 ||
      new Set(ops).size !== ops.length ||
      ops.some((op) => !(ENTITY_OPERATIONS as readonly string[]).includes(op as string))
    )
      return bad(
        `${path}.operations`,
        `operations is a non-empty list of distinct values from ${ENTITY_OPERATIONS.join(', ')}.`,
      );
    if (
      !Array.isArray(entity.invariants) ||
      entity.invariants.length > DATA_MODEL_LIMITS.maxInvariantsPerEntity
    )
      return bad(
        `${path}.invariants`,
        `invariants is a list of at most ${DATA_MODEL_LIMITS.maxInvariantsPerEntity} rules (use [] when there are none).`,
      );
  }

  // Second pass: rules that need the whole model.
  const byName = new Map<string, Record<string, unknown>>();
  for (const entity of entities as Record<string, unknown>[])
    byName.set(String(entity.name), entity);
  for (const [index, entity] of (entities as Record<string, unknown>[]).entries()) {
    const path = `dataModel.entities[${index}]`;
    const fields = entity.fields as EntityField[];
    for (const [fieldIndex, field] of fields.entries())
      if (field.type === 'reference' && !byName.has(String(field.references)))
        return bad(
          `${path}.fields[${fieldIndex}].references`,
          `"${String(field.references)}" is not an entity in this model. Entities: ${[...byName.keys()].join(', ') || 'none'}.`,
        );
    const fieldsByName = new Map(fields.map((field) => [field.name, field] as const));
    const ids = new Set<string>();
    const invariants = entity.invariants as { id: string }[];
    for (const [invariantIndex, invariant] of invariants.entries()) {
      const problem = checkInvariant(
        invariant,
        `${path}.invariants[${invariantIndex}]`,
        fieldsByName,
        ids,
      );
      if (problem) return problem;
    }
    const conflict = ruleConflict(entity as unknown as SystemEntity);
    if (conflict) return bad(`${path}.invariants[${conflict.index}]`, conflict.message);
    const derived = [
      ...fields.map((field) => `${String(entity.plural)}_${field.name}_uq`),
      ...fields.map((field) => `${String(entity.plural)}_${field.name}_ck`),
      ...invariants.map((invariant) => `${String(entity.plural)}_${invariant.id}_ck`),
    ];
    const tooLong = derived.find((item) => item.length > PG_NAME_LIMIT);
    if (tooLong)
      return bad(
        `${path}.plural`,
        `generated constraint name "${tooLong}" exceeds PostgreSQL's ${PG_NAME_LIMIT}-character limit. Shorten the plural, a field name or an invariant id.`,
      );
  }

  const cycle = requiredCycle(entities as Record<string, unknown>[]);
  if (cycle)
    return bad(
      'dataModel.entities',
      `required references form a cycle: ${cycle}. Make one reference optional (required: false).`,
    );

  for (const [index, entity] of (entities as Record<string, unknown>[]).entries()) {
    const path = `dataModel.entities[${index}]`;
    const fields = entity.fields as EntityField[];
    const seed = entity.seed;
    if (seed === undefined) continue;
    if (!Array.isArray(seed) || seed.length > DATA_MODEL_LIMITS.maxSeedRows)
      return bad(
        `${path}.seed`,
        `seed is a list of at most ${DATA_MODEL_LIMITS.maxSeedRows} rows.`,
      );
    const uniqueSeen = new Map<string, Set<string>>();
    for (const [rowIndex, row] of seed.entries()) {
      const at = `${path}.seed[${rowIndex}]`;
      if (!record(row)) return bad(at, 'a seed row is an object keyed by field name.');
      for (const key of Object.keys(row))
        if (!fields.some((field) => field.name === key))
          return bad(`${at}.${key}`, `no field named "${key}" in this entity.`);
      for (const field of fields) {
        const cell = row[field.name];
        if (cell === undefined) {
          if (field.required && field.defaultValue === undefined)
            return bad(at, `required field "${field.name}" is missing from this seed row.`);
          continue;
        }
        if (cell === null) {
          if (field.required) return bad(`${at}.${field.name}`, 'a required field cannot be null.');
          continue;
        }
        if (field.type === 'reference') {
          const target = byName.get(String(field.references));
          const targetSeed = Array.isArray(target?.seed) ? (target?.seed as unknown[]) : [];
          if (
            !Number.isSafeInteger(cell) ||
            (cell as number) < 1 ||
            (cell as number) > targetSeed.length
          )
            return bad(
              `${at}.${field.name}`,
              `must be the 1-based position of a row in the seed of "${String(field.references)}" (which has ${targetSeed.length} seeded rows).`,
            );
        } else {
          const problem = dataModelValueProblem(field, cell);
          if (problem) return bad(`${at}.${field.name}`, `seed value ${problem}.`);
        }
        if (field.unique) {
          const seen = uniqueSeen.get(field.name) ?? new Set<string>();
          const key = JSON.stringify(cell);
          if (seen.has(key))
            return bad(
              `${at}.${field.name}`,
              `duplicate seeded value for unique field "${field.name}".`,
            );
          seen.add(key);
          uniqueSeen.set(field.name, seen);
        }
      }
    }
  }
  if (value.access !== undefined) {
    const problem = accessProblem(value.access, entities as unknown as SystemEntity[]);
    if (problem) return problem;
  }
  return { ok: true, value: value as unknown as SystemDataModel };
};

/** What a rule in prose can name as the thing that enforces it: `entity.rule_id`, or `access`. */
export const enforcementTargets = (model: SystemDataModel): readonly string[] => [
  ...model.entities.flatMap(({ name, invariants }) => invariants.map(({ id }) => `${name}.${id}`)),
  ...(model.access === undefined ? [] : ['access']),
];
