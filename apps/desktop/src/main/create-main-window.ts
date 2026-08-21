import { BrowserWindow, app } from 'electron';
import { browserWindowSecurityConfig } from './security-posture';
import { installNavigationPolicy } from './navigation-policy';
import { installPermissionPolicy } from './permission-policy';

/**
 * The application shell is served fresh by this launch's own server, so it must
 * never be answered from a previous run's cache. A cached entry makes the first
 * navigation conditional, the server answers 304, and the window has no body to
 * render -- which the person sees as Electron's "this page couldn't load".
 */
const NO_CACHE_HEADERS = ['pragma: no-cache', 'cache-control: no-cache', ''].join('\n');

export const createMainWindow = (
  rendererUrl: string,
  preloadPath: string,
  approvedOrigin: string,
  hostToken = '',
): BrowserWindow => {
  const window = new BrowserWindow({
    title: 'VibeProductPal',
    width: 1280,
    height: 800,
    minWidth: 1120,
    minHeight: 660,
    show: false,
    backgroundColor: '#090d13',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#090d13',
      symbolColor: '#c5c8d0',
      height: 64,
    },
    ...(process.platform === 'win32' ? { backgroundMaterial: 'mica' as const } : {}),
    webPreferences: {
      ...browserWindowSecurityConfig,
      preload: preloadPath,
      devTools: !app.isPackaged,
      // The window proves it is this application's own window to its own
      // loopback application server with a token minted for this launch.
      additionalArguments: [`--vpp-host-token=${hostToken}`],
    },
  });
  window.once('ready-to-show', () => window.show());
  installNavigationPolicy(window.webContents, approvedOrigin);
  installPermissionPolicy(window.webContents.session);
  void window.loadURL(rendererUrl, { extraHeaders: NO_CACHE_HEADERS });
  return window;
};
