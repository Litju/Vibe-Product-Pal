import { randomUUID } from 'node:crypto';
import { BrowserWindow } from 'electron';
import {
  APP_BROWSER_CHANNEL,
  parseAppBrowserRequest,
  type AppBrowserReply,
  type AppBrowserRequest,
} from '@vibeproductpal/contracts/app-browser-channel';
import { installNavigationPolicy, isApprovedNavigation } from './navigation-policy';
import type { ServerChannel } from './next-runtime-host';
import { installPermissionPolicy } from './permission-policy';
import { browserWindowSecurityConfig } from './security-posture';

const MAX_WINDOWS = 2;
/** Longer than any visit may take. A window nobody closed does not stay. */
const MAX_LIFETIME_MS = 90_000;

/** An app a sandbox on this computer serves, and neither of this product's own servers. */
export const isRunningAppOrigin = (origin: string, own: readonly string[]): boolean =>
  /^http:\/\/127\.0\.0\.1:\d{2,5}$/u.test(origin) &&
  !own.some((server) => new URL(server).port === new URL(origin).port);

/** What the page may load: its own origin, over HTTP or a socket, and what it makes itself. */
export const isRunningAppRequest = (url: string, origin: string): boolean =>
  /^(?:data|blob|about):/u.test(url) || isApprovedNavigation(url.replace(/^ws:/u, 'http:'), origin);

const MAX_EVENT_CHARACTERS = 4 * 1024 * 1024;

/**
 * Hidden windows in which the application server looks at a running generated app.
 *
 * Each has a session of its own in memory, no preload, no Node and no way to any address but
 * the app's. It shares nothing with the person's window, which holds the launch token.
 */
export class AppBrowserWindows {
  private readonly windows = new Map<
    number,
    { readonly window: BrowserWindow; readonly origin: string; readonly timer: NodeJS.Timeout }
  >();
  private nextWindow = 0;
  private closed = false;

  public constructor(
    private readonly server: ServerChannel,
    private readonly ownOrigins: readonly string[],
  ) {
    server.onMessage((message) => {
      const request = parseAppBrowserRequest(message);
      if (request !== null) void this.answer(request);
    });
  }

  /** For good: the person's window is gone, and a new hidden one would keep the program alive. */
  public closeAll(): void {
    this.closed = true;
    for (const id of [...this.windows.keys()]) this.close(id);
  }

  private reply(message: AppBrowserReply): void {
    try {
      this.server.post(message);
    } catch {
      // The server has ended; there is nobody left to tell.
    }
  }

  private async answer(request: AppBrowserRequest): Promise<void> {
    const { id } = request;
    try {
      const result = await this.perform(request);
      this.reply({ channel: APP_BROWSER_CHANNEL, type: 'answer', id, result });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'The window did not answer.';
      this.reply({ channel: APP_BROWSER_CHANNEL, type: 'refused', id, message });
    }
  }

  private async perform(request: AppBrowserRequest): Promise<unknown> {
    if (request.type === 'open') return this.open(request);
    if (request.type === 'close') {
      this.close(request.window);
      return null;
    }
    const open = this.windows.get(request.window);
    if (open === undefined) throw new Error('That window is closed.');
    if (
      request.method === 'Page.navigate' &&
      !isApprovedNavigation(String(request.params.url), open.origin)
    )
      throw new Error('That address is outside the app.');
    return open.window.webContents.debugger.sendCommand(request.method, request.params);
  }

  private async open(request: Extract<AppBrowserRequest, { type: 'open' }>): Promise<number> {
    const { origin, width, height } = request;
    if (this.closed) throw new Error('This program is closing.');
    if (!isRunningAppOrigin(origin, this.ownOrigins))
      throw new Error('Only an app running on this computer can be looked at.');
    if (this.windows.size >= MAX_WINDOWS) throw new Error('Too many windows are open.');
    const window = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      frame: false,
      skipTaskbar: true,
      webPreferences: {
        ...browserWindowSecurityConfig,
        offscreen: true,
        backgroundThrottling: false,
        spellcheck: false,
        // No "persist:" prefix: it lives in memory and ends with the window.
        partition: `vpp-app-browser-${randomUUID()}`,
      },
    });
    const id = (this.nextWindow += 1);
    const timer = setTimeout(() => this.close(id), MAX_LIFETIME_MS);
    this.windows.set(id, { window, origin, timer });
    window.once('closed', () => this.close(id));
    try {
      const { webContents } = window;
      const { session } = webContents;
      installNavigationPolicy(webContents, origin);
      installPermissionPolicy(session);
      session.webRequest.onBeforeRequest(({ url }, decide) =>
        decide({ cancel: !isRunningAppRequest(url, origin) }),
      );
      webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      webContents.setAudioMuted(true);
      await session.setProxy({ mode: 'direct' });
      await window.loadURL('about:blank');
      webContents.debugger.attach('1.3');
      webContents.debugger.on('message', (_event, method, params, sessionId) => {
        // A nested target has a session of its own and is not driven from here.
        if (sessionId !== undefined && sessionId !== '') return;
        // The page decides how much it logs. Too much ends the visit, not this program.
        if (JSON.stringify(params ?? {}).length > MAX_EVENT_CHARACTERS) this.close(id);
        else
          this.reply({
            channel: APP_BROWSER_CHANNEL,
            type: 'event',
            window: id,
            method,
            params: (params ?? {}) as Readonly<Record<string, unknown>>,
          });
      });
      return id;
    } catch (caught) {
      this.close(id);
      throw caught;
    }
  }

  private close(id: number): void {
    const open = this.windows.get(id);
    if (open === undefined) return;
    this.windows.delete(id);
    clearTimeout(open.timer);
    if (!open.window.isDestroyed()) open.window.destroy();
  }
}
