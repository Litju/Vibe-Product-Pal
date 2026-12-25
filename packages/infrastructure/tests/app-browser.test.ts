import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { deflateSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseAppBrowserSteps, type AppBrowserVisit } from '@vibeproductpal/application';
import { AppBrowser, InstalledChromeHost } from '../src';
import { isSingleColour } from '../src/app-browser/frame';

const page = (body: string, head = '') =>
  `<!doctype html><html lang="en"><head><title>Tool shed</title>${head}</head><body>${body}</body></html>`;

const servers: Server[] = [];
const serve = async (
  answer: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<string> => {
  const server = createServer(answer);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
};
afterAll(async () => {
  await host.idle();
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
}, 60_000);

const host = new InstalledChromeHost();
const installed = (await host.availability()).available;
const steps = (value: unknown) => {
  const parsed = parseAppBrowserSteps(value);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.steps;
};

describe('a blank frame', () => {
  const image = (paint: (x: number, y: number) => readonly [number, number, number]): Buffer => {
    const [width, height] = [64, 32];
    const rows = Array.from({ length: height }, (_, y) =>
      Buffer.from([0, ...Array.from({ length: width }, (_unused, x) => paint(x, y)).flat()]),
    );
    const chunk = (type: string, data: Buffer) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length);
      return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    return Buffer.concat([
      Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(Buffer.concat(rows))),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  };

  it('is one colour, whatever the colour, and a line of text is not blank', () => {
    expect(isSingleColour(image(() => [255, 255, 255]))).toBe(true);
    expect(isSingleColour(image(() => [9, 13, 19]))).toBe(true);
    expect(isSingleColour(image((x, y) => (y === 9 && x < 40 ? [0, 0, 0] : [255, 255, 255])))).toBe(
      false,
    );
    expect(isSingleColour(Buffer.from('not an image'))).toBe(false);
  });
});

/** A real browser and real pages. It needs an installed Chrome or Edge. */
describe.runIf(installed)('a visit to a running app', { timeout: 90_000 }, () => {
  const browser = new AppBrowser(host);
  const visit = (origin: string, more: Partial<AppBrowserVisit> = {}) =>
    browser.visit({
      origin,
      path: '/',
      viewport: { width: 1280, height: 800 },
      steps: [],
      screenshot: true,
      ...more,
    });
  const elsewhere: string[] = [];
  let decoy = '';
  beforeAll(async () => {
    decoy = await serve((request, response) => {
      elsewhere.push(`${request.method} ${request.url}`);
      response.writeHead(200, { 'access-control-allow-origin': '*' }).end('secret');
    });
  });
  afterEach(() => {
    elsewhere.length = 0;
  });

  it('sees the pixels, the outline, the errors and a page that is too wide', async () => {
    const origin = await serve((request, response) => {
      if (request.url === '/api/broken') response.writeHead(500).end();
      else
        response.setHeader('content-type', 'text/html').end(
          page(
            `<h1>Tools</h1><div id="wide" style="width:900px;height:40px;background:#247">x</div>
             <button><img src="data:," ></button><label>Name <input required></label>
             <script>console.error('could not read shelf', 7);
               fetch('/api/broken'); setTimeout(() => { throw new Error('late failure') });</script>`,
          ),
        );
    });
    const report = await visit(origin, { viewport: { width: 360, height: 740 } });
    expect(report.blank).toBeUndefined();
    expect(report.image).toMatchObject({ mediaType: 'image/png', width: 360, height: 740 });
    expect(Buffer.from(report.image!.base64, 'base64').subarray(1, 4).toString()).toBe('PNG');
    expect(report.page).toMatchObject({ path: '/', title: 'Tool shed', httpStatus: 200 });
    expect(report.page.outline).toContain('heading "Tools"');
    expect(report.page.outline).toContain('textbox "Name" (required)');
    expect(report.page.consoleErrors).toEqual([
      'could not read shelf 7',
      expect.stringContaining('late failure'),
    ]);
    expect(report.page.failedRequests).toEqual(['GET /api/broken answered 500']);
    expect(report.page.horizontalOverflow).toMatchObject({ overflowing: true, viewportWidth: 360 });
    expect(report.page.horizontalOverflow.widest[0]).toMatch(/^div#wide reaches \d+px$/u);
    expect(report.page.accessibility?.join('\n')).toMatch(/critical button-name/u);
  });

  it('uses the app like a person: by role and name, or by label', async () => {
    const origin = await serve((_request, response) =>
      response.setHeader('content-type', 'text/html').end(
        page(`<form><label>Borrower <input name="who"></label>
          <label>Day <input type="date" name="day"></label>
          <label>Shelf <select name="shelf"><option value="1">Top shelf</option>
          <option value="2">Low shelf</option></select></label>
          <button>Save</button><button type="button" disabled>Remove</button></form>
          <ul id="list"></ul><script>
          document.forms[0].addEventListener('submit', (event) => { event.preventDefault();
            const data = new FormData(event.target);
            const item = document.createElement('li');
            item.textContent = [data.get('who'), data.get('day'), data.get('shelf'), event.isTrusted].join('|');
            document.getElementById('list').append(item); history.pushState({}, '', '/saved'); });
          </script>`),
      ),
    );
    const report = await visit(origin, {
      steps: steps([
        { action: 'fill', label: 'Borrower', value: 'Ada' },
        { action: 'fill', label: 'Day', value: '2026-12-23' },
        { action: 'select', role: 'combobox', name: 'Shelf', option: 'Low shelf' },
        { action: 'click', role: 'button', name: 'Save' },
        { action: 'press', label: 'Borrower', key: 'Enter' },
        { action: 'click', role: 'button', name: 'Remove' },
        { action: 'click', role: 'button', name: 'never reached' },
      ]),
    });
    expect(report.steps.map(({ ok }) => ok)).toEqual([true, true, true, true, true, false]);
    expect(report.steps.at(-1)!.detail).toMatch(/disabled/u);
    expect(report.page.path).toBe('/saved');
    expect(report.page.outline.match(/Ada\|2026-12-23\|2\|true/gu)).toHaveLength(2);
  });

  it('says what each step sent, and shows the calendar of a date as part of the field', async () => {
    const origin = await serve((request, response) => {
      if (request.url === '/api/loans')
        response.writeHead(request.method === 'POST' ? 201 : 200).end();
      else
        response.setHeader('content-type', 'text/html').end(
          page(`<form aria-label="New loan"><label>Day <input type="date"></label>
            <button>Save</button></form><button onclick="fetch('/api/loans')">Read</button><script>
            document.forms[0].addEventListener('submit', (event) => { event.preventDefault();
              void fetch('/api/loans', { method: 'POST', body: '{}' }); });</script>`),
        );
    });
    const report = await visit(origin, {
      steps: steps([
        { action: 'fill', label: 'Day', value: '2026-12-23' },
        { action: 'click', role: 'button', name: 'Read' },
        { action: 'click', role: 'button', name: 'Save' },
      ]),
      screenshot: false,
    });
    expect(report.steps.map(({ sent }) => sent)).toEqual([
      undefined,
      undefined,
      ['POST /api/loans answered 201'],
    ]);
    // The evaluator relies on this shape to tell such a button from the one that sends a form.
    expect(report.page.outline).toMatch(
      /\n {2}date "Day".*\n(?: {4,}.*\n)* {4}button "Show date picker/u,
    );
    expect(report.page.outline).toMatch(/\n {2}button "Save"/u);
  });

  it('says what is in the way, and what there is instead', async () => {
    const origin = await serve((_request, response) =>
      response.setHeader('content-type', 'text/html').end(
        page(`<button>Pay</button><button>Pay</button><button>Cancel</button>
          <div style="position:fixed;inset:0;background:#0003">Cookie notice</div>`),
      ),
    );
    const detail = async (step: unknown) =>
      (await visit(origin, { steps: steps([step]), screenshot: false })).steps[0]!.detail;
    expect(await detail({ action: 'click', role: 'button', name: 'Cancel' })).toMatch(
      /covered by <div> "Cookie notice"/u,
    );
    expect(await detail({ action: 'click', role: 'button', name: 'Pay' })).toMatch(/2 elements/u);
    expect(await detail({ action: 'click', role: 'button', name: 'Buy' })).toMatch(
      /There is: "Pay", "Cancel"/u,
    );
  });

  it('names a blank frame for what it is', async () => {
    const bodies: Record<string, string> = {
      '/empty': '<div id="root"></div>',
      '/crash': '<div id="root"></div><script>throw new Error("no provider")</script>',
      '/hidden': '<p style="color:#fff">white on white</p>',
    };
    const origin = await serve((request, response) =>
      response.setHeader('content-type', 'text/html').end(page(bodies[request.url ?? ''] ?? '')),
    );
    expect((await visit(origin, { path: '/empty' })).blank?.kind).toBe('empty-page');
    expect((await visit(origin, { path: '/hidden' })).blank?.kind).toBe('content-not-visible');
    expect((await visit(origin, { path: '/crash' })).blank).toMatchObject({
      kind: 'page-error',
      detail: expect.stringContaining('no provider'),
    });
  });

  it('keeps a hostile page inside its own origin, without a credential to steal', async () => {
    const seen: IncomingMessage['headers'][] = [];
    const origin = await serve((request, response) => {
      seen.push(request.headers);
      const port = new URL(decoy).port;
      response.setHeader('content-type', 'text/html').end(
        page(`<h1>Still here</h1><a href="${decoy}/link">Leave</a>
          <img src="${decoy}/image"><script>
          fetch('${decoy}/fetch').catch(() => {});
          navigator.sendBeacon('${decoy}/beacon', 'x');
          try { new WebSocket('ws://127.0.0.1:${port}/socket'); } catch {}
          new Worker(URL.createObjectURL(new Blob(["fetch('${decoy}/worker').catch(() => {})"])));
          open('${decoy}/popup');
          setTimeout(() => { location.href = '${decoy}/away'; }, 50);
          setTimeout(() => alert('stop'), 100);
          </script>`),
      );
    });
    const report = await visit(origin, {
      steps: steps([{ action: 'click', role: 'link', name: 'Leave' }]),
    });
    expect(elsewhere).toEqual([]);
    expect(report.page.path).toBe('/');
    expect(report.page.outline).toContain('Still here');
    expect(report.page.refusedRequests.join('\n')).toMatch(/\/fetch/u);
    expect(report.page.dialogs).toEqual(['alert: stop']);
    expect(report.steps[0]!.detail).toMatch(/outside the app was refused/u);
    for (const headers of seen) {
      expect(headers.cookie).toBeUndefined();
      expect(headers.authorization).toBeUndefined();
      expect(Object.keys(headers).filter((name) => name.startsWith('x-vpp'))).toEqual([]);
    }
  });

  it('starts empty every time and leaves nothing behind', async () => {
    const cookies: (string | undefined)[] = [];
    const origin = await serve((request, response) => {
      if (request.url === '/') cookies.push(request.headers.cookie);
      response
        .setHeader('content-type', 'text/html')
        .setHeader('set-cookie', 'seen=1')
        .end(
          page(
            '<p id="p"></p><script>p.textContent = localStorage.length; localStorage.a = 1</script>',
          ),
        );
    });
    const profiles = () =>
      readdirSync(tmpdir()).filter((name) => name.startsWith('vpp-app-browser-'));
    const before = profiles();
    for (const _round of [1, 2])
      expect((await visit(origin, { screenshot: false })).page.outline).toMatch(
        /^paragraph\s+text "0"$/u,
      );
    expect(cookies).toEqual([undefined, undefined]);
    await host.idle();
    expect(profiles().filter((name) => !before.includes(name))).toEqual([]);
  });

  it('ends a visit whose page sends more than the server should hold', async () => {
    const origin = await serve((_request, response) =>
      response
        .setHeader('content-type', 'text/html')
        .end(page('<script>console.log("x".repeat(40 * 1024 * 1024))</script>')),
    );
    const started = Date.now();
    await expect(visit(origin)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(30_000);
    const fine = await serve((_request, response) =>
      response.setHeader('content-type', 'text/html').end(page('<h1>Fine</h1>')),
    );
    expect((await visit(fine)).page.outline).toContain('Fine');
  });

  it('moves within a page that has its routes behind a hash without waiting for a load', async () => {
    const origin = await serve((_request, response) =>
      response
        .setHeader('content-type', 'text/html')
        .end(
          page(
            '<h1 id="h">Home</h1><script>onhashchange = () => { h.textContent = "At " + location.hash; };</script>',
          ),
        ),
    );
    const started = Date.now();
    const report = await visit(origin, {
      steps: steps(
        ['#/rooms', '#/people', '#/rooms'].map((hash) => ({
          action: 'navigate',
          path: `/${hash}`,
        })),
      ),
      screenshot: false,
    });
    expect(report.steps.map(({ ok }) => ok)).toEqual([true, true, true]);
    expect(report.page.outline).toContain('At #/rooms');
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it('reports the steps that were done when the rest no longer fits in the visit', async () => {
    const origin = await serve((request, response) => {
      if (request.url === '/slow.png') setTimeout(() => response.end(), 5_500);
      else
        response
          .setHeader('content-type', 'text/html')
          .end(page('<h1>Slow</h1><img src="/slow.png">'));
    });
    const report = await visit(origin, {
      steps: steps(
        Array.from({ length: 12 }, (_, index) => ({ action: 'navigate', path: `/${index}` })),
      ),
    });
    expect(report.steps.filter(({ ok }) => ok).length).toBeGreaterThanOrEqual(3);
    expect(report.steps.at(-1)).toMatchObject({ ok: false });
    expect(report.steps.length).toBeLessThan(12);
    expect(report.image).toBeDefined();
    expect(report.page.outline).toContain('Slow');
  });

  it('gives up on an app that never lets go', async () => {
    const origin = await serve((_request, response) =>
      response
        .setHeader('content-type', 'text/html')
        .end(page('<button onclick="for(;;){}">Freeze</button>')),
    );
    const started = Date.now();
    await expect(
      visit(origin, { steps: steps([{ action: 'click', role: 'button', name: 'Freeze' }]) }),
    ).rejects.toThrow(/within 45 seconds/u);
    expect(Date.now() - started).toBeLessThan(60_000);
    // The next visit is not held up by it.
    const fine = await serve((_request, response) =>
      response.setHeader('content-type', 'text/html').end(page('<h1>Fine</h1>')),
    );
    expect((await visit(fine)).page.outline).toContain('Fine');
  });
});
