/**
 * The same products built another way, to show that an oracle does not ask for one design:
 * pages made on the server with plain forms, records in a JSON file, text ids, bare lists,
 * PUT for changes, 200 instead of 201, 400 instead of 422, and other names for everything.
 * Its lists are told apart by what follows the question mark, and start and end share one day.
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

const spec = JSON.parse(readFileSync(new URL('./shape.json', import.meta.url), 'utf8'));
const folder = process.env.DATA_DIR || path.join(import.meta.dirname, 'data');
const file = path.join(folder, 'records.json');
mkdirSync(folder, { recursive: true });

let records;
try {
  records = JSON.parse(readFileSync(file, 'utf8'));
} catch {
  records = [];
}
/** Written beside the old file, flushed, then swapped in, so a power cut leaves one whole file. */
const commit = (next) => {
  const handle = openSync(`${file}.new`, 'w');
  writeSync(handle, JSON.stringify(next));
  fsyncSync(handle);
  closeSync(handle);
  renameSync(`${file}.new`, file);
  records = next;
};

const kindOf = (plural) => spec.entities.find((kind) => kind.plural === plural);
const fail = (code, text) => {
  throw Object.assign(new Error(text), { code });
};
const visible = (who, plural) =>
  records.filter(
    (record) => record.kind === plural && (who === null || record.owner === who.client),
  );
const time = (value) => new Date(value).getTime();

const problems = {
  text: (f, v) =>
    typeof v !== 'string'
      ? 'should be text'
      : v.trim() === '' && f.required
        ? 'is needed'
        : v.length > f.maxLength
          ? `is longer than ${f.maxLength}`
          : null,
  number: (f, v) =>
    typeof v !== 'number' || Number.isNaN(v)
      ? 'should be a number'
      : (f.above !== undefined && v <= f.above) ||
          (f.min !== undefined && v < f.min) ||
          v > (f.max ?? Infinity)
        ? 'is out of range'
        : null,
  integer: (f, v) => (Number.isInteger(v) ? problems.number(f, v) : 'should be a whole number'),
  choice: (f, v) => (f.values.includes(v) ? null : `should be ${f.values.join(' or ')}`),
  date: (_f, v) =>
    /^\d{4}-\d\d-\d\d$/u.test(v) && !Number.isNaN(time(v)) ? null : 'should be a day',
  moment: (_f, v) => (Number.isNaN(time(v)) ? 'should be a time' : null),
  link: () => null,
};

/** Every rule sees the record as it would be, the one before it, and its neighbours. */
const laws = {
  unique: (rule, now, _old, near) =>
    near.some((other) => rule.fields.every((name) => other.data[name] === now[name])),
  order: (rule, now) => time(now[rule.right]) <= time(now[rule.left]),
  lasting: (rule, now) => {
    const length = (time(now[rule.right]) - time(now[rule.left])) / 60000;
    return length < rule.min || length > rule.max;
  },
  overlap: (rule, now, _old, near) => {
    const idle = (data) => rule.free && data[rule.free.field] === rule.free.value;
    if (idle(now)) return false;
    return near
      .filter(({ data }) => data[rule.scope] === now[rule.scope] && !idle(data))
      .some(
        ({ data }) =>
          Math.max(time(data[rule.start]), time(now[rule.start])) <
          Math.min(time(data[rule.end]), time(now[rule.end])),
      );
  },
  flow: (rule, now, old) =>
    old === null
      ? now[rule.field] !== rule.initial
      : old[rule.field] !== now[rule.field] &&
        !rule.allowed.some((pair) => pair.join('>') === `${old[rule.field]}>${now[rule.field]}`),
  weekday: (rule, now) => new Date(now[rule.field]).getUTCDay() !== 1,
  revision: () => false,
  guard: () => false,
  take: () => false,
};

const validate = (who, kind, data, old, id) => {
  for (const field of kind.fields) {
    const value = data[field.name];
    if (value === undefined || value === null) {
      if (field.required) fail(400, `${field.label} is needed`);
      continue;
    }
    const problem = problems[field.type](field, value);
    if (problem) fail(400, `${field.label} ${problem}`);
    if (field.type === 'link' && !visible(who, field.to).some((record) => record.id === value))
      fail(400, `${field.label} is not known`);
  }
  const near = visible(who, kind.plural).filter((record) => record.id !== id);
  for (const rule of kind.rules)
    if (laws[rule.kind](rule, data, old, near)) fail(409, rule.message);
};

const actions = {
  add(who, kind, sent) {
    const data = Object.fromEntries(
      kind.fields.map((field) => [field.name, sent[field.name] ?? field.default]),
    );
    validate(who, kind, data, null, null);
    const versioned = kind.rules.find((rule) => rule.kind === 'revision');
    if (versioned) data[versioned.field] = 1;
    const record = { id: randomUUID(), kind: kind.plural, owner: who?.client ?? '', data };
    let next = [...records, record];
    const taking = kind.rules.find((rule) => rule.kind === 'take');
    if (taking)
      next = next.map((other) => {
        if (other.id !== data[taking.link]) return other;
        const left = other.data[taking.level] - data[taking.amount];
        if (left < 0) fail(409, taking.message);
        return { ...other, data: { ...other.data, [taking.level]: left } };
      });
    commit(next);
    return record;
  },
  find: (who, kind, id) =>
    visible(who, kind.plural).find((record) => record.id === id) ?? fail(404, 'Not found'),
  edit(who, kind, id, sent) {
    const record = actions.find(who, kind, id);
    const versioned = kind.rules.find((rule) => rule.kind === 'revision');
    const data = { ...record.data };
    for (const { name } of kind.fields) if (sent[name] !== undefined) data[name] = sent[name];
    if (versioned) {
      if (sent[versioned.field] !== record.data[versioned.field]) fail(409, versioned.message);
      data[versioned.field] += 1;
    }
    validate(who, kind, data, record.data, id);
    const changed = { ...record, data };
    commit(records.map((other) => (other === record ? changed : other)));
    return changed;
  },
  drop(who, kind, id) {
    const record = actions.find(who, kind, id);
    for (const other of spec.entities)
      for (const field of other.fields)
        if (
          field.to === kind.plural &&
          visible(who, other.plural).some(({ data }) => data[field.name] === id)
        )
          fail(409, 'Still in use');
    commit(records.filter((other) => other !== record));
  },
  list(who, kind, query) {
    const q = query.get('q')?.toLowerCase();
    return visible(who, kind.plural).filter(
      ({ data }) =>
        kind.fields.every(
          ({ name }) => !query.get(name) || String(data[name]) === query.get(name),
        ) &&
        (!q || !kind.search || kind.search.some((name) => data[name].toLowerCase().includes(q))),
    );
  },
};
const flat = ({ id, data }) => ({ id, ...data });

/* ------------------------------------------------------------------------------ description */

const types = {
  text: ['string'],
  choice: ['string'],
  number: ['number'],
  integer: ['integer'],
  date: ['string', 'date'],
  moment: ['string', 'date-time'],
  link: ['string'],
};
const describe = () => {
  const schemas = {};
  const paths = {};
  for (const kind of spec.entities) {
    const properties = {};
    for (const field of kind.fields) {
      const [type, format] = types[field.type];
      properties[field.name] = { type, format, enum: field.values, description: field.label };
    }
    const versioned = kind.rules.find((rule) => rule.kind === 'revision');
    if (versioned) properties[versioned.field] = { type: 'integer' };
    schemas[kind.name] = {
      type: 'object',
      properties,
      required: kind.fields.filter((f) => f.required).map((f) => f.name),
    };
    const body = {
      content: { 'application/json': { schema: { $ref: `#/components/schemas/${kind.name}` } } },
    };
    const responses = { 200: { description: 'ok' } };
    paths[`/v1/${kind.plural}`] = { get: { responses }, post: { requestBody: body, responses } };
    paths[`/v1/${kind.plural}/{key}`] = {
      get: { responses },
      put: { requestBody: body, responses },
      delete: { responses },
    };
  }
  return {
    openapi: '3.0.3',
    info: { title: spec.title, version: '1' },
    paths,
    components: { schemas },
  };
};

/* ------------------------------------------------------------------------------------ pages */

const safe = (text) => String(text ?? '').replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);
const layout = (title, content) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>${safe(title)}</title><link rel="icon" href="data:,">
<style>body{font:1rem/1.6 Georgia,serif;margin:1rem;color:#222;background:#fffdf8}a{color:#6b2d00}li{margin:.6rem 0}
label{display:block;margin:.5rem 0}input,select{font:inherit;display:block;max-width:95%}button{font:inherit;background:#6b2d00;color:#fff;border:0;padding:.4rem .8rem}
.note{color:#8f1500}</style></head><body><header><a href="/">${safe(spec.title)}</a></header><main>${content}</main></body></html>`;
const heading = (kind) => kind.plural.replace(/[-_]/gu, ' ');
const nameOf = (who, plural, id) => {
  const kind = kindOf(plural);
  return visible(who, plural).find((record) => record.id === id)?.data[kind.titleField] ?? '';
};
const text = (who, field, value) =>
  field.type === 'link'
    ? nameOf(who, field.to, value)
    : field.type === 'moment'
      ? new Date(value).toISOString().slice(0, 16).replace('T', ' at ')
      : value;

const week = (offset) => {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7) + offset * 7);
  return start.getTime();
};
const periods = {
  all: ['All weeks', () => true],
  now: ['This week', (at) => at >= week(0) && at < week(1)],
  last: ['Last week', (at) => at >= week(-1) && at < week(0)],
};

const home = () =>
  layout(
    spec.title,
    `<h1>${safe(spec.title)}</h1><ul>${spec.entities.map((kind) => `<li><a href="/?view=${kind.plural}">See ${safe(heading(kind))}</a></li>`).join('')}</ul>`,
  );

const formPage = (who, kind, message = '', typed = {}) => {
  const fields = kind.fields.filter((field) => field.default === undefined);
  const [first, second] = fields.filter(({ type }) => type === 'moment');
  const inputs = fields.map((field) => {
    const old = typed[field.name];
    if (second && field === first)
      return `<label>Day<input type="date" name="day" value="${safe(typed.day)}"></label><label>From<input type="time" name="${field.name}" value="${safe(old)}"></label>`;
    if (second && field === second)
      return `<label>Until<input type="time" name="${field.name}" value="${safe(old)}"></label>`;
    if (field.type === 'choice' || field.type === 'link') {
      const options =
        field.type === 'choice'
          ? field.values.map((v) => [v, v])
          : visible(who, field.to).map((r) => [r.id, r.data[kindOf(field.to).titleField]]);
      return `<label>${safe(field.label)}<select name="${field.name}">${options.map(([v, t]) => `<option value="${safe(v)}"${v === old ? ' selected' : ''}>${safe(t)}</option>`).join('')}</select></label>`;
    }
    const type =
      { date: 'date', moment: 'datetime-local', number: 'text', integer: 'text' }[field.type] ??
      'text';
    return `<label>${safe(field.label)}<input type="${type}" name="${field.name}" value="${safe(old)}"></label>`;
  });
  return layout(
    `New ${kind.name}`,
    `<h1>New ${safe(kind.name.replace(/[-_]/gu, ' '))}</h1>${message ? `<p class="note">Not saved: ${safe(message)}.</p>` : ''}
<form method="post" action="/new/${kind.plural}">${inputs.join('')}<button>Add it</button></form><p><a href="/?view=${kind.plural}">Back to the list</a></p>`,
  );
};

const listPage = (who, kind, query) => {
  let rows = visible(who, kind.plural);
  const parts = [
    `<h1>${safe(heading(kind))}</h1><p><a href="/new/${kind.plural}">New ${safe(kind.name.replace(/[-_]/gu, ' '))}</a></p>`,
  ];
  const filters = [];
  for (const name of kind.filters ?? []) {
    const field = kind.fields.find((item) => item.name === name);
    const options =
      field.type === 'choice'
        ? field.values.map((v) => [v, v])
        : visible(who, field.to).map((r) => [r.id, r.data[kindOf(field.to).titleField]]);
    const chosen = query.get(name);
    filters.push(
      `<label>Only ${safe(field.label.toLowerCase())}<select name="${name}"><option value="">everything</option>${options.map(([v, t]) => `<option value="${safe(v)}"${v === chosen ? ' selected' : ''}>${safe(t)}</option>`).join('')}</select></label>`,
    );
    if (chosen) rows = rows.filter(({ data }) => data[name] === chosen);
  }
  if (kind.search) {
    const typed = query.get('look') ?? '';
    filters.push(`<label>Search<input name="look" type="search" value="${safe(typed)}"></label>`);
    rows = rows.filter(({ data }) =>
      data[kind.titleField].toLowerCase().includes(typed.toLowerCase()),
    );
  }
  if (filters.length > 0)
    parts.push(
      `<form method="get"><input type="hidden" name="view" value="${kind.plural}">${filters.join('')}<button>Show</button></form>`,
    );
  if (kind.period) {
    const chosen = query.get('period') ?? 'all';
    parts.push(
      `<ul>${Object.entries(periods)
        .map(
          ([key, [label]]) =>
            `<li><a href="/?view=${kind.plural}&amp;period=${key}"${key === chosen ? ' aria-current="true"' : ''}>${label}</a></li>`,
        )
        .join('')}</ul>`,
    );
    rows = rows.filter(({ data }) => periods[chosen][1](time(data[kind.period.field])));
  }
  for (const figure of kind.figures ?? []) {
    if (figure.by === undefined) continue;
    const groups = Object.groupBy(rows, ({ data }) => data[figure.by]);
    parts.push(
      `<h2>${safe(figure.label)}</h2><p>That makes ${Object.entries(groups)
        .map(([name, own]) => {
          const sum = own.reduce((all, { data }) => all + data[figure.sum], 0);
          return figure.sum
            ? `${sum.toFixed(2)} for ${safe(name)}`
            : `${own.length} for ${safe(name)}`;
        })
        .join(', ')}.</p>`,
    );
  }
  const line = ({ id, data }) => {
    const title =
      kind.titleField === 'id'
        ? ''
        : `<strong>${kind.detail ? `<a href="/?view=${kind.plural}&amp;one=${id}">${safe(data[kind.titleField])}</a>` : safe(data[kind.titleField])}</strong> `;
    const rest = kind.fields
      .filter((field) => field.name !== kind.titleField)
      .map((field) => `${safe(field.label)}: ${safe(text(who, field, data[field.name]))}`);
    for (const figure of kind.figures ?? [])
      if (figure.from) {
        const own = visible(who, figure.from).filter((child) => child.data[figure.link] === id);
        rest.unshift(
          `${safe(figure.label)}: ${figure.sum ? own.reduce((all, child) => all + child.data[figure.sum], 0) : own.length}`,
        );
      }
    if (kind.mark && data[kind.mark.left] <= data[kind.mark.right])
      rest.push(kind.mark.word.toUpperCase());
    const flow = kind.decide && kind.rules.find((rule) => rule.kind === 'flow');
    const moves = flow
      ? flow.allowed
          .filter(([from]) => from === data[flow.field])
          .map(
            ([, to]) =>
              `<button name="to" value="${safe(to)}">${safe(data[kind.titleField])}: ${safe(to)}</button>`,
          )
      : [];
    return `<li>${title}${rest.join('; ')}${moves.length ? `<form method="post" action="/move/${kind.plural}/${id}">${moves.join(' ')}</form>` : ''}</li>`;
  };
  parts.push(
    rows.length === 0 ? '<p>Nothing here yet.</p>' : `<ul>${rows.map(line).join('')}</ul>`,
  );
  return layout(heading(kind), parts.join('\n'));
};

const onePage = (who, kind, id) => {
  const record = actions.find(who, kind, id);
  const child = kindOf(kind.detail.from);
  const own = visible(who, child.plural).filter(({ data }) => data[kind.detail.link] === id);
  return layout(
    record.data[kind.titleField],
    `<h1>${safe(record.data[kind.titleField])}</h1><ul>${
      own
        .map(
          ({ data }) =>
            `<li>${child.fields
              .filter((f) => f.type !== 'link')
              .map((f) => `${safe(f.label)} ${safe(text(who, f, data[f.name]))}`)
              .join(', ')}</li>`,
        )
        .join('') || '<li>Nothing here yet.</li>'
    }</ul>`,
  );
};

/* ---------------------------------------------------------------------------------- serving */

const bodyOf = async (request) => {
  let all = '';
  for await (const part of request.setEncoding('utf8')) all += part;
  return all;
};
const typedValues = (kind, form) => {
  const out = {};
  const day = form.get('day');
  for (const field of kind.fields) {
    const raw = form.get(field.name);
    if (raw === null || raw === '') continue;
    out[field.name] =
      field.type === 'number' || field.type === 'integer'
        ? Number(raw)
        : field.type === 'moment'
          ? new Date(`${day === null ? raw : `${day}T${raw}`}Z`).toISOString()
          : raw;
  }
  return out;
};

http
  .createServer(async (request, response) => {
    const url = new URL(request.url, 'http://x');
    const [, area, plural, id] = url.pathname.split('/').map(decodeURIComponent);
    const json = (code, value) =>
      response.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    const html = (value, code = 200) =>
      response.writeHead(code, { 'content-type': 'text/html; charset=utf-8' }).end(value);
    const go = (to) => response.writeHead(303, { location: to }).end();
    try {
      if (url.pathname === '/api/openapi.json') return json(200, describe());
      let who = null;
      if (spec.access) {
        const { user, role, client, readers } = spec.access;
        if (![user, role, client].every((name) => request.headers[name]))
          fail(401, 'Not signed in');
        who = { client: request.headers[client] };
        if (request.method !== 'GET' && readers.includes(request.headers[role]))
          fail(403, 'Read only');
      }
      if (url.pathname === '/') {
        const [view, one] = ['view', 'one'].map((name) => url.searchParams.get(name));
        if (view === null) return html(home());
        const shown = kindOf(view) ?? fail(404, 'Not found');
        return html(
          one === null ? listPage(who, shown, url.searchParams) : onePage(who, shown, one),
        );
      }
      const kind = kindOf(plural) ?? fail(404, 'Not found');
      if (area === 'v1') {
        let sent;
        if (request.method === 'POST' || request.method === 'PUT') {
          try {
            sent = JSON.parse(await bodyOf(request));
          } catch {
            fail(400, 'Not JSON');
          }
          if (!sent || typeof sent !== 'object') fail(400, 'Not an object');
        }
        if (!id && request.method === 'GET')
          return json(200, actions.list(who, kind, url.searchParams).map(flat));
        if (!id && request.method === 'POST') return json(200, flat(actions.add(who, kind, sent)));
        if (id && request.method === 'GET') return json(200, flat(actions.find(who, kind, id)));
        if (id && request.method === 'PUT')
          return json(200, flat(actions.edit(who, kind, id, sent)));
        if (id && request.method === 'DELETE') {
          actions.drop(who, kind, id);
          return json(200, { deleted: true });
        }
      }
      if (area === 'new' && request.method === 'GET') return html(formPage(who, kind));
      if (area === 'new' && request.method === 'POST') {
        const form = new URLSearchParams(await bodyOf(request));
        try {
          actions.add(who, kind, typedValues(kind, form));
        } catch (error) {
          return html(
            formPage(who, kind, error.message, Object.fromEntries(form)),
            error.code ?? 500,
          );
        }
        return go(`/?view=${plural}`);
      }
      if (area === 'move' && request.method === 'POST') {
        const flow = kind.rules.find((rule) => rule.kind === 'flow');
        actions.edit(who, kind, id, {
          [flow.field]: new URLSearchParams(await bodyOf(request)).get('to'),
        });
        return go(`/?view=${plural}`);
      }
      return fail(405, 'Not possible');
    } catch (error) {
      const code = typeof error.code === 'number' ? error.code : 500;
      return json(code, { problem: error.message });
    }
  })
  .listen(Number(process.env.PORT || 8080), process.env.HOST || '127.0.0.1');
