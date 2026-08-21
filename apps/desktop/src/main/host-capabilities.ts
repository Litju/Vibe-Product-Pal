import {
  BrowserWindow,
  Notification,
  dialog,
  ipcMain,
  shell,
  type OpenDialogOptions,
} from 'electron';
import { randomBytes } from 'node:crypto';
import { IPC_CHANNELS } from '../contracts/channels';

/**
 * The desktop host's genuinely native affordances.
 *
 * These are the only things the desktop can do that a browser cannot. They are
 * reached through the capability boundary in the canonical frontend, so no
 * product component ever has to know it is running inside Electron.
 */
export const mintHostLaunchToken = (): string => randomBytes(32).toString('hex');

export interface ChosenDirectory {
  readonly path: string | null;
}

const isSafeAbsolutePath = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');

export const registerHostCapabilityHandlers = (
  getWindow: () => BrowserWindow | null,
  handlers: {
    readonly showDirectoryDialog?: (
      window: BrowserWindow | null,
      suggestedName: string,
    ) => Promise<ChosenDirectory>;
    readonly reveal?: (path: string) => void;
    readonly showNotification?: (title: string, body: string) => void;
  } = {},
): void => {
  const showDirectoryDialog =
    handlers.showDirectoryDialog ??
    (async (window, suggestedName): Promise<ChosenDirectory> => {
      const options: OpenDialogOptions = {
        title: 'Choose where to save the export',
        defaultPath: suggestedName,
        properties: ['openDirectory', 'createDirectory'],
      };
      const result =
        window === null
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(window, options);
      return { path: result.canceled ? null : (result.filePaths[0] ?? null) };
    });

  const reveal = handlers.reveal ?? ((path: string) => shell.showItemInFolder(path));
  const showNotification =
    handlers.showNotification ??
    ((title: string, body: string) => {
      if (Notification.isSupported()) new Notification({ title, body }).show();
    });

  ipcMain.handle(IPC_CHANNELS.chooseExportDirectory, async (_event, request: unknown) => {
    const suggestedName =
      request !== null && typeof request === 'object' && 'suggestedName' in request
        ? String((request as { readonly suggestedName: unknown }).suggestedName)
        : 'vpp-export';
    return showDirectoryDialog(getWindow(), suggestedName);
  });

  ipcMain.handle(IPC_CHANNELS.revealInFileManager, (_event, request: unknown) => {
    const path =
      request !== null && typeof request === 'object' && 'path' in request
        ? (request as { readonly path: unknown }).path
        : null;
    // A reveal request names a file the person already produced; anything else
    // is refused rather than handed to the shell.
    if (isSafeAbsolutePath(path)) reveal(path);
  });

  ipcMain.handle(IPC_CHANNELS.notify, (_event, request: unknown) => {
    if (request === null || typeof request !== 'object') return;
    const { title, body } = request as { readonly title?: unknown; readonly body?: unknown };
    if (typeof title === 'string' && typeof body === 'string') showNotification(title, body);
  });
};
