import { existsSync, readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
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
        answer.pipe(outgoing);
      },
    );
    forwarded.on('error', () => outgoing.destroy());
    incoming.pipe(forwarded);
  });
  server.on('connect', (incoming, socket) => {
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
  if (!executablePath) throw new Error('no Chrome found; set CHROME_PATH');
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
    throw error;
  }
};

/** Runs in the page: the form control a visible label names, in the form that creates `labels`. */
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
  window.vppFormWith = (labels) =>
    Array.from(document.querySelectorAll('form')).find((form) =>
      labels.every((label) => controlIn(form, label)),
    );
  window.vppControl = (labels, label) => controlIn(window.vppFormWith(labels), label);
};

/** A value a person could enter, and what the API must then hold. Null leaves the field alone. */
const entryFor = (field, index, turn, tag) => {
  const day = String(1 + ((turn * 3 + index) % 27)).padStart(2, '0');
  switch (field.type) {
    case 'text': {
      const text = `Browser ${tag} ${turn}-${index}`.slice(-(field.maxLength ?? 60)).trim();
      return { enter: text, holds: (value) => value === text, shows: text };
    }
    case 'integer':
    case 'number': {
      const number = Math.min(Math.max(field.min ?? 1, 2), field.max ?? Number.MAX_SAFE_INTEGER);
      return { enter: String(number), holds: (value) => value === number };
    }
    case 'date':
      return { enter: `2041-04-${day}`, holds: (value) => value === `2041-04-${day}` };
    case 'datetime': {
      // Later fields get later hours on one day, so an ordered pair is in order.
      const entered = `2041-03-${String(1 + (turn % 27)).padStart(2, '0')}T${String(8 + index).padStart(2, '0')}:00`;
      return { enter: entered, holds: (value) => Number.isFinite(Date.parse(value)) };
    }
    case 'enum':
    case 'reference':
      return { choose: true, holds: (value) => value !== null && value !== undefined };
    default:
      return null;
  }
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
    const data = [];
    page.on('response', (response) => {
      const [, api, plural] = new URL(response.url()).pathname.split('/');
      if (api === 'api' && plurals.includes(plural) && response.ok()) data.push(plural);
    });
    const go = (path) =>
      page.goto(new URL(path, base).href, { waitUntil: 'networkidle0', timeout: 45_000 });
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
          response.request().method() === 'POST' && new URL(response.url()).pathname === path,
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
      await page.waitForNetworkIdle({ idleTime: 300, timeout: 20_000 });
      return response.status();
    };
    const session = () =>
      page.evaluate(async () => (await (await fetch('/api/auth/session')).json()).session);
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
export const runBrowserSteps = async ({ ledger, base, spec, tag, requires, repoRoot, cookies }) => {
  const entities = spec?.dataModel?.entities ?? [];
  const predicates = spec?.predicates ?? [];
  const id = (name) => `browser:${name}`;
  const errors = [];
  let chrome = null;
  let page = null;

  const step = (name, title, fn, extra = []) =>
    ledger.step({
      id: id(name),
      name: title,
      requires: [...requires, id('launch'), ...extra.map(id)],
      command: `${base} (headless Chrome)`,
      run: async () => ({ ok: true, detail: (await fn()) ?? '' }),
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
        if ((message.location()?.url ?? '').endsWith('/favicon.ico')) return;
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
      await page.setViewport({ width: 1280, height: 800 });
      return { ok: true, detail: chrome.executablePath };
    },
  });
  if (chrome === null || page === null) return { close: async () => {} };

  const open = async (path) => {
    const response = await page.goto(base + path, { waitUntil: 'networkidle0', timeout: 45_000 });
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
    const { title, headings, text } = await seen();
    if (text === '') throw new Error('the screen has no text');
    const wanted = name.trim().toLowerCase();
    if (![title, ...headings].some((value) => value.toLowerCase().includes(wanted)))
      throw new Error(
        `neither the title nor a heading says "${name}": ${JSON.stringify([title, ...headings.slice(0, 4)])}`,
      );
    return text;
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
  let unknownText = null;
  const shownAt = new Map();
  for (const predicate of predicates.filter(({ kind }) => kind === 'ui-screen')) {
    const route = routeNamedBy(predicate);
    const name = screenNamedBy(predicate);
    await step(
      `screen:${predicate.target}`,
      `"${name}" is shown at ${route}`,
      async () => {
        if (unknownText === null) {
          await page.goto(`${base}/vpp-no-such-screen-${tag}`, { waitUntil: 'networkidle0' });
          unknownText = (await seen()).text;
        }
        await open(route);
        if (address() !== route) throw new Error(`the app moved to ${address()}`);
        const text = await showsScreen(name);
        if (text === unknownText)
          throw new Error('the same screen is shown for an address that does not exist');
        const twin = shownAt.get(text);
        if (twin !== undefined && twin !== route)
          throw new Error(`it shows exactly what ${twin} shows`);
        shownAt.set(text, route);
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
              await page.waitForNetworkIdle({ idleTime: 300, timeout: 20_000 });
              if (address() !== route)
                throw new Error(`the link to ${route} on ${from} led to ${address()}`);
              await showsScreen(name);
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

  let turn = 0;
  for (const entity of entities.filter(({ operations }) => operations.includes('create'))) {
    await step(
      `form:${entity.name}`,
      `the ${entity.label} form saves what was entered`,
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
        let place = null;
        for (const path of places) {
          await page.goto(base + path, { waitUntil: 'networkidle0', timeout: 45_000 });
          if (await page.evaluate((labels) => Boolean(window.vppFormWith(labels)), needed)) {
            place = path;
            break;
          }
        }
        if (place === null)
          throw new Error(`no screen has a form with ${needed.join(', ') || 'its fields'}`);

        const entered = [];
        for (const [index, field] of entity.fields.entries()) {
          const entry = entryFor(field, index, turn, tag);
          if (entry === null) continue;
          const exists = await page.evaluate(
            (labels, label) => Boolean(window.vppControl(labels, label)),
            needed,
            field.label,
          );
          if (!exists) {
            if (field.required) throw new Error(`the form has no field "${field.label}"`);
            continue;
          }
          if (entry.choose)
            await page
              .waitForFunction(
                (labels, label) =>
                  Array.from(window.vppControl(labels, label)?.options ?? []).some(
                    (option) => option.value !== '',
                  ),
                { timeout: 15_000 },
                needed,
                field.label,
              )
              .catch(() => {
                throw new Error(`"${field.label}" offers no choice`);
              });
          await page.evaluate(
            (labels, label, value) => {
              const control = window.vppControl(labels, label);
              const next =
                value ??
                (control.value ||
                  Array.from(control.options).find((option) => option.value !== '').value);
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
            needed,
            field.label,
            entry.enter ?? null,
          );
          entered.push({ field, ...entry });
        }

        const posted = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === `/api/${entity.plural}`,
          { timeout: 20_000 },
        );
        posted.catch(() => {});
        await page.evaluate((labels) => {
          const button = window
            .vppFormWith(labels)
            .querySelector('button[type="submit"],input[type="submit"],button:not([type])');
          if (!button) throw new Error('the form has no submit button');
          button.click();
        }, needed);
        const response = await posted;
        if (response.status() !== 201)
          throw new Error(`submitting the ${entity.label} form returned ${response.status()}`);
        const created = await response.json();
        if (!Number.isInteger(created?.id)) throw new Error('the saved row has no id');

        // The evaluator reads the row back itself. What the page says about it is not evidence.
        const stored = await page.evaluate(
          async (path) => (await fetch(path)).json(),
          `/api/${entity.plural}/${created.id}`,
        );
        const wrong = entered.filter(({ field, holds }) => !holds(stored?.[field.name]));
        if (wrong.length > 0)
          throw new Error(
            `not saved as entered: ${wrong.map(({ field }) => field.label).join(', ')}`,
          );
        await page.reload({ waitUntil: 'networkidle0' });
        const visible = entered.find(({ shows }) => shows !== undefined);
        const receipt = `row ${created.id} saved from ${place} with ${entered.length} fields and read back`;
        if (visible === undefined)
          return `${receipt}; it has no text, so nothing was looked for on the page`;
        const listed = await page
          .waitForFunction(
            (text) => document.body.innerText.includes(text),
            { timeout: 10_000 },
            visible.shows,
          )
          .then(() => true)
          .catch(() => false);
        return listed
          ? `${receipt}; "${visible.shows}" is on the page after a reload`
          : `${receipt}; the page does not list "${visible.shows}" after a reload`;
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
