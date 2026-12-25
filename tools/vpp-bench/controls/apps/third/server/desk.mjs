/** What the desk keeps and what it refuses. It knows nothing of HTTP or of files. */
export class Refusal extends Error {
  constructor(status, title) {
    super(title);
    this.status = status;
  }
}
const refuse = (title, status = 422) => {
  throw new Refusal(status, title);
};

const CLOCK = /^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
const MONEY = /^-?\d+(\.\d{1,2})?$/;
const real = (text) => new Date(text).getTime() > 0;
/** Turns what was sent into what is kept, or says what is wrong with it. */
const readers = {
  text(field, value) {
    if (typeof value !== 'string') refuse(`${field.title}: please send text`);
    if (field.required && !/\S/.test(value)) refuse(`${field.title}: please fill this in`);
    if (value.length > field.maxLength)
      refuse(`${field.title}: ${field.maxLength} characters are the limit`);
    return value;
  },
  // Money is text in this API, so that no part of a cent is lost.
  number(field, value) {
    if (typeof value !== 'string' || !MONEY.test(value))
      refuse(`${field.title}: please send an amount such as 12.50`);
    return readers.size(field, Number(value)).toFixed(2);
  },
  integer(field, value) {
    if (!Number.isInteger(value)) refuse(`${field.title}: whole numbers only`);
    return readers.size(field, value);
  },
  size(field, value) {
    if (value < field.min || value <= field.above) refuse(`${field.title}: that is too little`);
    if (value > field.max) refuse(`${field.title}: that is too much`);
    return value;
  },
  choice(field, value) {
    if (!field.values.includes(value))
      refuse(`${field.title}: choose ${field.values.join(' or ')}`);
    return value;
  },
  date(field, value) {
    if (!DAY.test(value) || !real(value)) refuse(`${field.title}: please send a day`);
    return value;
  },
  moment(field, value) {
    if (!CLOCK.test(value) || !real(value)) refuse(`${field.title}: please send a day and a time`);
    return value;
  },
};
const minutes = (from, to) => (new Date(to) - new Date(from)) / 60_000;

export class Desk {
  #things;
  #journal;
  #rows = new Map();
  #count = 0;

  constructor(things, journal) {
    this.#things = things;
    this.#journal = journal;
    for (const event of journal.entries) this.#apply(event);
  }
  #apply({ kind, id, owner, now }) {
    this.#count = Math.max(this.#count, Number(id.split('-')[1]));
    if (now === null) this.#rows.delete(id);
    else this.#rows.set(id, { kind, id, owner, now });
  }
  /** One line in the journal is one change, so a withdrawal and its effect are written as one. */
  #commit(events) {
    this.#journal.append({ events });
    for (const event of events) this.#apply(event);
  }
  static unfold(entries) {
    return entries.flatMap(({ events }) => events);
  }

  all(thing, owner) {
    return [...this.#rows.values()].filter(
      (row) => row.kind === thing.plural && (owner === undefined || row.owner === owner),
    );
  }
  one(thing, id, owner) {
    const row = this.#rows.get(id);
    if (row?.kind !== thing.plural || (owner !== undefined && row.owner !== owner))
      refuse('There is nothing at this address', 404);
    return row;
  }
  show = ({ id, now }) => ({ id, ...now });

  #check(thing, next, before, owner) {
    const now = {};
    for (const field of thing.fields) {
      const value = next[field.name];
      if (value === undefined || value === null) {
        if (field.required) refuse(`${field.title}: please fill this in`);
        now[field.name] = null;
      } else if (field.type === 'link') {
        const parent = this.#rows.get(value);
        if (parent?.kind !== field.to || (owner !== undefined && parent.owner !== owner))
          refuse(`${field.title}: nobody knows this one`);
        now[field.name] = value;
      } else now[field.name] = readers[field.type](field, value);
    }
    const others = this.all(thing, owner).filter(({ id }) => id !== before?.id);
    for (const rule of thing.rules)
      switch (rule.kind) {
        case 'unique':
          if (others.some((row) => rule.fields.every((name) => row.now[name] === now[name])))
            refuse(rule.message, 409);
          break;
        case 'order':
          if (!(new Date(now[rule.right]) > new Date(now[rule.left]))) refuse(rule.message);
          break;
        case 'weekday':
          if (new Date(now[rule.field]).getUTCDay() !== 1) refuse(rule.message);
          break;
        case 'lasting': {
          const length = minutes(now[rule.left], now[rule.right]);
          if (length < rule.min || length > rule.max) refuse(rule.message);
          break;
        }
        case 'overlap': {
          const counts = (row) => !rule.free || row[rule.free.field] !== rule.free.value;
          const clash = others.some(
            (row) =>
              row.now[rule.scope] === now[rule.scope] &&
              counts(row.now) &&
              minutes(row.now[rule.start], now[rule.end]) > 0 &&
              minutes(now[rule.start], row.now[rule.end]) > 0,
          );
          if (counts(now) && clash) refuse(rule.message, 409);
          break;
        }
        case 'flow': {
          const [from, to] = [before?.now[rule.field], now[rule.field]];
          if (before && from !== to && !rule.allowed.some(([a, b]) => a === from && b === to))
            refuse(rule.message, 409);
          break;
        }
      }
    return now;
  }

  add(thing, sent, owner) {
    const next = { ...sent };
    // A status is not something one can choose for a new record.
    for (const field of thing.fields)
      if (field.default !== undefined) next[field.name] = field.default;
    const now = this.#check(thing, next, undefined, owner);
    if (thing.rules.some(({ kind }) => kind === 'revision')) now[this.revision(thing)] = 1;
    const id = `${thing.name[0]}-${this.#count + 1}`;
    const events = [{ kind: thing.plural, id, owner, now }];
    const taking = thing.rules.find(({ kind }) => kind === 'take');
    if (taking) {
      const from = this.#rows.get(now[taking.link]);
      const left = from.now[taking.level] - now[taking.amount];
      if (left < 0) refuse(taking.message, 409);
      events.push({ ...from, now: { ...from.now, [taking.level]: left } });
    }
    this.#commit(events);
    return this.show(this.#rows.get(id));
  }
  revision = (thing) => thing.rules.find(({ kind }) => kind === 'revision')?.field;

  change(thing, id, sent, owner) {
    const before = this.one(thing, id, owner);
    if (thing.rules.some(({ kind }) => kind === 'take'))
      refuse('What was taken was taken. Add another one instead.', 409);
    const counter = this.revision(thing);
    if (counter !== undefined && sent[counter] !== before.now[counter])
      refuse(thing.rules.find(({ kind }) => kind === 'revision').message, 409);
    const now = this.#check(thing, { ...before.now, ...sent }, before, owner);
    if (counter !== undefined) now[counter] = before.now[counter] + 1;
    this.#commit([{ ...before, now }]);
    return this.show(this.#rows.get(id));
  }
  drop(thing, id, owner) {
    const row = this.one(thing, id, owner);
    for (const other of this.#things)
      for (const { name, to } of other.fields)
        if (to === thing.plural && this.all(other, owner).some(({ now }) => now[name] === id))
          refuse(`Something in ${other.plural} still needs it`, 409);
    this.#commit([{ ...row, now: null }]);
  }
}
