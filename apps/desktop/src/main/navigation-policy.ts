import type { WebContents } from 'electron';

export const isApprovedNavigation = (url: string, approvedOrigin: string): boolean => {
  try {
    const candidate = new URL(url);
    const expected = new URL(approvedOrigin);
    return (
      candidate.origin === expected.origin &&
      candidate.protocol === expected.protocol &&
      candidate.host === expected.host
    );
  } catch {
    return false;
  }
};

export const installNavigationPolicy = (contents: WebContents, approvedOrigin: string): void => {
  contents.on('will-navigate', (event, url) => {
    if (!isApprovedNavigation(url, approvedOrigin)) event.preventDefault();
  });
  contents.on('will-redirect', (event, url) => {
    if (!isApprovedNavigation(url, approvedOrigin)) event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.session.on('will-download', (event) => event.preventDefault());
};
