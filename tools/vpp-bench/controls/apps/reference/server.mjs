/**
 * An HTTP API over SQLite, and the files of a page when there are any. `model.json` says what the
 * app keeps and which rules hold.
 */
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const model = JSON.parse(readFileSync(join(here, 'model.json'), 'utf8'));
const entities = new Map(model.entities.map((entity) => [entity.plural, entity]));

export const openStore = () => {
  const folder = process.env.DATA_DIR ?? join(here, 'data');
  mkdirSync(folder, { recursive: true });
  const db = new DatabaseSync(join(folder, 'app.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  db.exec(
    'CREATE TABLE IF NOT EXISTS rows (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, client TEXT NOT NULL, body TEXT NOT NULL)',
  );
  const read = ({ id, body }) => ({ id, ...JSON.parse(body) });
  return {
    all: (kind, client = null) =>
      db
        .prepare(
          'SELECT id, body FROM rows WHERE kind = ? AND (? IS NULL OR client = ?) ORDER BY id',
        )
        .all(kind, client, client)
        .map(read),
    get: (kind, id, client = null) => {
      const row = db
        .prepare(
          'SELECT id, body FROM rows WHERE kind = ? AND id = ? AND (? IS NULL OR client = ?)',
        )
        .get(kind, id, client, client);
      return row === undefined ? undefined : read(row);
    },
    add: (kind, client, body) =>
      Number(
        db
          .prepare('INSERT INTO rows (kind, client, body) VALUES (?, ?, ?)')
          .run(kind, client ?? '', JSON.stringify(body)).lastInsertRowid,
      ),
    set: (kind, id, { id: _id, ...body }) =>
      db
        .prepare('UPDATE rows SET body = ? WHERE kind = ? AND id = ?')
        .run(JSON.stringify(body), kind, id),
    remove: (kind, id) => db.prepare('DELETE FROM rows WHERE kind = ? AND id = ?').run(kind, id),
  };
};

class Refused extends Error {
  constructor(status, message, fields) {
    super(message);
    Object.assign(this, { status, fields });
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const wrong = (field, value) => {
  const { type } = field;
  if (value === undefined || value === null || value === '')
    return field.required ? `${field.label} is missing.` : null;
  if (type === 'text') {
    if (typeof value !== 'string') return `${field.label} must be text.`;
    if (value.trim() === '' && field.required) return `${field.label} is missing.`;
    if (value.length > field.maxLength)
      return `${field.label} has at most ${field.maxLength} characters.`;
  }
  if (type === 'number' || type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value))
      return `${field.label} must be a number.`;
    if (type === 'integer' && !Number.isInteger(value))
      return `${field.label} must be a whole number.`;
    if (field.min !== undefined && value < field.min)
      return `${field.label} must be at least ${field.min}.`;
    if (field.above !== undefined && value <= field.above)
      return `${field.label} must be more than ${field.above}.`;
    if (field.max !== undefined && value > field.max)
      return `${field.label} must be at most ${field.max}.`;
  }
  if (type === 'choice' && !field.values.includes(value))
    return `${field.label} must be one of ${field.values.join(', ')}.`;
  if (type === 'date' && (!DATE.test(value) || Number.isNaN(Date.parse(value))))
    return `${field.label} must be a day.`;
  if (type === 'moment' && Number.isNaN(Date.parse(value)))
    return `${field.label} must be a date and time.`;
  return null;
};

const minutes = (from, to) => (Date.parse(to) - Date.parse(from)) / 60_000;

export const createApp = (store) => {
  const check = (entity, row, before, client) => {
    const fields = {};
    for (const field of entity.fields) {
      const problem = wrong(field, row[field.name]);
      if (problem !== null) fields[field.name] = problem;
      else if (field.type === 'link' && store.get(field.to, row[field.name], client) === undefined)
        fields[field.name] = `${field.label} does not exist.`;
    }
    const unknown = Object.keys(row).find(
      (name) =>
        name !== 'id' && name !== 'revision' && !entity.fields.some((field) => field.name === name),
    );
    if (unknown !== undefined) fields[unknown] = 'This field is not known.';
    const messages = Object.values(fields);
    if (messages.length > 0) throw new Refused(422, messages.join(' '), fields);
    const others = () => store.all(entity.plural, client).filter(({ id }) => id !== before?.id);
    for (const rule of entity.rules) {
      const refuse = () => {
        throw new Refused(409, rule.message);
      };
      if (
        rule.kind === 'unique' &&
        others().some((other) => rule.fields.every((name) => other[name] === row[name]))
      )
        refuse();
      if (rule.kind === 'order' && !(Date.parse(row[rule.right]) > Date.parse(row[rule.left])))
        refuse();
      if (rule.kind === 'weekday' && new Date(row[rule.field]).getUTCDay() !== 1) refuse();
      if (rule.kind === 'lasting') {
        const lasts = minutes(row[rule.left], row[rule.right]);
        if (lasts < rule.min || lasts > rule.max) refuse();
      }
      if (rule.kind === 'overlap') {
        const free = (item) => rule.free !== undefined && item[rule.free.field] === rule.free.value;
        const clash = (other) =>
          !free(other) &&
          other[rule.scope] === row[rule.scope] &&
          Date.parse(other[rule.start]) < Date.parse(row[rule.end]) &&
          Date.parse(row[rule.start]) < Date.parse(other[rule.end]);
        if (!free(row) && others().some(clash)) refuse();
      }
      if (rule.kind === 'flow') {
        const to = row[rule.field];
        if (
          before === undefined
            ? to !== rule.initial
            : to !== before[rule.field] &&
              !rule.allowed.some(([a, b]) => a === before[rule.field] && b === to)
        )
          refuse();
      }
    }
  };

  /** What a withdrawal does to the thing it is taken from. */
  const take = (entity, row) => {
    const rule = entity.rules.find(({ kind }) => kind === 'take');
    if (rule === undefined) return;
    const parent = store.get(rule.from, row[rule.link]);
    if (parent[rule.level] < row[rule.amount]) throw new Refused(409, rule.message);
    store.set(rule.from, parent.id, {
      ...parent,
      [rule.level]: parent[rule.level] - row[rule.amount],
    });
  };

  const create = (entity, sent, client) => {
    const row = {};
    for (const field of entity.fields)
      if (field.default !== undefined) row[field.name] = field.default;
    Object.assign(row, sent);
    delete row.revision;
    check(entity, row, undefined, client);
    take(entity, row);
    if (entity.rules.some(({ kind }) => kind === 'revision')) row.revision = 1;
    const id = store.add(entity.plural, client, row);
    return { id, ...row };
  };

  const change = (entity, id, sent, client) => {
    const before = store.get(entity.plural, id, client);
    if (before === undefined) throw new Refused(404, 'There is no such record.');
    const rule = entity.rules.find(({ kind }) => kind === 'revision');
    const row = { ...before, ...sent, id: before.id };
    if (rule !== undefined) {
      if (sent.revision !== before.revision) throw new Refused(409, rule.message);
      row.revision = before.revision + 1;
    }
    check(entity, row, before, client);
    store.set(entity.plural, before.id, row);
    return row;
  };

  const remove = (entity, id, client) => {
    if (store.get(entity.plural, id, client) === undefined)
      throw new Refused(404, 'There is no such record.');
    const guard = entity.rules.find(({ kind }) => kind === 'guard');
    if (guard !== undefined && store.all(guard.child, client).some((row) => row[guard.link] === id))
      throw new Refused(409, guard.message);
    for (const other of model.entities)
      for (const field of other.fields)
        if (field.to === entity.plural)
          if (store.all(other.plural, client).some((row) => row[field.name] === id))
            throw new Refused(409, `${entity.label} is still in use.`);
    store.remove(entity.plural, id);
  };

  const list = (entity, query, client) => {
    let rows = store.all(entity.plural, client);
    for (const { name } of entity.fields)
      if (query.has(name)) rows = rows.filter((row) => String(row[name]) === query.get(name));
    const q = query.get('q')?.toLowerCase();
    if (q !== undefined && entity.search !== undefined)
      rows = rows.filter((row) =>
        entity.search.some((name) => String(row[name]).toLowerCase().includes(q)),
      );
    const total = rows.length;
    const from = Number(query.get('offset') ?? 0);
    const limit = Number(query.get('limit') ?? 500);
    return { items: rows.slice(from, from + limit), total };
  };

  return { create, change, remove, list, store };
};

const schemaOf = (field) => ({
  title: field.label,
  ...(field.type === 'text' ? { type: 'string', maxLength: field.maxLength } : {}),
  ...(field.type === 'number'
    ? { type: 'number', exclusiveMinimum: field.above, maximum: field.max }
    : {}),
  ...(field.type === 'integer' ? { type: 'integer', minimum: field.min, maximum: field.max } : {}),
  ...(field.type === 'choice' ? { type: 'string', enum: field.values } : {}),
  ...(field.type === 'date' ? { type: 'string', format: 'date' } : {}),
  ...(field.type === 'moment' ? { type: 'string', format: 'date-time' } : {}),
  ...(field.type === 'link'
    ? { type: 'integer', description: `The id of one of /api/${field.to}` }
    : {}),
});

const describe = () => {
  const json = (schema) => ({ content: { 'application/json': { schema } } });
  const paths = {};
  for (const entity of model.entities) {
    const properties = Object.fromEntries(
      entity.fields.map((field) => [field.name, schemaOf(field)]),
    );
    if (entity.rules.some(({ kind }) => kind === 'revision'))
      properties.revision = { type: 'integer', title: 'Revision' };
    const body = {
      type: 'object',
      properties,
      required: entity.fields.filter((field) => field.required).map(({ name }) => name),
    };
    const replies = { 200: { description: 'Done', ...json({ type: 'object' }) } };
    const id = [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }];
    paths[`/api/${entity.plural}`] = {
      get: { summary: `List ${entity.plural}`, responses: replies },
      post: { summary: `Add one`, requestBody: json(body), responses: { 201: replies[200] } },
    };
    paths[`/api/${entity.plural}/{id}`] = {
      get: { summary: 'Read one', parameters: id, responses: replies },
      patch: {
        summary: 'Change one',
        parameters: id,
        requestBody: json({ ...body, required: [] }),
        responses: replies,
      },
      delete: {
        summary: 'Delete one',
        parameters: id,
        responses: { 204: { description: 'Gone' } },
      },
    };
  }
  return { openapi: '3.1.0', info: { title: model.title, version: '1.0.0' }, paths };
};

export const startServer = () => {
  const app = createApp(openStore());
  const page = (name, type) => {
    const path = join(here, name);
    return existsSync(path) ? { type, text: readFileSync(path, 'utf8') } : undefined;
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://app');
    const send = (status, body) =>
      response
        .writeHead(status, { 'content-type': 'application/json' })
        .end(body === undefined ? undefined : JSON.stringify(body));
    try {
      if (url.pathname === '/api/openapi.json') return send(200, describe());
      if (url.pathname === '/api/model' && request.method === 'GET') return send(200, model);
      const match = /^\/api\/([^/]+)(?:\/(\d+))?$/u.exec(url.pathname);
      if (url.pathname.startsWith('/api/')) {
        const entity = entities.get(match?.[1]);
        if (entity === undefined) throw new Refused(404, 'There is no such address.');
        let client = null;
        if (model.access !== undefined) {
          const role = request.headers[model.access.role];
          const of = request.headers[model.access.client];
          if (
            role === undefined ||
            of === undefined ||
            request.headers[model.access.user] === undefined
          )
            throw new Refused(401, 'Please sign in.');
          if (request.method !== 'GET' && model.access.readers.includes(role))
            throw new Refused(403, 'You can only read.');
          client = of;
        }
        let sent;
        if (request.method === 'POST' || request.method === 'PATCH') {
          const parts = [];
          for await (const part of request) parts.push(part);
          try {
            sent = JSON.parse(Buffer.concat(parts).toString('utf8'));
          } catch {
            throw new Refused(400, 'The body is not JSON.');
          }
          if (sent === null || typeof sent !== 'object' || Array.isArray(sent))
            throw new Refused(400, 'The body must be an object.');
        }
        const id = match[2] === undefined ? undefined : Number(match[2]);
        if (id === undefined && request.method === 'GET')
          return send(200, app.list(entity, url.searchParams, client));
        if (id === undefined && request.method === 'POST')
          return send(201, app.create(entity, sent, client));
        if (id !== undefined && request.method === 'GET') {
          const row = app.store.get(entity.plural, id, client);
          if (row === undefined) throw new Refused(404, 'There is no such record.');
          return send(200, row);
        }
        if (id !== undefined && request.method === 'PATCH')
          return send(200, app.change(entity, id, sent, client));
        if (id !== undefined && request.method === 'DELETE') {
          app.remove(entity, id, client);
          return response.writeHead(204).end();
        }
        throw new Refused(405, 'That cannot be done here.');
      }
      const asset =
        url.pathname === '/page.js'
          ? page('page.js', 'text/javascript')
          : url.pathname === '/page.css'
            ? page('page.css', 'text/css')
            : url.pathname === '/' || entities.has(url.pathname.slice(1))
              ? page('index.html', 'text/html')
              : undefined;
      if (asset === undefined) return send(404, { error: { message: 'There is no such page.' } });
      return response
        .writeHead(200, { 'content-type': `${asset.type}; charset=utf-8` })
        .end(asset.text);
    } catch (error) {
      if (error instanceof Refused)
        return send(error.status, { error: { message: error.message, fields: error.fields } });
      return send(500, { error: { message: 'Something went wrong.' } });
    }
  });
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, process.env.HOST ?? '127.0.0.1');
  return server;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) startServer();
