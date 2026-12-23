/**
 * Run by a real Electron, not by a test runner: the server's browser driver against the
 * desktop's hidden windows, with the channel between the two processes joined directly.
 * It writes what happened to the file named by VPP_REPORT.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { writeFileSync } from 'node:fs';
import { app, BrowserWindow } from 'electron';
// The desktop app does not depend on the server's code; only this test joins the two.
import { AppBrowser } from '../../../../packages/infrastructure/src/app-browser/browser';
import {
  DesktopWindowHost,
  type DesktopPort,
} from '../../../../packages/infrastructure/src/app-browser/desktop-host';
import { AppBrowserWindows } from '../../src/main/app-browser-window';

const serve = async (
  answer: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<string> => {
  const server = createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
};
const html = (body: string) =>
  `<!doctype html><html lang="en"><head><title>Tool shed</title></head><body>${body}</body></html>`;

const run = async (): Promise<unknown> => {
  let toMain: (message: unknown) => void = () => undefined;
  let toServer: (event: { readonly data: unknown }) => void = () => undefined;
  const elsewhere: string[] = [];
  const decoy = await serve((request, response) => {
    elsewhere.push(`${request.method} ${request.url}`);
    response.writeHead(200, { 'access-control-allow-origin': '*' }).end('secret');
  });
  // Every message is copied, as it is between two processes.
  const windows = new AppBrowserWindows(
    {
      post: (message) => toServer({ data: structuredClone(message) }),
      onMessage: (listener) => (toMain = listener),
    },
    [decoy],
  );
  const port: DesktopPort = {
    postMessage: (message) => toMain(structuredClone(message)),
    on: (_event, listener) => (toServer = listener),
  };
  const host = new DesktopWindowHost(() => port);
  const browser = new AppBrowser(host);
  const viewport = { width: 1280, height: 800 };

  const headers: IncomingMessage['headers'][] = [];
  const shed = await serve((request, response) => {
    headers.push(request.headers);
    response
      .setHeader('content-type', 'text/html')
      .setHeader('set-cookie', 'seen=1')
      .end(
        html(`<h1>Tools</h1><p id="stored"></p><label>Name <input id="name"></label>
          <button onclick="list.innerHTML += '<li>' + document.getElementById('name').value + ' ' + event.isTrusted + '</li>'">Add</button>
          <ul id="list"></ul><div id="wide" style="width:900px;height:40px;background:#247"></div>
          <button></button><script>stored.textContent = 'stored ' + localStorage.length;
          localStorage.setItem('a', 1); console.error('shelf missing');</script>`),
      );
  });
  const used = await browser.visit({
    origin: shed,
    path: '/',
    viewport: { width: 360, height: 740 },
    steps: [
      { action: 'fill', target: { label: 'Name' }, value: 'Saw' },
      { action: 'click', target: { role: 'button', name: 'Add' } },
    ],
    screenshot: true,
  });
  const again = await browser.visit({
    origin: shed,
    path: '/',
    viewport,
    steps: [],
    screenshot: false,
  });

  const hostile = await serve((_request, response) =>
    response.setHeader('content-type', 'text/html').end(
      html(`<h1>Still here</h1><a href="${decoy}/link">Leave</a><img src="${decoy}/image"><script>
        fetch('${decoy}/fetch').catch(() => {});
        navigator.sendBeacon('${decoy}/beacon', 'x');
        try { new WebSocket('${decoy.replace('http', 'ws')}/socket'); } catch {}
        new Worker(URL.createObjectURL(new Blob(["fetch('${decoy}/worker').catch(() => {})"])));
        window.open('${decoy}/popup');
        const facts = document.createElement('p'); document.body.append(facts);
        facts.textContent = 'node ' + typeof require + ' ' + typeof process + ' host ' + typeof window.vppHost;
        navigator.permissions.query({ name: 'geolocation' }).then((p) => { facts.textContent += ' geo ' + p.state; });
        setTimeout(() => { location.href = '${decoy}/away'; }, 50);
        setTimeout(() => alert('stop'), 100);
      </script>`),
    ),
  );
  const contained = await browser.visit({
    origin: hostile,
    path: '/',
    viewport,
    steps: [{ action: 'click', target: { role: 'link', name: 'Leave' } }],
    screenshot: false,
  });
  const empty = await serve((_request, response) =>
    response.setHeader('content-type', 'text/html').end(html('<div id="root"></div>')),
  );
  const blank = await browser.visit({
    origin: empty,
    path: '/',
    viewport,
    steps: [],
    screenshot: true,
  });
  const refusal = (work: Promise<unknown>) =>
    work.then(
      () => 'allowed',
      (error: Error) => error.message,
    );
  const refused = {
    ownServer: await refusal(host.open({ origin: decoy, viewport })),
    internet: await refusal(host.open({ origin: 'https://example.com', viewport })),
    command: await (async () => {
      const tab = await host.open({ origin: shed, viewport });
      const answers = [
        await refusal(tab.send('Page.navigate', { url: `${decoy}/direct` })),
        await refusal(tab.send('Page.navigate', { url: 'file:///C:/Windows/win.ini' })),
      ];
      await tab.close();
      return answers;
    })(),
  };
  const orphan = await host.open({ origin: shed, viewport });
  windows.closeAll();
  const afterCloseAll = await refusal(orphan.send('Page.enable'));
  return {
    used,
    again,
    contained,
    blank,
    refused,
    afterCloseAll,
    elsewhere,
    cookies: headers.map(({ cookie }) => cookie ?? null),
    tokenHeaders: headers.flatMap((each) =>
      Object.keys(each).filter((key) => /vpp|auth/u.test(key)),
    ),
    windowsLeft: BrowserWindow.getAllWindows().length,
  };
};

app.on('window-all-closed', () => undefined);
void app.whenReady().then(async () => {
  const report = await run().catch((error: unknown) => ({
    failed: error instanceof Error ? error.stack : String(error),
  }));
  writeFileSync(process.env.VPP_REPORT!, JSON.stringify(report));
  app.exit(0);
});
