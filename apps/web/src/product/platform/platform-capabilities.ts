'use client';

/**
 * The one capability boundary between the canonical product and its host.
 *
 * Product components never ask which host they are running in. They ask for a
 * capability and get whatever this host can honestly provide. A capability the
 * host cannot offer is simply absent, and the component renders the browser
 * behaviour that has always been there.
 */
export interface SaveTarget {
  /** Absolute path chosen by the person, or null when they cancelled. */
  readonly path: string | null;
}

export interface PlatformCapabilities {
  /** Stable identity for diagnostics and tests. Never branch product logic on it. */
  readonly hostId: 'browser' | 'desktop';
  /**
   * Headers every canonical request to the application server must carry for
   * this host to be recognised. The browser sends none beyond its cookies.
   */
  readonly requestHeaders: () => Readonly<Record<string, string>>;
  /**
   * Ask the host for a directory to write an export into. Absent in the
   * browser, where an export is downloaded rather than placed on a disk.
   */
  readonly chooseExportDirectory?: (suggestedName: string) => Promise<SaveTarget>;
  /** Reveal a produced artifact in the host's file manager. Absent in the browser. */
  readonly revealInFileManager?: (path: string) => Promise<void>;
  /** Post a host-native notification. Absent where the browser's own API is used. */
  readonly notify?: (title: string, body: string) => Promise<void>;
  /**
   * The host establishes who the person is by itself, so there is no hosted
   * account to sign in to. A desktop application on someone's own machine is
   * already theirs; asking it to prove that against a remote directory would
   * be asking a question it cannot answer.
   */
  readonly suppliesLocalAccount?: boolean;
}

export const browserPlatformCapabilities: PlatformCapabilities = {
  hostId: 'browser',
  requestHeaders: () => ({}),
};

/**
 * The shape the desktop preload bridge exposes. It is intentionally narrow:
 * host token plus genuinely native affordances, and nothing about the product.
 */
export interface DesktopHostBridge {
  readonly hostToken: string;
  readonly chooseExportDirectory?: (suggestedName: string) => Promise<SaveTarget>;
  readonly revealInFileManager?: (path: string) => Promise<void>;
  readonly notify?: (title: string, body: string) => Promise<void>;
}

export const DESKTOP_HOST_TOKEN_HEADER = 'x-vpp-desktop-host-token';

export const desktopPlatformCapabilities = (bridge: DesktopHostBridge): PlatformCapabilities => ({
  hostId: 'desktop',
  requestHeaders: () => ({ [DESKTOP_HOST_TOKEN_HEADER]: bridge.hostToken }),
  suppliesLocalAccount: true,
  ...(bridge.chooseExportDirectory === undefined
    ? {}
    : { chooseExportDirectory: bridge.chooseExportDirectory }),
  ...(bridge.revealInFileManager === undefined
    ? {}
    : { revealInFileManager: bridge.revealInFileManager }),
  ...(bridge.notify === undefined ? {} : { notify: bridge.notify }),
});

type HostWindow = Window & { readonly vppHost?: DesktopHostBridge };

/**
 * Detects the host exactly once, at the edge of the application. This is the
 * only place in the frontend permitted to look for a host bridge.
 */
export const detectPlatformCapabilities = (): PlatformCapabilities => {
  if (typeof window === 'undefined') return browserPlatformCapabilities;
  const bridge = (window as HostWindow).vppHost;
  return bridge !== undefined && typeof bridge.hostToken === 'string' && bridge.hostToken.length > 0
    ? desktopPlatformCapabilities(bridge)
    : browserPlatformCapabilities;
};
