import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { emptyRequestSchema } from '../contracts/schemas';
import { IPC_CHANNELS, IPC_CHANNEL_LIST } from '../contracts/channels';
import type {
  BridgeResult,
  CloseRequestResult,
  RuntimeInfo,
  SecurityPosture,
} from '@vibeproductpal/contracts';
import { isAuthorizedSender } from './sender-policy';
import { closeWindowIfAlive } from './window-close';

/**
 * The host's typed IPC surface.
 *
 * It carries host facts and window lifecycle only. Nothing about a project, an
 * arena, a revision or Product Pal is reachable here: those resolve through the
 * canonical application server this window is served from, on both hosts.
 */
const failure = (
  code: 'INVALID_REQUEST' | 'UNAUTHORIZED_SENDER' | 'INTERNAL_ERROR',
  message: string,
): BridgeResult<never> => ({ ok: false, error: { code, message } });

const safeMessage = 'The desktop foundation could not initialize.';

export interface IpcDependencies {
  readonly activeOrigin: string;
  readonly getRuntimeInfo: () => BridgeResult<RuntimeInfo>;
  readonly getSecurityPosture: () => BridgeResult<SecurityPosture>;
  readonly getWindow: () => BrowserWindow | null;
}

const invokeGuard = <T>(
  event: IpcMainInvokeEvent,
  request: unknown,
  activeOrigin: string,
  work: () => BridgeResult<T>,
): BridgeResult<T> => {
  if (!isAuthorizedSender(event, activeOrigin))
    return failure(
      'UNAUTHORIZED_SENDER',
      'The request source was not authorized.',
    ) as BridgeResult<T>;
  if (!emptyRequestSchema.safeParse(request).success)
    return failure('INVALID_REQUEST', 'The request shape was invalid.') as BridgeResult<T>;
  try {
    return work();
  } catch {
    return failure('INTERNAL_ERROR', safeMessage) as BridgeResult<T>;
  }
};

export const registerIpcHandlers = (dependencies: IpcDependencies): (() => void) => {
  const handlers: Record<
    string,
    (
      event: IpcMainInvokeEvent,
      request: unknown,
    ) => BridgeResult<unknown> | Promise<BridgeResult<unknown>>
  > = {
    [IPC_CHANNELS.getRuntimeInfo]: (event, request) =>
      invokeGuard(event, request, dependencies.activeOrigin, dependencies.getRuntimeInfo),
    [IPC_CHANNELS.getSecurityPosture]: (event, request) =>
      invokeGuard(event, request, dependencies.activeOrigin, dependencies.getSecurityPosture),
    [IPC_CHANNELS.requestClose]: (event, request) =>
      invokeGuard(event, request, dependencies.activeOrigin, () => {
        closeWindowIfAlive(dependencies.getWindow());
        return { ok: true, data: { accepted: true } satisfies CloseRequestResult };
      }),
  };
  for (const channel of IPC_CHANNEL_LIST) {
    const handler = handlers[channel];
    if (handler) ipcMain.handle(channel, handler);
  }
  return () => {
    for (const channel of IPC_CHANNEL_LIST) ipcMain.removeHandler(channel);
  };
};
