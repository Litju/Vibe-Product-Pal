/**
 * How the application server asks the desktop host for a browser window.
 *
 * The server runs as a child process of the desktop app, and these messages travel over the
 * channel between the two. No port is opened, so nothing else on the computer can ask.
 */

/** Everything the server's browser driver uses. The desktop host refuses any other command. */
export const APP_BROWSER_METHODS = [
  'Accessibility.enable',
  'Accessibility.getFullAXTree',
  'DOM.enable',
  'DOM.focus',
  'DOM.getContentQuads',
  'DOM.resolveNode',
  'DOM.scrollIntoViewIfNeeded',
  'Emulation.setDeviceMetricsOverride',
  'Emulation.setEmulatedMedia',
  'Emulation.setScrollbarsHidden',
  'Fetch.continueRequest',
  'Fetch.enable',
  'Fetch.failRequest',
  'Input.dispatchKeyEvent',
  'Input.dispatchMouseEvent',
  'Input.insertText',
  'Log.enable',
  'Network.enable',
  'Page.addScriptToEvaluateOnNewDocument',
  'Page.captureScreenshot',
  'Page.createIsolatedWorld',
  'Page.enable',
  'Page.getFrameTree',
  'Page.handleJavaScriptDialog',
  'Page.navigate',
  'Page.setInterceptFileChooserDialog',
  'Runtime.callFunctionOn',
  'Runtime.enable',
  'Runtime.evaluate',
] as const;
export type AppBrowserMethod = (typeof APP_BROWSER_METHODS)[number];

export const APP_BROWSER_CHANNEL = 'vpp.app-browser';

type Values = Readonly<Record<string, unknown>>;

export type AppBrowserRequest = {
  readonly channel: typeof APP_BROWSER_CHANNEL;
  readonly id: number;
} & (
  | {
      readonly type: 'open';
      readonly origin: string;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly type: 'send';
      readonly window: number;
      readonly method: AppBrowserMethod;
      readonly params: Values;
    }
  | { readonly type: 'close'; readonly window: number }
);

export type AppBrowserReply = { readonly channel: typeof APP_BROWSER_CHANNEL } & (
  | { readonly type: 'answer'; readonly id: number; readonly result: unknown }
  | { readonly type: 'refused'; readonly id: number; readonly message: string }
  | {
      readonly type: 'event';
      readonly window: number;
      readonly method: string;
      readonly params: Values;
    }
);

const isRecord = (value: unknown): value is Values =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isWhole = (value: unknown, least: number, most: number): value is number =>
  Number.isSafeInteger(value) && Number(value) >= least && Number(value) <= most;

/** Null for anything that is not exactly one of the requests above. */
export const parseAppBrowserRequest = (value: unknown): AppBrowserRequest | null => {
  if (!isRecord(value) || value.channel !== APP_BROWSER_CHANNEL) return null;
  if (!isWhole(value.id, 1, Number.MAX_SAFE_INTEGER)) return null;
  const base = { channel: APP_BROWSER_CHANNEL, id: value.id } as const;
  if (value.type === 'open')
    return typeof value.origin === 'string' &&
      isWhole(value.width, 200, 2_000) &&
      isWhole(value.height, 200, 2_000)
      ? {
          ...base,
          type: 'open',
          origin: value.origin,
          width: value.width,
          height: value.height,
        }
      : null;
  if (!isWhole(value.window, 1, Number.MAX_SAFE_INTEGER)) return null;
  if (value.type === 'close') return { ...base, type: 'close', window: value.window };
  const method = APP_BROWSER_METHODS.find((candidate) => candidate === value.method);
  return value.type === 'send' && method !== undefined && isRecord(value.params)
    ? { ...base, type: 'send', window: value.window, method, params: value.params }
    : null;
};

export const parseAppBrowserReply = (value: unknown): AppBrowserReply | null => {
  if (!isRecord(value) || value.channel !== APP_BROWSER_CHANNEL) return null;
  const channel = APP_BROWSER_CHANNEL;
  if (value.type === 'event')
    return typeof value.window === 'number' &&
      typeof value.method === 'string' &&
      isRecord(value.params)
      ? { channel, type: 'event', window: value.window, method: value.method, params: value.params }
      : null;
  if (typeof value.id !== 'number') return null;
  if (value.type === 'answer')
    return { channel, type: 'answer', id: value.id, result: value.result };
  return value.type === 'refused' && typeof value.message === 'string'
    ? { channel, type: 'refused', id: value.id, message: value.message }
    : null;
};
