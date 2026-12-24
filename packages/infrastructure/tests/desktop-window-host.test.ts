import { describe, expect, it } from 'vitest';
import { parseAppBrowserRequest } from '@vibeproductpal/contracts';
import { DesktopWindowHost, type DesktopPort } from '../src';

const setup = (answer: (message: Record<string, unknown>) => unknown) => {
  let listener: (event: { readonly data: unknown }) => void = () => undefined;
  const sent: Record<string, unknown>[] = [];
  const port: DesktopPort = {
    postMessage: (message) => {
      const request = message as Record<string, unknown>;
      expect(parseAppBrowserRequest(request)).toEqual(request);
      sent.push(request);
      queueMicrotask(() => listener({ data: answer(request) }));
    },
    on: (_event, added) => {
      listener = added;
    },
  };
  return {
    host: new DesktopWindowHost(() => port),
    sent,
    say: (data: unknown) => listener({ data }),
  };
};
const channel = 'vpp.app-browser';
const origin = 'http://127.0.0.1:4000';
const viewport = { width: 1280, height: 800 };

describe('the desktop window, asked for from the server', () => {
  it('opens, sends, listens to its own window and closes', async () => {
    const { host, sent, say } = setup(({ id, type }) => ({
      channel,
      type: 'answer',
      id,
      result: type === 'open' ? 7 : { type },
    }));
    const tab = await host.open({ origin, viewport });
    const events: string[] = [];
    tab.onEvent((method) => events.push(method));
    expect(await tab.send('Page.enable')).toEqual({ type: 'send' });
    say({ channel, type: 'event', window: 7, method: 'Page.loadEventFired', params: {} });
    say({ channel, type: 'event', window: 8, method: 'Page.other', params: {} });
    say({ channel: 'something else', type: 'event', window: 7, method: 'x', params: {} });
    say('noise');
    expect(events).toEqual(['Page.loadEventFired']);
    await tab.close();
    expect(sent.map(({ type }) => type)).toEqual(['open', 'send', 'close']);
  });

  it('passes a refusal on, and is unavailable outside the desktop app', async () => {
    const { host } = setup(({ id }) => ({ channel, type: 'refused', id, message: 'Not allowed.' }));
    await expect(host.open({ origin, viewport })).rejects.toThrow('Not allowed.');
    const outside = new DesktopWindowHost(() => undefined);
    expect(await outside.availability()).toMatchObject({ available: false });
    await expect(outside.open({ origin, viewport })).rejects.toThrow(/cannot be reached/u);
  });
});
