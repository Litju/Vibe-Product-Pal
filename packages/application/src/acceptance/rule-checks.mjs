/**
 * One check for each kind of rule in a data model, on create and on update, as far as the entity
 * has these operations. A probe the plan leaves no way for is noted. A rule none could be tried for
 * is not covered.
 */
import {
  broken,
  counts,
  fieldOf,
  flowOf,
  isEmpty,
  linkedWith,
  look,
  pick,
  positionOf,
  rangeOf,
  rowFrom,
  stateChange,
  uncovered,
  unitOf,
  valueAt,
  wayFrom,
} from './samples.mjs';

const CODES = {
  400: 'MALFORMED_REQUEST',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'VALIDATION_FAILED',
};

export const sameValue = (field, sent, got) => {
  const [left, right] = [sent ?? null, got ?? null];
  if (field.type === 'datetime' && left !== null && right !== null)
    return Date.parse(right) === Date.parse(left);
  return JSON.stringify(right) === JSON.stringify(left);
};

export const expectEnvelope = (c, reply, status, code, what = code) => {
  c.equal(reply.status, status, `${what}: status`);
  c.check(
    reply.json && reply.json.error && typeof reply.json.error === 'object',
    `${what}: error envelope expected, got ${reply.text.slice(0, 120)}`,
  );
  c.equal(reply.json?.error?.code, code, `${what}: error code`);
  c.check(
    typeof reply.json?.error?.message === 'string',
    `${what}: error message must be a string`,
  );
};
export const refused = (c, reply, status, what) =>
  expectEnvelope(c, reply, status, CODES[status], what);

/** What the checks of one entity share. */
export const toolsFor = ({ c, sampler, entity, notes }) => {
  const { client } = sampler;
  const path = `/api/${entity.plural}`;
  const post = (body) => client('POST', path, { body });
  const patch = (id, body) => client('PATCH', `${path}/${id}`, { body });
  const others = (id) => sampler.others(entity, id);
  return {
    c,
    sampler,
    entity,
    post,
    patch,
    others,
    can: (operation) => entity.operations.includes(operation),
    remove: (id) => client('DELETE', `${path}/${id}`),
    /** Null, with a note, when the plan leaves no way for it. */
    attempt: async (what, make) => {
      try {
        return await make();
      } catch (error) {
        if (error.uncovered !== true) throw error;
        notes.push(what);
        return null;
      }
    },
    unchanged: async (row, what) => {
      const now = await look(client, entity, row.id);
      if (now === undefined) return;
      c.check(now !== null, `${what}: the row is gone`);
      for (const field of entity.fields)
        c.check(
          sameValue(field, row[field.name], now[field.name]),
          `${what} must not change ${field.name}: it was ${JSON.stringify(row[field.name])} and is ${JSON.stringify(now[field.name])}`,
        );
    },
    /**
     * Adds a row and takes it to a state the rule counts. The answer that decides is the first
     * refusal, or the last one.
     */
    settle: async (rule, body) => {
      let reply = await post(body);
      if (reply.status !== 201 || counts(rule, reply.json)) return reply;
      const { field } = rule.ignoreWhen;
      const { values } = fieldOf(entity, field);
      if (!entity.operations.includes('update'))
        uncovered(`a new ${entity.name} does not count for ${rule.id} and cannot be changed`);
      const wanted = values.filter((value) => !rule.ignoreWhen.values.includes(value));
      let row = reply.json;
      for (const value of wayFrom(entity, field, row[field], wanted)) {
        reply = await patch(row.id, stateChange(entity, field, value, row));
        if (reply.status !== 200) return reply;
        row = reply.json;
      }
      return { ...reply, status: 201 };
    },
    /** Moves a row to one of these values of a state field. */
    walk: async (start, field, values) => {
      let row = start;
      for (const value of wayFrom(entity, field, row[field], values)) {
        const moved = await patch(row.id, stateChange(entity, field, value, row));
        c.equal(moved.status, 200, `moving ${field} from ${row[field]} to ${value}`);
        c.equal(moved.json[field], value, `${field} after the move`);
        row = moved.json;
      }
      return row;
    },
    /** The smallest change that gives `row` these values of another row and breaks only this rule. */
    changeOnto: (row, target, names, id) =>
      [names, linkedWith(entity, names)]
        .map((wanted) => pick(target, wanted))
        .find((change) =>
          broken(entity, { ...row, ...change }, others(row.id)).every((rule) => rule === id),
        ) ?? uncovered(`no change of one ${entity.name} can break ${id} alone`),
  };
};

/** The ways to say nothing in an optional field. They all count as the same value. */
const emptiesOf = ({ type }) => [undefined, null, ...(type === 'text' ? ['', ' '] : [])];
const nameOf = (empty) => (empty === undefined ? 'left out' : JSON.stringify(empty));
const canBeEmpty = (entity, name) => {
  const field = fieldOf(entity, name);
  return !field.required && field.defaultValue === undefined && flowOf(entity, name) === undefined;
};
/** Blank text may also be refused as a value. It may not count as another one. */
const refusedAsSame = (c, reply, empty, what) =>
  refused(c, reply, typeof empty === 'string' && reply.status === 422 ? 422 : 409, what);

/** Changes that put `left` at or after `right` and break nothing that is refused in another way. */
const disorders = (entity, { left, right }, row, others) => {
  const [first, last] = [fieldOf(entity, left), fieldOf(entity, right)];
  const [a, b] = [positionOf(first, row[left]), positionOf(last, row[right])];
  const pairs = [
    [b, b],
    [a, a],
    [b, a],
  ];
  const low = Math.max(rangeOf(first).low, rangeOf(last).low);
  const high = Math.min(rangeOf(first).high, rangeOf(last).high);
  if (Number.isFinite(low) && low <= high) pairs.push([low, low], [high, low]);
  const about = (rule) =>
    (rule.kind === 'ordered' && rule.left === left && rule.right === right) ||
    (rule.kind === 'no-overlap' && rule.start === left && rule.end === right);
  const same = entity.invariants.filter(about).map(({ id }) => id);
  const kin = entity.invariants.filter(({ kind }) => kind === 'ordered').map(({ id }) => id);
  const found = pairs.map(([x, y]) => ({ [left]: valueAt(first, x), [right]: valueAt(last, y) }));
  const within = (allowed) =>
    found.filter((change) =>
      broken(entity, { ...row, ...change }, others).every((id) => allowed.includes(id)),
    );
  const exact = within(same);
  return exact.length > 0 ? exact : within([...same, ...kin]);
};
const differing = (entity, row, change) =>
  Object.fromEntries(
    Object.entries(change).filter(
      ([name, value]) => !sameValue(fieldOf(entity, name), row[name], value),
    ),
  );

export const checkUnique = async (tools, field) => {
  const { c, sampler, entity, post, patch, can, attempt, unchanged, changeOnto } = tools;
  const id = `unique:${field.name}`;
  const row = await sampler.some(entity, { fill: [field.name] });
  const taken = { [field.name]: row[field.name] };
  if (can('create'))
    refused(
      c,
      await post(await sampler.body(entity, taken, { allow: [id] })),
      409,
      `adding a second ${entity.name} with the same ${field.name}`,
    );
  if (!can('update')) return;
  await attempt('changing a row to a taken value', async () => {
    const other = await sampler.some(entity, {
      fill: [field.name],
      except: [row.id],
      differ: taken,
    });
    const onto = await patch(other.id, changeOnto(other, row, [field.name], id));
    refused(c, onto, 409, `changing ${field.name} to a value another ${entity.name} has`);
    await unchanged(other, 'the refused change');
  });
  const itself = await patch(row.id, taken);
  c.equal(itself.status, 200, `a ${entity.name} may keep its own ${field.name}`);
};

export const checkReference = async (tools, field) => {
  const { c, sampler, entity, post, patch, can, attempt } = tools;
  const { client } = sampler;
  const { name } = field;
  const parent = sampler.entity(field.references);
  const dangling = (reply, what) => {
    refused(c, reply, 422, what);
    c.check(typeof reply.json.error.fields?.[name] === 'string', `${what} must name the field`);
  };
  if (can('create')) {
    const body = await sampler.body(entity, { [name]: 999999 });
    dangling(await post(body), `adding a row whose ${name} does not exist`);
  }
  if (can('update')) {
    const row = await sampler.some(entity);
    dangling(await patch(row.id, { [name]: 999999 }), `pointing ${name} at a missing row`);
  }
  if (!can('create')) return;
  // What happens to the rows of a deleted parent can be seen only where the plan lets it be deleted.
  await attempt(`deleting the ${parent.name} of a row`, async () => {
    const child = await sampler.ensure(entity.name, {}, { fill: [name] });
    if (!parent.operations.includes('delete')) uncovered('the plan deletes none');
    const to = child[name];
    const kept = sampler.entities.some((other) =>
      other.fields.some(
        (link) =>
          link.references === parent.name &&
          !(other === entity && link.name === name) &&
          sampler.others(other).some((row) => row[link.name] === to),
      ),
    );
    if (kept) uncovered('other rows point to it as well');
    const reply = await client('DELETE', `/api/${parent.plural}/${to}`);
    const above = await look(client, parent, to);
    if (field.onDelete === 'cascade') {
      c.equal(reply.status, 204, `deleting a ${parent.name} its rows go with`);
      if (above !== undefined) c.equal(above, null, `the deleted ${parent.name}`);
      const left = await look(client, entity, child.id);
      if (left !== undefined) c.equal(left, null, `the row of a deleted ${parent.name}`);
    } else {
      refused(c, reply, 409, `deleting a ${parent.name} that is still in use`);
      c.check(above !== null, `the ${parent.name} in use must survive`);
      await tools.unchanged(child, `the refused delete of its ${parent.name}`);
    }
  });
};

const ordered = async (tools, rule) => {
  const { c, sampler, entity, post, patch, can, unchanged, others } = tools;
  const fill = [rule.left, rule.right];
  let tried = 0;
  const say = (change) =>
    `${rule.left} ${change[rule.left]} and ${rule.right} ${change[rule.right]}`;
  if (can('create')) {
    const sound = await sampler.body(entity, {}, { fill });
    for (const change of disorders(entity, rule, rowFrom(entity, sound), others())) {
      refused(c, await post({ ...sound, ...change }), 422, `adding a row with ${say(change)}`);
      tried += 1;
    }
  }
  if (can('update')) {
    const row = await sampler.some(entity, { fill });
    const changes = disorders(entity, rule, row, others(row.id));
    for (const change of changes) {
      const reply = await patch(row.id, differing(entity, row, change));
      refused(c, reply, 422, `changing a row to ${say(change)}`);
      tried += 1;
    }
    if (changes.length > 0) await unchanged(row, 'a refused change');
  }
  if (tried === 0)
    uncovered(`the limits of ${rule.left} and ${rule.right} already keep them in order`);
};

const uniqueTogether = async (tools, rule) => {
  const { c, sampler, entity, post, patch, can, attempt, unchanged, changeOnto } = tools;
  const { id, fields } = rule;
  const row = await sampler.some(entity, { fill: fields });
  const same = pick(row, fields);
  let tried = 0;
  if (can('create')) {
    await attempt('adding the same values again', async () => {
      const body = await sampler.body(entity, same, { allow: [id] });
      refused(c, await post(body), 409, `adding the same ${fields.join(', ')} again`);
      tried += 1;
    });
    for (const name of fields)
      await attempt(`rows that differ only in ${name}`, async () => {
        const { [name]: value, ...rest } = same;
        const options = { fill: [name], differ: { [name]: value } };
        const near = await post(await sampler.body(entity, rest, options));
        c.equal(near.status, 201, `a row that differs in ${name} must be accepted`);
        if (!can('update')) return;
        const onto = await patch(near.json.id, changeOnto(near.json, row, [name], id));
        refused(c, onto, 409, `changing ${name} to what another row has`);
        await unchanged(near.json, 'the refused change');
        tried += 1;
      });
    for (const name of fields.filter((one) => canBeEmpty(entity, one)))
      await attempt(`rows without ${name}`, async () => {
        const bare = await sampler.ensure(
          entity.name,
          { [name]: undefined },
          { fill: fields.filter((one) => one !== name) },
        );
        for (const empty of emptiesOf(fieldOf(entity, name))) {
          const body = await sampler.body(
            entity,
            { ...pick(bare, fields), [name]: empty },
            { allow: [id] },
          );
          const what = `the same values again, with ${name} left out before and ${nameOf(empty)} now`;
          refusedAsSame(c, await post(body), empty, what);
        }
      });
  } else if (can('update'))
    await attempt('changing one row to the values of another', async () => {
      const other = await sampler.some(entity, { fill: fields, except: [row.id] });
      const onto = await patch(other.id, changeOnto(other, row, fields, id));
      refused(c, onto, 409, `changing ${fields.join(', ')} to what another row has`);
      await unchanged(other, 'the refused change');
      tried += 1;
    });
  if (tried === 0) uncovered(`no two rows of ${entity.name} can be made to share these fields`);
  if (can('update'))
    c.equal((await patch(row.id, same)).status, 200, 'a row may keep its own values');
};

/** Ranges around one that is taken, in steps from the first position. The widest that fits is used. */
const LAYOUTS = [
  {
    size: 8,
    main: [2, 6],
    over: { start: [0, 3], end: [5, 8], inside: [3, 5], around: [1, 7], same: [2, 6] },
    touching: { before: [0, 2], after: [6, 8] },
  },
  {
    size: 4,
    main: [1, 3],
    over: { start: [0, 2], end: [2, 4], inside: [1, 2], around: [0, 4], same: [1, 3] },
    touching: { before: [0, 1], after: [3, 4] },
  },
  {
    size: 3,
    main: [0, 2],
    over: { end: [1, 3], inside: [0, 1], around: [0, 3], same: [0, 2] },
    touching: { after: [2, 3] },
  },
  { size: 1, main: [0, 1], over: { same: [0, 1] }, touching: {} },
];
const OVER = {
  start: 'a range over the start of a taken one',
  end: 'a range over the end of a taken one',
  inside: 'a range inside a taken one',
  around: 'a range around a taken one',
  same: 'the same range',
};

/** Where on the line of a no-overlap rule there is room to try it, next to a sound row. */
const placeFor = (entity, rule, row, others) => {
  const [start, end] = [fieldOf(entity, rule.start), fieldOf(entity, rule.end)];
  const unit = unitOf([start, end]);
  const at = positionOf(start, row[rule.start]);
  const { low } = rangeOf(start);
  const { high } = rangeOf(end);
  const rangeAt = (origin, [a, b]) => ({
    [rule.start]: valueAt(start, origin + a * unit),
    [rule.end]: valueAt(end, origin + b * unit),
  });
  const fits = (origin, steps, free) => {
    const problems = broken(entity, { ...row, ...rangeAt(origin, steps) }, others);
    return !problems.some((id) => id.startsWith('field:') || (free && id === rule.id));
  };
  for (const layout of LAYOUTS) {
    const origins = [at];
    if (Number.isFinite(low))
      for (let step = 0; step < 100 && low + (step + layout.size) * unit <= high; step += 1)
        origins.push(low + step * unit);
    const origin = origins.find(
      (from) =>
        Object.values(layout.over).every((steps) => fits(from, steps, false)) &&
        [layout.main, ...Object.values(layout.touching)].every((steps) => fits(from, steps, true)),
    );
    if (origin !== undefined) return { layout, unit, range: (steps) => rangeAt(origin, steps) };
  }
  return uncovered(`there is no room for a range from ${rule.start} to ${rule.end}`);
};

const noOverlap = async (tools, rule) => {
  const { c, sampler, entity, patch, can, attempt, settle, unchanged, others, walk } = tools;
  const { id, start, end, scope, ignoreWhen } = rule;
  const fill = [start, end, ...scope];
  const say = (change) => `${start} ${change[start]} and ${end} ${change[end]}`;
  const pseudo = { left: start, right: end };
  if (!can('create')) {
    if (!can('update')) uncovered(`no ${entity.name} can be added or changed`);
    const taken = await sampler.some(entity, { fill: [start, end] });
    const disordered = disorders(entity, pseudo, taken, others(taken.id));
    for (const change of disordered)
      refused(
        c,
        await patch(taken.id, differing(entity, taken, change)),
        422,
        `changing a row to ${say(change)}`,
      );
    const other = await sampler.some(entity, { fill: [start, end], except: [taken.id] });
    if (!counts(rule, taken) || !counts(rule, other)) uncovered('the rows there are do not count');
    const onto = await patch(other.id, pick(taken, [...scope, start, end]));
    refused(c, onto, 409, `changing ${start} and ${end} to a taken range`);
    return unchanged(other, 'the refused change');
  }
  const base = await sampler.body(entity, {}, { fill });
  const { layout, range } = placeFor(entity, rule, rowFrom(entity, base), others());
  const where = pick(base, scope);
  const add = async (steps, change = {}, options = {}) =>
    settle(
      rule,
      await sampler.body(entity, { ...where, ...range(steps), ...change }, { fill, ...options }),
    );
  const first = await add(layout.main);
  c.equal(first.status, 201, 'a free range must be accepted');
  const taken = first.json;

  let tried = 0;
  for (const [name, steps] of Object.entries(layout.over))
    await attempt(OVER[name], async () => {
      const reply = await add(steps, {}, { allow: [id] });
      refused(c, reply, 409, `adding ${OVER[name]} (${say(range(steps))})`);
      tried += 1;
    });
  if (tried === 0) uncovered(`the other rules leave no way to try ${id}`);

  await attempt('ranges that do not end after they start', async () => {
    const sound = await sampler.body(entity, {}, { fill });
    for (const change of disorders(entity, pseudo, rowFrom(entity, sound), others()))
      refused(
        c,
        await settle(rule, { ...sound, ...change }),
        422,
        `adding a row with ${say(change)}`,
      );
  });

  const beside = {};
  for (const [name, steps] of Object.entries(layout.touching))
    await attempt(`a range just ${name} a taken one`, async () => {
      const reply = await add(steps);
      c.equal(reply.status, 201, `a range just ${name} a taken one must be accepted`);
      beside[name] = reply.json;
    });
  for (const name of scope)
    await attempt(`the same range with another ${name}`, async () => {
      const { [name]: value, ...rest } = where;
      const body = await sampler.body(
        entity,
        { ...rest, ...range(layout.main) },
        { fill, differ: { [name]: value } },
      );
      const apart = await settle(rule, body);
      c.equal(apart.status, 201, `the same range with another ${name} must be accepted`);
      if (!can('update')) return;
      const into = await patch(apart.json.id, { [name]: value });
      refused(c, into, 409, `moving a row to a ${name} where its range is taken`);
      await unchanged(apart.json, 'the refused change');
    });
  for (const name of scope.filter((one) => canBeEmpty(entity, one)))
    await attempt(`ranges without ${name}`, async () => {
      const bare = await add(layout.main, { [name]: undefined });
      c.equal(bare.status, 201, `the same range without ${name} must be accepted`);
      for (const empty of emptiesOf(fieldOf(entity, name))) {
        const steps = layout.over.end ?? layout.over.same;
        const reply = await add(steps, { [name]: empty }, { allow: [id] });
        const what = `an overlapping range, with ${name} left out before and ${nameOf(empty)} now`;
        refusedAsSame(c, reply, empty, what);
      }
    });

  if (can('update')) {
    await attempt('moving a row onto a taken range', async () => {
      const apart = await settle(rule, await sampler.body(entity, where, { fill }));
      c.equal(
        apart.status,
        201,
        'a second row in the same scope, at other times, must be accepted',
      );
      for (const [name, steps] of Object.entries(layout.over)) {
        const change = range(steps);
        const problems = broken(entity, { ...apart.json, ...change }, others(apart.json.id));
        if (problems.some((problem) => problem !== id)) continue;
        refused(c, await patch(apart.json.id, change), 409, `moving a row to ${OVER[name]}`);
      }
      await unchanged(apart.json, 'the refused change');
    });
    // Only one end is sent, so the server has to look at the row as it will be.
    const [main] = [layout.main];
    for (const [name, change] of [
      ['after', { [start]: range([main[1] - 1, main[1]])[start] }],
      ['before', { [end]: range([main[0], main[0] + 1])[end] }],
    ]) {
      const row = beside[name];
      if (row === undefined) continue;
      const problems = broken(entity, { ...row, ...change }, others(row.id));
      if (problems.some((problem) => problem !== id)) continue;
      refused(c, await patch(row.id, change), 409, `stretching the row just ${name} into it`);
      await unchanged(row, 'the refused change');
    }
    for (const change of disorders(entity, pseudo, taken, others(taken.id)))
      refused(
        c,
        await patch(taken.id, differing(entity, taken, change)),
        422,
        `changing a row to ${say(change)}`,
      );
    await unchanged(taken, 'a refused change');
    const itself = await patch(taken.id, pick(taken, [start, end]));
    c.equal(itself.status, 200, 'a row does not overlap itself');
  }

  if (ignoreWhen === undefined) return;
  await attempt('a range that becomes free', async () => {
    if (can('update')) await walk(taken, ignoreWhen.field, ignoreWhen.values);
    else {
      if (flowOf(entity, ignoreWhen.field) !== undefined)
        uncovered('no row can leave the state that counts');
      const [value] = ignoreWhen.values;
      const state = stateChange(entity, ignoreWhen.field, value, taken);
      const body = await sampler.body(entity, { ...where, ...range(layout.main), ...state });
      const beyond = await tools.post(body);
      c.equal(beyond.status, 201, `a row that is ${value} takes no range`);
      return;
    }
    const retry = await add(layout.main);
    c.equal(retry.status, 201, 'a row that no longer occupies the range must free it');
  });
};

/**
 * Sends new rows at once. The requests before them open the connections of a database pool: while
 * these open one by one, the rows would be saved one by one as well and no race would happen.
 */
const atOnce = async ({ sampler, post }, bodies) => {
  await Promise.all(Array.from({ length: 10 }, () => sampler.client('GET', '/api/health')));
  return Promise.all(bodies.map((body) => post(body)));
};
/** One lucky order says little about a race. */
const ROUNDS = 6;

/** Different ranges that all overlap each other, sent at once. Only one can be kept. */
export const overlapRace = async (tools, rule) => {
  const { c, sampler, entity } = tools;
  const { id, start, end, scope } = rule;
  const fill = [start, end, ...scope];
  const fields = [fieldOf(entity, start), fieldOf(entity, end)];
  const unit = unitOf(fields);
  for (let round = 0; round < ROUNDS; round += 1) {
    const base = await tools.attempt(`round ${round + 1} of ${ROUNDS}`, () =>
      sampler.body(entity, {}, { fill }),
    );
    if (base === null) break;
    const row = rowFrom(entity, base);
    const from = positionOf(fields[0], base[start]);
    const bodies = [];
    for (const shift of [0, 1, 2, 3]) {
      const moved = {
        [start]: valueAt(fields[0], from + shift * unit),
        [end]: valueAt(fields[1], from + (shift + 4) * unit),
      };
      const fits = broken(entity, { ...row, ...moved }, sampler.others(entity)).length === 0;
      const range = fits ? moved : pick(base, [start, end]);
      bodies.push(
        await sampler.body(entity, { ...pick(base, scope), ...range }, { fill, allow: [id] }),
      );
    }
    const replies = await atOnce(tools, bodies);
    const created = replies.filter((reply) => reply.status === 201).length;
    const conflicts = replies.filter((reply) => reply.status === 409).length;
    c.equal(created, 1, 'exactly one of the overlapping concurrent creates may succeed');
    c.equal(conflicts, replies.length - 1, 'the others must be 409 CONFLICT');
  }
};

const transitions = async (tools, rule) => {
  const { c, sampler, entity, post, patch, can, walk, unchanged } = tools;
  const { field, initial, allowed } = rule;
  const { values, required, defaultValue } = fieldOf(entity, field);
  const isAllowed = (from, to) => allowed.some((edge) => edge.from === from && edge.to === to);
  const refusedFrom = async (row) => {
    const state = row[field];
    const closed = values.filter((value) => value !== state && !isAllowed(state, value));
    for (const value of closed)
      refused(
        c,
        await patch(row.id, stateChange(entity, field, value, row)),
        409,
        `moving ${field} from ${state} to ${value}`,
      );
    if (closed.length > 0) await unchanged(row, 'a refused transition');
  };
  if (!can('create')) {
    if (!can('update')) uncovered(`no ${entity.name} can be added or changed`);
    const row = await sampler.some(entity);
    await refusedFrom(row);
    const next = allowed.find(({ from }) => from === row[field]);
    if (next !== undefined) await walk(row, field, [next.to]);
    return;
  }
  const fresh = await sampler.ensure(entity.name);
  c.equal(fresh[field], initial, 'a new row starts at the initial state');
  if (!required || defaultValue !== undefined) {
    const unsaid = await sampler.ensure(entity.name, { [field]: undefined });
    c.equal(unsaid[field], initial, `a new row without ${field} starts at the initial state`);
  }
  for (const value of values.filter((one) => one !== initial)) {
    const body = await sampler.body(entity);
    const reply = await post({ ...body, ...stateChange(entity, field, value, body) });
    refused(c, reply, 409, `adding a row whose ${field} is already ${value}`);
  }
  if (!can('update')) return;
  const reached = [initial];
  for (const state of reached) {
    const open = allowed.filter(({ from }) => from === state).map(({ to }) => to);
    reached.push(...open.filter((value) => !reached.includes(value)));
    let row = await walk(await sampler.ensure(entity.name), field, [state]);
    await refusedFrom(row);
    for (const value of open) {
      row ??= await walk(await sampler.ensure(entity.name), field, [state]);
      await walk(row, field, [value]);
      row = null;
    }
  }
};

const requiredWhen = async (tools, rule) => {
  const { c, sampler, entity, post, patch, can } = tools;
  const { field, when } = rule;
  const isText = fieldOf(entity, field).type === 'text';
  const started = flowOf(entity, when.field) !== undefined;
  if (can('update')) {
    const fresh = can('create')
      ? await sampler.ensure(entity.name, { [field]: null })
      : await sampler.some(entity);
    const way = wayFrom(entity, when.field, fresh[when.field], when.values);
    if (way.length === 0) uncovered(`every ${entity.name} there is has ${field} already`);
    let row = fresh;
    const move = (change) => patch(fresh.id, change);
    for (const value of way.slice(0, -1)) {
      const moved = await move(stateChange(entity, when.field, value, row));
      c.equal(moved.status, 200, `moving ${when.field} to ${value}`);
      row = moved.json;
    }
    const last = way.at(-1);
    const { [field]: given, ...without } = stateChange(entity, when.field, last, row);
    const bare = await move({
      ...without,
      ...(isEmpty(fieldOf(entity, field), row[field]) ? {} : { [field]: null }),
    });
    refused(c, bare, 422, `${last} without ${field}`);
    if (isText)
      for (const blank of ['', '   '])
        refused(
          c,
          await move({ ...without, [field]: blank }),
          422,
          `${last} with ${field} ${JSON.stringify(blank)}`,
        );
    c.check(typeof bare.json.error.fields?.[field] === 'string', `it must name ${field}`);
    const before = await look(sampler.client, entity, fresh.id);
    if (before !== undefined)
      c.check(!when.values.includes(before[when.field]), 'a refused change was kept');
    c.equal((await move({ ...without, [field]: given })).status, 200, `${last} with ${field}`);
    const emptied = await move({ [field]: null });
    c.check([409, 422].includes(emptied.status), `emptying ${field}: ${emptied.status}`);
    const after = await look(sampler.client, entity, fresh.id);
    if (after !== undefined) c.check(after[field] !== null, `${field} must still be filled in`);
  } else if (started || !can('create'))
    uncovered(`no ${entity.name} can come to be ${when.values.join(' or ')}`);
  // Without a fixed start, a new row could be added in that state directly.
  for (const value of started || !can('create') ? [] : when.values) {
    const { [field]: given, ...state } = stateChange(entity, when.field, value);
    const sound = await sampler.body(entity, { ...state, [field]: given });
    for (const empty of [null, undefined]) {
      const reply = await post({ ...sound, [field]: empty });
      refused(c, reply, 422, `adding a row that is ${value}, with ${field} ${nameOf(empty)}`);
    }
  }
};

const lockedWhen = async (tools, rule) => {
  const { c, sampler, entity, post, patch, remove, can, walk } = tools;
  const { when } = rule;
  let closed;
  if (can('update')) closed = await walk(await sampler.some(entity), when.field, when.values);
  else {
    if (!can('create') || flowOf(entity, when.field) !== undefined || !can('delete'))
      uncovered(`no ${entity.name} can be closed and then changed or deleted`);
    const [value] = when.values;
    const reply = await post(await sampler.body(entity, stateChange(entity, when.field, value)));
    c.equal(reply.status, 201, `adding a row that is ${value}`);
    closed = reply.json;
  }
  if (can('update')) {
    const change = (body) => patch(closed.id, body);
    refused(c, await change({}), 409, 'an empty change of a closed row');
    // Every other field in turn, optional ones too, each with a different sound value.
    const sound = can('create')
      ? await sampler.body(entity, {}, { fill: 'all' })
      : pick(closed, Object.keys(rowFrom(entity, {})));
    for (const field of entity.fields) {
      if (field.name === when.field || sound[field.name] === undefined) continue;
      const now = closed[field.name];
      const value =
        field.type === 'boolean'
          ? now !== true
          : field.type === 'enum'
            ? (field.values.find((option) => option !== now) ?? field.values[0])
            : sound[field.name];
      const reply = await change({ [field.name]: value });
      refused(c, reply, 409, `changing ${field.name} of a closed row`);
    }
    // Leaving the state may not carry another change along.
    const last = closed[when.field];
    const flow = flowOf(entity, when.field);
    const out =
      flow === undefined
        ? fieldOf(entity, when.field).values.find((option) => !when.values.includes(option))
        : flow.allowed.find(({ from }) => from === last)?.to;
    const extra = Object.entries(sound).find(([name]) => name !== when.field);
    if (out !== undefined && !when.values.includes(out) && extra !== undefined)
      refused(
        c,
        await change({ [when.field]: out, [extra[0]]: extra[1] }),
        409,
        'opening a closed row together with another change',
      );
  }
  if (can('delete')) refused(c, await remove(closed.id), 409, 'deleting a closed row');
  const now = await look(sampler.client, entity, closed.id);
  if (now !== undefined) c.equal(now, closed, 'the closed row');
};

const limit = async (tools, rule) => {
  const { c, sampler, entity, post, patch, remove, can, attempt, walk, unchanged, changeOnto } =
    tools;
  const { id, scope, max, ignoreWhen } = rule;
  if (!can('create')) uncovered(`no ${entity.name} can be added, so none can be one too many`);
  const fillUp = async (same, options) => {
    const first = await sampler.ensure(entity.name, same, options);
    const rest = pick(first, scope);
    for (let count = 1; count < max; count += 1)
      await sampler.ensure(entity.name, {
        ...rest,
        // An app that tells these apart would count two rows where there are more.
        ...Object.fromEntries(
          scope.flatMap((name) =>
            name in same ? [[name, count % 2 === 1 ? null : undefined]] : [],
          ),
        ),
      });
    return first;
  };
  const first = await fillUp({}, { fill: scope });
  const same = pick(first, scope);
  const add = async (change = {}) =>
    post(await sampler.body(entity, { ...same, ...change }, { allow: [id] }));
  refused(c, await add(), 409, `adding row ${max + 1} with the same ${scope.join(', ')}`);
  for (const name of scope)
    await attempt(`a row with another ${name}`, async () => {
      const { [name]: value, ...rest } = same;
      const options = { fill: [name], differ: { [name]: value } };
      const apart = await post(await sampler.body(entity, rest, options));
      c.equal(apart.status, 201, `a row with another ${name} must be accepted`);
      if (!can('update')) return;
      const onto = await patch(apart.json.id, changeOnto(apart.json, first, [name], id));
      refused(c, onto, 409, `changing ${name} to where the limit is reached`);
      await unchanged(apart.json, 'the refused change');
    });
  for (const name of scope.filter((one) => canBeEmpty(entity, one)))
    await attempt(`rows without ${name}`, async () => {
      const bare = await fillUp(
        { [name]: undefined },
        { fill: scope.filter((one) => one !== name) },
      );
      for (const empty of emptiesOf(fieldOf(entity, name)))
        refusedAsSame(
          c,
          await add({ ...pick(bare, scope), [name]: empty }),
          empty,
          `row ${max + 1} without ${name}, which is ${nameOf(empty)} now`,
        );
    });
  if (can('update')) {
    await attempt('moving a row to where the limit is reached', async () => {
      const apart = await sampler.ensure(entity.name, {}, { fill: scope });
      const onto = await patch(apart.id, changeOnto(apart, first, scope, id));
      refused(c, onto, 409, 'moving a row to where the limit is reached');
      await unchanged(apart, 'the refused change');
    });
    c.equal((await patch(first.id, same)).status, 200, 'a row does not count against itself');
  }
  if (ignoreWhen !== undefined && can('update'))
    await walk(first, ignoreWhen.field, ignoreWhen.values);
  else if (can('delete')) c.equal((await remove(first.id)).status, 204, 'deleting one of them');
  else return;
  const bodies = [];
  for (let count = 0; count < 3; count += 1)
    bodies.push(await sampler.body(entity, same, { allow: [id] }));
  const raced = await atOnce(tools, bodies);
  const made = raced.filter(({ status }) => status === 201).length;
  c.equal(made, 1, 'one place is free, so one of three at once may take it');
};

const CHECKS = {
  ordered,
  'unique-together': uniqueTogether,
  'no-overlap': noOverlap,
  transitions,
  'required-when': requiredWhen,
  'locked-when': lockedWhen,
  limit,
};
export const checkRule = (tools, rule) =>
  Object.hasOwn(CHECKS, rule.kind)
    ? CHECKS[rule.kind](tools, rule)
    : tools.c.check(false, `unknown invariant kind ${rule.kind}`);
