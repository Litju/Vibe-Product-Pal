import type { EntityField, EntityInvariant, SystemEntity } from './system-data-model';

/** What tests and generators need to know to move a row through its rules. */
type StateRule = Extract<EntityInvariant, { readonly kind: 'required-when' | 'locked-when' }>;

/** A value for a field that the rules of the entity accept next to its other sample values. */
const sampleFor = (entity: SystemEntity, field: EntityField): string | number | boolean => {
  // A date that must come first is early, any other is late.
  const early = entity.invariants.some(
    (rule) => rule.kind === 'ordered' && rule.left === field.name,
  );
  const day = early ? '2001-01-01' : '2039-01-01';
  switch (field.type) {
    case 'text':
      return 'Set by the rule'.slice(0, field.maxLength ?? 60);
    case 'boolean':
      return true;
    case 'date':
      return day;
    case 'datetime':
      return `${day}T09:00:00.000Z`;
    case 'enum':
      return field.values?.[0] ?? '';
    default:
      return Math.min(Math.max(field.min ?? 1, 1), field.max ?? Number.MAX_SAFE_INTEGER);
  }
};

/** The state field set to a value, with every other field that value makes necessary. */
export const changeTo = (
  entity: SystemEntity,
  stateField: string,
  value: string,
  without?: string,
): Readonly<Record<string, string | number | boolean>> => ({
  [stateField]: value,
  ...Object.fromEntries(
    entity.invariants.flatMap((rule) => {
      if (
        rule.kind !== 'required-when' ||
        rule.when.field !== stateField ||
        !rule.when.values.includes(value) ||
        rule.field === without
      )
        return [];
      const field = entity.fields.find(({ name }) => name === rule.field);
      return field === undefined ? [] : [[field.name, sampleFor(entity, field)]];
    }),
  ),
});

/** The shortest allowed way from a new row to one of the values, or null when there is none. */
export const wayTo = (
  entity: SystemEntity,
  stateField: string,
  values: readonly string[],
): readonly string[] | null => {
  const flow = entity.invariants.find(
    (rule) => rule.kind === 'transitions' && rule.field === stateField,
  );
  if (flow?.kind !== 'transitions') return values.length === 0 ? null : [values[0]!];
  const queue: string[][] = [[flow.initial]];
  const seen = new Set([flow.initial]);
  for (const steps of queue)
    for (const { from, to } of flow.allowed) {
      if (from !== steps.at(-1) || seen.has(to)) continue;
      if (values.includes(to)) return [...steps.slice(1), to];
      seen.add(to);
      queue.push([...steps, to]);
    }
  return null;
};

/** The fields by which a rule groups rows, or tells them apart. */
const groupedBy = (rule: EntityInvariant): readonly string[] =>
  rule.kind === 'unique-together'
    ? rule.fields
    : rule.kind === 'limit' || rule.kind === 'no-overlap'
      ? rule.scope
      : [];

/**
 * Optional text that such a rule looks at. Blank text says no more than nothing, so it is stored
 * as null: otherwise "", " " and null would each be a group of their own.
 */
export const blankAsNull = (entity: Pick<SystemEntity, 'fields' | 'invariants'>): EntityField[] =>
  entity.fields.filter(
    ({ name, type, required }) =>
      type === 'text' &&
      !required &&
      entity.invariants.some((rule) => groupedBy(rule).includes(name)),
  );

/** Whether the range of a no-overlap rule has no `ordered` rule to put its start before its end. */
export const unorderedRange = (
  entity: Pick<SystemEntity, 'invariants'>,
  { start, end }: Extract<EntityInvariant, { readonly kind: 'no-overlap' }>,
): boolean =>
  !entity.invariants.some(
    (rule) => rule.kind === 'ordered' && rule.left === start && rule.right === end,
  );

/** Pairs of fields of which the first must come strictly before the second. */
const orderedPairs = (
  entity: Pick<SystemEntity, 'invariants'>,
): readonly { readonly rule: string; readonly left: string; readonly right: string }[] =>
  entity.invariants.flatMap((rule) =>
    rule.kind === 'ordered'
      ? [{ rule: rule.id, left: rule.left, right: rule.right }]
      : rule.kind === 'no-overlap'
        ? [{ rule: rule.id, left: rule.start, right: rule.end }]
        : [],
  );

/** The numbers each numeric field can hold once the rules about order are taken into account. */
export const valueBounds = (
  entity: Pick<SystemEntity, 'fields' | 'invariants'>,
): ReadonlyMap<string, { readonly low: number; readonly high: number }> => {
  const bounds = new Map<string, { step: number; low: number; high: number }>();
  for (const { name, type, min, max } of entity.fields)
    if (type === 'integer')
      bounds.set(name, {
        step: 1,
        low: Math.max(min ?? -2147483648, -2147483648),
        high: Math.min(max ?? 2147483647, 2147483647),
      });
    else if (type === 'number')
      bounds.set(name, { step: 0, low: min ?? -1e15, high: max ?? 1e15 });
  const pairs = orderedPairs(entity);
  for (let pass = 0; pass < pairs.length; pass += 1)
    for (const { left, right } of pairs) {
      const [first, last] = [bounds.get(left), bounds.get(right)];
      if (first === undefined || last === undefined) continue;
      last.low = Math.max(last.low, first.low + first.step);
      first.high = Math.min(first.high, last.high - last.step);
    }
  return new Map([...bounds].map(([name, { low, high }]) => [name, { low, high }]));
};

/** Why no row can ever hold values for these fields together, or null. */
export const contradiction = (
  entity: Pick<SystemEntity, 'fields' | 'invariants'>,
): string | null => {
  const pairs = orderedPairs(entity);
  for (const { rule, left, right } of pairs) {
    const after = [right];
    for (const name of after)
      for (const pair of pairs)
        if (pair.left === name && !after.includes(pair.right)) after.push(pair.right);
    if (after.includes(left))
      return `"${rule}" puts "${left}" before "${right}", and another rule puts it after. No row can keep both.`;
  }
  const bounds = valueBounds(entity);
  for (const { name, type } of entity.fields) {
    const range = bounds.get(name);
    const ruled = pairs.some(({ left, right }) => left === name || right === name);
    if (range === undefined) continue;
    if (range.low > range.high || (type === 'number' && ruled && range.low === range.high))
      return ruled
        ? `the limits of "${name}" leave no value that keeps the rules about its order.`
        : `the limits of "${name}" leave no whole number the database can hold (-2147483648 to 2147483647).`;
  }
  return null;
};

/** The value a new row starts with, when the plan fixes one. */
export const startOf = (entity: Pick<SystemEntity, 'fields' | 'invariants'>, name: string) => {
  const flow = entity.invariants.find((rule) => rule.kind === 'transitions' && rule.field === name);
  return flow?.kind === 'transitions'
    ? flow.initial
    : entity.fields.find((field) => field.name === name)?.defaultValue;
};

/** Why a rule about a state cannot work next to the other rules of its entity, or null. */
export const stateRuleProblem = (
  entity: Pick<SystemEntity, 'name' | 'fields' | 'invariants'>,
  rule: StateRule,
): string | null => {
  const { field, values } = rule.when;
  const start = startOf(entity, field);
  if (typeof start !== 'string')
    return `"${rule.id}" depends on "${field}", so "${field}" needs a transitions rule or a defaultValue: otherwise nobody knows how a new row starts.`;
  if (values.includes(start))
    return `"${rule.id}" would already apply to a new row, because "${field}" starts as "${start}". Leave "${start}" out of when.values.`;
  const clash =
    rule.kind === 'locked-when'
      ? entity.invariants.find(
          (other) =>
            other.kind === 'required-when' &&
            other.when.field === field &&
            other.when.values.some((value) => !values.includes(value)),
        )
      : undefined;
  const exits = entity.invariants.some(
    (other) =>
      other.kind === 'transitions' &&
      other.field === field &&
      other.allowed.every(({ from }) => !values.includes(from)),
  );
  if (clash !== undefined && !exits)
    return `"${rule.id}" lets only "${field}" change while a row is closed, but "${clash.id}" needs another field for a state it could reopen to. Allow no transition out of ${values.join(' or ')}.`;
  if (wayTo(entity as SystemEntity, field, values) === null)
    return `"${rule.id}" can never apply: no allowed transition leads "${field}" to ${values.join(' or ')}.`;
  return null;
};
