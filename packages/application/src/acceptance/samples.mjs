/**
 * Valid values for the entities of a plan, worked out from its rules alone: what comes first, what
 * must differ, how many there may be and which state a row starts in.
 */
const DAY = 86400000;
const HOUR = 3600000;
const INT_MAX = 2147483647;
/** How far apart ordered values are kept, so that a check has room between them. */
const GAP = 4;

/** The plan leaves no way to try something. That says nothing about the app. */
export class Uncovered extends Error {
  uncovered = true;
}
export const uncovered = (message) => {
  throw new Uncovered(message);
};
const failure = (message) => {
  throw new Error(message);
};

const rulesOf = (entity, kind) =>
  (entity.invariants ?? []).filter((rule) => kind === undefined || rule.kind === kind);
export const fieldOf = (entity, name) => entity.fields.find((field) => field.name === name);
export const flowOf = (entity, name) =>
  rulesOf(entity, 'transitions').find(({ field }) => field === name);
export const pick = (row, names) => Object.fromEntries(names.map((name) => [name, row[name]]));

// --- fields that have an order --------------------------------------------

const TEMPORAL = ['date', 'datetime'];
const isLine = ({ type }) => [...TEMPORAL, 'integer', 'number'].includes(type);

/** Where a value lies on its line: days, hours or the number itself. */
export const positionOf = (field, value) =>
  field.type === 'date'
    ? Date.parse(`${value}T00:00:00.000Z`) / DAY
    : field.type === 'datetime'
      ? Date.parse(value) / HOUR
      : Number(value);
export const valueAt = (field, position) =>
  field.type === 'date'
    ? new Date(Math.round(position) * DAY).toISOString().slice(0, 10)
    : field.type === 'datetime'
      ? new Date(Math.round(position * HOUR)).toISOString()
      : position;

/** The part of the line samples are taken from. It is narrower than the plan when that is open. */
export const rangeOf = (field) => {
  if (TEMPORAL.includes(field.type)) return { low: -Infinity, high: Infinity };
  const { min, max } = field;
  let low = min ?? (max !== undefined && max < 1000 ? max - 1000 : 1);
  const high =
    max ?? (field.type === 'integer' && low <= INT_MAX ? Math.min(low + 1e6, INT_MAX) : low + 1e6);
  if (Math.ceil(low) <= high) low = Math.ceil(low);
  return { low, high };
};

/** The smallest step between two samples of these fields. */
export const unitOf = (fields) => {
  if (fields.some(({ type }) => type !== 'number')) return 1;
  const width = Math.min(...fields.map(rangeOf).map(({ low, high }) => high - low));
  let unit = 1;
  while (width / unit < 64 && unit > 2 ** -20) unit /= 2;
  return unit;
};

const edgesOf = (entity) => [
  ...rulesOf(entity, 'ordered').map(({ left, right }) => [left, right]),
  ...rulesOf(entity, 'no-overlap').map(({ start, end }) => [start, end]),
];

/** These fields and every one whose value has to come before or after theirs. */
export const linkedWith = (entity, names) => {
  const out = [...names];
  for (const name of out)
    for (const edge of edgesOf(entity))
      if (edge.includes(name)) out.push(...edge.filter((other) => !out.includes(other)));
  return out;
};

/** The first of these fields comes first. Declaration order decides where no rule does. */
const inOrder = (fields, edges) => {
  const left = [...fields];
  const out = [];
  while (left.length > 0) {
    const free = left.findIndex(
      ({ name }) => !edges.some(([a, b]) => b === name && left.some((other) => other.name === a)),
    );
    out.push(...left.splice(Math.max(free, 0), 1));
  }
  return out;
};

/** Fields that are placed together: all days, all times, and the numbers a rule connects. */
const lineGroups = (entity, names) => {
  const fields = entity.fields.filter((field) => isLine(field) && names.has(field.name));
  const edges = edgesOf(entity).filter(([a, b]) => names.has(a) && names.has(b));
  const groups = TEMPORAL.map((type) => fields.filter((field) => field.type === type));
  const numbers = new Set(fields.filter(({ type }) => !TEMPORAL.includes(type)));
  for (const first of numbers) {
    const group = [first];
    for (const { name } of group)
      for (const edge of edges)
        if (edge.includes(name))
          for (const field of numbers)
            if (edge.includes(field.name) && !group.includes(field)) group.push(field);
    group.forEach((field) => numbers.delete(field));
    groups.push(entity.fields.filter((field) => group.includes(field)));
  }
  return groups
    .filter((group) => group.length > 0)
    .map((group) => ({ fields: inOrder(group, edges), edges }));
};

/**
 * A value for every field with an order, so that each `ordered` rule holds next to the values in
 * `fixed`. Two slots give two different rows, and ranges that do not touch.
 */
const arrange = (entity, names, slot, fixed = {}, { gap = GAP, every = false } = {}) => {
  const out = {};
  const held = (name) => fixed[name] !== undefined && fixed[name] !== null;
  const all = new Set([...names, ...Object.keys(fixed).filter(held)]);
  let before = 1;
  for (const [index, { fields, edges }] of lineGroups(entity, all).entries()) {
    const temporal = TEMPORAL.includes(fields[0].type);
    const unit = unitOf(fields);
    const smaller = [gap, 2, 1, ...(fields[0].type === 'datetime' ? [0.5, 0.25] : [])];
    const ahead = (name) =>
      fields.filter((field) => edges.some(([a, b]) => a === field.name && b === name));
    const behind = (name) =>
      fields.filter((field) => edges.some(([a, b]) => a === name && b === field.name));
    let placed = new Map();
    let places = 1;
    for (const size of smaller.filter((size) => size <= gap)) {
      const step = size * unit;
      const standard = new Map();
      if (temporal) {
        const [day, span] =
          fields[0].type === 'date'
            ? [Date.UTC(2032, 0, 1) / DAY, Math.max(10, (fields.length + 1) * GAP)]
            : [Date.UTC(2040, 0, 1, 8) / HOUR, Math.max(24, (fields.length + 1) * GAP)];
        fields.forEach(({ name }, at) => standard.set(name, day + slot * span + at * step));
      } else {
        const early = new Map();
        const late = new Map();
        for (const field of fields)
          early.set(
            field.name,
            Math.max(
              rangeOf(field).low,
              ...ahead(field.name).map(({ name }) => (early.get(name) ?? -Infinity) + step),
            ),
          );
        for (const field of fields.toReversed())
          late.set(
            field.name,
            Math.min(
              rangeOf(field).high,
              ...behind(field.name).map(({ name }) => (late.get(name) ?? Infinity) - step),
            ),
          );
        const room = Math.min(...fields.map(({ name }) => late.get(name) - early.get(name)));
        places = Math.max(1, Math.floor(room / (fields.length * step)) + 1);
        const turn = every ? Math.floor(slot / before) : slot + index;
        for (const { name } of fields)
          standard.set(name, early.get(name) + (turn % places) * fields.length * step);
      }
      const most = new Map();
      for (const field of fields.toReversed())
        most.set(
          field.name,
          held(field.name)
            ? positionOf(field, fixed[field.name])
            : Math.min(
                rangeOf(field).high,
                ...behind(field.name).map(({ name }) => (most.get(name) ?? Infinity) - step),
              ),
        );
      placed = new Map();
      let fits = true;
      for (const field of fields) {
        const least = Math.max(
          rangeOf(field).low,
          ...ahead(field.name).map(({ name }) => (placed.get(name) ?? -Infinity) + step),
        );
        fits &&= held(field.name) || least <= most.get(field.name);
        placed.set(
          field.name,
          held(field.name)
            ? most.get(field.name)
            : Math.min(Math.max(standard.get(field.name), least), most.get(field.name)),
        );
      }
      if (fits) break;
    }
    before *= places;
    for (const field of fields)
      if (names.has(field.name) && !held(field.name))
        out[field.name] = valueAt(field, placed.get(field.name));
  }
  return out;
};

// --- states ---------------------------------------------------------------

/** The steps from one state to the first of the wanted ones, that one included. */
export const wayFrom = (entity, stateField, from, wanted) => {
  const flow = flowOf(entity, stateField);
  if (wanted.includes(from)) return [];
  if (flow === undefined) return [wanted[0]];
  const ways = [[from]];
  const seen = new Set([from]);
  for (const way of ways)
    for (const edge of flow.allowed) {
      if (edge.from !== way.at(-1) || seen.has(edge.to)) continue;
      if (wanted.includes(edge.to)) return [...way.slice(1), edge.to];
      seen.add(edge.to);
      ways.push([...way, edge.to]);
    }
  return uncovered(
    `the plan has no way for a ${entity.name} from ${from} to ${wanted.join(' or ')}`,
  );
};

/** The fields a state needs next to it. Given the row, they also keep the order of its values. */
const neededWith = (entity, stateField, value, row) => {
  const fields = rulesOf(entity, 'required-when')
    .filter((rule) => rule.when.field === stateField && rule.when.values.includes(value))
    .map((rule) => fieldOf(entity, rule.field));
  const names = new Set(fields.map(({ name }) => name));
  const placed =
    row === undefined
      ? {}
      : arrange(
          entity,
          names,
          0,
          Object.fromEntries(Object.entries(row).filter(([name]) => !names.has(name))),
        );
  return Object.fromEntries(
    fields.map((field) => {
      const first = rulesOf(entity, 'ordered').some(({ left }) => left === field.name);
      // Without the row, a value that comes first is as early as it can be and any other as late.
      const day = first ? '2002-02-02' : '2942-02-02';
      const { low, high } = rangeOf(field);
      const samples = {
        text: 'Given by the evaluator'.slice(0, field.maxLength ?? 60).trim(),
        boolean: true,
        date: day,
        datetime: `${day}T08:00:00.000Z`,
        enum: field.values?.[0],
        integer: first ? low : high,
        number: first ? low : high,
      };
      return [field.name, placed[field.name] ?? samples[field.type]];
    }),
  );
};
/** A change to a state, with whatever that state makes necessary. */
export const stateChange = (entity, stateField, value, row) => ({
  [stateField]: value,
  ...neededWith(entity, stateField, value, row),
});

// --- what the plan says about a row next to others --------------------------

export const isEmpty = (field, value) =>
  value === undefined || value === null || (field.type === 'text' && String(value).trim() === '');
/** Values that count as one get one key. Leaving a field out, null and blank text are the same. */
const keyOf = (field, value) =>
  isEmpty(field, value) ? null : field.type === 'datetime' ? positionOf(field, value) : value;

/** The value a field has in a new row that does not name it. */
const startValue = (entity, field) =>
  flowOf(entity, field.name)?.initial ?? field.defaultValue ?? null;
/** The row a body makes, as far as the plan says. */
export const rowFrom = (entity, body) =>
  Object.fromEntries(
    entity.fields.map((field) => [
      field.name,
      body[field.name] === undefined ? startValue(entity, field) : body[field.name],
    ]),
  );
export const counts = (rule, row) =>
  rule.ignoreWhen === undefined || !rule.ignoreWhen.values.includes(row[rule.ignoreWhen.field]);

/** Whether a rule closes the row: nothing else about it changes, and it stays. */
export const isLocked = (entity, row) =>
  rulesOf(entity, 'locked-when').some(({ when }) => when.values.includes(row[when.field]));

const sameBy = (entity, names, a, b) =>
  names.every((name) => {
    const field = fieldOf(entity, name);
    return keyOf(field, a[name]) === keyOf(field, b[name]);
  });

/** The rules and limits of the plan a row does not keep: `field:x`, `unique:x` or the id of a rule. */
export const broken = (entity, row, others) => {
  const out = [];
  const known = (name) => !isEmpty(fieldOf(entity, name), row[name]);
  const at = (name, of = row) => positionOf(fieldOf(entity, name), of[name]);
  for (const field of entity.fields) {
    const value = row[field.name];
    if (typeof value === 'number' && (value < (field.min ?? value) || value > (field.max ?? value)))
      out.push(`field:${field.name}`);
    if (
      field.unique &&
      known(field.name) &&
      others.some((other) => sameBy(entity, [field.name], row, other))
    )
      out.push(`unique:${field.name}`);
  }
  for (const rule of rulesOf(entity)) {
    const { kind } = rule;
    let kept = true;
    if (kind === 'ordered')
      kept = !known(rule.left) || !known(rule.right) || at(rule.left) < at(rule.right);
    else if (kind === 'unique-together')
      kept = !others.some((other) => sameBy(entity, rule.fields, row, other));
    else if (kind === 'required-when')
      kept = !rule.when.values.includes(row[rule.when.field]) || known(rule.field);
    else if (kind === 'no-overlap' && known(rule.start) && known(rule.end))
      kept =
        at(rule.start) < at(rule.end) &&
        (!counts(rule, row) ||
          !others.some(
            (other) =>
              counts(rule, other) &&
              sameBy(entity, rule.scope, row, other) &&
              at(rule.start, other) < at(rule.end) &&
              at(rule.end, other) > at(rule.start),
          ));
    else if (kind === 'limit' && counts(rule, row))
      kept =
        others.filter((other) => counts(rule, other) && sameBy(entity, rule.scope, row, other))
          .length < rule.max;
    if (!kept) out.push(rule.id);
  }
  return out;
};

// --- samples ----------------------------------------------------------------

/** Values of an enum that change what a rule makes of a row, so no sample has them by chance. */
const specialValues = (entity, name) =>
  rulesOf(entity)
    .flatMap(({ ignoreWhen, when }) => [ignoreWhen, when])
    .flatMap((condition) => (condition?.field === name ? condition.values : []));

/** The row of an entity, or null when it is gone. Undefined when the app has no way to ask. */
export const look = async (client, entity, id) => {
  if (entity.operations.includes('read')) {
    const reply = await client('GET', `/api/${entity.plural}/${id}`);
    if (reply.status === 200) return reply.json;
    return reply.status === 404
      ? null
      : failure(`reading ${entity.name} ${id} answered ${reply.status}`);
  }
  if (!entity.operations.includes('list')) return undefined;
  const { items } = await listAll(client, entity);
  return items.find((row) => row.id === id) ?? null;
};

/** Every row of a list, page by page. */
export const listAll = async (client, entity, query = '') => {
  const items = [];
  for (let page = 0; page < 25; page += 1) {
    const path = `/api/${entity.plural}?limit=200&offset=${items.length}${query}`;
    const { status, json } = await client('GET', path);
    if (status !== 200) failure(`listing ${entity.plural} answered ${status}`);
    if (!Array.isArray(json?.items) || typeof json?.total !== 'number')
      failure(`the list of ${entity.plural} must return items and total`);
    items.push(...json.items);
    if (json.items.length === 0 || items.length >= json.total) return { items, total: json.total };
  }
  return failure(`the list of ${entity.plural} does not end`);
};

/** Builds valid bodies from field definitions, creating referenced parents first. */
export class Sampler {
  constructor(client, entities, tag) {
    this.entities = entities;
    this.tag = tag;
    this.slot = 0;
    /** The rows the app has said there are, by entity and id. */
    this.known = new Map(entities.map(({ name }) => [name, new Map()]));
    this.mine = new Map(entities.map(({ name }) => [name, new Set()]));
    /** Bodies given out. They may have been sent through another client. */
    this.issued = new Map(entities.map(({ name }) => [name, []]));
    /** Rows that may not be deleted to make room, or null when none may be. */
    this.keep = null;
    this.client = async (method, path, options) => {
      const reply = await client(method, path, options);
      this.note(method, path, reply);
      return reply;
    };
  }

  /** Keeps account of the rows that must exist after an answer. */
  note(method, path, { status, json }) {
    const [, plural, id] = /^\/api\/([a-z0-9_]+)(?:\/(\d+))?$/u.exec(path) ?? [];
    const entity = this.entities.find((candidate) => candidate.plural === plural);
    if (entity === undefined) return;
    if (method === 'POST' && status === 201 && json?.id !== undefined) {
      this.known.get(entity.name).set(json.id, json);
      this.mine.get(entity.name).add(json.id);
      this.keep?.add(`${entity.name}:${json.id}`);
    }
    if (method === 'PATCH' && status === 200 && json?.id !== undefined)
      this.known.get(entity.name).set(json.id, json);
    if (method === 'DELETE' && status === 204) this.forget(entity.name, Number(id));
  }

  /** A row removed on purpose is no longer expected to exist, nor are the rows that go with it. */
  forget(entityName, id) {
    if (!this.known.get(entityName).delete(id)) return;
    this.mine.get(entityName).delete(id);
    for (const child of this.entities)
      for (const field of child.fields)
        if (field.references === entityName && field.onDelete === 'cascade')
          for (const row of [...this.known.get(child.name).values()])
            if (row[field.name] === id) this.forget(child.name, row.id);
  }

  /** The rows this sampler made and that must still exist. */
  created(entityName) {
    return [...this.mine.get(entityName)].map((id) => this.known.get(entityName).get(id));
  }

  /** Learns which rows are there already. A list that does not work is for the checks to judge. */
  async learn(entity) {
    const rows = this.known.get(entity.name);
    const { operations, seed = [] } = entity;
    try {
      if (operations.includes('list'))
        for (const row of (await listAll(this.client, entity)).items) rows.set(row.id, row);
      else if (operations.includes('read'))
        for (let id = 1; id <= seed.length; id += 1) {
          const row = await look(this.client, entity, id);
          if (row !== null) rows.set(id, row);
        }
    } catch {
      return;
    }
  }

  entity(name) {
    return (
      this.entities.find((candidate) => candidate.name === name) ??
      failure(`spec has no entity ${name}`)
    );
  }

  /** Rows of the app that a rule can compare a new one with. */
  others(entity, selfId) {
    return [...this.known.get(entity.name).values()].filter(({ id }) => id !== selfId);
  }

  text(field, slot) {
    const most = field.maxLength ?? 60;
    const tail = ` ${this.tag}-${slot}`;
    if (most < tail.length) return slot.toString(36).slice(-most);
    // The end is what makes it unique, so a short field loses the beginning.
    return (field.label.slice(0, most - tail.length) + tail).trim();
  }

  /** Values without an order to choose from, the usual one first. */
  choices(entity, field, differ) {
    if (field.type === 'boolean') return [true, false];
    const flow = flowOf(entity, field.name);
    if (flow !== undefined) return [flow.initial];
    const special = specialValues(entity, field.name);
    const plain = field.values.filter((value) => !special.includes(value));
    const usual = field.defaultValue ?? plain[0] ?? field.values[0];
    const rest = Object.hasOwn(differ, field.name) ? field.values : plain;
    return [usual, ...rest.filter((value) => value !== usual)];
  }

  /** One valid value for a field that is not a reference, as a body. */
  sample(entity, field) {
    const { name, type } = field;
    if (type === 'text') return { [name]: this.text(field, this.slot + 1) };
    if (type === 'enum' || type === 'boolean')
      return { [name]: this.choices(entity, field, {})[0] };
    return arrange(entity, new Set([name]), this.slot + 1);
  }

  /** Rows a reference may point to: a new one, or those that exist where none can be added. */
  async parents(entity, field) {
    const parent = this.entity(field.references);
    if (parent.operations.includes('create'))
      try {
        return [(await this.ensure(parent.name)).id];
      } catch (error) {
        if (error.uncovered !== true) throw error;
      }
    if (this.known.get(parent.name).size === 0) await this.learn(parent);
    const ids = [...this.known.get(parent.name).keys()];
    return ids.length > 0
      ? ids
      : uncovered(`${entity.name}.${field.name} needs a ${parent.name}, and none can be added`);
  }

  /** The fields a sample has: what is required, and optional ones a rule compares rows by. */
  names(entity, overrides, fill) {
    const ruled = new Set(rulesOf(entity, 'required-when').map(({ field }) => field));
    const compared = [
      ...edgesOf(entity).flat(),
      ...rulesOf(entity, 'unique-together').flatMap(({ fields }) => fields),
      ...entity.fields.filter(({ unique }) => unique).map(({ name }) => name),
    ].filter(
      (name) =>
        !ruled.has(name) &&
        flowOf(entity, name) === undefined &&
        fieldOf(entity, name).type !== 'reference',
    );
    return new Set(
      entity.fields
        .filter(
          ({ name, required }) =>
            !(name in overrides) &&
            (required || fill === 'all' || fill.includes(name) || compared.includes(name)),
        )
        .map(({ name }) => name),
    );
  }

  /**
   * A body the plan accepts next to every known row. `fill` names optional fields to fill in, or
   * is 'all'; `allow` names rules it is meant to break; `differ` holds values it may not have. An
   * override of undefined leaves the field out.
   */
  async body(entity, overrides = {}, options = {}) {
    const { fill = [], allow = [], differ = {} } = options;
    const names = this.names(entity, overrides, fill);
    const choices = new Map();
    for (const field of entity.fields) {
      if (!names.has(field.name)) continue;
      if (field.type === 'reference')
        try {
          choices.set(field.name, await this.parents(entity, field));
        } catch (error) {
          if (error.uncovered !== true || field.required || fill.includes(field.name)) throw error;
          names.delete(field.name);
        }
      if (field.type === 'enum' || field.type === 'boolean')
        choices.set(field.name, this.choices(entity, field, differ));
    }
    const first = this.slot + 1;
    const compose = (slot, turn, every) => {
      const out = {};
      let rest = turn;
      const line = arrange(entity, names, every ? 0 : slot, overrides, {});
      // Every combination of what there is to choose from, before numbers are varied as well.
      for (const [name, values] of choices) {
        out[name] = values[rest % values.length];
        rest = Math.floor(rest / values.length);
      }
      const lattice = every ? arrange(entity, names, rest, overrides, { gap: 1, every }) : line;
      for (const field of entity.fields) {
        if (!names.has(field.name)) continue;
        if (field.type === 'text') out[field.name] = this.text(field, slot);
        else if (TEMPORAL.includes(field.type))
          out[field.name] = every
            ? arrange(entity, names, slot, overrides)[field.name]
            : line[field.name];
        else if (isLine(field)) out[field.name] = lattice[field.name];
      }
      return {
        ...Object.fromEntries(
          entity.fields.flatMap(({ name }) => (name in out ? [[name, out[name]]] : [])),
        ),
        ...overrides,
      };
    };
    const combinations = [...choices.values()].reduce((all, { length }) => all * length, 1);
    const search = (avoid) => {
      const sound = (body) => {
        const row = rowFrom(entity, body);
        return (
          Object.entries(differ).every(
            ([name, value]) => !sameBy(entity, [name], row, { [name]: value }),
          ) &&
          broken(entity, row, this.others(entity)).every((rule) => allow.includes(rule)) &&
          !broken(entity, row, avoid).some(
            (rule) =>
              !allow.includes(rule) && !rulesOf(entity, 'limit').some(({ id }) => id === rule),
          )
        );
      };
      for (let turn = 0; turn < 24; turn += 1) {
        const body = compose(first + turn, 0, false);
        if (sound(body)) return { body, slot: first + turn };
      }
      for (let turn = 0; turn < Math.min(2000, combinations * 400); turn += 1) {
        const body = compose(first, turn, true);
        if (sound(body)) return { body, slot: first };
      }
      return null;
    };
    const issued = this.issued.get(entity.name);
    let found = search(issued) ?? search([]);
    if (found === null && (await this.makeRoom(entity))) found = search([]);
    if (found === null) {
      // An optional reference can still tell two rows apart.
      const more = rulesOf(entity, 'unique-together')
        .flatMap(({ fields }) => fields)
        .filter((name) => fieldOf(entity, name).type === 'reference')
        .filter((name) => !names.has(name) && !(name in overrides));
      return more.length > 0 && fill !== 'all'
        ? this.body(entity, overrides, { ...options, fill: [...fill, ...more] })
        : uncovered(`the rules of the plan leave no room for another such ${entity.name}`);
    }
    this.slot = Math.max(this.slot, found.slot);
    issued.push(rowFrom(entity, found.body));
    return found.body;
  }

  /** Deletes rows no check needs any more, where the plan allows only so many. */
  async makeRoom(entity) {
    if (this.keep === null || !entity.operations.includes('delete')) return false;
    let removed = false;
    for (const { id } of this.created(entity.name)) {
      if (this.keep.has(`${entity.name}:${id}`)) continue;
      const { status } = await this.client('DELETE', `/api/${entity.plural}/${id}`);
      removed ||= status === 204;
    }
    return removed;
  }

  /** Create one row through the API, or fail. */
  async ensure(entityName, overrides = {}, options = {}) {
    const entity = this.entity(entityName);
    if (!entity.operations.includes('create'))
      uncovered(`the plan gives no way to add a ${entityName}`);
    const sent = await this.body(entity, overrides, options);
    const reply = await this.client('POST', `/api/${entity.plural}`, { body: sent });
    if (reply.status !== 201)
      failure(
        `creating ${entityName} for setup returned ${reply.status}: ${reply.text.slice(0, 200)}`,
      );
    return reply.json;
  }

  /** A row to try something on: a new one, or one that exists where the plan lets nobody add any. */
  async some(entity, { fill = [], except = [], differ = {} } = {}) {
    if (entity.operations.includes('create')) return this.ensure(entity.name, {}, { fill, differ });
    if (this.known.get(entity.name).size === 0) await this.learn(entity);
    const names = fill === 'all' ? [] : fill;
    const row = this.others(entity).find(
      (candidate) =>
        !except.includes(candidate.id) &&
        !isLocked(entity, candidate) &&
        Object.entries(differ).every(
          ([name, value]) => !sameBy(entity, [name], candidate, { [name]: value }),
        ) &&
        names.every((name) => !isEmpty(fieldOf(entity, name), candidate[name])),
    );
    return row ?? uncovered(`no ${entity.name} can be added, and none is there to try it on`);
  }
}
