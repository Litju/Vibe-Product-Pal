import type { BrowserWindow } from 'electron';

type CloseableWindow = Pick<BrowserWindow, 'close' | 'isDestroyed'>;

export const closeWindowIfAlive = (window: CloseableWindow | null): void => {
  if (!window || window.isDestroyed()) return;

  setTimeout(() => {
    if (!window.isDestroyed()) window.close();
  }, 0);
};
