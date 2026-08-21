import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeWindowIfAlive } from '../../src/main/window-close';

describe('closeWindowIfAlive', () => {
  afterEach(() => vi.useRealTimers());

  it('does not schedule a destroyed window', () => {
    vi.useFakeTimers();
    const close = vi.fn();
    closeWindowIfAlive({ isDestroyed: () => true, close });

    vi.runAllTimers();

    expect(close).not.toHaveBeenCalled();
  });

  it('does not close a window destroyed before the deferred callback', () => {
    vi.useFakeTimers();
    const close = vi.fn();
    let destroyed = false;
    closeWindowIfAlive({ isDestroyed: () => destroyed, close });
    destroyed = true;

    vi.runAllTimers();

    expect(close).not.toHaveBeenCalled();
  });

  it('closes a live window after the deferred callback', () => {
    vi.useFakeTimers();
    const close = vi.fn();
    closeWindowIfAlive({ isDestroyed: () => false, close });

    vi.runAllTimers();

    expect(close).toHaveBeenCalledOnce();
  });
});
