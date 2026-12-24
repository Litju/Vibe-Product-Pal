/**
 * Black-box HTTP checks. They see only the served /api/openapi.json, the spec's
 * data model and the responses. They share no code with the generated tests.
 */
import {
  checkReference,
  checkRule,
  checkUnique,
  expectEnvelope,
  overlapRace,
  refused,
  sameValue,
  toolsFor,
} from './rule-checks.mjs';
import {
  broken,
  counts,
  fieldOf,
  flowOf,
  isEmpty,
  isLocked,
  listAll,
  look,
  pick,
  rowFrom,
  Sampler,
  stateChange,
  uncovered,
} from './samples.mjs';

export { Sampler, stateChange };

/** The app is not trusted, so an endless answer must not use up the evaluator's memory. */
const ANSWER_LIMIT = 8 * 1024 * 1024;

const readBounded = async (response) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > ANSWER_LIMIT) throw new Error('the answer is larger than 8 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

const failure = (message) => {
  throw new Error(message);
};

export const counter = () => {
  let count = 0;
  const check = (condition, message) => {
    count += 1;
    if (!condition) failure(message);
  };
  return {
    check,
    equal: (actual, expected, message) =>
      check(
        JSON.stringify(actual) === JSON.stringify(expected),
        `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
      ),
    get count() {
      return count;
    },
  };
};

export const makeClient =
  (base) =>
  async (method, path, { body, raw } = {}) => {
    const headers = {};
    let payload;
    if (raw !== undefined) {
      headers['content-type'] = 'application/json';
      payload = raw;
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(base + path, {
      method,
      headers,
      body: payload,
      // A redirect would let the app send the evaluator to another address on this computer.
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
    const text = await readBounded(response);
    let json;
    try {
      json = text === '' ? undefined : JSON.parse(text);
    } catch {
      json = undefined;
    }
    return {
      status: response.status,
      text,
      json,
      type: response.headers.get('content-type') ?? '',
    };
  };

const involvedFields = (entity) => {
  const names = new Set();
  for (const invariant of entity.invariants ?? []) {
    if (invariant.fields) invariant.fields.forEach((name) => names.add(name));
    for (const key of ['left', 'right', 'start', 'end', 'field'])
      if (invariant[key]) names.add(invariant[key]);
    if (invariant.scope) invariant.scope.forEach((name) => names.add(name));
    for (const condition of [invariant.ignoreWhen, invariant.when])
      if (condition) names.add(condition.field);
  }
  return names;
};

/** A field no rule speaks of, tried in the order of how little can go wrong. */
const PATCHABLE = ['text', 'integer', 'number', 'boolean', 'date', 'datetime', 'enum', 'reference'];

/** A change the plan accepts, with a value the row does not have yet, that leaves out `except`. */
const soundChange = async (sampler, entity, row, tag, except = []) => {
  const ruled = involvedFields(entity);
  const free = entity.fields
    .filter(({ name, unique }) => !unique && !ruled.has(name) && !except.includes(name))
    .filter(({ type, values }) => type !== 'enum' || values.length > 1)
    .toSorted((a, b) => PATCHABLE.indexOf(a.type) - PATCHABLE.indexOf(b.type));
  for (const field of free) {
    const { name, type, min, max, maxLength, values } = field;
    const samples = {
      text: () => `Patched ${tag}`.slice(0, maxLength ?? 60).trim(),
      integer: () => Math.min((min ?? 1) + 3, max ?? Number.MAX_SAFE_INTEGER),
      number: () => Math.min((min ?? 1) + 3, max ?? Number.MAX_SAFE_INTEGER),
      boolean: () => row[name] !== true,
      date: () => '2033-03-03',
      datetime: () => '2041-03-03T03:00:00.000Z',
      enum: () => values.find((value) => value !== row[name]),
      reference: async () => (await sampler.parents(entity, field)).at(-1),
    };
    try {
      return { [name]: await samples[type]() };
    } catch (error) {
      if (error.uncovered !== true) throw error;
    }
  }
  // Every field is part of a rule, so all of them change to those of another sound row.
  const states = entity.fields.filter(({ name }) => flowOf(entity, name) !== undefined);
  try {
    const other = entity.operations.includes('create')
      ? await sampler.body(entity, {}, { fill: 'all' })
      : {};
    for (const name of [...states.map((field) => field.name), ...except]) delete other[name];
    const others = sampler.others(entity, row.id);
    const sound = [other, ...Object.entries(other).map(([name, value]) => ({ [name]: value }))]
      .filter((change) => Object.keys(change).length > 0)
      .find((change) => broken(entity, { ...row, ...change }, others).length === 0);
    if (sound !== undefined) return sound;
  } catch (error) {
    if (error.uncovered !== true) throw error;
  }
  for (const { name } of except.length === 0 ? states : [])
    for (const { from, to } of flowOf(entity, name).allowed)
      if (from === row[name]) return stateChange(entity, name, to, row);
  return uncovered(`the plan leaves nothing of a ${entity.name} to change`);
};

/** Values a field may not have, on create and on update. */
const unsoundValues = (field) => {
  const { type, required, min, max, maxLength, values } = field;
  const out = [];
  if (required) out.push([null, 'null']);
  if (type === 'text') {
    if (required)
      out.push(['', 'empty text'], [' '.repeat(Math.min(3, maxLength ?? 3)), 'only spaces']);
    if (maxLength !== undefined) out.push(['x'.repeat(maxLength + 1), 'text over maxLength']);
    out.push([7, 'a number']);
  }
  if (type === 'integer') out.push([(min ?? 1) + 0.5, 'a fraction']);
  if (type === 'integer' || type === 'number') {
    out.push(['not-a-number', 'text']);
    if (max !== undefined) out.push([max + 1, 'more than max']);
    if (min !== undefined) out.push([min - 1, 'less than min']);
  }
  if (type === 'boolean') out.push(['not-a-boolean', 'text']);
  if (type === 'date')
    out.push(['not-a-date', 'text'], ['2031-02-30', 'a day that does not exist']);
  if (type === 'datetime') out.push(['not-a-date', 'text']);
  if (type === 'enum') {
    let other = 'zz_not_an_option';
    while (values.includes(other)) other += '_';
    out.push([other, 'a value that is not an option']);
  }
  if (type === 'reference') out.push(['not-an-id', 'text']);
  return out;
};

/**
 * Run every API step for the spec. Returns the sampler so the caller can check
 * the same rows after a restart. An app with sign-in needs a `client` that is signed in as an
 * administrator, such as signUpClient in auth-checks.mjs.
 */
export const runApiSteps = async ({
  ledger,
  prefix,
  base,
  spec,
  tag,
  requires,
  client: sender = makeClient(base),
}) => {
  const entities = spec?.dataModel?.entities ?? [];
  const sampler = new Sampler(sender, entities, tag);
  // It keeps account of the rows that must exist, so every request goes through it.
  const { client } = sampler;
  const states = new Map();
  const id = (name) => `${prefix}:${name}`;
  const step = (name, fn, extraRequires = []) =>
    ledger.step({
      id: id(name),
      name,
      requires: [...requires, ...extraRequires.map(id)],
      command: `${base} (HTTP)`,
      run: async () => {
        const c = counter();
        const notes = [];
        // Rows of this step and the row most steps look at stay; older ones may make room.
        sampler.keep = new Set([...states].map(([entity, { row }]) => `${entity}:${row.id}`));
        await fn(c, notes);
        if (c.count === 0) uncovered('the plan leaves nothing to try here');
        const left = notes.length > 0 ? `; no way in this plan to try: ${notes.join(', ')}` : '';
        return { ok: true, detail: `${c.count} assertions${left}` };
      },
    });

  await step('openapi', async (c) => {
    const reply = await client('GET', '/api/openapi.json');
    c.equal(reply.status, 200, 'openapi status');
    c.check(String(reply.json?.openapi ?? '').startsWith('3.1'), 'openapi must be 3.1');
    for (const entity of entities) {
      const allows = (operation) => entity.operations.includes(operation);
      const collection = reply.json?.paths?.[`/api/${entity.plural}`];
      const single = reply.json?.paths?.[`/api/${entity.plural}/{id}`];
      if (allows('list') || allows('create'))
        c.check(collection !== undefined, `openapi lacks /api/${entity.plural}`);
      if (allows('read') || allows('update') || allows('delete'))
        c.check(single !== undefined, `openapi lacks /api/${entity.plural}/{id}`);
      if (allows('create'))
        c.check(collection?.post !== undefined, `openapi lacks POST /api/${entity.plural}`);
      if (allows('update'))
        c.check(single?.patch !== undefined, `openapi lacks PATCH /api/${entity.plural}/{id}`);
      if (allows('delete'))
        c.check(single?.delete !== undefined, `openapi lacks DELETE /api/${entity.plural}/{id}`);
    }
    // Rows that are there already can stand in the way of a sample, or be the only ones there are.
    for (const entity of entities) await sampler.learn(entity);
  });

  await step(
    'unknown-api-path',
    async (c) => {
      const reply = await client('GET', '/api/no-such-route-anywhere');
      expectEnvelope(c, reply, 404, 'NOT_FOUND');
      c.check(
        reply.type.includes('application/json'),
        `unknown /api path must be JSON, got ${reply.type}`,
      );
    },
    ['openapi'],
  );

  if (entities.length === 0) {
    ledger.skip(
      id('entities'),
      'entity checks',
      'no --spec: entity-level checks were not attempted',
    );
    return sampler;
  }

  for (const entity of entities) {
    const path = `/api/${entity.plural}`;
    const single = (rowId) => `${path}/${rowId}`;
    const label = entity.name;
    const allows = (operation) => entity.operations.includes(operation);
    const creates = allows('create');
    const ready = [creates ? `${label}:create` : 'openapi'];
    const state = () => states.get(label);
    const toolsOf = (c, notes) => toolsFor({ c, sampler, entity, notes });
    /** The row most steps look at. Where none can be added, one that is there. */
    const subject = async () => {
      const row = state()?.row;
      return row === undefined
        ? sampler.some(entity)
        : (sampler.known.get(label).get(row.id) ?? row);
    };
    const roundTrip = (c, sent, row, when) => {
      for (const field of entity.fields)
        if (sent[field.name] !== undefined)
          c.check(
            sameValue(field, sent[field.name], row[field.name]),
            `field ${field.name} did not ${when}`,
          );
    };

    if (!creates)
      await step(
        `${label}:list-only`,
        async (c) => {
          if (allows('list')) {
            const listed = await client('GET', `${path}?limit=200`);
            c.equal(listed.status, 200, 'list status');
            c.check(
              Array.isArray(listed.json?.items) && typeof listed.json?.total === 'number',
              'list must return items and total',
            );
          }
          const body = await sampler.body(entity).catch((error) => {
            if (error.uncovered === true) return {};
            throw error;
          });
          const made = await client('POST', path, { body });
          c.check([404, 405].includes(made.status), `an unplanned create answered ${made.status}`);
        },
        ['openapi'],
      );
    else
      await step(
        `${label}:create`,
        async (c, notes) => {
          const add = async (sent) => {
            const reply = await client('POST', path, { body: sent });
            c.equal(reply.status, 201, 'create status');
            c.check(Number.isInteger(reply.json?.id), 'created id must be an integer');
            roundTrip(c, sent, reply.json, 'round-trip on create');
            c.check(
              typeof reply.json?.created_at === 'string' &&
                typeof reply.json?.updated_at === 'string',
              'created_at and updated_at must be strings',
            );
            return { row: reply.json, sent };
          };
          const bare = await add(await sampler.body(entity));
          states.set(label, bare);
          for (const field of entity.fields)
            if (
              bare.sent[field.name] === undefined &&
              field.defaultValue === undefined &&
              flowOf(entity, field.name) === undefined
            )
              c.check(
                isEmpty(field, bare.row[field.name]),
                `${field.name} was left out and must be empty`,
              );
          // Every field, and no value the app would fill in by itself, where the rules allow it.
          const ruled = involvedFields(entity);
          const usual = Object.fromEntries(
            entity.fields
              .filter(({ name, defaultValue }) => defaultValue !== undefined && !ruled.has(name))
              .map(({ name, defaultValue }) => [name, defaultValue]),
          );
          await toolsOf(c, notes).attempt('a row with every field filled in', async () => {
            const options = { fill: 'all', differ: usual };
            const full = await sampler
              .body(entity, {}, options)
              .catch((error) =>
                error.uncovered === true
                  ? sampler.body(entity, {}, { fill: 'all' })
                  : failure(error.message),
              );
            states.set(label, await add(full));
          });
        },
        ['openapi'],
      );

    if (creates && allows('read'))
      await step(
        `${label}:read`,
        async (c) => {
          const reply = await client('GET', single(state().row.id));
          c.equal(reply.status, 200, 'read status');
          c.equal(reply.json.id, state().row.id, 'read id');
          roundTrip(c, state().sent, reply.json, 'persist');
        },
        ready,
      );

    if (creates && allows('list'))
      await step(
        `${label}:list-and-pagination`,
        async (c, notes) => {
          await toolsOf(c, notes).attempt('a list of three rows', async () => {
            while (sampler.created(label).length < 3) await sampler.ensure(label);
          });
          const { items, total } = await listAll(client, entity);
          for (const row of sampler.created(label))
            c.check(
              items.some((item) => item.id === row.id),
              `created row ${row.id} missing from list`,
            );
          c.equal(total, items.length, 'total must count all rows');
          // The contract says "at most 200" without saying whether a larger limit is clamped or refused.
          // Either is accepted; anything else is not.
          const huge = await client('GET', `${path}?limit=1000`);
          if (huge.status === 200)
            c.check(
              huge.json.items.length <= 200,
              'a limit above 200 must return at most 200 rows',
            );
          else expectEnvelope(c, huge, 422, 'VALIDATION_FAILED', 'limit=1000');
          // How many rows a page has does not depend on their order, which the plan leaves open.
          const page = async (query, wanted) => {
            const reply = await client('GET', `${path}${query}`);
            c.equal(reply.status, 200, `list${query} status`);
            c.equal(reply.json.items.length, wanted, `rows of list${query}, of ${total}`);
            c.equal(reply.json.total, total, `total of list${query}`);
            return reply.json.items;
          };
          await page('', Math.min(50, total));
          await page('?limit=1&offset=0', 1);
          await page(`?limit=200&offset=${total}`, 0);
          await page(`?limit=200&offset=${total - 1}`, 1);
          if (total > 1) await page(`?limit=200&offset=1`, Math.min(200, total - 1));
        },
        ready,
      );

    const filterable = entity.fields.filter((field) =>
      ['enum', 'boolean', 'reference'].includes(field.type),
    );
    // With nothing to filter by, a receipt would claim a check that never happened.
    if (creates && allows('list') && filterable.length > 0)
      await step(
        `${label}:filters`,
        async (c, notes) => {
          const { attempt } = toolsOf(c, notes);
          const { row } = state();
          const filter = async (field, value) => {
            const query = `&${field.name}=${encodeURIComponent(String(value))}`;
            const { items, total } = await listAll(client, entity, query);
            c.check(
              items.every((item) => String(item[field.name]) === String(value)),
              `filter by ${field.name}=${value} returned a non-matching row`,
            );
            c.equal(total, items.length, `total of the filter by ${field.name}=${value}`);
            return (wanted) => items.some((item) => item.id === wanted.id);
          };
          for (const field of filterable) {
            const value = row[field.name];
            if (value === null || value === undefined) {
              notes.push(`filter by ${field.name}`);
              continue;
            }
            const has = await filter(field, value);
            c.check(has(row), `filter by ${field.name} hides the matching row`);
            // A filter that matches everything also passes the checks above, so add a row it must exclude.
            await attempt(`a row with another ${field.name}`, async () => {
              const options = { fill: [field.name], differ: { [field.name]: value } };
              const other = await client('POST', path, {
                body: await sampler.body(entity, {}, options),
              });
              c.equal(other.status, 201, `a row with a different ${field.name} must be creatable`);
              c.check(
                !(await filter(field, value))(other.json),
                `filter by ${field.name} returned a row with another ${field.name}`,
              );
              const others = await filter(field, other.json[field.name]);
              c.check(
                others(other.json) && !others(row),
                `filter by ${field.name} must follow the value asked for`,
              );
            });
            // A state may not be open to a new row. No row that has another one may be listed for it.
            for (const option of field.values ?? [])
              if (option !== value)
                c.check(
                  !(await filter(field, option))(row),
                  `filter by ${field.name}=${option} returned a row that is ${value}`,
                );
          }
        },
        ready,
      );

    if (creates || allows('update'))
      await step(
        `${label}:update`,
        async (c, notes) => {
          const row = await subject();
          if (!allows('update')) {
            const [first] = Object.keys(state().sent);
            const refusal = await client('PATCH', single(row.id), {
              body: { [first]: state().sent[first] },
            });
            c.check(
              [404, 405].includes(refusal.status),
              `an unplanned update answered ${refusal.status}`,
            );
            return;
          }
          const apply = async (change, before) => {
            const reply = await client('PATCH', single(row.id), { body: change });
            c.equal(reply.status, 200, `patch status of ${Object.keys(change).join(', ')}`);
            const read = await look(client, entity, row.id);
            for (const [what, now] of [
              ['patch response', reply.json],
              ['patch did not persist', read],
            ]) {
              if (now === undefined) continue;
              c.check(now !== null, `${what}: the row is gone`);
              for (const { name } of entity.fields) {
                const [was, is] = [before[name], now[name]];
                const field = fieldOf(entity, name);
                if (name in change)
                  c.check(sameValue(field, change[name], is), `${what}: ${name} was sent`);
                else
                  c.check(
                    sameValue(field, was, is),
                    `${what}: ${name} was not sent and changed from ${JSON.stringify(was)} to ${JSON.stringify(is)}`,
                  );
              }
            }
            return read ?? reply.json;
          };
          const first = await soundChange(sampler, entity, row, tag);
          let now = await apply(first, row);
          // What the first change names has to stay as well when another one leaves it out.
          await toolsOf(c, notes).attempt('a second change that leaves out the first', async () => {
            const second = await soundChange(sampler, entity, now, tag, Object.keys(first));
            now = await apply(second, now);
          });
          if (creates) state().row = now;
        },
        ready,
      );

    if (creates || allows('update'))
      await step(
        `${label}:validation`,
        async (c) => {
          /** Refused, or for text the plan does not forbid, kept as it was sent. */
          const unstorable = (field, reply, status, what) => {
            c.check(reply.status < 500, `${what} answered ${reply.status}`);
            if (reply.status === status)
              c.equal(reply.json[field.name], 'a\u0000b', `${what} was accepted and changed`);
            else refused(c, reply, 422, what);
          };
          const ways = [];
          let row;
          if (allows('update')) {
            row = await subject();
            const send = (body) => client('PATCH', single(row.id), { body });
            const raw = (text) => client('PATCH', single(row.id), { raw: text });
            ways.push({ what: 'changing a row', send, raw, sound: {}, status: 200 });
          }
          if (creates) {
            const sound = await sampler.body(entity);
            const send = (body) => client('POST', path, { body });
            const raw = (text) => client('POST', path, { raw: text });
            ways.unshift({ what: 'adding a row', send, raw, sound, status: 201 });
            // A required field with a value of its own may be left out.
            for (const { name } of entity.fields.filter(
              (field) =>
                field.required &&
                field.defaultValue === undefined &&
                flowOf(entity, field.name) === undefined,
            )) {
              const reply = await send({ ...sound, [name]: undefined });
              refused(c, reply, 422, `adding a row without ${name}`);
              c.check(
                typeof reply.json.error.fields?.[name] === 'string',
                `missing ${name} must name the field`,
              );
            }
          }
          for (const { what, send, raw, sound } of ways) {
            const unknown = await send({ ...sound, zz_unknown_field: 1 });
            refused(c, unknown, 422, `${what} with an unknown field`);
            for (const field of entity.fields)
              for (const [value, why] of unsoundValues(field)) {
                const reply = await send({ ...sound, [field.name]: value });
                refused(c, reply, 422, `${what} with ${field.name} set to ${why}`);
                if (why === 'text over maxLength')
                  c.check(
                    typeof reply.json.error.fields?.[field.name] === 'string',
                    `${field.name} over maxLength must name the field`,
                  );
              }
            refused(c, await raw('{"oops":'), 400, `${what} with a body that is not JSON`);
          }
          if (row !== undefined) await toolsOf(c, []).unchanged(row, 'a refused change');
          // Last, because an app that can store it may keep it.
          for (const { what, send, sound, status } of ways)
            for (const field of entity.fields) {
              if (field.type !== 'text' || (field.maxLength ?? 3) < 3) continue;
              const reply = await send({ ...sound, [field.name]: 'a\u0000b' });
              const about = `${what} with a NUL character in ${field.name}`;
              unstorable(field, reply, status, about);
              if (reply.status === 201) await client('DELETE', single(reply.json.id));
              if (reply.status === 200) {
                const back = await send({ [field.name]: row[field.name] });
                c.equal(back.status, 200, `setting ${field.name} back`);
              }
            }
        },
        ready,
      );

    await step(
      `${label}:not-found`,
      async (c) => {
        const single404 = async (method, options) =>
          refused(
            c,
            await client(method, single(999999), options),
            404,
            `${method} of a row that does not exist`,
          );
        if (allows('read') || !(allows('update') || allows('delete'))) await single404('GET');
        if (allows('update')) {
          // An empty change would do, but an app may refuse it before it looks for the row.
          const field = entity.fields.find(({ type }) => type !== 'reference') ?? entity.fields[0];
          const body = pick(rowFrom(entity, state()?.sent ?? {}), [field.name]);
          const sample =
            field.type === 'reference' ? { [field.name]: 1 } : sampler.sample(entity, field);
          await single404('PATCH', { body: isEmpty(field, body[field.name]) ? sample : body });
        }
        if (allows('delete')) await single404('DELETE');
      },
      ready,
    );

    for (const field of entity.fields.filter((candidate) => candidate.unique))
      await step(
        `${label}:unique:${field.name}`,
        (c, notes) => checkUnique(toolsOf(c, notes), field),
        ready,
      );

    for (const invariant of entity.invariants ?? [])
      await step(
        `${label}:invariant:${invariant.id}`,
        (c, notes) => checkRule(toolsOf(c, notes), invariant),
        ready,
      );

    for (const field of entity.fields.filter((candidate) => candidate.type === 'reference'))
      await step(
        `${label}:reference:${field.name}`,
        (c, notes) => checkReference(toolsOf(c, notes), field),
        ready,
      );

    if (creates || allows('delete'))
      await step(
        `${label}:delete`,
        async (c) => {
          if (!allows('delete')) {
            // The plan does not allow it: the request must be refused and the row must stay.
            const { row } = state();
            const reply = await client('DELETE', single(row.id));
            c.check([404, 405].includes(reply.status), `refusal of a delete (${reply.status})`);
            const still = await look(client, entity, row.id);
            c.check(still !== null, 'the row must survive an unplanned delete');
            return;
          }
          // A row something else points to may be kept, and a closed one is.
          const pointedTo = ({ id: rowId }) =>
            entities.some((child) =>
              child.fields.some(
                ({ name, references, onDelete }) =>
                  references === label &&
                  onDelete !== 'cascade' &&
                  sampler.others(child).some((row) => row[name] === rowId),
              ),
            );
          const row = [await subject(), ...sampler.others(entity)].find(
            (one) => !pointedTo(one) && !isLocked(entity, one),
          );
          const target = row ?? (await sampler.ensure(label));
          c.equal((await client('DELETE', single(target.id))).status, 204, 'delete status');
          const gone = await look(client, entity, target.id);
          if (gone !== undefined) c.equal(gone, null, 'deleted row must be gone');
          const again = await client('DELETE', single(target.id));
          refused(c, again, 404, 'deleting the same row again');
        },
        [...ready, ...(creates || allows('update') ? [`${label}:update`] : [])],
      );
  }

  // A race needs new rows that take their range at once.
  for (const entity of entities.filter(({ operations }) => operations.includes('create')))
    for (const rule of (entity.invariants ?? []).filter(({ kind }) => kind === 'no-overlap')) {
      const field = rule.ignoreWhen?.field;
      if (field !== undefined && !counts(rule, rowFrom(entity, {}))) continue;
      await step(
        `${entity.name}:race:${rule.id}`,
        (c, notes) => overlapRace(toolsFor({ c, sampler, entity, notes }), rule),
        [`${entity.name}:create`],
      );
    }

  return sampler;
};

/** The rows this run made, as the app returns them now, by entity. Taken before a restart. */
export const snapshotRows = async ({ base, sampler, client = makeClient(base) }) => {
  const rows = new Map();
  /** Rows that are gone although nothing deleted them, and entities no row can be kept of. */
  rows.missing = new Map();
  rows.none = new Map();
  const entities = sampler.entities.filter(({ operations }) => operations.includes('create'));
  // One new row each, because the earlier checks may have deleted every row of an entity.
  for (const entity of entities)
    try {
      await sampler.ensure(entity.name);
    } catch (error) {
      if (error.uncovered !== true) throw error;
      if (sampler.created(entity.name).length === 0) rows.none.set(entity.name, error.message);
    }
  for (const entity of sampler.entities) {
    const kept = [];
    const missing = [];
    for (const { id } of sampler.created(entity.name)) {
      const row = await look(client, entity, id);
      if (row === null) missing.push(id);
      else if (row !== undefined) kept.push(row);
    }
    rows.set(entity.name, kept);
    rows.missing.set(entity.name, missing);
  }
  return rows;
};

/** After a restart: every such row must be there again with the same values. */
export const checkPersistence = async ({
  ledger,
  prefix,
  base,
  entities,
  rows,
  requires,
  client = makeClient(base),
}) => {
  for (const entity of entities.filter(({ operations }) => operations.includes('create')))
    await ledger.step({
      id: `${prefix}:${entity.name}:persistence`,
      name: `${entity.name} rows survive a restart unchanged`,
      requires,
      command: `${base} (HTTP)`,
      run: async () => {
        const c = counter();
        const before = rows.get(entity.name) ?? [];
        const missing = rows.missing?.get(entity.name) ?? [];
        c.check(
          missing.length === 0,
          `${entity.name} ${missing.join(', ')} was created, never deleted, and gone before the restart`,
        );
        if (!['read', 'list'].some((operation) => entity.operations.includes(operation)))
          uncovered(`the plan gives no way to read a ${entity.name} again`);
        const none = rows.none?.get(entity.name);
        if (before.length === 0 && none !== undefined) uncovered(none);
        c.check(before.length > 0, 'no row was left to look for, so nothing was shown');
        for (const row of before) {
          const now = await look(client, entity, row.id);
          c.check(now !== null, `${entity.name} ${row.id} is gone after the restart`);
          c.equal(now, row, `${entity.name} ${row.id} after restart`);
        }
        return { ok: true, detail: `${before.length} rows read again` };
      },
    });
};
