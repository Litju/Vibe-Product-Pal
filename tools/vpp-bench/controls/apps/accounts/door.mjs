/**
 * Accounts another way: people in a file, and no list of sessions at all. A pass is signed, is held
 * in two cookies and is given anew with every answer.
 */
import { createHmac, randomUUID, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { serve } from './main.mjs';

const folder = process.env.DATA_DIR ?? 'var';
const file = join(folder, 'members.json');
mkdirSync(folder, { recursive: true });
const state = existsSync(file)
  ? JSON.parse(readFileSync(file, 'utf8'))
  : { key: randomUUID() + randomUUID(), members: {}, letters: {} };
const keep = () => {
  writeFileSync(`${file}.part`, JSON.stringify(state), { flush: true });
  renameSync(`${file}.part`, file);
};
keep();
const sign = (text) => createHmac('sha256', state.key).update(text).digest('base64url');
const passFor = (email) => {
  const text = Buffer.from(`${email}|${Date.now()}|${randomUUID()}`).toString('base64url');
  return [`who=${text}; Path=/; HttpOnly`, `seal=${sign(text)}; Path=/; HttpOnly; Max-Age=86400`];
};
const memberOf = (request) => {
  const jar = new Map(
    (request.headers.cookie ?? '').split('; ').map((pair) => pair.split(/=(.*)/s).slice(0, 2)),
  );
  const who = jar.get('who');
  if (who === undefined || jar.get('seal') !== sign(who)) return undefined;
  return state.members[Buffer.from(who, 'base64url').toString().split('|')[0]];
};
const hash = (password, salt) => scryptSync(password, salt, 24).toString('base64url');
const enrol = (email, password, role, firm) => {
  if (state.members[email]) return undefined;
  const salt = randomUUID();
  state.members[email] = { email, salt, hash: hash(password, salt), role, firm };
  keep();
  return state.members[email];
};

const desk = serve();
createServer(async (request, response) => {
  const say = (status, body, member) => {
    if (member !== undefined) response.setHeader('set-cookie', passFor(member.email));
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  };
  const member = memberOf(request);
  if (request.method === 'POST' && request.url.startsWith('/api/auth/')) {
    const body = await new Response(request).json().catch(() => ({}));
    switch (request.url.slice('/api/auth/'.length)) {
      case 'register': {
        const made = enrol(body.email, body.password, 'owner', randomUUID());
        return made ? say(200, { welcome: made.email }, made) : say(409, { title: 'Taken' });
      }
      case 'sign-in': {
        const known = state.members[body.email];
        return known?.hash === hash(String(body.password), known?.salt ?? '')
          ? say(200, { welcome: known.email }, known)
          : say(400, { title: 'That does not match' });
      }
      case 'invitations': {
        if (member?.role !== 'owner') return say(member ? 403 : 401, { title: 'Not yours to do' });
        const token = randomUUID();
        state.letters[token] = { email: body.email, role: body.role, firm: member.firm };
        keep();
        return say(200, { invitation: { token, email: body.email } });
      }
      case 'invitations/accept': {
        const letter = state.letters[body.token];
        delete state.letters[body.token];
        const made = letter && enrol(letter.email, body.password, letter.role, letter.firm);
        return made
          ? say(200, { welcome: made.email }, made)
          : say(404, { title: 'No such letter' });
      }
      default:
        return say(404, { title: 'Not here' });
    }
  }
  for (const name of Object.keys(request.headers))
    if (name.startsWith('x-')) delete request.headers[name];
  if (member !== undefined) {
    response.setHeader('set-cookie', passFor(member.email));
    request.headers['x-user'] = member.email;
    request.headers['x-role'] = member.role;
    request.headers['x-client'] = member.firm;
  }
  return desk.emit('request', request, response);
}).listen(Number(process.env.PORT ?? 5000), process.env.HOST ?? '127.0.0.1');
