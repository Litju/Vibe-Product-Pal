import { describe, expect, it, vi } from 'vitest';
import { askServerToClose, endEverything } from '../../src/main/quit';

describe('ending the desktop program', () => {
  it('stops the apps before the server that knows them', async () => {
    const order: string[] = [];
    await endEverything(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push('apps');
    }, [async () => void order.push('server')]);
    expect(order).toEqual(['apps', 'server']);
  });

  it('does not wait for longer than its limit, and ends when the server fails', async () => {
    const shutdown = vi.fn(async () => undefined);
    const started = Date.now();
    await endEverything(() => new Promise(() => undefined), [shutdown], 50);
    expect(Date.now() - started).toBeLessThan(2_000);
    await endEverything(() => Promise.reject(new Error('gone')), [shutdown]);
    expect(shutdown).toHaveBeenCalledTimes(2);
  });

  it('proves to the server that it is this program', async () => {
    const ask = vi.fn(async () => new Response());
    await askServerToClose('http://127.0.0.1:5000', 'token', ask as never)();
    expect(ask).toHaveBeenCalledWith(
      'http://127.0.0.1:5000/api/host/close',
      expect.objectContaining({
        method: 'POST',
        headers: { 'x-vpp-desktop-host-token': 'token' },
      }),
    );
  });
});
