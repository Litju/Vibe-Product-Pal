import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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

/** Browser checks: load, every link, create-by-label, reload, widths, axe, console. */
export const runBrowserSteps = async ({ ledger, base, spec, tag, requires, repoRoot }) => {
  const entities = spec?.dataModel?.entities ?? [];
  const id = (name) => `browser:${name}`;
  const errors = [];
  let browser = null;
  let page = null;

  const reachable = [...requires];
  const step = (name, fn, extra = []) =>
    ledger.step({
      id: id(name),
      name,
      requires: [...reachable, ...extra],
      command: `${base} (headless Chrome)`,
      run: async () => {
        const detail = await fn();
        return { ok: true, detail: detail ?? '' };
      },
    });

  const launchOutcome = await ledger.step({
    id: id('launch'),
    name: 'launch headless Chrome',
    requires: reachable,
    command: 'puppeteer-core launch',
    run: async () => {
      const executablePath = findChrome();
      if (!executablePath) throw new Error('no Chrome found; set CHROME_PATH');
      const puppeteer = (await import('puppeteer-core')).default;
      browser = await puppeteer.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      });
      page = await browser.newPage();
      page.on('console', (message) => {
        if (message.type() !== 'error') return;
        const url = message.location()?.url ?? '';
        if (url.endsWith('/favicon.ico')) return;
        errors.push(`console: ${message.text()}`);
      });
      page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
      await page.setViewport({ width: 1280, height: 800 });
      return { ok: true, detail: executablePath };
    },
  });
  if (launchOutcome !== 'passed') {
    return { close: async () => {} };
  }

  const open = async (path) => {
    const response = await page.goto(base + path, { waitUntil: 'networkidle0', timeout: 30000 });
    return response?.status() ?? 0;
  };

  await step('load', async () => {
    const status = await open('/');
    if (status !== 200) throw new Error(`GET / returned ${status}`);
    const text = await page.evaluate(() => document.body.innerText.trim());
    if (text.length === 0) throw new Error('home page rendered no text');
    return `status ${status}`;
  });

  await step(
    'links',
    async () => {
      const hrefs = await page.evaluate(() => [
        ...new Set(
          Array.from(
            document.querySelectorAll('a[href]'),
            (anchor) => anchor.getAttribute('href') ?? '',
          ),
        ),
      ]);
      const local = hrefs.filter((href) => href.startsWith('/') && !href.startsWith('//'));
      if (local.length === 0) throw new Error('no same-origin links found on the home page');
      for (const href of local) {
        const status = await open(href);
        if (status !== 200) throw new Error(`link ${href} returned ${status}`);
      }
      return `${local.length} links opened`;
    },
    ['browser:load'],
  );

  let submissions = 0;
  for (const entity of entities) {
    const path = `/${entity.plural}`;
    const uniqueField =
      entity.fields.find((field) => field.unique) ??
      entity.fields.find((field) => field.type === 'text');
    await step(
      `form:${entity.name}`,
      async () => {
        submissions += 1;
        const marker = `Browser ${tag} ${submissions}`.slice(0, uniqueField?.maxLength ?? 60);
        const status = await open(path);
        if (status !== 200) throw new Error(`GET ${path} returned ${status}`);
        const day = `2041-03-${String(10 + submissions).padStart(2, '0')}`;
        for (const field of entity.fields) {
          const value =
            field.name === uniqueField?.name
              ? marker
              : field.type === 'datetime'
                ? `${day}T${String(8 + entity.fields.indexOf(field)).padStart(2, '0')}:00`
                : field.type === 'date'
                  ? // Later fields get later days, so an ordered pair is in order.
                    `2041-04-${String(1 + submissions + entity.fields.indexOf(field)).padStart(2, '0')}`
                  : field.type === 'integer' || field.type === 'number'
                    ? String(Math.max(field.min ?? 1, 2))
                    : field.type === 'boolean'
                      ? null
                      : 'choose-first';
          if (value === null) continue;
          const outcome = await page.evaluate(
            (labelText, wanted) => {
              const label = Array.from(document.querySelectorAll('label')).find(
                (candidate) =>
                  candidate.control &&
                  /^(INPUT|SELECT|TEXTAREA)$/.test(candidate.control.tagName) &&
                  (candidate.textContent ?? '')
                    .trim()
                    .replace(/\s*\(required\)$/i, '')
                    .toLowerCase() === labelText.toLowerCase(),
              );
              if (!label) return { ok: false, reason: 'no label' };
              const control = label.control ?? document.getElementById(label.htmlFor);
              if (!control) return { ok: false, reason: 'label has no control' };
              if (control.tagName === 'SELECT') {
                const options = Array.from(control.options).filter((option) => option.value !== '');
                const pick =
                  wanted === 'choose-first'
                    ? options[0]
                    : (options.find((option) => option.value === wanted) ?? options[0]);
                if (!pick) return { ok: false, reason: 'select has no choices yet' };
                const setter = Object.getOwnPropertyDescriptor(
                  HTMLSelectElement.prototype,
                  'value',
                ).set;
                setter.call(control, pick.value);
                control.dispatchEvent(new Event('change', { bubbles: true }));
                return { ok: true };
              }
              if (
                !(control instanceof HTMLInputElement) &&
                !(control instanceof HTMLTextAreaElement)
              )
                return { ok: false, reason: 'label controls a ' + control.tagName.toLowerCase() };
              // Each element type has its own value setter; the wrong one throws on the other.
              const prototype =
                control instanceof HTMLTextAreaElement
                  ? HTMLTextAreaElement.prototype
                  : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set;
              setter.call(control, wanted);
              control.dispatchEvent(new Event('input', { bubbles: true }));
              control.dispatchEvent(new Event('change', { bubbles: true }));
              return { ok: true };
            },
            field.label,
            value,
          );
          if (!outcome.ok && field.required && field.type !== 'reference')
            throw new Error(`field "${field.label}": ${outcome.reason}`);
          if (field.type === 'reference' || (field.type === 'enum' && !outcome.ok)) {
            await page.waitForFunction(
              (labelText) => {
                const label = Array.from(document.querySelectorAll('label')).find(
                  (c) =>
                    c.control &&
                    /^(INPUT|SELECT|TEXTAREA)$/.test(c.control.tagName) &&
                    (c.textContent ?? '')
                      .trim()
                      .replace(/\s*\(required\)$/i, '')
                      .toLowerCase() === labelText.toLowerCase(),
                );
                const select = label?.control;
                return select && select.options.length > 1;
              },
              { timeout: 10000 },
              field.label,
            );
            const retry = await page.evaluate((labelText) => {
              const label = Array.from(document.querySelectorAll('label')).find(
                (c) =>
                  c.control &&
                  /^(INPUT|SELECT|TEXTAREA)$/.test(c.control.tagName) &&
                  (c.textContent ?? '')
                    .trim()
                    .replace(/\s*\(required\)$/i, '')
                    .toLowerCase() === labelText.toLowerCase(),
              );
              const select = label.control;
              const option = Array.from(select.options).find((o) => o.value !== '');
              const setter = Object.getOwnPropertyDescriptor(
                HTMLSelectElement.prototype,
                'value',
              ).set;
              setter.call(select, option.value);
              select.dispatchEvent(new Event('change', { bubbles: true }));
              return true;
            }, field.label);
            if (!retry) throw new Error(`could not choose ${field.label}`);
          }
        }
        // Rows without any text of their own are recognised by there being one more of them.
        const rowCount = () => page.evaluate(() => document.querySelectorAll('tbody tr').length);
        const rowsBefore = await rowCount();
        const shown = () =>
          uniqueField === undefined
            ? page.waitForFunction(
                (before) => document.querySelectorAll('tbody tr').length > before,
                { timeout: 10000 },
                rowsBefore,
              )
            : page.waitForFunction(
                (text) => document.body.innerText.includes(text),
                { timeout: 10000 },
                marker,
              );
        const responsePromise = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === `/api/${entity.plural}`,
          { timeout: 15000 },
        );
        await page.evaluate(() => {
          const button = document.querySelector('form button[type="submit"]');
          if (!button) throw new Error('no submit button');
          button.click();
        });
        const response = await responsePromise;
        if (response.status() !== 201)
          throw new Error(`submitting the ${entity.label} form returned ${response.status()}`);
        await shown();
        await page.reload({ waitUntil: 'networkidle0' });
        await shown();
        return `created and still present after reload: ${marker}`;
      },
      ['browser:links'],
    );
  }

  const screens = ['/', ...entities.map((entity) => `/${entity.plural}`)];
  await step(
    'widths',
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
    ['browser:links'],
  );

  const axeSource = readFileSync(join(repoRoot, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
  await step(
    'accessibility',
    async () => {
      const serious = [];
      for (const path of screens) {
        await open(path);
        await page.addScriptTag({ content: axeSource });
        const result = await page.evaluate(async () => {
          const run = await window.axe.run(document);
          return run.violations.map((violation) => ({
            id: violation.id,
            impact: violation.impact,
            nodes: violation.nodes.length,
          }));
        });
        for (const violation of result) {
          if (violation.impact === 'serious' || violation.impact === 'critical')
            serious.push(`${path} ${violation.id} (${violation.impact}, ${violation.nodes} nodes)`);
        }
      }
      if (serious.length > 0) throw new Error(serious.join('; '));
      return `${screens.length} screens, 0 serious or critical`;
    },
    ['browser:links'],
  );

  await ledger.step({
    id: id('console'),
    name: 'no console errors or page errors during the run',
    requires: [id('load'), id('links')],
    command: 'console listener',
    run: async () => {
      if (errors.length > 0) throw new Error(errors.slice(0, 5).join(' | '));
      return { ok: true, detail: 'no errors' };
    },
  });

  return {
    close: async () => {
      if (browser) await browser.close().catch(() => {});
    },
  };
};
