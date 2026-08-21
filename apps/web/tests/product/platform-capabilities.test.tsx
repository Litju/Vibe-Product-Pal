import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  browserPlatformCapabilities,
  desktopPlatformCapabilities,
  detectPlatformCapabilities,
  DESKTOP_HOST_TOKEN_HEADER,
} from '../../src/product/platform/platform-capabilities';
import {
  PlatformCapabilitiesProvider,
  usePlatformCapabilities,
} from '../../src/product/platform/platform-context';

type HostWindow = Window & { vppHost?: unknown };

afterEach(() => {
  delete (window as HostWindow).vppHost;
});

describe('platform capability boundary', () => {
  it('sends no host headers in the browser', () => {
    expect(browserPlatformCapabilities.hostId).toBe('browser');
    expect(browserPlatformCapabilities.requestHeaders()).toEqual({});
  });

  it('identifies the desktop window to its own application server', () => {
    const capabilities = desktopPlatformCapabilities({ hostToken: 'launch-token' });
    expect(capabilities.requestHeaders()).toEqual({
      [DESKTOP_HOST_TOKEN_HEADER]: 'launch-token',
    });
  });

  it('offers only the native affordances the host actually provides', () => {
    const bare = desktopPlatformCapabilities({ hostToken: 'launch-token' });
    expect(bare.chooseExportDirectory).toBeUndefined();
    expect(bare.revealInFileManager).toBeUndefined();

    const full = desktopPlatformCapabilities({
      hostToken: 'launch-token',
      chooseExportDirectory: async () => ({ path: 'C:/exports' }),
      revealInFileManager: async () => undefined,
      notify: async () => undefined,
    });
    expect(full.chooseExportDirectory).toBeTypeOf('function');
    expect(full.revealInFileManager).toBeTypeOf('function');
  });

  it('treats a window without a usable host bridge as the browser', () => {
    expect(detectPlatformCapabilities().hostId).toBe('browser');
    (window as HostWindow).vppHost = { hostToken: '' };
    expect(detectPlatformCapabilities().hostId).toBe('browser');
    (window as HostWindow).vppHost = { hostToken: 'launch-token' };
    expect(detectPlatformCapabilities().hostId).toBe('desktop');
  });

  it('gives components capabilities rather than a host name to branch on', () => {
    const Probe = () => {
      const capabilities = usePlatformCapabilities();
      return (
        <span>
          {capabilities.chooseExportDirectory === undefined
            ? 'export downloads here'
            : 'export saves to a folder'}
        </span>
      );
    };

    render(
      <PlatformCapabilitiesProvider capabilities={browserPlatformCapabilities}>
        <Probe />
      </PlatformCapabilitiesProvider>,
    );
    expect(screen.getByText('export downloads here')).toBeInTheDocument();

    render(
      <PlatformCapabilitiesProvider
        capabilities={desktopPlatformCapabilities({
          hostToken: 'launch-token',
          chooseExportDirectory: async () => ({ path: null }),
        })}
      >
        <Probe />
      </PlatformCapabilitiesProvider>,
    );
    expect(screen.getByText('export saves to a folder')).toBeInTheDocument();
  });
});
