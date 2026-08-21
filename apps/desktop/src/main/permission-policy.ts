import type { Session } from 'electron';

export const installPermissionPolicy = (session: Session): void => {
  session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
};
