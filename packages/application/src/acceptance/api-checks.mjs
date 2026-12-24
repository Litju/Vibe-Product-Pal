/**
 * Black-box HTTP checks. They see only the served /api/openapi.json, the spec's
 * data model and the responses. They share no code with the generated tests.
 */
const DAY = 86400000;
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

/** The fields a state needs next to it, worked out from the plan's own rules. */
const neededWith = (entity, stateField, value) =>
  Object.fromEntries(
    (entity.invariants ?? [])
      .filter(
        (rule) =>
          rule.kind === 'required-when' &&
          rule.when.field === stateField &&
          rule.when.values.includes(value),
      )
      .map((rule) => {
        const field = entity.fields.find(({ name }) => name === rule.field);
        const first = entity.invariants.some(
          (other) => other.kind === 'ordered' && other.left === field.name,
        );
        const day = first ? '2002-02-02' : '2042-02-02';
        const samples = {
          text: 'Given by the evaluator'.slice(0, field.maxLength ?? 60),
          boolean: true,
          date: day,
          datetime: `${day}T08:00:00.000Z`,
          enum: field.values?.[0],
          integer: field.max ?? field.min ?? 3,
          number: field.max ?? field.min ?? 3,
        };
        return [field.name, samples[field.type]];
      }),
  );
/** A change to a state, with whatever that state makes necessary. */
export const stateChange = (entity, stateField, value) => ({
  [stateField]: value,
  ...neededWith(entity, stateField, value),
});

/** The states a row passes from a new one to the first of the wanted ones, that one included. */
const statesTo = (entity, stateField, wanted) => {
  const flow = (entity.invariants ?? []).find(
    (rule) => rule.kind === 'transitions' && rule.field === stateField,
  );
  if (flow === undefined) return [wanted[0]];
  const ways = [[flow.initial]];
  for (const way of ways)
    for (const { from, to } of flow.allowed) {
      if (from !== way.at(-1) || way.includes(to)) continue;
      if (wanted.includes(to)) return [...way.slice(1), to];
      ways.push([...way, to]);
    }
  return failure(`the plan has no way from a new ${entity.name} to ${wanted.join(' or ')}`);
};

/** Builds valid bodies from field definitions, creating referenced parents first. */
export class Sampler {
  constructor(client, entities, tag) {
    this.client = client;
    this.entities = entities;
    this.tag = tag;
    this.slot = 0;
    this.created = new Map();
  }

  /** A row removed on purpose (a delete step or a cascade) is no longer expected to exist. */
  forget(entityName, id) {
    const rows = this.created.get(entityName) ?? [];
    this.created.set(
      entityName,
      rows.filter((row) => row.id !== id),
    );
  }

  entity(name) {
    const found = this.entities.find((candidate) => candidate.name === name);
    if (!found) failure(`spec has no entity ${name}`);
    return found;
  }

  async value(entity, field, slot, index) {
    switch (field.type) {
      case 'text': {
        const tail = ` ${this.tag}-${slot}`;
        const most = field.maxLength ?? 60;
        // The end is what makes it unique, so a short field loses the beginning.
        return (field.label.slice(0, Math.max(0, most - tail.length)) + tail).slice(-most).trim();
      }
      case 'integer':
      case 'number': {
        const low = field.min ?? 1;
        const high = field.max ?? low + 1000;
        return Math.min(high, Math.max(low, 2));
      }
      case 'boolean':
        return true;
      case 'date':
        // The field index keeps a later date field later than an earlier one, so ordered invariants hold.
        return new Date(Date.UTC(2032, 0, 1) + (slot * 10 + index) * DAY)
          .toISOString()
          .slice(0, 10);
      case 'datetime':
        return new Date(Date.UTC(2040, 0, 1, 8) + slot * DAY + index * 3600000).toISOString();
      case 'enum': {
        if (field.defaultValue !== undefined) return field.defaultValue;
        const machine = entity.invariants?.find(
          (inv) => inv.kind === 'transitions' && inv.field === field.name,
        );
        return machine ? machine.initial : field.values[0];
      }
      case 'reference': {
        const parent = await this.ensure(field.references);
        return parent.id;
      }
      default:
        failure(`unsupported field type ${field.type}`);
    }
    return undefined;
  }

  async body(entity, overrides = {}) {
    this.slot += 1;
    const slot = this.slot;
    const out = {};
    let index = 0;
    for (const field of entity.fields) {
      index += 1;
      if (field.name in overrides || !field.required) continue;
      out[field.name] = await this.value(entity, field, slot, index);
    }
    return { ...out, ...overrides };
  }

  /** Create one row through the API, or fail. */
  async ensure(entityName, overrides = {}) {
    const entity = this.entity(entityName);
    const sent = await this.body(entity, overrides);
    const reply = await this.client('POST', `/api/${entity.plural}`, { body: sent });
    if (reply.status !== 201)
      failure(
        `creating ${entityName} for setup returned ${reply.status}: ${reply.text.slice(0, 200)}`,
      );
    const list = this.created.get(entityName) ?? [];
    list.push(reply.json);
    this.created.set(entityName, list);
    return reply.json;
  }
}

const sameValue = (field, sent, got) => {
  if (field.type === 'datetime') return Date.parse(got) === Date.parse(sent);
  return JSON.stringify(got) === JSON.stringify(sent);
};

const expectEnvelope = (c, reply, status, code) => {
  c.equal(reply.status, status, `status for ${code}`);
  c.check(
    reply.json && reply.json.error && typeof reply.json.error === 'object',
    `error envelope expected, got ${reply.text.slice(0, 120)}`,
  );
  c.equal(reply.json?.error?.code, code, 'error code');
  c.check(typeof reply.json?.error?.message === 'string', 'error message must be a string');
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
  client = makeClient(base),
}) => {
  const entities = spec?.dataModel?.entities ?? [];
  const sampler = new Sampler(client, entities, tag);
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
        await fn(c);
        return { ok: true, detail: `${c.count} assertions` };
      },
    });

  await step('openapi', async (c) => {
    const reply = await client('GET', '/api/openapi.json');
    c.equal(reply.status, 200, 'openapi status');
    c.check(String(reply.json?.openapi ?? '').startsWith('3.1'), 'openapi must be 3.1');
    for (const entity of entities) {
      const collection = reply.json?.paths?.[`/api/${entity.plural}`];
      const single = reply.json?.paths?.[`/api/${entity.plural}/{id}`];
      c.check(collection !== undefined, `openapi lacks /api/${entity.plural}`);
      c.check(single !== undefined, `openapi lacks /api/${entity.plural}/{id}`);
      if (entity.operations.includes('create'))
        c.check(collection?.post !== undefined, `openapi lacks POST /api/${entity.plural}`);
      if (entity.operations.includes('update'))
        c.check(single?.patch !== undefined, `openapi lacks PATCH /api/${entity.plural}/{id}`);
      if (entity.operations.includes('delete'))
        c.check(single?.delete !== undefined, `openapi lacks DELETE /api/${entity.plural}/{id}`);
    }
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
    const name = entity.name;
    const label = `${name}`;

    if (!entity.operations.includes('create')) {
      await step(
        `${label}:list-only`,
        async (c) => {
          const listed = await client('GET', `${path}?limit=200`);
          c.equal(listed.status, 200, 'list status');
          c.check(
            Array.isArray(listed.json?.items) && typeof listed.json?.total === 'number',
            'list must return items and total',
          );
          const made = await client('POST', path, { body: await sampler.body(entity) });
          c.check([404, 405].includes(made.status), `an unplanned create answered ${made.status}`);
        },
        ['openapi'],
      );
      await step(
        `${label}:not-found`,
        async (c) => expectEnvelope(c, await client('GET', single(999999)), 404, 'NOT_FOUND'),
        ['openapi'],
      );
      continue;
    }

    await step(
      `${label}:create`,
      async (c) => {
        const sent = await sampler.body(entity);
        const reply = await client('POST', path, { body: sent });
        c.equal(reply.status, 201, 'create status');
        c.check(Number.isInteger(reply.json?.id), 'created id must be an integer');
        for (const field of entity.fields) {
          if (field.name in sent)
            c.check(
              sameValue(field, sent[field.name], reply.json[field.name]),
              `field ${field.name} did not round-trip on create`,
            );
        }
        c.check(
          typeof reply.json?.created_at === 'string' && typeof reply.json?.updated_at === 'string',
          'created_at and updated_at must be strings',
        );
        states.set(name, { row: reply.json, sent });
      },
      ['openapi'],
    );

    const state = () => states.get(name);
    const allows = (operation) => entity.operations.includes(operation);

    await step(
      `${label}:read`,
      async (c) => {
        const reply = await client('GET', single(state().row.id));
        c.equal(reply.status, 200, 'read status');
        c.equal(reply.json.id, state().row.id, 'read id');
        for (const field of entity.fields) {
          if (field.name in state().sent)
            c.check(
              sameValue(field, state().sent[field.name], reply.json[field.name]),
              `field ${field.name} did not persist`,
            );
        }
      },
      [`${label}:create`],
    );

    await step(
      `${label}:list-and-pagination`,
      async (c) => {
        const listed = await client('GET', `${path}?limit=200`);
        c.equal(listed.status, 200, 'list status');
        c.check(
          Array.isArray(listed.json?.items) && typeof listed.json?.total === 'number',
          'list must return items and total',
        );
        c.check(
          listed.json.items.some((row) => row.id === state().row.id),
          'created row missing from list',
        );
        // The contract says "at most 200" without saying whether a larger limit is clamped or refused.
        // Either is accepted; anything else is not.
        const huge = await client('GET', `${path}?limit=1000`);
        if (huge.status === 200)
          c.check(huge.json.items.length <= 200, 'a limit above 200 must return at most 200 rows');
        else expectEnvelope(c, huge, 422, 'VALIDATION_FAILED');
        const one = await client('GET', `${path}?limit=1&offset=0`);
        c.equal(one.json.items.length, 1, 'limit=1 returns one row');
        c.check(one.json.total >= 1, 'total must count all rows');
      },
      [`${label}:create`],
    );

    const filterable = entity.fields.filter((field) =>
      ['enum', 'boolean', 'reference'].includes(field.type),
    );
    // With nothing to filter by, a receipt would claim a check that never happened.
    if (filterable.length > 0)
      await step(
        `${label}:filters`,
        async (c) => {
          const row = state().row;
          for (const field of filterable) {
            const value = row[field.name];
            const filtered = await client(
              'GET',
              `${path}?${field.name}=${encodeURIComponent(String(value))}&limit=200`,
            );
            c.equal(filtered.status, 200, `filter by ${field.name} status`);
            c.check(
              filtered.json.items.some((item) => item.id === row.id),
              `filter by ${field.name} hides the matching row`,
            );
            c.check(
              filtered.json.items.every((item) => String(item[field.name]) === String(value)),
              `filter by ${field.name} returned a non-matching row`,
            );
          }
          // A filter that matches everything also passes the checks above, so add a row the filter must exclude.
          for (const field of filterable) {
            if (field.type !== 'boolean' && field.type !== 'reference') continue;
            const value =
              field.type === 'boolean'
                ? !row[field.name]
                : (await sampler.ensure(field.references)).id;
            const other = await client('POST', path, {
              body: await sampler.body(entity, { [field.name]: value }),
            });
            c.equal(other.status, 201, `a row with a different ${field.name} must be creatable`);
            const filtered = await client(
              'GET',
              `${path}?${field.name}=${encodeURIComponent(String(row[field.name]))}&limit=200`,
            );
            c.check(
              !filtered.json.items.some((item) => item.id === other.json.id),
              `filter by ${field.name} returned a row with another ${field.name}`,
            );
          }
        },
        [`${label}:create`],
      );

    await step(
      `${label}:update`,
      async (c) => {
        if (!allows('update')) {
          const [first] = Object.keys(state().sent);
          const refused = await client('PATCH', single(state().row.id), {
            body: { [first]: state().sent[first] },
          });
          c.check(
            [404, 405].includes(refused.status),
            `an unplanned update answered ${refused.status}`,
          );
          return;
        }
        // A field no rule speaks of, tried in the order of how little can go wrong.
        const samples = {
          text: ({ maxLength }) => `Patched ${tag}`.slice(0, maxLength ?? 60),
          integer: ({ min, max }) => Math.min((min ?? 1) + 3, max ?? Number.MAX_SAFE_INTEGER),
          number: ({ min, max }) => Math.min((min ?? 1) + 3, max ?? Number.MAX_SAFE_INTEGER),
          boolean: () => state().row[patchable.name] !== true,
          date: () => '2033-03-03',
          datetime: () => '2041-03-03T03:00:00.000Z',
        };
        const free = entity.fields.filter(
          (field) => !field.unique && !involvedFields(entity).has(field.name),
        );
        const patchable =
          Object.keys(samples)
            .map((type) => free.find((field) => field.type === type))
            .find(Boolean) ?? entity.fields.find((field) => field.type === 'text');
        c.check(patchable !== undefined, 'no patchable field');
        const value = samples[patchable.type](patchable);
        const patch = { [patchable.name]: value };
        const reply = await client('PATCH', single(state().row.id), { body: patch });
        c.equal(reply.status, 200, 'patch status');
        c.check(sameValue(patchable, value, reply.json[patchable.name]), 'patch response');
        const read = await client('GET', single(state().row.id));
        c.check(sameValue(patchable, value, read.json[patchable.name]), 'patch did not persist');
        state().row = read.json;
      },
      [`${label}:create`],
    );

    await step(
      `${label}:validation`,
      async (c) => {
        const sent = await sampler.body(entity);
        const required = entity.fields.find((field) => field.required);
        if (required) {
          const missing = { ...sent };
          delete missing[required.name];
          const reply = await client('POST', path, { body: missing });
          expectEnvelope(c, reply, 422, 'VALIDATION_FAILED');
          c.check(
            typeof reply.json.error.fields?.[required.name] === 'string',
            `missing ${required.name} must name the field`,
          );
        }
        const unknown = await client('POST', path, { body: { ...sent, zz_unknown_field: 1 } });
        expectEnvelope(c, unknown, 422, 'VALIDATION_FAILED');
        const numeric = entity.fields.find(
          (field) => field.required && (field.type === 'integer' || field.type === 'number'),
        );
        if (numeric) {
          const wrong = await client('POST', path, {
            body: { ...sent, [numeric.name]: 'not-a-number' },
          });
          expectEnvelope(c, wrong, 422, 'VALIDATION_FAILED');
        }
        for (const field of entity.fields.filter(
          (candidate) => candidate.type === 'text' && candidate.maxLength && candidate.required,
        )) {
          const tooLong = await client('POST', path, {
            body: await sampler.body(entity, { [field.name]: 'x'.repeat(field.maxLength + 1) }),
          });
          expectEnvelope(c, tooLong, 422, 'VALIDATION_FAILED');
          c.check(
            typeof tooLong.json.error.fields?.[field.name] === 'string',
            `${field.name} over maxLength must name the field`,
          );
        }
        for (const field of entity.fields.filter(
          (candidate) =>
            (candidate.type === 'integer' || candidate.type === 'number') &&
            candidate.max !== undefined,
        )) {
          expectEnvelope(
            c,
            await client('POST', path, {
              body: await sampler.body(entity, { [field.name]: field.max + 1 }),
            }),
            422,
            'VALIDATION_FAILED',
          );
        }
        for (const field of entity.fields.filter(
          (candidate) =>
            (candidate.type === 'integer' || candidate.type === 'number') &&
            candidate.min !== undefined,
        )) {
          expectEnvelope(
            c,
            await client('POST', path, {
              body: await sampler.body(entity, { [field.name]: field.min - 1 }),
            }),
            422,
            'VALIDATION_FAILED',
          );
        }
        const malformed = await client('POST', path, { raw: '{"oops":' });
        expectEnvelope(c, malformed, 400, 'MALFORMED_REQUEST');
      },
      [`${label}:create`],
    );

    await step(
      `${label}:not-found`,
      async (c) => {
        expectEnvelope(c, await client('GET', single(999999)), 404, 'NOT_FOUND');
        const sample = await sampler.body(entity);
        const first = Object.keys(sample)[0];
        if (allows('update'))
          expectEnvelope(
            c,
            await client('PATCH', single(999999), { body: { [first]: sample[first] } }),
            404,
            'NOT_FOUND',
          );
        if (allows('delete'))
          expectEnvelope(c, await client('DELETE', single(999999)), 404, 'NOT_FOUND');
      },
      [`${label}:create`],
    );

    const uniques = entity.fields.filter((field) => field.unique);
    for (const field of uniques) {
      await step(
        `${label}:unique:${field.name}`,
        async (c) => {
          const clash = await sampler.body(entity, { [field.name]: state().row[field.name] });
          expectEnvelope(c, await client('POST', path, { body: clash }), 409, 'CONFLICT');
        },
        [`${label}:create`],
      );
    }

    for (const invariant of entity.invariants ?? []) {
      await step(
        `${label}:invariant:${invariant.id}`,
        async (c) => {
          const row = state().row;
          if (invariant.kind === 'ordered') {
            const sound = await sampler.body(entity);
            const bad = { ...sound, [invariant.left]: sound[invariant.right] };
            expectEnvelope(c, await client('POST', path, { body: bad }), 422, 'VALIDATION_FAILED');
            const patched = await client('PATCH', single(row.id), {
              body: { [invariant.left]: row[invariant.right] },
            });
            expectEnvelope(c, patched, 422, 'VALIDATION_FAILED');
            const read = await client('GET', single(row.id));
            c.equal(
              read.json[invariant.left],
              row[invariant.left],
              'refused patch must not change the row',
            );
          } else if (invariant.kind === 'unique-together') {
            const overrides = Object.fromEntries(invariant.fields.map((key) => [key, row[key]]));
            expectEnvelope(
              c,
              await client('POST', path, { body: await sampler.body(entity, overrides) }),
              409,
              'CONFLICT',
            );
          } else if (invariant.kind === 'no-overlap') {
            const overrides = {
              [invariant.start]: row[invariant.start],
              [invariant.end]: row[invariant.end],
            };
            for (const key of invariant.scope) overrides[key] = row[key];
            expectEnvelope(
              c,
              await client('POST', path, { body: await sampler.body(entity, overrides) }),
              409,
              'CONFLICT',
            );
            // An update must be refused too: move a separate booking onto the occupied range.
            const scopeOnly = Object.fromEntries(invariant.scope.map((key) => [key, row[key]]));
            const apart = await client('POST', path, {
              body: await sampler.body(entity, scopeOnly),
            });
            c.equal(
              apart.status,
              201,
              'a second booking in the same scope, at other times, must be accepted',
            );
            const onto = await client('PATCH', single(apart.json.id), {
              body: {
                [invariant.start]: row[invariant.start],
                [invariant.end]: row[invariant.end],
              },
            });
            expectEnvelope(c, onto, 409, 'CONFLICT');
            if (invariant.ignoreWhen) {
              const machine = (entity.invariants ?? []).find(
                (inv) => inv.kind === 'transitions' && inv.field === invariant.ignoreWhen.field,
              );
              const edge = machine?.allowed.find(
                (candidate) =>
                  candidate.from === machine.initial &&
                  invariant.ignoreWhen.values.includes(candidate.to),
              );
              if (edge) {
                const moved = await client('PATCH', single(row.id), {
                  body: stateChange(entity, invariant.ignoreWhen.field, edge.to),
                });
                c.equal(moved.status, 200, 'moving the row out of the occupying state');
                const retry = await client('POST', path, {
                  body: await sampler.body(entity, overrides),
                });
                c.equal(retry.status, 201, 'a row that no longer occupies the range must free it');
              }
            }
          } else if (invariant.kind === 'transitions') {
            const fresh = await sampler.ensure(entity.name);
            c.equal(
              fresh[invariant.field],
              invariant.initial,
              'a new row starts at the initial state',
            );
            const edge = invariant.allowed.find(
              (candidate) => candidate.from === invariant.initial,
            );
            if (edge) {
              const moved = await client('PATCH', single(fresh.id), {
                body: stateChange(entity, invariant.field, edge.to),
              });
              c.equal(moved.status, 200, `allowed transition ${edge.from} -> ${edge.to}`);
            }
            // The refusal is probed on its own row: the allowed move above has already changed this one.
            const probeRow = await sampler.ensure(entity.name);
            const field = entity.fields.find((candidate) => candidate.name === invariant.field);
            const values = field.values ?? [];
            const direct = values.find(
              (value) =>
                value !== invariant.initial &&
                !invariant.allowed.some(
                  (candidate) => candidate.from === invariant.initial && candidate.to === value,
                ),
            );
            if (direct !== undefined) {
              const blocked = await client('PATCH', single(probeRow.id), {
                body: stateChange(entity, invariant.field, direct),
              });
              expectEnvelope(c, blocked, 409, 'CONFLICT');
              const read = await client('GET', single(probeRow.id));
              c.equal(
                read.json[invariant.field],
                invariant.initial,
                'refused transition must not change the row',
              );
            } else {
              // Nothing is refused from the initial state: probe from the state the row has reached.
              const reached = edge ? edge.to : undefined;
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
              c.check(later !== undefined, 'spec has no refused transition to probe');
              const blocked = await client('PATCH', single(fresh.id), {
                body: stateChange(entity, invariant.field, later),
              });
              expectEnvelope(c, blocked, 409, 'CONFLICT');
              const read = await client('GET', single(fresh.id));
              c.equal(
                read.json[invariant.field],
                reached,
                'refused transition must not change the row',
              );
            }
          } else if (invariant.kind === 'required-when') {
            const { field, when } = invariant;
            const fresh = await sampler.ensure(entity.name, { [field]: null });
            const way = statesTo(entity, when.field, when.values);
            const move = (change) => client('PATCH', single(fresh.id), { body: change });
            for (const value of way.slice(0, -1))
              c.equal((await move(stateChange(entity, when.field, value))).status, 200, value);
            const { [field]: given, ...without } = stateChange(entity, when.field, way.at(-1));
            const bare = await move(without);
            expectEnvelope(c, bare, 422, 'VALIDATION_FAILED');
            if (
              typeof given === 'string' &&
              entity.fields.find(({ name }) => name === field).type === 'text'
            )
              for (const blank of ['', '   '])
                expectEnvelope(
                  c,
                  await move({ ...without, [field]: blank }),
                  422,
                  'VALIDATION_FAILED',
                );
            c.check(typeof bare.json.error.fields?.[field] === 'string', `it must name ${field}`);
            const before = await client('GET', single(fresh.id));
            c.check(!when.values.includes(before.json[when.field]), 'a refused change was kept');
            c.equal((await move({ ...without, [field]: given })).status, 200, `with ${field}`);
            const emptied = await move({ [field]: null });
            c.check([409, 422].includes(emptied.status), `emptying ${field}: ${emptied.status}`);
            const after = await client('GET', single(fresh.id));
            c.check(after.json[field] !== null, `${field} must still be filled in`);
            // Without a fixed start, a new row could be added in that state directly.
            const started = entity.invariants.some(
              (rule) => rule.kind === 'transitions' && rule.field === when.field,
            );
            for (const value of started ? [] : when.values) {
              const body = await sampler.body(entity, {
                ...stateChange(entity, when.field, value),
                [field]: null,
              });
              expectEnvelope(c, await client('POST', path, { body }), 422, 'VALIDATION_FAILED');
              delete body[field];
              expectEnvelope(c, await client('POST', path, { body }), 422, 'VALIDATION_FAILED');
            }
          } else if (invariant.kind === 'locked-when') {
            const { when } = invariant;
            const fresh = await sampler.ensure(entity.name);
            for (const value of statesTo(entity, when.field, when.values)) {
              const body = stateChange(entity, when.field, value);
              const moved = await client('PATCH', single(fresh.id), { body });
              c.equal(moved.status, 200, `moving to ${value}`);
            }
            const closed = (await client('GET', single(fresh.id))).json;
            expectEnvelope(
              c,
              await client('PATCH', single(fresh.id), { body: {} }),
              409,
              'CONFLICT',
            );
            // Every other field in turn, optional ones too, each with a different sound value.
            let index = 0;
            for (const field of entity.fields) {
              index += 1;
              if (field.name === when.field) continue;
              sampler.slot += 1;
              const now = closed[field.name];
              const value =
                field.type === 'boolean'
                  ? now !== true
                  : field.type === 'enum'
                    ? (field.values.find((option) => option !== now) ?? field.values[0])
                    : await sampler.value(entity, field, sampler.slot, index);
              const reply = await client('PATCH', single(fresh.id), {
                body: { [field.name]: value },
              });
              expectEnvelope(c, reply, 409, 'CONFLICT');
            }
            // Leaving the state may not carry another change along.
            const flow = entity.invariants.find(
              (rule) => rule.kind === 'transitions' && rule.field === when.field,
            );
            const last = closed[when.field];
            const out =
              flow === undefined
                ? entity.fields
                    .find(({ name }) => name === when.field)
                    .values.find((option) => !when.values.includes(option))
                : flow.allowed.find(({ from }) => from === last)?.to;
            const extra = Object.entries(await sampler.body(entity)).find(
              ([name]) => name !== when.field,
            );
            if (out !== undefined && !when.values.includes(out) && extra !== undefined)
              expectEnvelope(
                c,
                await client('PATCH', single(fresh.id), {
                  body: { [when.field]: out, [extra[0]]: extra[1] },
                }),
                409,
                'CONFLICT',
              );
            if (allows('delete'))
              expectEnvelope(c, await client('DELETE', single(fresh.id)), 409, 'CONFLICT');
            c.equal((await client('GET', single(fresh.id))).json, closed, 'the closed row');
          } else if (invariant.kind === 'limit') {
            const { scope, max, ignoreWhen } = invariant;
            const first = await sampler.ensure(entity.name);
            const same = Object.fromEntries(scope.map((name) => [name, first[name]]));
            for (let count = 1; count < max; count += 1) await sampler.ensure(entity.name, same);
            const add = async () =>
              client('POST', path, { body: await sampler.body(entity, same) });
            expectEnvelope(c, await add(), 409, 'CONFLICT');
            // An optional scope field may be left out instead of sent as null.
            const leftOut = await sampler.body(entity, same);
            for (const name of scope) if (leftOut[name] === null) delete leftOut[name];
            expectEnvelope(c, await client('POST', path, { body: leftOut }), 409, 'CONFLICT');
            if (allows('update')) {
              const apart = await sampler.ensure(entity.name);
              const onto = await client('PATCH', single(apart.id), { body: same });
              expectEnvelope(c, onto, 409, 'CONFLICT');
            }
            if (ignoreWhen && allows('update')) {
              for (const value of statesTo(entity, ignoreWhen.field, ignoreWhen.values)) {
                const body = stateChange(entity, ignoreWhen.field, value);
                c.equal((await client('PATCH', single(first.id), { body })).status, 200, value);
              }
              const raced = await Promise.all([add(), add(), add()]);
              const made = raced.filter(({ status }) => status === 201).length;
              c.equal(made, 1, 'one place is free, so one of three at once may take it');
            }
          } else {
            c.check(false, `unknown invariant kind ${invariant.kind}`);
          }
        },
        [`${label}:create`],
      );
    }

    for (const field of entity.fields.filter((candidate) => candidate.type === 'reference')) {
      const parentEntity = entities.find((candidate) => candidate.name === field.references);
      await step(
        `${label}:reference:${field.name}`,
        async (c) => {
          const dangling = await sampler.body(entity, { [field.name]: 999999 });
          const refused = await client('POST', path, { body: dangling });
          expectEnvelope(c, refused, 422, 'VALIDATION_FAILED');
          c.check(
            typeof refused.json.error.fields?.[field.name] === 'string',
            `dangling ${field.name} must name the field`,
          );
          const child = await sampler.ensure(entity.name);
          const parentPath = `/api/${parentEntity.plural}/${child[field.name]}`;
          const del = await client('DELETE', parentPath);
          if (field.onDelete === 'cascade') {
            c.equal(del.status, 204, 'cascade delete of parent');
            expectEnvelope(c, await client('GET', single(child.id)), 404, 'NOT_FOUND');
            sampler.forget(parentEntity.name, child[field.name]);
            sampler.forget(entity.name, child.id);
          } else {
            expectEnvelope(c, del, 409, 'CONFLICT');
            c.equal(
              (await client('GET', parentPath)).status,
              200,
              'restricted parent must survive',
            );
          }
        },
        [`${label}:create`],
      );
    }

    await step(
      `${label}:delete`,
      async (c) => {
        const reply = await client('DELETE', single(state().row.id));
        if (!entity.operations.includes('delete')) {
          // The plan does not allow it: the request must be refused and the row must stay.
          c.equal([404, 405].includes(reply.status), true, `refusal of a delete (${reply.status})`);
          const still = await client('GET', single(state().row.id));
          c.equal(still.status, 200, 'the row must survive an unplanned delete');
          return;
        }
        c.equal(reply.status, 204, 'delete status');
        c.equal(
          (await client('GET', single(state().row.id))).status,
          404,
          'deleted row must be gone',
        );
        sampler.forget(name, state().row.id);
      },
      [`${label}:create`, `${label}:update`],
    );
  }

  const withNoOverlap = entities.find((entity) =>
    (entity.invariants ?? []).some((inv) => inv.kind === 'no-overlap'),
  );
  if (withNoOverlap) {
    const inv = withNoOverlap.invariants.find((candidate) => candidate.kind === 'no-overlap');
    await step(
      `${withNoOverlap.name}:race:${inv.id}`,
      async (c) => {
        const parent = withNoOverlap.fields.find((field) => field.type === 'reference');
        const room = parent ? await sampler.ensure(parent.references) : null;
        const base1 = await sampler.body(
          withNoOverlap,
          parent && room ? { [parent.name]: room.id } : {},
        );
        const scoped = { [inv.start]: base1[inv.start], [inv.end]: base1[inv.end] };
        for (const key of inv.scope) scoped[key] = base1[key];
        const attempts = [0, 1, 2, 3].map(() => sampler.body(withNoOverlap, scoped));
        const bodies = await Promise.all(attempts);
        const replies = await Promise.all(
          bodies.map((body) => client('POST', `/api/${withNoOverlap.plural}`, { body })),
        );
        const created = replies.filter((reply) => reply.status === 201).length;
        const conflicts = replies.filter((reply) => reply.status === 409).length;
        c.equal(created, 1, 'exactly one of the overlapping concurrent creates may succeed');
        c.equal(conflicts, replies.length - 1, 'the others must be 409 CONFLICT');
      },
      [`${withNoOverlap.name}:create`],
    );
  }

  return sampler;
};

/** The rows this run made, as the app returns them now, by entity. Taken before a restart. */
export const snapshotRows = async ({ base, sampler, client = makeClient(base) }) => {
  const rows = new Map();
  // One new row each, because the earlier checks may have deleted every row of an entity.
  for (const entity of sampler.entities)
    if (entity.operations.includes('create')) await sampler.ensure(entity.name);
  for (const entity of sampler.entities) {
    const kept = [];
    for (const { id } of sampler.created.get(entity.name) ?? []) {
      const reply = await client('GET', `/api/${entity.plural}/${id}`);
      if (reply.status === 200) kept.push(reply.json);
    }
    rows.set(entity.name, kept);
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
        c.check(before.length > 0, 'no row was left to look for, so nothing was shown');
        for (const row of before) {
          const reply = await client('GET', `/api/${entity.plural}/${row.id}`);
          c.equal(reply.status, 200, `${entity.name} ${row.id} after restart`);
          c.equal(reply.json, row, `${entity.name} ${row.id} after restart`);
        }
        return { ok: true, detail: `${before.length} rows read again` };
      },
    });
};
