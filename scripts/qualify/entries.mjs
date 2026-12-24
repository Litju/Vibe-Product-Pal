/** Far from the days the API checks use on the same app. */
const FIRST_DAY = Date.UTC(2061, 0, 1, 8);
const DAY = 86_400_000;
const HOUR = 3_600_000;

/** Pairs of fields where the first has to be less than the second. */
const pairsOf = (entity) =>
  (entity.invariants ?? []).flatMap((rule) =>
    rule.kind === 'ordered'
      ? [[rule.left, rule.right]]
      : rule.kind === 'no-overlap'
        ? [[rule.start, rule.end]]
        : [],
  );

/** The fields with every smaller one before the larger, otherwise as they are declared. */
const inOrder = (entity, pairs) => {
  const left = [...entity.fields];
  const sorted = [];
  while (left.length > 0) {
    const free = left.findIndex(
      ({ name }) =>
        !pairs.some(([less, more]) => more === name && left.some((field) => field.name === less)),
    );
    sorted.push(...left.splice(Math.max(free, 0), 1));
  }
  return sorted;
};

/** Numbers within their limits, each pair in order. A narrow range gets smaller steps. */
const numbersFor = (sorted, pairs) => {
  const fields = sorted.filter(({ type }) => type === 'integer' || type === 'number');
  const known = new Map(fields.map((field) => [field.name, field]));
  const links = pairs.filter(([less, more]) => known.has(less) && known.has(more));
  let values = new Map();
  for (const step of [1, 0.1, 0.01]) {
    const wide = (field) => (field.type === 'integer' ? 1 : step);
    const most = new Map();
    for (const field of [...fields].reverse())
      most.set(
        field.name,
        Math.min(
          field.max ?? Infinity,
          ...links
            .filter(([less]) => less === field.name)
            .map(([, more]) => most.get(more) - wide(known.get(more))),
        ),
      );
    values = new Map();
    for (const field of fields) {
      const wanted = Math.min(Math.max(field.min ?? -Infinity, 2), most.get(field.name));
      const above = links
        .filter(([, more]) => more === field.name)
        .map(([less]) => values.get(less) + wide(field));
      values.set(field.name, Number(Math.max(wanted, ...above).toFixed(2)));
    }
    const fits = fields.every(({ name, min, max }) => {
      const value = values.get(name);
      return value >= (min ?? -Infinity) && value <= (max ?? Infinity);
    });
    if (fits) break;
  }
  return values;
};

/** A reference that a rule counts by needs a row of its own: an older one may be used up. */
export const needsOwnParent = (entity, field) =>
  field.type === 'reference' &&
  (field.unique === true ||
    (entity.invariants ?? []).some((rule) =>
      [...(rule.scope ?? []), ...(rule.kind === 'unique-together' ? rule.fields : [])].includes(
        field.name,
      ),
    ));

/**
 * What a person could enter in each field, and what the API must then hold. The values keep the
 * rules of the plan whatever order the fields are declared in. A boolean is left alone.
 */
export const entriesFor = (entity, turn, tag, parents = new Map()) => {
  const pairs = pairsOf(entity);
  const sorted = inOrder(entity, pairs);
  const numbers = numbersFor(sorted, pairs);
  const chosen = (value) => value !== null && value !== undefined;
  return entity.fields.flatMap((field, index) => {
    const place = sorted.indexOf(field);
    const entry = (() => {
      switch (field.type) {
        case 'text': {
          const text = `Browser ${tag} ${turn}-${index}`.slice(-(field.maxLength ?? 60)).trim();
          return { enter: text, holds: (value) => value === text, shows: text };
        }
        case 'integer':
        case 'number': {
          const number = numbers.get(field.name);
          return { enter: String(number), holds: (value) => value === number };
        }
        case 'date': {
          const day = new Date(FIRST_DAY + (turn * 40 + place) * DAY).toISOString().slice(0, 10);
          return { enter: day, holds: (value) => value === day };
        }
        case 'datetime': {
          const at = new Date(FIRST_DAY + turn * 40 * DAY + place * HOUR).toISOString();
          // A person types a local time, and where the page runs decides which moment that is.
          return { enter: at.slice(0, 16), holds: (value) => Number.isFinite(Date.parse(value)) };
        }
        case 'enum': {
          const flow = (entity.invariants ?? []).find(
            (rule) => rule.kind === 'transitions' && rule.field === field.name,
          );
          return { choose: field.defaultValue ?? flow?.initial ?? '', holds: chosen };
        }
        case 'reference':
          return { choose: String(parents.get(field.name) ?? ''), holds: chosen };
        default:
          return null;
      }
    })();
    return entry === null ? [] : [{ field, ...entry }];
  });
};
