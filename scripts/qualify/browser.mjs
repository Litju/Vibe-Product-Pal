import { existsSync, readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream';
import { Sampler } from '../../packages/application/src/acceptance/api-checks.mjs';
import { Browser } from '../../packages/application/src/acceptance/auth-checks.mjs';
import {
  FURTHER_ROWS,
  holdsText,
  isFallback,
  listingsOf,
  unplannedAddress,
} from '../../packages/application/src/acceptance/screen-evidence.mjs';
import { entriesFor, needsOwnParent } from './entries.mjs';
import { Trouble } from './outcome.mjs';
import { sleep } from './process.mjs';
import { routeNamedBy, screenNamedBy } from './spec.mjs';

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

export const findChrome = () => {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  return CHROME_CANDIDATES.find((candidate) => existsSync(candidate)) ?? null;
};

const VIEWPORTS = [360, 768, 1280];

/**
 * The only connection the browser has. The page under test is not trusted, so a request to
 * anything but the app, such as another port on this computer, is refused and remembered.
 */
export const startAppOnlyProxy = async (base) => {
  const target = new URL(base);
  const refused = [];
  const server = createServer((incoming, outgoing) => {
    let url;
    try {
      url = new URL(incoming.url ?? '');
    } catch {
      url = null;
    }
    if (url === null || url.host !== target.host || url.protocol !== 'http:') {
      refused.push(url?.host ?? 'an unreadable address');
      outgoing.writeHead(403).end();
      return;
    }
    const headers = { ...incoming.headers };
    delete headers['proxy-connection'];
    const forwarded = request(
      {
        host: '127.0.0.1',
        port: target.port,
        method: incoming.method,
        path: `${url.pathname}${url.search}`,
        headers,
      },
      (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
        // An answer the app breaks off is broken off here too, or the browser would wait for it.
        pipeline(answer, outgoing, () => undefined);
      },
    );
    forwarded.on('error', () => outgoing.destroy());
    outgoing.on('close', () => forwarded.destroy());
    incoming.on('error', () => forwarded.destroy());
    outgoing.on('error', () => forwarded.destroy());
    incoming.pipe(forwarded);
  });
  server.on('connect', (incoming, socket) => {
    // Chrome may be gone before it hears the answer. That must not end the evaluator.
    socket.on('error', () => socket.destroy());
    refused.push(incoming.url ?? 'an unreadable address');
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    refused,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
};

/** Starts the evaluator's own browser. It keeps its sandbox and sees only the app. */
export const launchBrowser = async (base) => {
  const executablePath = findChrome();
  if (!executablePath) throw new Trouble('no Chrome found; set CHROME_PATH');
  const puppeteer = (await import('puppeteer-core')).default;
  const proxy = await startAppOnlyProxy(base);
  try {
    const browser = await puppeteer.launch({
      executablePath,
      headless: true,
      args: [
        `--proxy-server=${proxy.url}`,
        '--proxy-bypass-list=<-loopback>',
        // The policy and the switch that applies it: without both, UDP goes around the proxy.
        '--webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--force-webrtc-ip-handling-policy',
        '--disable-background-networking',
        // A page that was left would be kept with its streams open, and use up the connections.
        '--disable-features=BackForwardCache',
        '--disable-component-update',
        '--disable-dev-shm-usage',
        // Chrome refuses its sandbox only to root, which some Linux runners use.
        ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      ],
    });
    return {
      browser,
      executablePath,
      refused: proxy.refused,
      close: async () => {
        await browser.close().catch(() => {});
        await proxy.close();
      },
    };
  } catch (error) {
    await proxy.close();
    throw new Trouble(`Chrome did not start: ${error.message}`);
  }
};

/** Longer than a page needs to calm down, and an end for one that never does. */
const SETTLE_MS = 10_000;
const QUIET_MS = 500;

/**
 * Readies a page of the app: nothing a service worker answers is let in, and `settle` waits until
 * the page is quiet. A page may stream or ask again and again for as long as it is open, so a
 * stream, an answered request that goes on and a repeated request are not waited for.
 */
export const watchPage = async (page) => {
  const pending = new Map();
  const asked = new Map();
  let last = Date.now();
  await page.setBypassServiceWorker(true);
  page.on('request', (made) => {
    const name = `${made.method()} ${made.url()}`;
    asked.set(name, (asked.get(name) ?? 0) + 1);
    if (asked.get(name) > 3 || /^(eventsource|websocket|ping)$/.test(made.resourceType())) return;
    pending.set(made, null);
    last = Date.now();
  });
  page.on('response', (response) => {
    const made = response.request();
    if (made.isNavigationRequest() && made.frame() === page.mainFrame()) {
      // The page before this one is gone, and Chrome does not say how its last requests ended.
      const known = pending.has(made);
      pending.clear();
      asked.clear();
      if (known) pending.set(made, null);
    }
    if (pending.has(made)) pending.set(made, Date.now());
  });
  const ended = (made) => {
    if (pending.delete(made)) last = Date.now();
  };
  page.on('requestfinished', ended);
  page.on('requestfailed', ended);
  const settle = async (limitMs = SETTLE_MS) => {
    const from = Date.now();
    while (Date.now() - from < limitMs) {
      await sleep(50);
      const now = Date.now();
      const waiting = [...pending.values()].some(
        (answered) => answered === null || now - answered < 1000,
      );
      if (!waiting && now - Math.max(last, from) >= QUIET_MS) return;
    }
  };
  /** Opens an address and lets the page finish what it does by itself. */
  const visit = async (url) => {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await settle();
    return response;
  };
  return { settle, visit };
};

/**
 * The API as the person in this browser, asked by the evaluator itself. The page is not involved:
 * it could answer its own fetch. Every cookie is sent, those hidden from scripts too.
 */
export const clientOf = async (context, base) => {
  const { hostname, protocol } = new URL(base);
  const cookies = (await context.cookies()).filter(
    ({ domain, secure }) =>
      domain.replace(/^[.]/, '') === hostname && (!secure || protocol === 'https:'),
  );
  return new Browser(
    base,
    cookies.map(({ name, value }) => [name, value]),
  ).client;
};

/**
 * Runs in the page: the form control a visible label names, in a form with all of `labels`. The
 * plan does not say which form adds a row, so forms that look like one for a change come last.
 */
const pageHelpers = () => {
  const clean = (text) =>
    (text ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/\s*(\(required\)|\*)$/i, '')
      .toLowerCase();
  const controlIn = (form, label) =>
    Array.from(form.querySelectorAll('label')).find(
      (candidate) =>
        candidate.control &&
        /^(INPUT|SELECT|TEXTAREA)$/.test(candidate.control.tagName) &&
        clean(candidate.textContent) === clean(label),
    )?.control;
  const sendButton = (form) =>
    form.querySelector('button[type="submit"],input[type="submit"],button:not([type])');
  const looksLikeChange = (form) => {
    const named = (form.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent);
    const button = sendButton(form);
    const words = [
      form.getAttribute('aria-label'),
      ...named,
      form.querySelector('h1,h2,h3,h4,legend')?.textContent,
      button?.textContent || button?.value,
    ].join(' ');
    const filled = Array.from(form.querySelectorAll('input,textarea')).some(
      (control) =>
        control.defaultValue !== '' || (control.type === 'text' && control.value.trim() !== ''),
    );
    return (
      (/\b(edit|update|change|modify|rename)\b/i.test(words) ? 2 : 0) +
      (filled ? 1 : 0) -
      (/\b(new|add|create)\b/i.test(words) ? 1 : 0)
    );
  };
  window.vppForms = (labels) =>
    Array.from(document.querySelectorAll('form'))
      .filter((form) => labels.every((label) => controlIn(form, label)))
      .map((form) => [looksLikeChange(form), form])
      .sort(([a], [b]) => a - b)
      .map(([, form]) => form);
  window.vppFormWith = (labels) => window.vppForms(labels)[0];
  window.vppControl = (labels, label) => controlIn(window.vppFormWith(labels), label);
  /** The form in use. It stays the same one while it is filled in. */
  window.vppChoose = (labels, at) => {
    window.vppChosen = window.vppForms(labels)[at];
  };
  window.vppField = (label) => controlIn(window.vppChosen, label);
  window.vppSend = () => {
    const button = sendButton(window.vppChosen);
    button?.click();
    return Boolean(button);
  };
  /** What a person can read, without the choices of a list and what a form for a row holds. */
  window.vppShown = (labels) => {
    const forms = window.vppForms(labels);
    const lists = Array.from(document.querySelectorAll('select'), (list) => [
      list,
      list.style.display,
    ]);
    for (const [list] of lists) list.style.display = 'none';
    const text = document.body.innerText;
    for (const [list, display] of lists) list.style.display = display;
    const values = Array.from(document.querySelectorAll('input,textarea'))
      .filter((control) => control.checkVisibility() && !forms.includes(control.form))
      .map((control) => control.value);
    return [text, ...values].join('\n');
  };
};

/**
 * What a person does with an account, in browser profiles of their own: a visitor sees no data,
 * signs up, signs out, comes back, invites someone, and that person joins with the link.
 */
const runAccountSteps = async ({ step, chrome, base, tag, localLinks, plurals }) => {
  const person = async () => {
    const context = await chrome.browser.createBrowserContext();
    const page = await context.newPage();
    await page.evaluateOnNewDocument(pageHelpers);
    const { settle, visit } = await watchPage(page);
    const data = [];
    page.on('response', (response) => {
      const [, api, plural] = new URL(response.url()).pathname.split('/');
      if (api === 'api' && plurals.includes(plural) && response.ok()) data.push(plural);
    });
    const go = (path) => visit(new URL(path, base).href);
    const hasForm = (labels) =>
      page
        .waitForFunction(
          (wanted) => Boolean(window.vppFormWith(wanted)),
          { timeout: 10_000 },
          labels,
        )
        .then(() => true)
        .catch(() => false);
    const fillAndSend = async (values, path) => {
      const labels = Object.keys(values);
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === path &&
          !response.fromServiceWorker(),
        { timeout: 20_000 },
      );
      answered.catch(() => {});
      await page.evaluate(
        (wanted, entries) => {
          for (const [label, value] of entries) {
            const control = window.vppControl(wanted, label);
            if (control.tagName === 'SELECT') continue;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(
              control,
              value,
            );
            control.dispatchEvent(new Event('input', { bubbles: true }));
          }
          window.vppFormWith(wanted).querySelector('button[type="submit"]').click();
        },
        labels,
        Object.entries(values),
      );
      const response = await answered;
      await settle();
      return response.status();
    };
    const session = async () => {
      const { status, json } = await (await clientOf(context, base))('GET', '/api/auth/session');
      if (status !== 200 || json?.session === undefined)
        throw new Error(`the session could not be read: ${status}`);
      return json.session;
    };
    const press = (name) =>
      page.evaluate((text) => {
        const found = Array.from(document.querySelectorAll('button,a[href]')).find(
          (item) => item.textContent.trim().toLowerCase() === text && item.checkVisibility(),
        );
        found?.click();
        return found !== undefined;
      }, name);
    return { page, data, go, hasForm, fillAndSend, session, press };
  };
  const email = `browser-${tag}@qualify.example`;
  const password = 'browser long passphrase';
  const signInForm = { Email: email, Password: password };
  let admin;
  let link;

  await step(
    'auth:sign-in',
    'a visitor sees the sign-in form and no data',
    async () => {
      admin = await person();
      for (const path of ['/', ...plurals.map((plural) => `/${plural}`)]) {
        await admin.go(path);
        if (!(await admin.hasForm(['Email', 'Password'])))
          throw new Error(`${path} shows a visitor no sign-in form`);
      }
      if (admin.data.length > 0) throw new Error(`a visitor was sent ${admin.data.join(', ')}`);
      return `${plurals.length + 1} addresses`;
    },
    ['load'],
  );
  await step(
    'auth:sign-up',
    'the sign-up form creates an account and opens the app',
    async () => {
      await admin.go('/');
      const labels = ['Organization', 'Your name', 'Email', 'Password'];
      let found = false;
      for (const path of await localLinks(admin.page)) {
        await admin.go(path);
        if ((found = await admin.hasForm(labels))) break;
      }
      if (!found) throw new Error('no link of the sign-in page leads to a sign-up form');
      const values = { Organization: `Browser ${tag}`, 'Your name': 'Browser', ...signInForm };
      const status = await admin.fillAndSend(values, '/api/auth/register');
      if (status !== 201) throw new Error(`signing up returned ${status}`);
      const session = await admin.session();
      if (session?.user?.email !== email) throw new Error('the browser is not signed in');
      if (await admin.page.evaluate(() => Boolean(window.vppFormWith(['Email', 'Password']))))
        throw new Error('the app did not open after signing up');
      return `signed in as ${session.role}`;
    },
    ['auth:sign-in'],
  );
  await step(
    'auth:sign-out',
    'the sign-out button returns to the sign-in form',
    async () => {
      if (!(await admin.press('sign out'))) throw new Error('there is no sign-out button');
      if (!(await admin.hasForm(['Email', 'Password'])))
        throw new Error('no sign-in form appeared after signing out');
      if ((await admin.session()) !== null) throw new Error('the browser is still signed in');
      return 'signed out';
    },
    ['auth:sign-up'],
  );
  await step(
    'auth:members',
    'an administrator can invite a member and copy the link',
    async () => {
      const status = await admin.fillAndSend(signInForm, '/api/auth/sign-in');
      if (status !== 200) throw new Error(`signing in returned ${status}`);
      if (!(await admin.press('members'))) throw new Error('there is no link to the members');
      if (!(await admin.hasForm(['Email', 'Role']))) throw new Error('there is no invitation form');
      const invited = await admin.fillAndSend(
        { Email: `joiner-${tag}@qualify.example`, Role: null },
        '/api/auth/invitations',
      );
      if (invited !== 201) throw new Error(`inviting returned ${invited}`);
      link = await admin.page.evaluate(
        () =>
          Array.from(document.querySelectorAll('input,textarea')).find(({ value }) =>
            value.startsWith(`${location.origin}/`),
          )?.value,
      );
      if (link === undefined) throw new Error('no link is shown to copy');
      return 'a link is shown';
    },
    ['auth:sign-out'],
  );
  await step(
    'auth:accept-invite',
    'an invitation link opens a form that joins the organization',
    async () => {
      const joiner = await person();
      await joiner.go(link);
      if (!(await joiner.hasForm(['Your name', 'Password'])))
        throw new Error('the link opens no form to join');
      const status = await joiner.fillAndSend(
        { 'Your name': 'Joiner', Password: password },
        '/api/auth/invitations/accept',
      );
      if (status !== 201) throw new Error(`joining returned ${status}`);
      const [joined, inviter] = [await joiner.session(), await admin.session()];
      if (joined?.organization?.id !== inviter?.organization?.id || joined === null)
        throw new Error('the person did not join the organization of the link');
      return `joined as ${joined.role}`;
    },
    ['auth:members'],
  );
};

/** Browser checks: load, screens at their addresses, links, forms, widths, axe, console. */
export const runBrowserSteps = async ({
  ledger,
  base,
  spec,
  design,
  tag,
  requires,
  repoRoot,
  cookies,
}) => {
  const entities = spec?.dataModel?.entities ?? [];
  const predicates = spec?.predicates ?? [];
  const id = (name) => `browser:${name}`;
  const errors = [];
  let chrome = null;
  let page = null;
  let settle;
  let visit;
  /** An address nobody planned. A server may say so with an error status, which Chrome logs. */
  let unplanned = null;

  const step = (name, title, fn, extra = []) =>
    ledger.step({
      id: id(name),
      name: title,
      requires: [...requires, id('launch'), ...extra.map(id)],
      command: `${base} (headless Chrome)`,
      run: async () => {
        try {
          return { ok: true, detail: (await fn()) ?? '' };
        } catch (error) {
          // A page can only end its own tab. Without the whole browser nothing was looked at.
          if (!chrome.browser.connected) throw new Trouble(`Chrome ended: ${error.message}`);
          throw error;
        }
      },
    });

  await ledger.step({
    id: id('launch'),
    name: 'launch headless Chrome, able to reach only the app',
    requires,
    command: 'puppeteer-core launch',
    run: async () => {
      chrome = await launchBrowser(base);
      const devtools = await chrome.browser.target().createCDPSession();
      await devtools.send('Browser.setDownloadBehavior', { behavior: 'deny' });
      page = await chrome.browser.newPage();
      page.on('console', (message) => {
        if (message.type() !== 'error') return;
        const from = message.location()?.url ?? '';
        if (from.endsWith('/favicon.ico') || from === unplanned) return;
        errors.push(`console: ${message.text()}`);
      });
      // Chrome makes requests of its own, so only what the page asks for is held against the app.
      page.on('request', (made) => {
        const url = new URL(made.url());
        if (/^(https?|wss?):$/.test(url.protocol) && url.origin !== new URL(base).origin)
          errors.push(`the page tried to reach ${url.host}`);
      });
      page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
      await page.evaluateOnNewDocument(pageHelpers);
      ({ settle, visit } = await watchPage(page));
      await page.setViewport({ width: 1280, height: 800 });
      return { ok: true, detail: chrome.executablePath };
    },
  });
  if (chrome === null || page === null) return { close: async () => {} };

  const open = async (path) => {
    const response = await visit(base + path);
    if (response?.status() !== 200) throw new Error(`GET ${path} returned ${response?.status()}`);
  };
  const address = () => new URL(page.url()).pathname.replace(/(?<=.)[/]+$/, '');
  /** What identifies a screen to a person: its title, its headings, and the text around them. */
  const seen = () =>
    page.evaluate(() => ({
      title: document.title,
      headings: Array.from(document.querySelectorAll('h1,h2,[role="heading"]'), (node) =>
        (node.textContent ?? '').trim(),
      ),
      text: (document.querySelector('main') ?? document.body).innerText.trim(),
    }));
  const showsScreen = async (name) => {
    const wanted = name.trim().toLowerCase();
    // A slow answer is not a missing screen, so it is looked at for a while.
    for (const until = Date.now() + 10_000; ; await sleep(500)) {
      const { title, headings, text } = await seen();
      const named = [title, ...headings].some((value) => value.toLowerCase().includes(wanted));
      if (named && text !== '') return text;
      if (Date.now() < until) continue;
      if (text === '') throw new Error('the screen has no text');
      throw new Error(
        `neither the title nor a heading says "${name}": ${JSON.stringify([title, ...headings.slice(0, 4)])}`,
      );
    }
  };
  const atUnplanned = new Map();
  const textAtUnplanned = async (path) => {
    if (!atUnplanned.has(path)) {
      unplanned = new URL(base + path).href;
      await visit(unplanned);
      atUnplanned.set(path, (await seen()).text);
    }
    return atUnplanned.get(path);
  };
  /** A fallback can repeat the address, and so say the name of a screen that does not exist. */
  const isNotFallback = async (route, text) => {
    const path = unplannedAddress(route, `x${tag}`);
    if (path === null) return;
    if (isFallback({ path: route, text }, { path, text: await textAtUnplanned(path) }))
      throw new Error(`${route} shows only what the app shows for any address, such as ${path}`);
  };

  await step('load', 'the start page renders', async () => {
    if (cookies?.size > 0)
      await page.setCookie(...[...cookies].map(([name, value]) => ({ name, value, url: base })));
    await open('/');
    if ((await seen()).text === '') throw new Error('the start page rendered no text');
    return 'status 200';
  });

  const localLinks = (on = page) =>
    on.evaluate(() => [
      ...new Set(
        Array.from(document.querySelectorAll('a[href]'), (link) => new URL(link.href))
          .filter((url) => url.origin === location.origin && !url.hash)
          .map((url) => url.pathname),
      ),
    ]);
  await step(
    'links',
    'every link on the start page opens',
    async () => {
      const local = await localLinks();
      if (local.length === 0) throw new Error('no same-origin links found on the start page');
      for (const href of local) await open(href);
      return `${local.length} links opened`;
    },
    ['load'],
  );

  // What the app shows for an address nobody planned. A screen must not look like that.
  const shownAt = new Map();
  for (const predicate of predicates.filter(({ kind }) => kind === 'ui-screen')) {
    const route = routeNamedBy(predicate);
    const name = screenNamedBy(predicate);
    await step(
      `screen:${predicate.target}`,
      `"${name}" is shown at ${route}`,
      async () => {
        const unknownText = await textAtUnplanned(`/vpp-no-such-screen-${tag}`);
        await open(route);
        if (address() !== route) throw new Error(`the app moved to ${address()}`);
        const text = await showsScreen(name);
        if (text === unknownText)
          throw new Error('the same screen is shown for an address that does not exist');
        const twin = shownAt.get(text);
        if (twin !== undefined && twin !== route)
          throw new Error(`it shows exactly what ${twin} shows`);
        shownAt.set(text, route);
        await isNotFallback(route, text);
        return `${route} shows "${name}"`;
      },
      ['load'],
    );
  }

  const routes = predicates
    .filter(({ kind }) => kind === 'ui-screen')
    .map((predicate) => routeNamedBy(predicate));
  for (const predicate of predicates.filter(({ kind }) => kind === 'ui-navigation')) {
    const route = routeNamedBy(predicate);
    const name = screenNamedBy(predicate);
    await step(
      `navigation:${predicate.target}`,
      `a link leads to "${name}" at ${route}`,
      async () => {
        if (route === '/' && routes.length === 1) {
          await open('/');
          await showsScreen(name);
          return 'the only screen, at the address the app opens';
        }
        // Follow links the way a person does, starting where the app opens.
        const queue = route === '/' ? routes.filter((other) => other !== '/') : ['/'];
        const visited = new Set(queue);
        for (const from of queue) {
          await open(from);
          const links = await localLinks();
          if (links.includes(route)) {
            const clicked = await page.evaluate((path) => {
              const link = Array.from(document.querySelectorAll('a[href]')).find(
                (candidate) =>
                  new URL(candidate.href).origin === location.origin &&
                  new URL(candidate.href).pathname === path &&
                  !new URL(candidate.href).hash &&
                  candidate.checkVisibility(),
              );
              link?.click();
              return link !== undefined;
            }, route);
            if (clicked) {
              await settle();
              if (address() !== route)
                throw new Error(`the link to ${route} on ${from} led to ${address()}`);
              await isNotFallback(route, await showsScreen(name));
              return `clicked from ${from} to ${route}`;
            }
          }
          for (const link of links)
            if (!visited.has(link) && visited.size < 60) {
              visited.add(link);
              queue.push(link);
            }
        }
        throw new Error(`no visible link leads to ${route}`);
      },
      ['load'],
    );
  }

  /** Rows of their own for the references a rule counts by, made over HTTP before the form opens. */
  const parentsFor = async (entity, turn) => {
    const parents = new Map();
    for (const field of entity.fields.filter((candidate) => needsOwnParent(entity, candidate))) {
      const sampler = new Sampler(await clientOf(page.browserContext(), base), entities, `${tag}b`);
      sampler.slot = 600 + turn * 20;
      // Where the API adds no such row, the form is tried with one that it offers.
      const parent = await sampler.ensure(field.references).catch(() => null);
      if (parent !== null) parents.set(field.name, parent.id);
    }
    return parents;
  };

  /** Fills in and sends one form. Answers the created row, or why this form did not add one. */
  const sendForm = async (entity, needed, place, at, entries) => {
    await visit(base + place);
    await page.evaluate((labels, index) => window.vppChoose(labels, index), needed, at);
    const entered = [];
    for (const entry of entries) {
      const { field } = entry;
      const exists = await page.evaluate((label) => Boolean(window.vppField(label)), field.label);
      if (!exists) {
        if (field.required) return { problem: `the form has no field "${field.label}"` };
        continue;
      }
      if (entry.choose !== undefined) {
        const offered = await page
          .waitForFunction(
            (label) =>
              Array.from(window.vppField(label)?.options ?? []).some(({ value }) => value !== ''),
            { timeout: 15_000 },
            field.label,
          )
          .then(() => true)
          .catch(() => false);
        if (!offered) {
          if (field.required) return { problem: `"${field.label}" offers no choice` };
          continue;
        }
      }
      await page.evaluate(
        (label, value, wanted) => {
          const control = window.vppField(label);
          const options = Array.from(control.options ?? []);
          const next =
            value ??
            (options.find((option) => option.value === wanted && wanted !== '')?.value ||
              control.value ||
              options.find((option) => option.value !== '').value);
          // Each element type has its own setter; the page's framework listens to that one.
          const prototype = {
            INPUT: HTMLInputElement,
            SELECT: HTMLSelectElement,
            TEXTAREA: HTMLTextAreaElement,
          }[control.tagName].prototype;
          Object.getOwnPropertyDescriptor(prototype, 'value').set.call(control, next);
          control.dispatchEvent(new Event('input', { bubbles: true }));
          control.dispatchEvent(new Event('change', { bubbles: true }));
        },
        field.label,
        entry.enter ?? null,
        entry.choose ?? null,
      );
      entered.push(entry);
    }
    const rows = `/api/${entity.plural}`;
    const pathOf = (response) => new URL(response.url()).pathname;
    const answered = page.waitForResponse(
      (response) =>
        !response.fromServiceWorker() &&
        ((response.request().method() === 'POST' && pathOf(response) === rows) ||
          (/^(PATCH|PUT)$/.test(response.request().method()) &&
            pathOf(response).startsWith(`${rows}/`))),
      { timeout: 20_000 },
    );
    answered.catch(() => {});
    if (!(await page.evaluate(() => window.vppSend())))
      return { problem: 'the form has no submit button' };
    const response = await answered.catch(() => null);
    if (response === null) return { problem: `the form on ${place} sent no POST ${rows}` };
    if (response.request().method() !== 'POST')
      return { problem: `the form on ${place} changes a ${entity.label} and adds none` };
    return { response, entered };
  };

  /** The row as the API holds it, read by the evaluator. What the page says is not evidence. */
  const readBack = async (entity, created) => {
    const client = await clientOf(page.browserContext(), base);
    const rows = `/api/${entity.plural}`;
    if (entity.operations.includes('read'))
      return (await client('GET', `${rows}/${created.id}`)).json;
    if (!entity.operations.includes('list')) return created;
    for (let offset = 0; ; offset += 200) {
      const { json } = await client('GET', `${rows}?limit=200&offset=${offset}`);
      const row = json?.items?.find(({ id: rowId }) => rowId === created.id);
      if (row !== undefined || !(json?.items?.length > 0) || offset > 2000) return row;
    }
  };

  /** Whether a list shows one of the texts, on its first page or on one a person can turn to. */
  const isListed = async (route, texts, needed, total) => {
    await visit(base + route);
    const shown = async () => {
      const all = await page.evaluate((labels) => window.vppShown(labels), needed);
      return texts.some((text) => holdsText(all, text));
    };
    for (const until = Date.now() + 5_000; Date.now() < until; await sleep(500))
      if (await shown()) return true;
    // A page of a list holds at least one row, so there are never more pages than rows.
    for (let turned = 0; turned <= total; turned += 1) {
      const more = await page.evaluate(
        (source, flags) => {
          const height = document.documentElement.scrollHeight;
          window.scrollTo(0, height);
          const pattern = new RegExp(source, flags);
          const control = Array.from(document.querySelectorAll('button,a[href],[role="button"]'))
            .filter(
              (item) =>
                item.checkVisibility() &&
                !item.disabled &&
                item.getAttribute('aria-disabled') !== 'true',
            )
            .find((item) => pattern.test(item.getAttribute('aria-label') ?? item.textContent));
          control?.click();
          return { height, turned: control !== undefined };
        },
        FURTHER_ROWS.source,
        FURTHER_ROWS.flags,
      );
      await settle();
      if (await shown()) return true;
      const grew = await page.evaluate(() => document.documentElement.scrollHeight);
      if (!more.turned && grew <= more.height) return false;
    }
    return false;
  };

  let turn = 0;
  for (const entity of entities.filter(({ operations }) => operations.includes('create'))) {
    await step(
      `form:${entity.name}`,
      `the ${entity.label} form saves what was entered and shows it where the plan lists it`,
      async () => {
        turn += 1;
        const needed = entity.fields
          .filter(({ required, type }) => required && type !== 'boolean')
          .map(({ label }) => label);
        // A form may be on any screen: the plan says it exists, not where.
        const places = [
          ...new Set([
            `/${entity.plural.replaceAll('_', '-')}`,
            ...routes,
            ...(await localLinks()),
          ]),
        ];
        const entries = entriesFor(entity, turn, tag, await parentsFor(entity, turn));
        const problems = [];
        let sent = null;
        let place = null;
        for (const path of places) {
          if (sent !== null || problems.length >= 6) break;
          await visit(base + path);
          const forms = await page.evaluate((labels) => window.vppForms(labels).length, needed);
          // Taking the wrong one of several forms is the evaluator's mistake, so each gets its turn.
          for (let at = 0; at < Math.min(forms, 3) && sent === null; at += 1) {
            const tried = await sendForm(entity, needed, path, at, entries);
            if (tried.problem !== undefined) problems.push(tried.problem);
            else [sent, place] = [tried, path];
          }
        }
        if (sent === null)
          throw new Error(
            problems[0] ?? `no screen has a form with ${needed.join(', ') || 'its fields'}`,
          );
        const { response, entered } = sent;
        if (response.status() !== 201)
          throw new Error(`submitting the ${entity.label} form returned ${response.status()}`);
        const created = await response.json();
        if (!Number.isInteger(created?.id)) throw new Error('the saved row has no id');

        const stored = await readBack(entity, created);
        const wrong = entered.filter(({ field, holds }) => !holds(stored?.[field.name]));
        if (wrong.length > 0)
          throw new Error(
            `not saved as entered: ${wrong.map(({ field }) => field.label).join(', ')}`,
          );
        const receipt = `row ${created.id} saved from ${place} with ${entered.length} fields and read back`;
        const listings = listingsOf(design, entity, spec.dataModel.access)
          .map(({ route, fields }) => ({
            route,
            texts: entered
              .filter(({ field, shows }) => shows !== undefined && fields.includes(field.name))
              .map(({ shows }) => shows),
          }))
          .filter(({ route, texts }) => routes.includes(route) && texts.length > 0);
        if (listings.length === 0)
          return `${receipt}; only the saving was judged: ${design ? 'no planned screen lists a text that was entered' : 'the export carries no design that says where rows are listed'}`;
        const client = await clientOf(page.browserContext(), base);
        const { json } = await client('GET', `/api/${entity.plural}?limit=1`);
        const total = Math.min(Number.isInteger(json?.total) ? json.total : 200, 200);
        for (const { route, texts } of listings)
          if (await isListed(route, texts, needed, total))
            return `${receipt}; ${route} lists it after a reload`;
        throw new Error(
          `${receipt}, but ${listings.map(({ route }) => route).join(' and ')} should list it and shows no "${listings[0].texts[0]}"`,
        );
      },
      ['load'],
    );
  }

  if (spec?.dataModel?.access !== undefined)
    await runAccountSteps({
      step,
      chrome,
      base,
      tag,
      localLinks,
      plurals: entities.map(({ plural }) => plural),
    });

  const screens = [...new Set(['/', ...routes, ...(await localLinks().catch(() => []))])];
  await step(
    'widths',
    'no screen scrolls sideways',
    async () => {
      const overflows = [];
      for (const width of VIEWPORTS) {
        await page.setViewport({ width, height: 800 });
        for (const path of screens) {
          await open(path);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          );
          if (overflow > 0) overflows.push(`${width}px ${path} overflows by ${overflow}px`);
        }
      }
      await page.setViewport({ width: 1280, height: 800 });
      if (overflows.length > 0) throw new Error(overflows.join('; '));
      return `${VIEWPORTS.length} widths x ${screens.length} screens`;
    },
    ['load'],
  );

  const axeSource = readFileSync(join(repoRoot, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
  await step(
    'accessibility',
    'no serious or critical accessibility finding',
    async () => {
      const serious = [];
      for (const path of screens) {
        await open(path);
        await page.evaluate(axeSource);
        const violations = await page.evaluate(async () =>
          (await window.axe.run(document)).violations.map(({ id: rule, impact, nodes }) => ({
            rule,
            impact,
            nodes: nodes.length,
          })),
        );
        for (const { rule, impact, nodes } of violations)
          if (impact === 'serious' || impact === 'critical')
            serious.push(`${path} ${rule} (${impact}, ${nodes} nodes)`);
      }
      if (serious.length > 0) throw new Error(serious.join('; '));
      return `${screens.length} screens, 0 serious or critical`;
    },
    ['load'],
  );

  await step(
    'console',
    'no console error, page error or request to another address',
    async () => {
      // A socket or worker is not a page request. Chrome itself never calls a local address.
      const local = chrome.refused.filter((host) =>
        /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[|host\.docker)/.test(host),
      );
      const problems = [
        ...new Set([...errors, ...local.map((host) => `the page tried to reach ${host}`)]),
      ];
      if (problems.length > 0) throw new Error(problems.slice(0, 5).join(' | '));
      return 'none';
    },
    ['load', 'links'],
  );

  return { close: chrome.close };
};
