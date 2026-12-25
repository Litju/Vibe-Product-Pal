import { blankAsNull, contradiction } from './rule-support';
import { newAccessProblem } from './system-access';
import {
  parseSystemDataModel,
  type DataModelResult,
  type EntityInvariant,
  type EnumCondition,
  type SystemDataModel,
  type SystemEntity,
} from './system-data-model';

type Value = string | number | boolean | null;
type Row = Readonly<Record<string, Value>>;

/** The seed rows as the database holds them: defaults filled in, and nothing as null. */
const storedRows = (entity: SystemEntity): readonly Row[] => {
  const blanks = blankAsNull(entity);
  return (entity.seed ?? []).map((row) =>
    Object.fromEntries(
      entity.fields.map((field) => {
        const value = row[field.name] ?? field.defaultValue ?? null;
        const blank = blanks.includes(field) && typeof value === 'string' && value.trim() === '';
        return [field.name, blank ? null : value];
      }),
    ),
  );
};

/** One value for one moment, however its datetime is written. */
const comparable = (entity: SystemEntity, name: string, value: Value): Value =>
  typeof value === 'string' && entity.fields.find((it) => it.name === name)?.type === 'datetime'
    ? Date.parse(value)
    : value;

const isBefore = (left: Value, right: Value): boolean =>
  left !== null && right !== null && left < right;

const holds = (row: Row, condition: EnumCondition | undefined): boolean =>
  condition !== undefined && condition.values.includes(row[condition.field] as string);

/** The states a row can have: the first one and all that the allowed steps lead to. */
const reachable = (rule: Extract<EntityInvariant, { readonly kind: 'transitions' }>): string[] => {
  const states = [rule.initial];
  for (const state of states)
    for (const { from, to } of rule.allowed)
      if (from === state && !states.includes(to)) states.push(to);
  return states;
};

/** What is wrong with row `index`, next to the rows before it, or null. */
const broken = (
  entity: SystemEntity,
  rule: EntityInvariant,
  rows: readonly Row[],
  index: number,
): string | null => {
  const row = rows[index]!;
  const at = (it: Row, name: string): Value => comparable(entity, name, it[name] ?? null);
  const alike = (names: readonly string[]) => (other: Row) =>
    names.every((name) => at(other, name) === at(row, name));
  const earlier = rows.slice(0, index);
  const positionOf = (other: Row): number => rows.indexOf(other) + 1;
  switch (rule.kind) {
    case 'unique-together': {
      const twin = earlier.find(alike(rule.fields));
      return twin === undefined
        ? null
        : `it has the same ${rule.fields.join(', ')} as seed row ${positionOf(twin)}`;
    }
    case 'ordered': {
      const [left, right] = [at(row, rule.left), at(row, rule.right)];
      return left === null || right === null || isBefore(left, right)
        ? null
        : `"${rule.left}" must come before "${rule.right}"`;
    }
    case 'no-overlap': {
      const [start, end] = [at(row, rule.start), at(row, rule.end)];
      if (start === null || end === null) return null;
      if (!isBefore(start, end)) return `"${rule.start}" must come before "${rule.end}"`;
      if (holds(row, rule.ignoreWhen)) return null;
      const clash = earlier.find(
        (other) =>
          !holds(other, rule.ignoreWhen) &&
          alike(rule.scope)(other) &&
          isBefore(at(other, rule.start), end) &&
          isBefore(start, at(other, rule.end)),
      );
      return clash === undefined ? null : `it overlaps seed row ${positionOf(clash)}`;
    }
    case 'transitions': {
      const states = reachable(rule);
      const state = row[rule.field] ?? null;
      return states.includes(state as string)
        ? null
        : `no row can get to ${rule.field} ${JSON.stringify(state)}. Use ${states.join(' or ')}`;
    }
    case 'required-when': {
      const value = row[rule.field] ?? null;
      const missing = value === null || (typeof value === 'string' && value.trim() === '');
      return missing && holds(row, rule.when)
        ? `"${rule.field}" must be filled in while ${rule.when.field} is "${String(row[rule.when.field])}"`
        : null;
    }
    case 'limit': {
      if (holds(row, rule.ignoreWhen)) return null;
      const counted = earlier.filter(
        (other) => !holds(other, rule.ignoreWhen) && alike(rule.scope)(other),
      );
      return counted.length < rule.max
        ? null
        : `only ${rule.max} may share the same ${rule.scope.join(', ')}, and seed rows ${counted.map(positionOf).join(', ')} do already`;
    }
    // A closed row is a sound example: the rule speaks of changing it.
    case 'locked-when':
      return null;
  }
};

/** The first seed row that the app itself would refuse, or null. The model must have been parsed. */
export const seedRuleProblem = (
  model: SystemDataModel,
): { readonly path: string; readonly message: string } | null => {
  for (const [entityIndex, entity] of model.entities.entries()) {
    const rows = storedRows(entity);
    for (const [index, row] of rows.entries()) {
      const path = `dataModel.entities[${entityIndex}].seed[${index}]`;
      const name = `Seed row ${index + 1} of "${entity.name}"`;
      for (const field of entity.fields) {
        const value = row[field.name];
        if (field.required && typeof value === 'string' && value.trim() === '')
          return {
            path: `${path}.${field.name}`,
            message: `${name} leaves the required field "${field.name}" blank.`,
          };
      }
      for (const rule of entity.invariants) {
        const problem = broken(entity, rule, rows, index);
        if (problem !== null)
          return { path, message: `${name} breaks the rule "${rule.id}": ${problem}.` };
      }
    }
  }
  return null;
};

/**
 * Parses a data model that is being written now. Its seed rows go into the database directly, so
 * they are held to the model's own rules here. Rules that no row can keep, and access rules that a
 * child entity would undo, are refused too. A saved model is read with parseSystemDataModel,
 * which does not look at this: a project saved before the check existed must still open.
 */
export const parseNewSystemDataModel = (value: unknown): DataModelResult => {
  const parsed = parseSystemDataModel(value);
  if (!parsed.ok) return parsed;
  for (const [index, entity] of parsed.value.entities.entries()) {
    const message = contradiction(entity);
    if (message !== null)
      return { ok: false, path: `dataModel.entities[${index}].invariants`, message };
  }
  const problem = newAccessProblem(parsed.value) ?? seedRuleProblem(parsed.value);
  return problem === null ? parsed : { ok: false, ...problem };
};
