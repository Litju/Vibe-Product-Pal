/**
 * Black-box checks of sign-in, roles, invitations and tenant isolation. They see only HTTP
 * responses and the access contract in the specification, and share no code with the generated
 * tests or the generator. What each role may do is worked out here again, from the contract.
 *
 *   runAuthSteps        the running app with its default settings
 *   runAuthLimitSteps   expiry and exhaustion, against an app started with short lifetimes
 *   signUpClient        an authenticated client with the shape of makeClient in api-checks.mjs
 *
 * What no request can show, such as how a password is stored, is in auth-source.mjs.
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

/** Signs of the server's own code or database in an answer: stack frames, files, statements. */
const INNARDS =
  /\bat (?:async )?[\w.<>[\] ]*\(?(?:file:|node:|\/|[A-Za-z]:\\)[^\s"]*:\d+|node_modules|\bFailed query\b|\binsert into \\?"|\bselect .+ from \\?"/iu;

/** Where a JSON answer says that something was verified. The app sends no email, so nothing was. */
const claimsVerified = (value, path = '') =>
  value === null || typeof value !== 'object'
    ? []
    : Object.entries(value).flatMap(([key, item]) => [
        ...((/(?<!un|not_?)(?:verified|confirmed)/iu.test(key) &&
          item !== false &&
          item !== null) ||
        (typeof item === 'string' && /^(?:email[ _-])?verified$/iu.test(item))
          ? [`${path}${key}`]
          : []),
        ...claimsVerified(item, `${path}${key}.`),
      ]);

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
  const { json } = must(
    await browser.send('POST', '/api/auth/register', {
      body: { organization_name: `Org ${name}`, name, email: emailOf(name), password },
    }),
    201,
    'signing up',
  );
  /** What the app said about the new account. */
  browser.account = json;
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
  const others = access.roles.map(({ name }) => name).filter((name) => name !== 'admin');
  const has = (entity, operation) => entity.operations.includes(operation);
  const named = (name) => entities.find((entity) => entity.name === name);
  const neededParents = (entity) =>
    entity.fields.filter((field) => field.type === 'reference' && field.required);
  /** Whether the administrator can add such a row, and every row it needs. */
  const makeable = (entity, below = []) =>
    has(entity, 'create') &&
    !below.includes(entity) &&
    neededParents(entity).every(({ references }) =>
      makeable(named(references), [...below, entity]),
    );
  /** The same for a role. It makes the rows it must point at itself where it sees no others. */
  const canMake = (entity, role) =>
    makeable(entity) &&
    contractFor(access, entity).may(role, 'create') &&
    neededParents(entity).every(({ references }) => {
      const parent = named(references);
      return !contractFor(access, parent).limited(role, 'read') || canMake(parent, role);
    });
  /** Every way to ask for a list that would show the row: plain, by page, by each filter and by all. */
  const searches = (entity, row) => {
    const filters = entity.fields
      .filter(
        ({ name, type }) => ['enum', 'boolean', 'reference'].includes(type) && row[name] !== null,
      )
      .map(({ name }) => `${name}=${encodeURIComponent(row[name])}`);
    const asked = ['', ...filters, ...(filters.length > 1 ? [filters.join('&')] : [])];
    return asked.flatMap((filter) =>
      ['', 'offset=0', 'offset=1'].map((page) => ({
        path: `/api/${entity.plural}?${['limit=200', filter, page].filter(Boolean).join('&')}`,
        skipped: page === 'offset=1' ? 1 : 0,
      })),
    );
  };
  /** No list shows this person the row, and no total counts what is not shown. */
  const unlisted = async (c, browser, entity, row, who) => {
    for (const { path, skipped } of searches(entity, row)) {
      const { status, json } = await browser.send('GET', path);
      c.equal(status, 200, `${who}: GET ${path}`);
      c.check(!json.items.some((item) => item.id === row.id), `${who} finds the row with ${path}`);
      c.equal(
        json.items.length,
        Math.min(200, Math.max(0, json.total - skipped)),
        `${who}: the total of ${path} must not count hidden rows`,
      );
    }
  };
  /** The row as the administrator sees it, read or found in the list, or undefined. */
  const current = async (entity, row) => {
    if (has(entity, 'read')) {
      const { status, json } = await admin.send('GET', `/api/${entity.plural}/${row.id}`);
      return status === 200 ? json : undefined;
    }
    const { json } = await admin.send('GET', `/api/${entity.plural}?limit=200`);
    return json.items.find(({ id: found }) => found === row.id);
  };
  const visible = (entity) => has(entity, 'read') || has(entity, 'list');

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
      const copy = await new Browser(base).send('POST', '/api/auth/register', {
        body: {
          organization_name: 'Copy',
          name: 'Copy',
          email: emailOf(adminName).toUpperCase(),
          password: PASSWORD,
        },
      });
      refused(c, copy, 409, 'an email signs up once, whatever its capitals');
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
    const session = (await browser.send('GET', '/api/auth/session')).json;
    const members = (await admin.send('GET', '/api/auth/members')).json;
    c.equal(
      claimsVerified({ registered: admin.account, signedIn: reply.json, session, members }),
      [],
      'no email was sent, so nothing may be called verified',
    );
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
    const planned = entities.reduce((sum, { operations }) => sum + operations.length, 0);
    c.check(tried >= planned, 'the document must list the routes');
    // The document is the app's own, so the account routes of the contract are tried regardless.
    for (const route of PROTECTED) {
      const [method, path] = route.split(' ');
      const options = method === 'POST' || method === 'PATCH' ? { body: {} } : {};
      c.equal((await visitor.send(method, path, options)).status, 401, `visitor: ${route}`);
    }
    for (const entity of entities.filter((item) => has(item, 'list'))) {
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
    // The first entity with rows that can be made. Without one, only the account routes are tried.
    const target = entities.find((entity) => makeable(entity));
    const may = (operation) => target !== undefined && has(target, operation);
    const path = target === undefined ? '/api/auth/invitations' : `/api/${target.plural}`;
    const row = target === undefined ? undefined : await adminRows.ensure(target.name);
    const total = async () =>
      may('list') ? (await admin.send('GET', `${path}?limit=1`)).json.total : null;
    const before = await total();
    const body =
      target === undefined
        ? { email: emailOf(fresh('forged')), role: 'admin' }
        : await adminRows.body(target);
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
      [
        'a longer host on https',
        {
          host: 'app.example',
          origin: 'https://app.example.evil.example',
          'sec-fetch-site': null,
        },
      ],
      [
        'a longer port',
        { host: '127.0.0.1:300', origin: 'http://127.0.0.1:3000', 'sec-fetch-site': null },
      ],
      // Anyone on the way can read and change it, so only APP_ORIGIN can allow it.
      [
        'plain http on another computer',
        { host: 'app.example', origin: 'http://app.example', 'sec-fetch-site': null },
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
      if (may('delete'))
        refused(
          c,
          await admin.send('DELETE', `${path}/${row.id}`, { headers }),
          403,
          `delete from ${what}`,
        );
      if (may('update'))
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
    if (target !== undefined && visible(target))
      c.check((await current(target, row)) !== undefined, 'the row must still exist');
    c.equal(await isSignedIn(admin), true, 'the session must still exist');
  });

  await step('error-answers', async (c) => {
    const said = (reply, what) => {
      c.check(!INNARDS.test(reply.text), `${what} shows the inside of the server: ${reply.text}`);
      const inner = Object.keys(reply.json?.error ?? {}).filter((key) =>
        /stack|trace|cause|query|sql/iu.test(key),
      );
      c.equal(inner, [], `${what}: parts of the error that are not for the person`);
      if (reply.status >= 500)
        c.check(typeof reply.json?.error?.code === 'string', `${what}: no error envelope`);
    };
    const signInWith = (body) => new Browser(base).send('POST', '/api/auth/sign-in', body);
    said(await signInWith({ raw: '{"email":' }), 'a broken body');
    said(await signInWith({ body: { email: 'a\u0000@b.example', password: 'x\u0000' } }), 'NUL');
    said(await admin.send('GET', '/api/no-such-route'), 'an unknown route');
    for (const entity of entities) {
      const path = `/api/${entity.plural}`;
      for (const id of ['0', '99999999999999999999', '%00', '%E0%A4%A', "1'--"])
        said(await admin.send('GET', `${path}/${id}`), `GET ${path}/${id}`);
      said(await admin.send('GET', `${path}?limit=x&offset=-1`), `GET ${path} with a bad page`);
      if (!makeable(entity)) continue;
      said(await admin.send('POST', path, { raw: '{' }), `POST ${path} with a broken body`);
      const body = await adminRows.body(entity);
      // PostgreSQL cannot store NUL, and no row has this id: both reach the database.
      for (const field of entity.fields) {
        const value = { text: 'a\u0000b', reference: 2147483000 }[field.type];
        if (value === undefined) continue;
        const reply = await admin.send('POST', path, { body: { ...body, [field.name]: value } });
        said(reply, `POST ${path} with a bad ${field.name}`);
      }
    }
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
    const joined = (await accept(guest, sent.token, name)).json;
    c.equal(joined?.role, roleName, 'joining');
    c.equal(claimsVerified(joined), [], 'an invitation verifies nothing');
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

    const twice = fresh('twice');
    const [older, newer] = [
      await invite(admin, twice, roleName),
      await invite(admin, twice, roleName),
    ];
    const replaced = await accept(visitor(), older.token, twice);
    refused(c, replaced, 404, 'a link that a newer one replaced');
    c.equal(replaced.json, reused.json, 'a replaced link must look like a used one');
    c.equal((await accept(visitor(), newer.token, twice)).status, 201, 'the newer link');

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
    const listed = entities.find((entity) => has(entity, 'list'));
    const somewhere = listed === undefined ? '/api/auth/members' : `/api/${listed.plural}`;
    refused(c, await worker.send('GET', somewhere), 401, 'a removed member');
    refused(c, (await signIn(base, name)).reply, 403, 'a removed member who signs in');
    c.equal(await memberId(admin, name), undefined, 'the member is not listed any more');

    const leaver = fresh('second-admin');
    const second = await join(admin, leaver, 'admin');
    const left = await invite(second, fresh('orphan'), 'admin');
    const leaverId = await memberId(admin, leaver);
    must(await admin.send('DELETE', `/api/auth/members/${leaverId}`), 204, 'removing');
    refused(
      c,
      await accept(new Browser(base), left.token, 'x'),
      404,
      'a link of a removed administrator',
    );

    // No role but admin manages people, whatever else it may do.
    const open = await invite(admin, fresh('waiting'), plain);
    const targetName = fresh('target');
    await join(admin, targetName, plain);
    const target = await memberId(admin, targetName);
    for (const role of others) {
      const person = fresh(role);
      const browser = await join(admin, person, role);
      const own = await memberId(admin, person);
      for (const [method, path, options] of [
        ['GET', '/api/auth/members', {}],
        ['PATCH', `/api/auth/members/${own}`, { body: { role: 'admin' } }],
        ['PATCH', `/api/auth/members/${target}`, { body: { role: 'admin' } }],
        ['DELETE', `/api/auth/members/${target}`, {}],
        ['GET', '/api/auth/invitations', {}],
        ['POST', '/api/auth/invitations', { body: { email: emailOf('x'), role: 'admin' } }],
        ['DELETE', `/api/auth/invitations/${open.id}`, {}],
      ])
        refused(c, await browser.send(method, path, options), 403, `${role}: ${method} ${path}`);
    }
    c.equal(await memberId(admin, targetName), target, 'the other member must still be there');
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
    const person = await signUp(base, name);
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
    // Whoever finds a browser signed in must not be able to guess the password there either.
    const change = (current_password) =>
      person.send('POST', '/api/auth/password', {
        body: { current_password, new_password: 'some other passphrase' },
      });
    let tries = 0;
    let reply = await change('guess');
    for (; reply.status === 422 && tries < 20; tries += 1) reply = await change(`guess ${tries}`);
    c.equal(reply.status, 429, `the current password was guessed ${tries + 1} times`);
    c.equal((await change(PASSWORD)).status, 429, 'the right one is refused then as well');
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
    for (const field of neededParents(entity)) {
      const parent = named(field.references);
      const own = contractFor(access, parent).limited(role, 'read');
      const row = own ? await rowOf(parent, role, person) : await adminRows.ensure(parent.name);
      parents[field.name] = row.id;
    }
    return person.rows.body(entity, parents);
  };
  const rowOf = async (entity, role, person) => {
    const body = await bodyFor(entity, role, person);
    const reply = await person.browser.send('POST', `/api/${entity.plural}`, { body });
    return must(reply, 201, `${role} adding a ${entity.name}`).json;
  };

  for (const entity of entities) {
    const path = `/api/${entity.plural}`;
    const contract = contractFor(access, entity);
    const patch = harmlessPatch(entity);
    const offers = (operation) => has(entity, operation);

    await step(
      `${entity.name}:roles`,
      async (c) => {
        for (const [role, [person]] of colleagues) {
          // Without a row to try it on, only what the role is refused can be seen.
          const row = makeable(entity) ? await adminRows.ensure(entity.name) : null;
          const { browser } = person;
          const may = (operation) => contract.may(role, operation);
          const expectStatus = async (operation, request, granted) => {
            if (!offers(operation)) return;
            const needsRow = operation !== 'list' && operation !== 'create';
            if (needsRow && row === null && may(operation)) return;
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
          if (row !== null && offers('list') && may('list') && contract.limited(role, 'read'))
            await unlisted(c, browser, entity, row, `${role}, who sees only their own rows,`);
          const one = `${path}/${row?.id ?? 1}`;
          await expectStatus('read', ['GET', one], 200);
          if (!may('create')) {
            const body = makeable(entity) ? await adminRows.body(entity) : {};
            await expectStatus('create', ['POST', path, { body }], 201);
          } else if (canMake(entity, role)) {
            const body = await bodyFor(entity, role, person);
            await expectStatus('create', ['POST', path, { body }], 201);
          }
          if (patch !== null) await expectStatus('update', ['PATCH', one, { body: patch }], 200);
          await expectStatus('delete', ['DELETE', one], 204);
        }
      },
      ['colleagues'],
    );

    const limitedRoles = others.filter(
      (role) =>
        canMake(entity, role) &&
        ['read', 'update', 'delete'].some((operation) => contract.limited(role, operation)),
    );
    if (limitedRoles.length > 0)
      await step(
        `${entity.name}:own-rows`,
        async (c) => {
          for (const role of limitedRoles) {
            const [owner, colleague] = colleagues.get(role);
            const may = (operation) => offers(operation) && contract.may(role, operation);
            const row = await rowOf(entity, role, owner);
            const one = `${path}/${row.id}`;
            const hidden = contract.limited(role, 'read');
            if (hidden && may('read')) {
              refused(
                c,
                await colleague.browser.send('GET', one),
                404,
                'a colleague reads the row',
              );
              c.equal((await owner.browser.send('GET', one)).status, 200, 'the owner reads it');
            }
            if (hidden && may('list')) {
              // With a row of their own, an answer that is always empty does not pass either.
              const mine = await rowOf(entity, role, colleague);
              const seen = (await colleague.browser.send('GET', `${path}?limit=200`)).json;
              c.check(
                seen.items.some((item) => item.id === mine.id),
                'a colleague lists their own row',
              );
              await unlisted(c, colleague.browser, entity, row, `a colleague (${role})`);
            }
            // Pointing at a hidden row would show that it exists, and put things into it.
            for (const child of hidden ? entities : [])
              for (const link of child.fields.filter((item) => item.references === entity.name)) {
                if (!canMake(child, role)) continue;
                const to = `/api/${child.plural}`;
                const body = await bodyFor(child, role, colleague);
                const point = (target) =>
                  colleague.browser.send('POST', to, { body: { ...body, [link.name]: target } });
                const pointing = await point(row.id);
                refused(c, pointing, 422, `a colleague points a ${child.name} at it`);
                c.equal(pointing.json, (await point(2147483000)).json, 'as if it did not exist');
                if (!has(child, 'update') || !contractFor(access, child).may(role, 'update'))
                  continue;
                const mine = await rowOf(child, role, colleague);
                const move = (target) =>
                  colleague.browser.send('PATCH', `${to}/${mine.id}`, {
                    body: { [link.name]: target },
                  });
                const moved = await move(row.id);
                refused(c, moved, 422, `a colleague moves a ${child.name} to it`);
                c.equal(moved.json, (await move(2147483000)).json, 'as if it did not exist');
              }
            const away = hidden ? 404 : 403;
            if (may('update') && patch !== null && contract.limited(role, 'update')) {
              const change = (browser) => browser.send('PATCH', one, { body: patch });
              refused(c, await change(colleague.browser), away, 'a colleague changes it');
              c.equal((await change(owner.browser)).status, 200, 'the owner changes it');
            }
            if (may('delete') && contract.limited(role, 'delete')) {
              refused(
                c,
                await colleague.browser.send('DELETE', one),
                away,
                'a colleague deletes it',
              );
              c.equal(
                (await owner.browser.send('DELETE', one)).status,
                204,
                'the owner deletes it',
              );
            }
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
          // The shortest way from the start to each guarded value.
          const ways = [[flow?.initial]];
          for (const known of ways)
            for (const { from, to } of flow?.allowed ?? [])
              if (from === known.at(-1) && !ways.some((way) => way.includes(to)))
                ways.push([...known, to]);
          const guarded =
            flow === undefined
              ? guard.values.map((value) => [undefined, value])
              : ways.filter((way) => guard.values.includes(way.at(-1)));
          c.check(guarded.length > 0, 'a guarded value must be reachable');
          /** Two guards can name the same value. A role needs both of them. */
          const holds = (role, value) =>
            contract.guards.every(
              ({ field, values, roles }) =>
                field !== guard.field || !values.includes(value) || roles.includes(role),
            );
          let probed = 0;
          for (const way of guarded)
            for (const [role, [person]] of colleagues) {
              const last = way.at(-1);
              const change = (value) => stateChange(entity, guard.field, value);
              if (canMake(entity, role) && (flow === undefined || !holds(role, last))) {
                const body = { ...(await bodyFor(entity, role, person)), ...change(last) };
                const { status } = await person.browser.send('POST', path, { body });
                const what = `${role} adds a row that is ${last}`;
                // Where a flow has another start, that rule may be the one that answers.
                if (holds(role, last)) c.equal(status, 201, what);
                else if (flow === undefined) c.equal(status, 403, what);
                else c.check([403, 409].includes(status), `${what}: ${status}`);
                if (!holds(role, last)) probed += 1;
              }
              if (!offers('update') || !makeable(entity)) continue;
              const updates = contract.may(role, 'update');
              const own = canMake(entity, role);
              // Rows of others are out of reach for this role, whatever they hold.
              if (updates && !own && contract.limited(role, 'update')) continue;
              if (!updates && holds(role, last)) continue;
              const row =
                updates && own
                  ? await rowOf(entity, role, person)
                  : await adminRows.ensure(entity.name);
              const one = `${path}/${row.id}`;
              const set = (browser, value) => browser.send('PATCH', one, { body: change(value) });
              for (const value of way.slice(1, -1)) must(await set(admin, value), 200, 'preparing');
              const reply = await set(person.browser, last);
              const before = way.at(-2);
              if (updates && holds(role, last) && (before === undefined || holds(role, before))) {
                c.equal(reply.status, 200, `${role} may set ${last}`);
                continue;
              }
              probed += 1;
              refused(c, reply, 403, `${role} may not set ${last}`);
              must(await set(admin, last), 200, 'an administrator sets it');
              // From here on, whoever may not give the value may not touch the row.
              if (holds(role, last)) continue;
              if (patch !== null)
                refused(
                  c,
                  await person.browser.send('PATCH', one, { body: patch }),
                  403,
                  `${role} edits a row that is ${last}`,
                );
              if (contract.may(role, 'delete') && (own || !contract.limited(role, 'delete')))
                refused(
                  c,
                  await person.browser.send('DELETE', one),
                  403,
                  `${role} deletes a row that is ${last}`,
                );
              if (visible(entity))
                c.equal((await current(entity, row))?.[guard.field], last, 'the row is unchanged');
            }
          c.check(
            probed > 0 || guard.roles.length === access.roles.length || !makeable(entity),
            'no role was refused',
          );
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
    for (const entity of entities.filter((item) => has(item, 'list'))) {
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
        const offers = (operation) => has(entity, operation);
        const patch = harmlessPatch(entity);
        const nowhere = `${path}/2147483000`;
        const missing = offers('read') ? await stranger.send('GET', nowhere) : null;
        if (missing !== null) refused(c, missing, 404, 'a row that does not exist');
        if (offers('update') && patch !== null)
          refused(
            c,
            await stranger.send('PATCH', nowhere, { body: patch }),
            404,
            'changing no row',
          );
        if (offers('delete')) refused(c, await stranger.send('DELETE', nowhere), 404, 'nor this');
        if (offers('list') && !makeable(entity))
          c.equal(
            (await stranger.send('GET', path)).json,
            { items: [], total: 0 },
            'a new organization starts empty',
          );
        // No request can put a row into this table, so there is nothing else to keep apart.
        if (!makeable(entity)) return;
        const row = await adminRows.ensure(entity.name);
        const one = `${path}/${row.id}`;
        if (offers('read')) {
          const read = await stranger.send('GET', one);
          c.equal([read.status, read.json], [404, missing.json], 'a foreign row looks like no row');
        }
        if (offers('update') && patch !== null)
          refused(c, await stranger.send('PATCH', one, { body: patch }), 404, 'changing it');
        if (offers('delete')) refused(c, await stranger.send('DELETE', one), 404, 'deleting it');
        if (visible(entity)) c.equal(await current(entity, row), row, 'the row must be unchanged');
        if (offers('list')) await unlisted(c, stranger, entity, row, 'another organization');
        // The organization and the author come from the session and cannot be sent.
        for (const name of ['organization_id', 'created_by', 'id']) {
          const body = { ...(await adminRows.body(entity)), [name]: 1 };
          refused(c, await admin.send('POST', path, { body }), 422, `sending ${name}`);
          if (offers('update'))
            refused(
              c,
              await admin.send('PATCH', one, { body: { [name]: 1 } }),
              422,
              `changing ${name}`,
            );
        }
        // The same row in another organization clashes with nothing: every rule counts in one only.
        const same = Object.fromEntries(
          entity.fields
            .filter(({ name, type }) => type !== 'reference' && row[name] !== null)
            .map(({ name }) => [name, row[name]]),
        );
        const copy = await strangerRows.body(entity, same);
        const copied = await stranger.send('POST', path, { body: copy });
        c.equal(copied.status, 201, `what one organization has is free in another: ${copied.text}`);
        const onlyOnce = [
          ...entity.fields.filter(({ unique }) => unique).map(({ name }) => [name]),
          ...(entity.invariants ?? [])
            .filter(({ kind }) => kind === 'unique-together')
            .map(({ fields }) => fields),
        ].some((names) => names.every((name) => (copy[name] ?? null) !== null));
        if (onlyOnce)
          refused(
            c,
            await stranger.send('POST', path, { body: copy }),
            409,
            'what must be unique is still unique inside one organization',
          );
        for (const field of entity.fields.filter((item) => item.type === 'reference')) {
          if (!makeable(named(field.references))) continue;
          const foreign = await adminRows.ensure(field.references);
          const body = await strangerRows.body(entity, { [field.name]: foreign.id });
          const pointing = await stranger.send('POST', path, { body });
          refused(c, pointing, 422, `pointing ${field.name} at a foreign row`);
          const absent = await stranger.send('POST', path, {
            body: { ...body, [field.name]: 2147483000 },
          });
          c.equal(pointing.json, absent.json, 'a foreign row must look like a missing one');
          if (offers('update')) {
            const mine = await strangerRows.ensure(entity.name);
            const moved = await stranger.send('PATCH', `${path}/${mine.id}`, {
              body: { [field.name]: foreign.id },
            });
            refused(c, moved, 422, `moving ${field.name} to a foreign row`);
          }
        }
        for (const field of entity.fields.filter((item) => item.unique && item.type === 'text')) {
          const twice = await stranger.send('POST', path, {
            body: await strangerRows.body(entity, { [field.name]: row[field.name] }),
          });
          refused(c, twice, 409, `${field.name} is still unique inside it`);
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
 *
 * `proxied` says that the app was also started with TRUSTED_PROXIES=1. The checks can then come
 * from several addresses, which the limit for one account from anywhere needs. Without it that
 * limit is not tried, and no receipt says that it was.
 */
export const runAuthLimitSteps = async ({
  ledger,
  prefix,
  base,
  spec,
  tag,
  requires,
  lifetimes,
  proxied = false,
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

  if (proxied)
    await step('account-limit', async (c) => {
      const from = (address, path, body) =>
        new Browser(base).send('POST', path, { body, headers: { 'x-forwarded-for': address } });
      const email = emailOf(`besieged-${tag}`);
      const enter = (address, password) => from(address, '/api/auth/sign-in', { email, password });
      const account = { organization_name: 'Besieged', name: 'Besieged', email };
      const made = { ...account, password: PASSWORD };
      must(await from('198.51.100.1', '/api/auth/register', made), 201, 'signing up');
      const guess = async (address, count) => {
        const replies = await Promise.all(
          Array.from({ length: count }, (_, index) => enter(address, `guess ${index}`)),
        );
        return replies.filter(({ status }) => status === 401).length;
      };
      let tried = await guess('198.51.100.2', 60);
      c.check(tried <= 15, `one address tried ${tried} of 60 guesses`);
      c.equal(
        (await enter('198.51.100.3', PASSWORD)).status,
        200,
        'one address alone must not keep the owner out',
      );
      for (let address = 10; address < 22; address += 1)
        tried += await guess(`198.51.100.${address}`, 8);
      c.check(tried <= 75, `${tried} guesses at one account from many addresses were tried`);
      c.equal((await enter('198.51.100.99', PASSWORD)).status, 429, 'the account is limited');
    });

  // Last: afterwards nobody can sign in from this address.
  await step('address-limit', async (c) => {
    let tried = 0;
    let stopped = false;
    for (let round = 0; round < 15 && !stopped; round += 1) {
      const replies = await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          signIn(base, `sprayed-${tag}-${round}-${index}`, 'a common password'),
        ),
      );
      for (const { reply } of replies)
        if (reply.status === 429) stopped = true;
        else {
          c.equal(reply.status, 401, 'an email nobody has');
          tried += 1;
        }
    }
    c.check(stopped, `${tried} emails were tried from one address without a limit`);
  });
};

const refused401 = (c, reply) => c.equal(reply.status, 401, 'a session past its last day must end');
