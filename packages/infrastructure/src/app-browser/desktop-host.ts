import type { AppBrowserAvailability } from '@vibeproductpal/application';
import {
  APP_BROWSER_CHANNEL,
  parseAppBrowserReply,
  type AppBrowserRequest,
} from '@vibeproductpal/contracts';
import type { AppBrowserHost, AppBrowserTab } from './host';

/** The part of Electron's `process.parentPort` that is used. */
export interface DesktopPort {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (event: { readonly data: unknown }) => void): unknown;
}
type Request = AppBrowserRequest extends infer Each
  ? Each extends AppBrowserRequest
    ? Omit<Each, 'channel' | 'id'>
    : never
  : never;

const parentPort = (): DesktopPort | undefined =>
  (process as { readonly parentPort?: DesktopPort }).parentPort;

/** A hidden window of the desktop app, asked for over the channel to the process that owns it. */
export class DesktopWindowHost implements AppBrowserHost {
  private readonly waiting = new Map<
    number,
    { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void }
  >();
  private readonly listeners = new Map<number, Parameters<AppBrowserTab['onEvent']>[0]>();
  private nextId = 0;
  private listening = false;

  public constructor(private readonly port: () => DesktopPort | undefined = parentPort) {}

  public async availability(): Promise<AppBrowserAvailability> {
    return this.port() === undefined
      ? { available: false, reason: 'This server was not started by the desktop app.' }
      : { available: true, browser: 'desktop-window' };
  }

  public async open(input: {
    readonly origin: string;
    readonly viewport: { readonly width: number; readonly height: number };
  }): Promise<AppBrowserTab> {
    const window = await this.ask({ type: 'open', origin: input.origin, ...input.viewport });
    if (typeof window !== 'number') throw new Error('The desktop app did not open a window.');
    return {
      send: (method, params = {}) => this.ask({ type: 'send', window, method, params }),
      onEvent: (listener) => void this.listeners.set(window, listener),
      close: async () => {
        this.listeners.delete(window);
        await this.ask({ type: 'close', window });
      },
    };
  }

  private ask(request: Request): Promise<unknown> {
    const port = this.port();
    if (port === undefined) return Promise.reject(new Error('The desktop app cannot be reached.'));
    if (!this.listening) {
      this.listening = true;
      port.on('message', ({ data }) => this.receive(data));
    }
    const id = (this.nextId += 1);
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      port.postMessage({ channel: APP_BROWSER_CHANNEL, id, ...request });
    });
  }

  private receive(data: unknown): void {
    const reply = parseAppBrowserReply(data);
    if (reply === null) return;
    if (reply.type === 'event') {
      this.listeners.get(reply.window)?.(reply.method, reply.params);
      return;
    }
    const waiting = this.waiting.get(reply.id);
    this.waiting.delete(reply.id);
    if (reply.type === 'answer') waiting?.resolve(reply.result);
    else waiting?.reject(new Error(reply.message));
  }
}
