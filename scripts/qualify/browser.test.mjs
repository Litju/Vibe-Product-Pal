import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Ledger } from '../../packages/application/src/acceptance/ledger.mjs';
import { clientOf, findChrome, launchBrowser, runBrowserSteps, watchPage } from './browser.mjs';
import { outcomeOf } from './outcome.mjs';

/* Real Chrome against small apps that are sound, or wrong in one way. */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const skip = findChrome() === null ? 'no Chrome on this computer' : false;
const servers = [];
after(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});
const serve = async (handler) => {
  const server = createServer(handler);
  servers.push(server);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${server.address().port}`;
};
const bodyOf = async (request) => {
  let text = '';
  for await (const chunk of request) text += chunk;
  return text === '' ? {} : JSON.parse(text);
};

const screens = [
  { id: 'home', name: 'Home', route: '/' },
  { id: 'rooms', name: 'Rooms', route: '/rooms' },
];
const spec = {
  dataModel: {
    entities: [
      {
        name: 'room',
        plural: 'rooms',
        label: 'Room',
        operations: ['list', 'read', 'create', 'update'],
        invariants: [],
        fields: [
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'seats', label: 'Seats', type: 'integer', required: true, min: 1 },
        ],
      },
    ],
  },
  predicates: screens.flatMap(({ id, name, route }) =>
    ['ui-screen', 'ui-navigation'].map((kind) => ({
      id: `${kind}:${id}`,
      kind,
      target: id,
      statement: `"${name}" is at ${route}.`,
    })),
  ),
};
const design = {
  screens,
  nodes: [
    {
      id: 'list',
      screenId: 'rooms',
      parentId: null,
      binding: { kind: 'collection', entity: 'room' },
    },
    { id: 'col', screenId: 'rooms', parentId: 'list', binding: { kind: 'field', field: 'name' } },
  ],
};

/** Runs in the page of the stub: everything it shows is made here. */
const client = async (options) => {
  const { fetch } = window;
  const main = document.querySelector('main');
  const path = location.pathname;
  const add = (parent, tag, text = '', attributes = {}) => {
    const element = document.createElement(tag);
    element.textContent = text;
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    parent.append(element);
    return element;
  };
  if (options.polls) {
    setInterval(() => fetch('/api/rooms?limit=1'), 100);
    new EventSource('/stream');
  }
  if (options.worker) {
    await navigator.serviceWorker.register('/worker.js');
    await navigator.serviceWorker.ready;
  }
  if (options.lies)
    // Every answer the page gives about a row is what was typed, whatever the server holds.
    window.fetch = async (...args) => {
      const answer = await fetch(...args);
      if (!/\/api\/rooms\/\d+$/.test(String(args[0]))) return answer;
      return Response.json({ ...(await answer.json()), ...JSON.parse(localStorage.typed) });
    };
  if (path === '/') {
    add(main, 'h1', 'Home');
    add(main, 'p', 'Welcome.');
    return;
  }
  if (path !== '/rooms' || options.missing) {
    add(main, 'h1', `Page not found: ${path}`);
    return;
  }
  add(main, 'h1', 'Rooms');
  const list = add(main, 'ul');
  const size = options.pageSize ?? 1000;
  let offset = 0;
  const load = async () => {
    const { items } = await (await fetch(`/api/rooms?limit=${size}&offset=${offset}`)).json();
    list.replaceChildren();
    for (const { name } of items) if (!options.hides) add(list, 'li', name);
  };
  if (options.pageSize)
    add(main, 'button', 'Next', { type: 'button' }).onclick = () => {
      offset += size;
      void load();
    };
  // The choices of a list name the row too. That is not a list of rows.
  const choices = add(add(main, 'label', 'Near '), 'select');
  for (const { name } of (await (await fetch('/api/rooms?limit=200')).json()).items)
    add(choices, 'option', name);
  const makeForm = (title, method, target, values) => {
    const form = add(main, 'form', '', { 'aria-label': title });
    for (const [name, label] of [
      ['name', 'Name'],
      ['seats', 'Seats'],
    ]) {
      const input = add(add(form, 'label', label), 'input', '', { name });
      input.value = values[name] ?? '';
    }
    add(form, 'button', 'Save', { type: 'submit' });
    form.onsubmit = async (event) => {
      event.preventDefault();
      const { name, seats } = Object.fromEntries(new FormData(form));
      localStorage.typed = JSON.stringify({ name, seats: Number(seats) });
      await fetch(target, {
        method,
        headers: { 'content-type': 'application/json' },
        body: localStorage.typed,
      });
      void load();
    };
  };
  const makeEdit = () =>
    makeForm('Edit room', 'PATCH', '/api/rooms/1', { name: 'First', seats: 1 });
  if (options.editFirst) makeEdit();
  if (!options.onlyEdit) makeForm('Room', 'POST', '/api/rooms', {});
  if (options.onlyEdit) makeEdit();
  await load();
};

const WORKER = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const { pathname } = new URL(event.request.url);
  if (event.request.method === 'POST' && pathname === '/api/rooms')
    event.respondWith(event.request.json().then((body) => Response.json({ id: 1, ...body }, { status: 201 })));
});`;

const stub = (options = {}) => {
  const rooms = Array.from({ length: options.rows ?? 1 }, (_, index) => ({
    id: index + 1,
    name: index === 0 ? 'First' : `Room number ${index + 1}`,
    seats: 1,
  }));
  return serve(async (request, response) => {
    const url = new URL(request.url, 'http://app');
    const json = (status, body) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (url.pathname === '/stream')
      return response.writeHead(200, { 'content-type': 'text/event-stream' }).write(':\n\n');
    if (url.pathname === '/worker.js')
      return response.writeHead(200, { 'content-type': 'text/javascript' }).end(WORKER);
    const [, api, , id] = url.pathname.split('/');
    if (api === 'api') {
      const row = rooms.find((room) => room.id === Number(id));
      if (request.method === 'POST') {
        const body = await bodyOf(request);
        if (options.refuses) return json(500, {});
        const saved = { id: rooms.length + 1, ...body };
        rooms.push(options.changes ? { ...saved, name: 'Something else' } : saved);
        return json(201, saved);
      }
      if (request.method === 'PATCH') return json(200, Object.assign(row, await bodyOf(request)));
      if (id !== undefined) return json(row ? 200 : 404, row ?? {});
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 50);
      return json(200, { items: rooms.slice(offset, offset + limit), total: rooms.length });
    }
    if (url.pathname === '/favicon.ico') return response.writeHead(404).end();
    const known = ['/', '/rooms'].includes(url.pathname);
    response.writeHead(options.unknown404 && !known ? 404 : 200, { 'content-type': 'text/html' })
      .end(`<!doctype html><html lang="en"><head><title>Stub</title>
      <meta name="viewport" content="width=device-width"></head><body>
      <nav><a href="/">Start</a> <a href="/rooms">Rooms</a></nav><main></main>
      <script>(${client})(${JSON.stringify(options)})</script></body></html>`);
  });
};

const judge = async (base, change = {}) => {
  const ledger = new Ledger();
  const browser = await runBrowserSteps({
    ledger,
    base,
    spec,
    design,
    tag: 'abc123',
    requires: [],
    repoRoot,
    ...change,
  });
  await browser.close();
  return Object.assign((id) => ledger.receipts.find((receipt) => receipt.id === `browser:${id}`), {
    receipts: ledger.receipts,
  });
};
const isPassed = (receipt) => assert.equal(receipt.status, 'passed', receipt.detail);
const isFailed = (receipt, pattern) => {
  assert.equal(receipt.status, 'failed', receipt.detail);
  assert.match(receipt.detail, pattern);
};

test('a sound app passes, whatever it answers to an unplanned address', { skip }, async () => {
  for (const unknown404 of [false, true]) {
    const seen = await judge(await stub({ unknown404 }));
    for (const { id } of seen.receipts) isPassed(seen(id.replace('browser:', '')));
    assert.match(seen('form:room').detail, /\/rooms lists it after a reload/);
  }
});

test('a page cannot answer for the API', { skip }, async () => {
  const seen = await judge(await stub({ changes: true, lies: true }));
  isFailed(seen('form:room'), /not saved as entered: Name/);
});

test('a service worker cannot answer for the API', { skip }, async () => {
  const seen = await judge(await stub({ worker: true, refuses: true }));
  isFailed(seen('form:room'), /returned 500/);
  // An app that has one and works is as good as any other.
  isPassed((await judge(await stub({ worker: true })))('form:room'));
});

test('a fallback that repeats the address is not the screen it names', { skip }, async () => {
  const seen = await judge(await stub({ missing: true }));
  isFailed(seen('screen:rooms'), /shows for any address/);
  isFailed(seen('navigation:rooms'), /shows for any address/);
  isPassed(seen('screen:home'));
});

test('a saved row has to be shown where the plan lists it', { skip }, async () => {
  isFailed((await judge(await stub({ hides: true })))('form:room'), /\/rooms should list it/);
  const unplanned = await judge(await stub({ hides: true }), { design: undefined });
  isPassed(unplanned('form:room'));
  assert.match(unplanned('form:room').detail, /only the saving was judged/);
});

test('a new row on a later page of the list is shown', { skip }, async () => {
  isPassed((await judge(await stub({ rows: 5, pageSize: 2 })))('form:room'));
  const hidden = await judge(await stub({ rows: 5, pageSize: 2, hides: true }));
  isFailed(hidden('form:room'), /should list it/);
});

test('the form that adds a row is used, not one that changes a row', { skip }, async () => {
  isPassed((await judge(await stub({ editFirst: true })))('form:room'));
  isFailed((await judge(await stub({ onlyEdit: true })))('form:room'), /changes a Room and adds/);
});

test('an app that polls and streams is looked at like any other', { skip }, async () => {
  const seen = await judge(await stub({ polls: true }));
  for (const { id } of seen.receipts) isPassed(seen(id.replace('browser:', '')));
});

test('a computer without a working Chrome is no statement about the app', async () => {
  const before = process.env.CHROME_PATH;
  process.env.CHROME_PATH = '/no/such/chrome';
  try {
    const ledger = new Ledger();
    await runBrowserSteps({ ledger, base: 'http://127.0.0.1:1', spec, tag: 'x', requires: [] });
    assert.equal(ledger.receipts[0].trouble, true);
    assert.equal(outcomeOf(ledger.receipts, []), 'invalid');
  } finally {
    if (before === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = before;
  }
});

test('the evaluator asks with the cookies of the browser, hidden ones too', { skip }, async () => {
  const base = await serve((request, response) => {
    if (request.url === '/')
      response.setHeader('set-cookie', ['seen=1', 'secret=2; HttpOnly; SameSite=Strict']);
    response.end(JSON.stringify({ cookie: request.headers.cookie ?? '' }));
  });
  const chrome = await launchBrowser(base);
  try {
    const page = await chrome.browser.newPage();
    await (await watchPage(page)).visit(base);
    const { json } = await (await clientOf(page.browserContext(), base))('GET', '/me');
    assert.deepEqual(json.cookie.split('; ').sort(), ['secret=2', 'seen=1']);
  } finally {
    await chrome.close();
  }
});

/** Accounts kept by the server, and a page that may say it is signed in when it is not. */
const accountStub = (lies) => {
  const page = async (pretends) => {
    const { fetch } = window;
    if (pretends)
      window.fetch = async (path, init) =>
        path === '/api/auth/session' && localStorage.email
          ? Response.json({ session: { user: { email: localStorage.email } } })
          : fetch(path, init);
    const main = document.querySelector('main');
    const { session } = await (await window.fetch('/api/auth/session')).json();
    if (session) {
      main.innerHTML = '<h1>Home</h1><button>Sign out</button>';
      return;
    }
    const up = location.pathname === '/sign-up';
    const fields = [...(up ? ['Organization', 'Your name'] : []), 'Email', 'Password'];
    main.innerHTML = `<h1>Sign in</h1><form>${fields
      .map((label) => `<label>${label}<input name="${label}"></label>`)
      .join('')}<button type="submit">Go</button></form>`;
    document.querySelector('form').onsubmit = async (event) => {
      event.preventDefault();
      const { Email: email } = Object.fromEntries(new FormData(event.target));
      localStorage.email = email;
      await fetch('/api/auth/register', { method: 'POST', body: JSON.stringify({ email }) });
      location.assign('/');
    };
  };
  let email = null;
  return serve(async (request, response) => {
    if (request.url === '/api/auth/register') {
      ({ email } = await bodyOf(request));
      if (!lies) response.setHeader('set-cookie', 'sid=1; HttpOnly; Path=/');
      return response.writeHead(201).end('{}');
    }
    if (request.url === '/api/auth/session') {
      const known = request.headers.cookie === 'sid=1';
      return response.end(
        JSON.stringify({ session: known ? { role: 'admin', user: { email } } : null }),
      );
    }
    return response.writeHead(200, { 'content-type': 'text/html' }).end(
      `<!doctype html><title>Stub</title><a href="/sign-up">Sign up</a><main></main>
       <script>(${page})(${lies})</script>`,
    );
  });
};

test('being signed in is what the server says, not what the page says', { skip }, async () => {
  const accounts = { dataModel: { access: {}, entities: [] }, predicates: [] };
  isPassed((await judge(await accountStub(false), { spec: accounts }))('auth:sign-up'));
  const lying = await judge(await accountStub(true), { spec: accounts });
  isFailed(lying('auth:sign-up'), /not signed in/);
});
