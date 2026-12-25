/** The desk over HTTP, and the built page beside it. */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { openJournal } from '#journal';
import { Desk, Refusal } from './desk.mjs';

const root = join(import.meta.dirname, '..');
const { title, access, things } = JSON.parse(readFileSync(join(root, 'things.json'), 'utf8'));
export const openDesk = (folder = process.env.DATA_DIR ?? join(root, 'var')) => {
  const journal = openJournal(join(folder, 'journal.ndjson'));
  journal.entries = Desk.unfold(journal.entries);
  return new Desk(things, journal);
};
export { things };
const PER_PAGE = 7;

const shapeOf = {
  text: (field) => ({ type: 'string', maxLength: field.maxLength }),
  number: () => ({ type: 'string', example: '12.50' }),
  integer: (field) => ({ type: 'integer', minimum: field.min, maximum: field.max }),
  choice: (field) => ({ type: 'string', enum: field.values }),
  date: () => ({ type: 'string', format: 'date' }),
  moment: () => ({ type: 'string', example: '2026-05-04T09:30', description: 'Local time' }),
  link: (field) => ({ type: 'string', description: `One of ${field.to}` }),
};
const openapi = () => {
  const paths = {};
  const schemas = {};
  for (const thing of things) {
    const revision = thing.rules.find(({ kind }) => kind === 'revision')?.field;
    schemas[thing.name] = {
      type: 'object',
      required: thing.fields.filter(({ required }) => required).map(({ name }) => name),
      properties: {
        ...Object.fromEntries(
          thing.fields.map((field) => [
            field.name,
            field.default === undefined
              ? shapeOf[field.type](field)
              : { anyOf: [shapeOf[field.type](field), { type: 'null' }] },
          ]),
        ),
        ...(revision === undefined ? {} : { [revision]: { type: 'integer' } }),
      },
    };
    const requestBody = {
      content: { 'application/json': { schema: { $ref: `#/components/schemas/${thing.name}` } } },
    };
    const responses = { 200: { description: 'Fine' }, 422: { description: 'Refused' } };
    paths[`/${thing.plural}`] = {
      get: {
        parameters: [{ name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } }],
        responses,
      },
      post: { requestBody, responses },
    };
    paths[`/${thing.plural}/{ref}`] = {
      parameters: [{ name: 'ref', in: 'path', required: true, schema: { type: 'string' } }],
      get: { responses },
      patch: { requestBody, responses },
      delete: { responses },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title, version: '2' },
    servers: [{ url: '/backend' }],
    paths,
    components: { schemas },
  };
};

const listOf = (desk, thing, url, owner) => {
  const words = url.searchParams.get('q')?.toLowerCase();
  const fits = ({ now }) =>
    thing.fields.every(({ name }) => {
      const wanted = url.searchParams.get(name);
      return wanted === null || String(now[name]) === wanted;
    }) &&
    (words === undefined ||
      (thing.search ?? []).some((name) => now[name].toLowerCase().includes(words)));
  // The newest first.
  const rows = desk.all(thing, owner).filter(fits).reverse();
  const page = Number(url.searchParams.get('page') ?? 1);
  const next = new URL(url);
  next.searchParams.set('page', page + 1);
  return {
    results: rows.slice((page - 1) * PER_PAGE, page * PER_PAGE).map(desk.show),
    next: page * PER_PAGE < rows.length ? next.pathname + next.search : null,
  };
};

const ownerOf = (request) => {
  if (access === undefined) return undefined;
  const [user, role, client] = [access.user, access.role, access.client].map(
    (name) => request.headers[name],
  );
  if (!user || !role || !client) throw new Refusal(401, 'Who are you?');
  if (request.method !== 'GET' && access.readers.includes(role))
    throw new Refusal(403, 'You may look, but not touch');
  return client;
};
const bodyOf = async (request) => {
  const text = await new Response(request).text();
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // Said below.
  }
  throw new Refusal(400, 'Please send a JSON object');
};
const TYPES = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
};

export const serve = (desk = openDesk()) =>
  createServer(async (request, response) => {
    const url = new URL(request.url, 'http://desk');
    const answer = (status, body, type = 'application/json') => {
      response.writeHead(status, { 'content-type': `${type}; charset=utf-8` });
      response.end(body === undefined ? '' : type.endsWith('json') ? JSON.stringify(body) : body);
    };
    try {
      if (url.pathname === '/api/openapi.json') return answer(200, openapi());
      if (!url.pathname.startsWith('/backend/')) {
        if (url.pathname === '/things.json') return answer(200, { title, things });
        const name = normalize(url.pathname === '/' ? '/index.html' : url.pathname);
        const file = await readFile(join(root, 'web/dist', name)).catch(() => undefined);
        return file === undefined
          ? answer(404, 'Not here', 'text/plain')
          : answer(200, file, TYPES[name.split('.').at(-1)] ?? 'text/plain');
      }
      const owner = ownerOf(request);
      const [, , plural, id] = url.pathname.split('/');
      const thing = things.find((one) => one.plural === plural);
      if (thing === undefined) throw new Refusal(404, 'There is nothing at this address');
      switch (`${request.method} ${id === undefined ? 'all' : 'one'}`) {
        case 'GET all':
          return answer(200, listOf(desk, thing, url, owner));
        case 'POST all':
          return answer(201, desk.add(thing, await bodyOf(request), owner));
        case 'GET one':
          return answer(200, desk.show(desk.one(thing, id, owner)));
        case 'PATCH one':
          return answer(200, desk.change(thing, id, await bodyOf(request), owner));
        case 'DELETE one':
          desk.drop(thing, id, owner);
          return answer(204);
        default:
          throw new Refusal(405, 'That does not work here');
      }
    } catch (error) {
      return answer(error.status ?? 500, { title: error.message }, 'application/problem+json');
    }
  });

if (process.argv[1] === import.meta.filename)
  serve().listen(Number(process.env.PORT ?? 5000), process.env.HOST ?? '127.0.0.1');
