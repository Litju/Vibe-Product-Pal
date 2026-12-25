/** Accounts in front of an app that believes headers: only this file may set them. */
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from './server.mjs';

const app = startServer();
const db = new DatabaseSync(join(process.env.DATA_DIR ?? 'data', 'accounts.db'));
db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT, secret TEXT, role TEXT, client TEXT);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, person INTEGER);
CREATE TABLE IF NOT EXISTS invitations (token TEXT PRIMARY KEY, email TEXT, role TEXT, client TEXT);`);
const ROLES = ['admin', 'author', 'reviewer', 'viewer'];
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const lock = (password, salt = randomBytes(16).toString('hex')) =>
  `${salt}:${scryptSync(password, salt, 32).toString('hex')}`;
const opens = (password, secret) =>
  timingSafeEqual(Buffer.from(lock(password, secret.split(':')[0])), Buffer.from(secret));
const add = ({ email, name, password }, role, client) => {
  if (typeof password !== 'string' || password.length < 10) fail(422, 'The password is too short.');
  if (db.prepare('SELECT 1 FROM people WHERE email = ?').get(email) !== undefined)
    fail(409, 'There is already an account with this address.');
  return db
    .prepare('INSERT INTO people (email, name, secret, role, client) VALUES (?, ?, ?, ?, ?)')
    .run(email, name, lock(password), role, client).lastInsertRowid;
};
const session = (person) => {
  const token = randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions VALUES (?, ?)').run(token, person);
  return { 'set-cookie': `desk-session=${token}; HttpOnly; SameSite=Strict; Path=/` };
};
const personOf = (request) => {
  const token = /(?:^|; )desk-session=([^;]+)/u.exec(request.headers.cookie ?? '')?.[1];
  return db
    .prepare('SELECT people.* FROM sessions JOIN people ON people.id = person WHERE token = ?')
    .get(token ?? '');
};
const actions = {
  register(body) {
    const client = randomBytes(8).toString('hex');
    return [201, {}, session(add(body, 'admin', client))];
  },
  'sign-in'({ email, password }) {
    const person = db.prepare('SELECT * FROM people WHERE email = ?').get(email ?? '');
    if (person === undefined || !opens(String(password), person.secret))
      fail(401, 'The address or the password is wrong.');
    return [200, {}, session(person.id)];
  },
  invitations({ email, role }, person) {
    if (person === undefined) fail(401, 'Please sign in.');
    if (person.role !== 'admin') fail(403, 'Only an administrator can invite.');
    if (!ROLES.includes(role)) fail(422, 'There is no such role.');
    const token = randomBytes(24).toString('hex');
    db.prepare('INSERT INTO invitations VALUES (?, ?, ?, ?)').run(
      token,
      email,
      role,
      person.client,
    );
    return [201, { token }];
  },
  'invitations/accept'(body) {
    const found = db.prepare('SELECT * FROM invitations WHERE token = ?').get(body.token ?? '');
    if (found === undefined) fail(410, 'This invitation does not count any more.');
    const person = add({ ...body, email: found.email }, found.role, found.client);
    db.prepare('DELETE FROM invitations WHERE token = ?').run(found.token);
    return [201, {}, session(person)];
  },
};

createServer(async (request, response) => {
  const send = (status, body, headers = {}) =>
    response
      .writeHead(status, { 'content-type': 'application/json', ...headers })
      .end(JSON.stringify(body));
  try {
    if (request.method !== 'GET' && request.headers.origin !== `http://${request.headers.host}`)
      fail(403, 'This request comes from another place.');
    const person = personOf(request);
    const { pathname } = new URL(request.url, 'http://app');
    const action = actions[/^\/api\/auth\/(.+)$/u.exec(pathname)?.[1]];
    if (action !== undefined && request.method === 'POST')
      return send(...action(await new Response(request).json(), person));
    for (const name of ['x-user', 'x-role', 'x-client']) delete request.headers[name];
    if (person !== undefined)
      Object.assign(request.headers, {
        'x-user': person.email,
        'x-role': person.role,
        'x-client': person.client,
      });
    return app.emit('request', request, response);
  } catch (error) {
    return send(error.status ?? 500, { error: { message: error.message } });
  }
}).listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
