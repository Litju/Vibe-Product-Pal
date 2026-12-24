/**
 * Black-box checks of sign-in, roles, invitations and tenant isolation. They see only HTTP
 * responses and the access contract in the specification, and share no code with the generated
 * tests or the generator. What each role may do is worked out here again, from the contract.
 *
 *   runAuthSteps       the running app with its default settings
 *   runAuthLimitSteps  expiry and exhaustion, against an app started with short lifetimes
 *   signUpClient       an authenticated client with the shape of makeClient in api-checks.mjs
 */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { counter, Sampler, stateChange } from './api-checks.mjs';

const PASSWORD = 'qualifier long passphrase';
const JSON_TYPE = 'application/json';

/** One request on a connection of its own. Unlike fetch, this can send any Host. */
const exchange = (url, method, headers, payload) =>
  new Promise((resolve, reject) => {
    const send = url.startsWith('https:') ? httpsRequest : httpRequest;
    const fail = (error) =>
      reject(new Error(`${method} ${url} got no answer: ${error.code ?? error.message}`));
    const length = payload === undefined ? {} : { 'content-length': Buffer.byteLength(payload) };
    const request = send(url, { method, headers: { ...headers, ...length }, agent: false });
    request.setTimeout(30000, () => request.destroy(new Error('it took 30 seconds')));
    request.on('error', fail);
    request.on('response', (response) => {
      const parts = [];
      let size = 0;
      response.on('data', (part) => {
        size += part.length;
        // The app is not trusted, so an endless answer must not use up the evaluator's memory.
        if (size > 8 * 1024 * 1024) request.destroy(new Error('the answer is larger than 8 MB'));
        else parts.push(part);
      });
      response.on('error', fail);
      response.on('end', () =>
        resolve({
          status: response.statusCode,
          headers: response.headers,
          text: Buffer.concat(parts).toString('utf8'),
        }),
      );
    });
    request.end(payload);
  });

/** One browser: it keeps cookies, and sends Origin and Fetch Metadata the way a page of the app does. */
export class Browser {
  constructor(base, cookies = []) {
    this.base = base;
    this.cookies = new Map(cookies);
    /** The Set-Cookie headers of the last response. */
    this.setCookies = [];
  }

  /** The same cookies in a second browser, as a thief would have them. */
  copy() {
    return new Browser(this.base, this.cookies);
  }

  async send(method, path, { body, raw, headers = {}, type = JSON_TYPE } = {}) {
    const sent = { origin: this.base, 'sec-fetch-site': 'same-origin' };
    if (this.cookies.size > 0)
      sent.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    if (payload !== undefined) sent['content-type'] = type;
    for (const [name, value] of Object.entries(headers))
      if (value === null) delete sent[name];
      else sent[name] = value;
    const response = await exchange(this.base + path, method, sent, payload);
    this.setCookies = response.headers['set-cookie'] ?? [];
    for (const line of this.setCookies) {
      const [pair, ...attributes] = line.split(';').map((part) => part.trim());
      const at = pair.indexOf('=');
      const name = pair.slice(0, at);
      const value = pair.slice(at + 1);
      if (value === '' || attributes.some((item) => /^max-age=0$/i.test(item)))
        this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const { text } = response;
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
      type: response.headers['content-type'] ?? '',
      headers: response.headers,
    };
  }

  /** The signature of makeClient, so the checks in api-checks.mjs can run as this person. */
  get client() {
    const client = (method, path, options) => this.send(method, path, options);
    client.browser = this;
    return client;
  }
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

const emailOf = (name) => `${name}@qualify.example`;

const must = (reply, status, what) => {
  if (reply.status !== status)
    throw new Error(`${what} returned ${reply.status}: ${reply.text.slice(0, 200)}`);
  return reply;
};

/** Signs up a new organization and returns the browser of its administrator. */
export const signUp = async (base, name, password = PASSWORD) => {
  const browser = new Browser(base);
  must(
    await browser.send('POST', '/api/auth/register', {
      body: { organization_name: `Org ${name}`, name, email: emailOf(name), password },
    }),
    201,
    'signing up',
  );
  return browser;
};

/**
 * An authenticated client for the other checks: `client(method, path, { body, raw })`.
 * `client.browser.cookies` holds its cookies, for example to put them into a real browser.
 */
export const signUpClient = async (base, tag) => (await signUp(base, `client-${tag}`)).client;

/** Signs up an account whose email and password can be typed into the app's own form. */
export const signUpAccount = async (base, name) => {
  const { client } = await signUp(base, name);
  return { email: emailOf(name), password: PASSWORD, client };
};

const signIn = async (base, name, password = PASSWORD, browser = new Browser(base)) => {
  const reply = await browser.send('POST', '/api/auth/sign-in', {
    body: { email: emailOf(name), password },
  });
  return { browser, reply };
};

const invite = async (admin, name, role) =>
  must(
    await admin.send('POST', '/api/auth/invitations', { body: { email: emailOf(name), role } }),
    201,
    'inviting',
  ).json;

const accept = (browser, token, name) =>
  browser.send('POST', '/api/auth/invitations/accept', {
    body: { token, name, password: PASSWORD },
  });

/** Someone who joins the organization of admin in the given role. */
const join = async (admin, name, role) => {
  const browser = new Browser(admin.base);
  must(await accept(browser, (await invite(admin, name, role)).token, name), 201, 'joining');
  return browser;
};

const memberId = async (admin, name) => {
  const { json } = must(await admin.send('GET', '/api/auth/members'), 200, 'listing members');
  return json.items.find(({ email }) => email === emailOf(name))?.id;
};

/** Whether the browser still has a session that opens something. */
const isSignedIn = async (browser) => {
  const { json } = await browser.send('GET', '/api/auth/session');
  return json?.session != null;
};

const PUBLIC = [
  'GET /api/health',
  'GET /api/openapi.json',
  'GET /api/auth/session',
  'POST /api/auth/register',
  'POST /api/auth/sign-in',
  'POST /api/auth/invitations/inspect',
  'POST /api/auth/invitations/accept',
];
/** Account routes only a signed-in person may use, whatever the app's own document lists. */
const PROTECTED = [
  'POST /api/auth/sign-out',
  'POST /api/auth/sign-out-everywhere',
  'GET /api/auth/members',
  'PATCH /api/auth/members/1',
  'DELETE /api/auth/members/1',
  'GET /api/auth/invitations',
  'POST /api/auth/invitations',
  'DELETE /api/auth/invitations/1',
];

/** The contract, read again: what a role may do with an entity. */
const contractFor = (access, entity) => {
  const rule = access.entities.find((candidate) => candidate.entity === entity.name);
  const own = rule.ownRows;
  return {
    guards: rule.guards ?? [],
    may: (role, operation) => (rule.allow[operation] ?? []).includes(role),
    /** Whether this role reaches only its own rows with the operation. */
    limited: (role, operation) =>
      own !== undefined &&
      own.roles.includes(role) &&
      (own.operations.includes('read') || own.operations.includes(operation)),
  };
};

/** A change that keeps the row valid: a free text field, or a number away from its limits. */
const harmlessPatch = (entity) => {
  const used = new Set(
    (entity.invariants ?? []).flatMap((rule) =>
      [rule.left, rule.right, rule.start, rule.end, rule.field, rule.fields, rule.scope].flat(),
    ),
  );
  const free = entity.fields.filter((field) => !used.has(field.name) && !field.unique);
  const text = free.find((field) => field.type === 'text');
  if (text !== undefined)
    return { [text.name]: 'Changed by the qualifier'.slice(0, text.maxLength ?? 60) };
  const number = free.find((field) => field.type === 'integer' || field.type === 'number');
  if (number !== undefined)
    return { [number.name]: Math.min(number.max ?? 7, (number.min ?? 1) + 5) };
  const flag = free.find((field) => field.type === 'boolean');
  if (flag !== undefined) return { [flag.name]: false };
  const unique = entity.fields.find((field) => field.type === 'text');
  return unique === undefined
    ? null
    : { [unique.name]: 'Changed by the qualifier'.slice(0, unique.maxLength ?? 60) };
};

export const runAuthSteps = async ({ ledger, prefix, base, spec, tag, requires }) => {
  const { entities, access } = spec.dataModel;
  const id = (name) => `${prefix}:auth:${name}`;
  const step = (name, run, extra = ['sign-up']) =>
    ledger.step({
      id: id(name),
      name: `auth: ${name}`,
      requires: [...requires, ...extra.map(id)],
      command: `${base} (HTTP)`,
      run: async () => {
        const c = counter();
        await run(c);
        return { ok: true, detail: `${c.count} assertions` };
      },
    });
  let people = 0;
  /** A name nobody used before in this run. */
  const fresh = (what) => `${what}-${tag}-${(people += 1)}`;
  // Every sampler numbers its values from another start, so two people in one organization never clash.
  let samplers = 0;
  const samplerFor = (browser) => {
    const sampler = new Sampler(browser.client, entities, `${tag}${(samplers += 1)}`);
    sampler.slot = samplers * 150;
    return sampler;
  };
  const refused = (c, reply, status, what) => {
    c.equal(reply.status, status, what);
    c.check(typeof reply.json?.error?.code === 'string', `${what}: no error envelope`);
  };

  let admin;
  const adminName = fresh('admin');
  let adminRows;

  await step(
    'sign-up',
    async (c) => {
      admin = await signUp(base, adminName);
      adminRows = samplerFor(admin);
      const { json } = await admin.send('GET', '/api/auth/session');
      c.equal(json?.session?.role, 'admin', 'the first person is the administrator');
      const [cookie] = admin.cookies.values();
      c.check((cookie ?? '').length >= 32, 'the session token must be long');
      const again = await new Browser(base).send('POST', '/api/auth/register', {
        body: {
          organization_name: 'Copy',
          name: 'Copy',
          email: emailOf(adminName).toUpperCase(),
          password: PASSWORD,
        },
      });
      refused(c, again, 409, 'an email signs up once, whatever its capitals');
      const weak = await new Browser(base).send('POST', '/api/auth/register', {
        body: {
          organization_name: 'W',
          name: 'W',
          email: emailOf(fresh('weak')),
          password: 'short',
        },
      });
      refused(c, weak, 422, 'a short password');
    },
    [],
  );

  await step('cookie', async (c) => {
    const { browser, reply } = await signIn(base, adminName);
    c.equal(reply.status, 200, 'sign-in');
    c.equal(browser.setCookies.length, 1, 'one cookie');
    const line = browser.setCookies[0] ?? '';
    c.check(/;\s*httponly/i.test(line), 'the cookie must be HttpOnly');
    c.check(/;\s*samesite=(strict|lax)/i.test(line), 'the cookie must be SameSite');
    c.check(/;\s*path=\/(;|$)/i.test(line), 'the cookie must cover the whole app');
    c.check(!/;\s*domain=/i.test(line), 'the cookie must stay on this host');
    c.equal(/;\s*secure/i.test(line), base.startsWith('https:'), 'Secure exactly on https');
    c.check(!reply.text.includes([...browser.cookies.values()][0]), 'the token is not in the body');
  });

  await step('anonymous', async (c) => {
    const visitor = new Browser(base);
    const document = (await visitor.send('GET', '/api/openapi.json')).json;
    let tried = 0;
    for (const [path, methods] of Object.entries(document?.paths ?? {}))
      for (const method of Object.keys(methods).map((name) => name.toUpperCase())) {
        if (PUBLIC.includes(`${method} ${path}`)) continue;
        tried += 1;
        const options = method === 'POST' || method === 'PATCH' ? { body: {} } : {};
        const url = path.replace('{id}', '1');
        refused(c, await visitor.send(method, url, options), 401, `visitor: ${method} ${path}`);
      }
    c.check(tried >= entities.length * 2, 'the document must list the routes');
    // The document is the app's own, so the account routes of the contract are tried regardless.
    for (const route of PROTECTED) {
      const [method, path] = route.split(' ');
      const options = method === 'POST' || method === 'PATCH' ? { body: {} } : {};
      c.equal((await visitor.send(method, path, options)).status, 401, `visitor: ${route}`);
    }
    for (const entity of entities) {
      const reply = await visitor.send('GET', `/api/${entity.plural}`);
      refused(c, reply, 401, `visitor lists ${entity.plural}`);
      const head = await visitor.send('HEAD', `/api/${entity.plural}`);
      c.equal(head.status, 401, `visitor sends HEAD to ${entity.plural}`);
    }
    const madeUp = new Browser(base, [[[...admin.cookies.keys()][0], 'A'.repeat(43)]]);
    refused(c, await madeUp.send('GET', '/api/auth/members'), 401, 'a made-up session');
    const unknown = await admin.send('GET', '/api/no-such-route');
    refused(c, unknown, 404, 'an unknown route');
  });

  await step('uniform-sign-in', async (c) => {
    const known = { times: [], reply: null };
    const unknown = { times: [], reply: null };
    for (let round = 0; round < 7; round += 1)
      for (const [side, name] of [
        [known, adminName],
        [unknown, fresh('nobody')],
      ]) {
        const from = performance.now();
        ({ reply: side.reply } = await signIn(base, name, 'a wrong password'));
        side.times.push(performance.now() - from);
      }
    refused(c, known.reply, 401, 'a wrong password');
    c.equal(unknown.reply.status, 401, 'an unknown email');
    c.equal(unknown.reply.json, known.reply.json, 'both answers must be the same');
    // The quickest answer of each kind: a busy computer slows some answers, but speeds none up.
    const [fast, slow] = [Math.min(...known.times), Math.min(...unknown.times)].sort(
      (a, b) => a - b,
    );
    c.check(
      slow - fast < Math.max(25, slow * 0.5),
      `the time gives the account away: ${Math.round(slow)} ms against ${Math.round(fast)} ms`,
    );
  });

  await step('session-fixation', async (c) => {
    const name = fresh('fixed');
    const victim = await signUp(base, name);
    const [cookieName, before] = [...victim.cookies][0];
    const thief = victim.copy();
    // Signing in again must give a new token and end the old one.
    const again = await signIn(base, name, PASSWORD, victim);
    c.equal(again.reply.status, 200, 'signing in again');
    c.check(victim.cookies.get(cookieName) !== before, 'signing in must change the token');
    c.equal(await isSignedIn(thief), false, 'the token from before must be dead');
    // A token planted by someone else must not become the session.
    const planted = 'P'.repeat(43);
    const trapped = new Browser(base, [[cookieName, planted]]);
    c.equal(
      (await signIn(base, name, PASSWORD, trapped)).reply.status,
      200,
      'with a planted token',
    );
    c.check(trapped.cookies.get(cookieName) !== planted, 'a planted token must be replaced');
    c.equal(
      await isSignedIn(new Browser(base, [[cookieName, planted]])),
      false,
      'the planted token must open nothing',
    );
  });

  await step('session-revoked', async (c) => {
    const name = fresh('leaver');
    const first = await signUp(base, name);
    const copy = first.copy();
    c.equal((await first.send('POST', '/api/auth/sign-out', { body: {} })).status, 204, 'sign-out');
    c.equal(first.cookies.size, 0, 'the browser is told to drop the cookie');
    refused(c, await copy.send('GET', '/api/auth/members'), 401, 'a copied cookie after sign-out');

    const [one, two] = [(await signIn(base, name)).browser, (await signIn(base, name)).browser];
    c.equal(await isSignedIn(two), true, 'two sessions at once');
    const oneCopy = one.copy();
    must(await one.send('POST', '/api/auth/sign-out-everywhere', { body: {} }), 204, 'everywhere');
    c.equal(await isSignedIn(two), false, 'the other session must end');
    c.equal(await isSignedIn(oneCopy), false, 'this session must end');

    const [three, four] = [(await signIn(base, name)).browser, (await signIn(base, name)).browser];
    const threeCopy = three.copy();
    const change = (current, next) =>
      three.send('POST', '/api/auth/password', {
        body: { current_password: current, new_password: next },
      });
    refused(c, await change('not the password', 'some other passphrase'), 422, 'a wrong password');
    c.equal((await change(PASSWORD, 'some other passphrase')).status, 204, 'changing it');
    c.equal(await isSignedIn(three), true, 'the person who changed it stays');
    c.equal(await isSignedIn(threeCopy), false, 'a stolen copy of that session must end');
    c.equal(await isSignedIn(four), false, 'the other session must end');
    c.equal((await signIn(base, name)).reply.status, 401, 'the old password');
    c.equal((await signIn(base, name, 'some other passphrase')).reply.status, 200, 'the new one');
  });

  await step('password-race', async (c) => {
    // A sign-in with the old password that is still running when the password changes must not
    // outlive it. The first change only shows how long one takes; the next ones are aimed at.
    const change = async (person, current, next) => {
      const from = performance.now();
      const { status } = await person.send('POST', '/api/auth/password', {
        body: { current_password: current, new_password: next },
      });
      c.equal(status, 204, 'the change');
      return performance.now() - from;
    };
    let takes = await change(await signUp(base, fresh('timed')), PASSWORD, 'some other passphrase');
    for (let round = 0; round < 4; round += 1) {
      const name = fresh('racer');
      const person = await signUp(base, name);
      const late = [0.4, 0.55, 0.7, 0.8, 0.9].map(async (part) => {
        await wait(takes * part);
        return signIn(base, name);
      });
      const [took, ...entries] = await Promise.all([
        change(person, PASSWORD, 'some other passphrase'),
        ...late,
      ]);
      takes = (takes + took) / 2;
      for (const { browser, reply } of entries) {
        c.check([200, 401].includes(reply.status), `a sign-in during the change (${reply.status})`);
        c.equal(await isSignedIn(browser), false, 'a session of the old password must be dead');
      }
    }
  });

  await step('forged-origin', async (c) => {
    const target = entities.find((entity) => entity.operations.includes('create'));
    const path = `/api/${target.plural}`;
    const row = await adminRows.ensure(target.name);
    const total = async () => (await admin.send('GET', `${path}?limit=1`)).json.total;
    const before = await total();
    const body = await adminRows.body(target);
    const host = new URL(base);
    const forged = [
      ['another site', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }],
      ['another site, old browser', { origin: 'https://evil.example', 'sec-fetch-site': null }],
      ['a sandboxed frame', { origin: 'null', 'sec-fetch-site': null }],
      ['no origin', { origin: null, 'sec-fetch-site': null }],
      [
        'a longer host',
        {
          host: 'app.example',
          origin: `${host.protocol}//app.example.evil.example`,
          'sec-fetch-site': null,
        },
      ],
      ['another port', { origin: `${host.protocol}//${host.hostname}:1`, 'sec-fetch-site': null }],
      ['a sibling site', { 'sec-fetch-site': 'same-site' }],
      ['cross-site metadata', { 'sec-fetch-site': 'cross-site' }],
      [
        'a forwarded host',
        {
          origin: 'https://evil.example',
          'x-forwarded-host': 'evil.example',
          'sec-fetch-site': null,
        },
      ],
    ];
    for (const [what, headers] of forged) {
      refused(c, await admin.send('POST', path, { body, headers }), 403, `create from ${what}`);
      if (target.operations.includes('delete'))
        refused(
          c,
          await admin.send('DELETE', `${path}/${row.id}`, { headers }),
          403,
          `delete from ${what}`,
        );
      if (target.operations.includes('update'))
        refused(
          c,
          await admin.send('PATCH', `${path}/${row.id}`, { body: {}, headers }),
          403,
          `update from ${what}`,
        );
      refused(
        c,
        await admin.send('POST', '/api/auth/sign-out-everywhere', { body: {}, headers }),
        403,
        `sign-out from ${what}`,
      );
      const login = await new Browser(base).send('POST', '/api/auth/sign-in', {
        body: { email: emailOf(adminName), password: PASSWORD },
        headers,
      });
      refused(c, login, 403, `sign-in from ${what}`);
    }
    // A plain HTML form can send these three types without asking first.
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data'])
      refused(c, await admin.send('POST', path, { body, type }), 415, `a body sent as ${type}`);
    c.equal(await total(), before, 'nothing may have been added');
    c.equal((await admin.send('GET', `${path}/${row.id}`)).status, 200, 'the row must still exist');
    c.equal(await isSignedIn(admin), true, 'the session must still exist');
  });

  await step('invitations', async (c) => {
    const visitor = () => new Browser(base);
    const roleName = access.roles.find(({ name }) => name !== 'admin').name;
    const name = fresh('guest');
    const sent = await invite(admin, name, roleName);
    const listed = await admin.send('GET', '/api/auth/invitations');
    c.check(!listed.text.includes(sent.token), 'the list must not show the token');
    c.check(sent.token.length >= 32, 'the token must be long');
    const lookup = await visitor().send('POST', '/api/auth/invitations/inspect', {
      body: { token: sent.token },
    });
    c.equal([lookup.status, lookup.json?.role], [200, roleName], 'looking the link up');
    const greedy = await visitor().send('POST', '/api/auth/invitations/accept', {
      body: { token: sent.token, name, password: PASSWORD, role: 'admin' },
    });
    refused(c, greedy, 422, 'choosing a role while joining');
    const guest = visitor();
    c.equal((await accept(guest, sent.token, name)).json?.role, roleName, 'joining');
    const reused = await accept(visitor(), sent.token, fresh('second'));
    refused(c, reused, 404, 'using the link again');
    const usedAgain = await admin.send('DELETE', `/api/auth/invitations/${sent.id}`);
    refused(c, usedAgain, 409, 'cancelling a used invitation');

    const cancelled = await invite(admin, fresh('cancelled'), roleName);
    must(await admin.send('DELETE', `/api/auth/invitations/${cancelled.id}`), 204, 'cancelling');
    const afterCancel = await accept(visitor(), cancelled.token, 'x');
    refused(c, afterCancel, 404, 'a cancelled link');
    c.equal(afterCancel.json, reused.json, 'used and cancelled links must look the same');
    const invented = await accept(visitor(), 'Z'.repeat(43), 'x');
    c.equal(invented.json, reused.json, 'an invented link must look the same');

    const raced = await invite(admin, fresh('raced'), roleName);
    const racers = Array.from({ length: 6 }, visitor);
    const replies = await Promise.all(racers.map((one) => accept(one, raced.token, 'Racer')));
    c.equal(
      replies.filter(({ status }) => status === 201).length,
      1,
      'one of six at once may join',
    );
    c.check(
      replies.every(({ status }) => status < 500),
      'the others must be refused, not fail',
    );

    for (const [method, path, options] of [
      ['GET', '/api/auth/invitations', {}],
      ['POST', '/api/auth/invitations', { body: { email: emailOf('x'), role: 'admin' } }],
      ['DELETE', `/api/auth/invitations/${sent.id}`, {}],
      ['GET', '/api/auth/members', {}],
    ])
      refused(c, await guest.send(method, path, options), 403, `${roleName}: ${method} ${path}`);
  });

  await step('members', async (c) => {
    const name = fresh('worker');
    const plain = access.roles.find(({ name: role }) => role !== 'admin').name;
    let worker = await join(admin, name, plain);
    const workerId = await memberId(admin, name);
    const path = `/api/auth/members/${workerId}`;
    refused(
      c,
      await worker.send('PATCH', path, { body: { role: 'admin' } }),
      403,
      'promoting yourself',
    );
    const promoted = await admin.send('PATCH', path, { body: { role: 'admin' } });
    c.equal(promoted.status, 200, 'promoting');
    c.equal(await isSignedIn(worker), false, 'a new role ends the sessions');
    worker = (await signIn(base, name)).browser;
    c.equal((await worker.send('GET', '/api/auth/members')).status, 200, 'the new role works');
    const link = await invite(worker, fresh('late'), plain);
    must(await admin.send('PATCH', path, { body: { role: plain } }), 200, 'demoting');
    c.equal(await isSignedIn(worker), false, 'a lost role ends the sessions');
    refused(
      c,
      await accept(new Browser(base), link.token, 'x'),
      404,
      'a link of a demoted administrator',
    );
    worker = (await signIn(base, name)).browser;
    refused(c, await worker.send('GET', '/api/auth/members'), 403, 'the lost role is gone');
    must(await admin.send('DELETE', path), 204, 'removing');
    refused(c, await worker.send('GET', `/api/${entities[0].plural}`), 401, 'a removed member');
    refused(c, (await signIn(base, name)).reply, 403, 'a removed member who signs in');
    c.equal(await memberId(admin, name), undefined, 'the member is not listed any more');
  });

  await step('last-administrator', async (c) => {
    const alone = await signUp(base, fresh('alone'));
    const [me] = (await alone.send('GET', '/api/auth/members')).json.items;
    const other = access.roles.find(({ name }) => name !== 'admin').name;
    const mine = `/api/auth/members/${me.id}`;
    refused(c, await alone.send('DELETE', mine), 409, 'the only administrator leaves');
    refused(c, await alone.send('PATCH', mine, { body: { role: other } }), 409, 'and steps down');
    // Two administrators act against each other at the same moment, many times.
    for (let round = 0; round < 6; round += 1) {
      const names = [fresh('left'), fresh('right')];
      const left = await signUp(base, names[0]);
      const right = await join(left, names[1], 'admin');
      const ids = [await memberId(left, names[0]), await memberId(left, names[1])];
      const demote = round % 2 === 0;
      const act = (browser, target) =>
        demote
          ? browser.send('PATCH', `/api/auth/members/${target}`, { body: { role: other } })
          : browser.send('DELETE', `/api/auth/members/${target}`);
      const replies = await Promise.all([act(left, ids[1]), act(right, ids[0])]);
      c.check(
        replies.every(({ status }) => status < 500),
        'neither may fail',
      );
      const admins = [];
      for (const name of names) {
        const { browser, reply } = await signIn(base, name);
        if (reply.status === 200 && reply.json.role === 'admin') admins.push(browser);
      }
      c.check(admins.length >= 1, `round ${round + 1}: the organization has no administrator left`);
    }
  });

  await step('rate-limit', async (c) => {
    const name = fresh('guessed');
    await signUp(base, name);
    // Sent at once and with a made-up address each, so neither helps.
    const guesses = await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        new Browser(base).send('POST', '/api/auth/sign-in', {
          body: { email: emailOf(name), password: `guess ${index}` },
          headers: { 'x-forwarded-for': `203.0.113.${index}` },
        }),
      ),
    );
    const tried = guesses.filter(({ status }) => status === 401).length;
    const limited = guesses.filter(({ status }) => status === 429);
    c.check(tried <= 15, `${tried} of 30 guesses at once were tried`);
    c.equal(tried + limited.length, guesses.length, 'the others must be refused as too many');
    c.check(Number(limited[0]?.headers['retry-after']) > 0, 'Retry-After must say how long');
    c.equal((await signIn(base, name)).reply.status, 429, 'the right password is refused as well');
    c.equal((await signIn(base, adminName)).reply.status, 200, 'another account is not affected');
    const missing = fresh('missing');
    let last;
    for (let count = 0; count < tried + 1; count += 1)
      last = (await signIn(base, missing, 'a wrong password')).reply;
    c.equal(last.status, 429, 'an unknown email is limited after the same number');
  });

  // --- the rules of the plan -------------------------------------------

  const colleagues = new Map();
  await step('colleagues', async (c) => {
    for (const { name: role } of access.roles.filter(({ name }) => name !== 'admin')) {
      const pair = [];
      for (let count = 0; count < 2; count += 1) {
        const browser = await join(admin, fresh(role), role);
        pair.push({ browser, rows: samplerFor(browser) });
      }
      colleagues.set(role, pair);
      c.equal(pair.length, 2, `two people with the role ${role}`);
    }
  });

  /** A body the person may send: what they cannot see, they make themselves; the rest is made for them. */
  const bodyFor = async (entity, role, person) => {
    const parents = {};
    for (const field of entity.fields.filter((one) => one.type === 'reference' && one.required)) {
      const parent = entities.find(({ name }) => name === field.references);
      const maker = contractFor(access, parent).limited(role, 'read') ? person.rows : adminRows;
      parents[field.name] = (await maker.ensure(parent.name)).id;
    }
    return person.rows.body(entity, parents);
  };
  const rowOf = async (entity, role, person) => {
    const body = await bodyFor(entity, role, person);
    return must(await person.browser.send('POST', `/api/${entity.plural}`, { body }), 201, 'adding')
      .json;
  };

  for (const entity of entities) {
    const path = `/api/${entity.plural}`;
    const contract = contractFor(access, entity);
    const patch = harmlessPatch(entity);
    const has = (operation) => entity.operations.includes(operation);

    await step(
      `${entity.name}:roles`,
      async (c) => {
        for (const [role, [person]] of colleagues) {
          const row = await adminRows.ensure(entity.name);
          const { browser } = person;
          const may = (operation) => contract.may(role, operation);
          const expectStatus = async (operation, request, granted) => {
            if (!has(operation)) return;
            const reply = await browser.send(...request);
            const wanted = !may(operation)
              ? 403
              : operation === 'read' && contract.limited(role, 'read')
                ? 404
                : contract.limited(role, operation) &&
                    operation !== 'list' &&
                    operation !== 'create'
                  ? contract.limited(role, 'read')
                    ? 404
                    : 403
                  : granted;
            c.equal(reply.status, wanted, `${role} may ${operation} ${entity.plural}`);
          };
          await expectStatus('list', ['GET', path], 200);
          await expectStatus('read', ['GET', `${path}/${row.id}`], 200);
          const body = may('create')
            ? await bodyFor(entity, role, person)
            : await adminRows.body(entity);
          await expectStatus('create', ['POST', path, { body }], 201);
          if (patch !== null)
            await expectStatus('update', ['PATCH', `${path}/${row.id}`, { body: patch }], 200);
          await expectStatus('delete', ['DELETE', `${path}/${row.id}`], 204);
        }
      },
      ['colleagues'],
    );

    const limitedRole = [...colleagues.keys()].find(
      (role) =>
        contract.may(role, 'create') &&
        ['read', 'update', 'delete'].some((operation) => contract.limited(role, operation)),
    );
    if (limitedRole !== undefined)
      await step(
        `${entity.name}:own-rows`,
        async (c) => {
          const [owner, colleague] = colleagues.get(limitedRole);
          const row = await rowOf(entity, limitedRole, owner);
          const one = `${path}/${row.id}`;
          const hidden = contract.limited(limitedRole, 'read');
          if (hidden && has('read')) {
            refused(c, await colleague.browser.send('GET', one), 404, 'a colleague reads the row');
            c.equal((await owner.browser.send('GET', one)).status, 200, 'the owner reads it');
          }
          if (hidden && has('list')) {
            const seen = (await colleague.browser.send('GET', `${path}?limit=200`)).json;
            c.check(!seen.items.some((item) => item.id === row.id), 'a colleague lists the row');
            c.equal(seen.total, seen.items.length, 'the total must not count hidden rows');
          }
          // Pointing at a hidden row would show that it exists, and put things into it.
          for (const child of hidden ? entities : []) {
            const link = child.fields.find((field) => field.references === entity.name);
            if (link === undefined || !contractFor(access, child).may(limitedRole, 'create'))
              continue;
            const body = await bodyFor(child, limitedRole, colleague);
            const point = (target) =>
              colleague.browser.send('POST', `/api/${child.plural}`, {
                body: { ...body, [link.name]: target },
              });
            const pointing = await point(row.id);
            refused(c, pointing, 422, `a colleague points a ${child.name} at it`);
            c.equal(pointing.json, (await point(2147483000)).json, 'as if it did not exist');
          }
          const away = hidden ? 404 : 403;
          if (has('update') && patch !== null && contract.limited(limitedRole, 'update')) {
            if (contract.may(limitedRole, 'update')) {
              refused(
                c,
                await colleague.browser.send('PATCH', one, { body: patch }),
                away,
                'a colleague changes it',
              );
              c.equal(
                (await owner.browser.send('PATCH', one, { body: patch })).status,
                200,
                'the owner changes it',
              );
            }
          }
          if (
            has('delete') &&
            contract.may(limitedRole, 'delete') &&
            contract.limited(limitedRole, 'delete')
          ) {
            refused(c, await colleague.browser.send('DELETE', one), away, 'a colleague deletes it');
            c.equal((await owner.browser.send('DELETE', one)).status, 204, 'the owner deletes it');
          }
        },
        ['colleagues'],
      );

    for (const guard of contract.guards)
      await step(
        `${entity.name}:guard:${guard.id}`,
        async (c) => {
          const flow = (entity.invariants ?? []).find(
            (rule) => rule.kind === 'transitions' && rule.field === guard.field,
          );
          // The shortest way from the start to a guarded value.
          const ways = [[flow?.initial]];
          let way = flow === undefined ? [undefined, guard.values[0]] : undefined;
          for (const known of ways)
            for (const edge of flow?.allowed ?? [])
              if (way === undefined && edge.from === known.at(-1) && !known.includes(edge.to)) {
                ways.push([...known, edge.to]);
                if (guard.values.includes(edge.to)) way = ways.at(-1);
              }
          c.check(way !== undefined, 'a guarded value must be reachable');
          let probed = 0;
          for (const [role, [person]] of colleagues) {
            if (!has('update') && contract.may(role, 'create')) {
              // Rows that never change get the value when they are added, or not at all.
              const body = {
                ...(await bodyFor(entity, role, person)),
                ...stateChange(entity, guard.field, guard.values[0]),
              };
              const reply = await person.browser.send('POST', path, { body });
              const wanted = guard.roles.includes(role) ? 201 : 403;
              c.equal(reply.status, wanted, `${role} adds a row that is ${guard.values[0]}`);
              probed += 1;
            }
            if (!contract.may(role, 'update')) continue;
            const row = contract.may(role, 'create')
              ? await rowOf(entity, role, person)
              : await adminRows.ensure(entity.name);
            const one = `${path}/${row.id}`;
            const set = (browser, value) =>
              browser.send('PATCH', one, { body: stateChange(entity, guard.field, value) });
            for (const value of way.slice(1, -1)) must(await set(admin, value), 200, 'preparing');
            const last = way.at(-1);
            const reply = await set(person.browser, last);
            if (guard.roles.includes(role)) {
              c.equal(reply.status, 200, `${role} may set ${last}`);
              continue;
            }
            probed += 1;
            refused(c, reply, 403, `${role} may not set ${last}`);
            must(await set(admin, last), 200, 'an administrator sets it');
            if (patch !== null)
              refused(
                c,
                await person.browser.send('PATCH', one, { body: patch }),
                403,
                `${role} edits a row that is ${last}`,
              );
            if (contract.may(role, 'delete'))
              refused(
                c,
                await person.browser.send('DELETE', one),
                403,
                `${role} deletes a row that is ${last}`,
              );
            const now = (await admin.send('GET', one)).json;
            c.equal(now[guard.field], last, 'the row must be unchanged');
          }
          c.check(probed > 0 || guard.roles.length === access.roles.length, 'no role was refused');
        },
        ['colleagues'],
      );
  }

  // --- tenants ----------------------------------------------------------

  let stranger;
  let strangerRows;
  await step('second-organization', async (c) => {
    stranger = await signUp(base, fresh('stranger'));
    strangerRows = samplerFor(stranger);
    for (const entity of entities) {
      const seen = (await stranger.send('GET', `/api/${entity.plural}`)).json;
      c.equal(seen, { items: [], total: 0 }, `a new organization starts without ${entity.plural}`);
    }
    const members = (await stranger.send('GET', '/api/auth/members')).json;
    c.equal(members.total, 1, 'and sees only its own member');
    c.equal(
      (await stranger.send('GET', '/api/auth/invitations')).json.total,
      0,
      'and no invitations',
    );
  });

  for (const entity of entities)
    await step(
      `${entity.name}:tenant`,
      async (c) => {
        const path = `/api/${entity.plural}`;
        const has = (operation) => entity.operations.includes(operation);
        const row = await adminRows.ensure(entity.name);
        const one = `${path}/${row.id}`;
        const patch = harmlessPatch(entity);
        const missing = await stranger.send('GET', `${path}/2147483000`);
        refused(c, missing, 404, 'a row that does not exist');
        const read = await stranger.send('GET', one);
        c.equal([read.status, read.json], [404, missing.json], 'a foreign row looks like no row');
        if (has('update') && patch !== null)
          refused(c, await stranger.send('PATCH', one, { body: patch }), 404, 'changing it');
        if (has('delete')) refused(c, await stranger.send('DELETE', one), 404, 'deleting it');
        c.equal((await admin.send('GET', one)).json, row, 'the row must be unchanged');
        const listed = (await stranger.send('GET', `${path}?limit=200`)).json;
        c.check(!listed.items.some((item) => item.id === row.id), 'listing it');
        c.equal(listed.total, listed.items.length, 'the total must not count foreign rows');
        for (const field of entity.fields.filter((item) =>
          ['enum', 'boolean', 'reference'].includes(item.type),
        )) {
          if (row[field.name] === null) continue;
          const query = `${path}?limit=200&${field.name}=${encodeURIComponent(row[field.name])}`;
          const found = (await stranger.send('GET', query)).json;
          c.check(!found.items.some((item) => item.id === row.id), `finding it by ${field.name}`);
          c.equal(found.total, found.items.length, `counting it by ${field.name}`);
        }
        // The organization and the author come from the session and cannot be sent.
        for (const name of ['organization_id', 'created_by', 'id']) {
          const body = { ...(await adminRows.body(entity)), [name]: 1 };
          refused(c, await admin.send('POST', path, { body }), 422, `sending ${name}`);
          if (has('update'))
            refused(
              c,
              await admin.send('PATCH', one, { body: { [name]: 1 } }),
              422,
              `changing ${name}`,
            );
        }
        for (const field of entity.fields.filter((item) => item.type === 'reference')) {
          const foreign = await adminRows.ensure(field.references);
          const body = await strangerRows.body(entity, { [field.name]: foreign.id });
          const pointing = await stranger.send('POST', path, { body });
          refused(c, pointing, 422, `pointing ${field.name} at a foreign row`);
          const absent = await stranger.send('POST', path, {
            body: { ...body, [field.name]: 2147483000 },
          });
          c.equal(pointing.json, absent.json, 'a foreign row must look like a missing one');
          if (has('update')) {
            const mine = await strangerRows.ensure(entity.name);
            const moved = await stranger.send('PATCH', `${path}/${mine.id}`, {
              body: { [field.name]: foreign.id },
            });
            refused(c, moved, 422, `moving ${field.name} to a foreign row`);
          }
        }
        for (const field of entity.fields.filter((item) => item.unique && item.type === 'text')) {
          const body = await strangerRows.body(entity, { [field.name]: row[field.name] });
          const same = await stranger.send('POST', path, { body });
          c.equal(same.status, 201, `${field.name} is unique in one organization, not in all`);
          const twice = await stranger.send('POST', path, {
            body: await strangerRows.body(entity, { [field.name]: row[field.name] }),
          });
          refused(c, twice, 409, `${field.name} is still unique inside it`);
        }
        const range = (entity.invariants ?? []).find(
          (rule) =>
            rule.kind === 'no-overlap' && rule.scope.every((name) => typeof row[name] !== 'number'),
        );
        if (range !== undefined) {
          const shared = [range.start, range.end, ...range.scope];
          const body = await strangerRows.body(
            entity,
            Object.fromEntries(shared.map((name) => [name, row[name]])),
          );
          const same = await stranger.send('POST', path, { body });
          c.equal(same.status, 201, 'a range taken in one organization is free in another');
        }
      },
      ['second-organization'],
    );

  await step(
    'account-tenant',
    async (c) => {
      const plain = access.roles.find(({ name }) => name !== 'admin').name;
      const worker = fresh('target');
      await join(admin, worker, plain);
      const workerId = await memberId(admin, worker);
      const link = await invite(admin, fresh('foreign'), plain);
      const member = `/api/auth/members/${workerId}`;
      refused(
        c,
        await stranger.send('PATCH', member, { body: { role: 'admin' } }),
        404,
        'a foreign member is promoted',
      );
      refused(c, await stranger.send('DELETE', member), 404, 'a foreign member is removed');
      refused(
        c,
        await stranger.send('DELETE', `/api/auth/invitations/${link.id}`),
        404,
        'a foreign invitation is cancelled',
      );
      c.equal(await memberId(admin, worker), workerId, 'the member must still be there');
      const joined = await accept(new Browser(base), link.token, 'Foreign');
      c.equal(joined.status, 201, 'the invitation must still work');
      // An account is in one organization only, so a second one cannot take it over.
      const taken = await invite(stranger, worker, 'admin');
      const moved = await accept(new Browser(base), taken.token, worker);
      refused(c, moved, 409, 'an account of another organization is invited');
      const stays = (await signIn(base, worker)).reply;
      c.equal(stays.json?.organization?.name, `Org ${adminName}`, 'it must stay where it is');
    },
    ['second-organization'],
  );

  return { admin, client: admin?.client };
};

/**
 * What takes time or uses up a limit. Run it against its own server and an empty database,
 * started with SESSION_IDLE_SECONDS, SESSION_MAX_SECONDS and INVITATION_SECONDS set to
 * `lifetimes`. A few seconds each are enough, with max longer than idle.
 */
export const runAuthLimitSteps = async ({
  ledger,
  prefix,
  base,
  spec,
  tag,
  requires,
  lifetimes,
}) => {
  const step = (name, run) =>
    ledger.step({
      id: `${prefix}:auth:${name}`,
      name: `auth: ${name}`,
      requires,
      command: `${base} (HTTP)`,
      run: async () => {
        const c = counter();
        await run(c);
        return { ok: true, detail: `${c.count} assertions` };
      },
    });
  const { idle, max, invitation } = lifetimes;
  // The app's clock can drift by seconds against this one, for example in a virtual machine under
  // load. So nothing is expected to the second, but everything must have ended by the grace.
  const grace = 5;

  await step('session-expiry', async (c) => {
    const name = `expiry-${tag}`;
    const quiet = await signUp(base, name);
    const busy = (await signIn(base, name)).browser;
    const from = Date.now();
    // Requests keep a session alive past the idle limit, but not past the absolute one.
    while (Date.now() - from < (idle + grace) * 1000) {
      await wait(400);
      c.equal(await isSignedIn(busy), true, 'a session in use');
    }
    c.equal(await isSignedIn(quiet), false, 'a session left alone must end');
    // Asked again and again, so only the absolute limit can end it.
    while (Date.now() - from < (max + 3 * grace) * 1000 && (await isSignedIn(busy)))
      await wait(400);
    refused401(c, await busy.send('GET', '/api/auth/members'));
  });

  await step('invitation-expiry', async (c) => {
    const admin = await signUp(base, `inviter-${tag}`);
    const role = spec.dataModel.access.roles.find(({ name }) => name !== 'admin').name;
    const link = await invite(admin, `late-${tag}`, role);
    await wait((invitation + grace) * 1000);
    const late = await accept(new Browser(base), link.token, 'Late');
    c.equal(late.status, 404, 'an expired link');
  });

  await step('sign-up-limit', async (c) => {
    let stopped = 0;
    for (let count = 1; count <= 60 && stopped === 0; count += 1) {
      const reply = await new Browser(base).send('POST', '/api/auth/register', {
        body: {
          organization_name: 'Many',
          name: 'Many',
          email: emailOf(`many-${tag}-${count}`),
          password: PASSWORD,
        },
      });
      if (reply.status === 429) stopped = count;
      else c.equal(reply.status, 201, 'signing up');
    }
    c.check(stopped > 0, '60 organizations from one address were not limited');
  });

  await step('invitation-guess-limit', async (c) => {
    let stopped = 0;
    for (let count = 1; count <= 120 && stopped === 0; count += 1) {
      const reply = await new Browser(base).send('POST', '/api/auth/invitations/inspect', {
        body: { token: `guess-${count}` },
      });
      if (reply.status === 429) stopped = count;
      else c.equal(reply.status, 404, 'guessing a link');
    }
    c.check(stopped > 0, '120 guesses from one address were not limited');
  });
};

const refused401 = (c, reply) => c.equal(reply.status, 401, 'a session past its last day must end');
