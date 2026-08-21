import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../contracts/channels';
import type {
  BridgeResult,
  CloseRequestResult,
  RuntimeInfo,
  SecurityPosture,
  VppBridge,
} from '@vibeproductpal/contracts';
import {
  parseCloseRequestResult,
  parseRuntimeInfoResult,
  parseSecurityPostureResult,
} from '../contracts/schemas';

/**
 * The preload bridge.
 *
 * Two narrow surfaces reach the window: host facts and window lifecycle, and
 * the capability bridge the canonical frontend asks native affordances through.
 * Neither carries anything about the product -- projects, arenas, revisions and
 * Product Pal all resolve through the application server this window is served
 * from, exactly as they do in a browser.
 */
const bridgeFailure = (): BridgeResult<never> => ({
  ok: false,
  error: { code: 'INTERNAL_ERROR', message: 'The desktop foundation could not initialize.' },
});

const freezeDeep = <T>(value: T): T => {
  if (value && (typeof value === 'object' || typeof value === 'function')) {
    for (const key of Reflect.ownKeys(value)) {
      const child = (value as Record<PropertyKey, unknown>)[key];
      if (
        child &&
        (typeof child === 'object' || typeof child === 'function') &&
        !Object.isFrozen(child)
      )
        freezeDeep(child);
    }
    Object.freeze(value);
  }
  return value;
};

const invokeValidated = async <T>(
  channel: string,
  request: unknown,
  parse: (value: unknown) => BridgeResult<T>,
): Promise<BridgeResult<T>> => {
  try {
    return parse(await ipcRenderer.invoke(channel, request));
  } catch {
    return bridgeFailure() as BridgeResult<T>;
  }
};

const bridge: VppBridge = {
  version: '1.0',
  app: {
    getRuntimeInfo: () =>
      invokeValidated<RuntimeInfo>(IPC_CHANNELS.getRuntimeInfo, {}, parseRuntimeInfoResult),
    getSecurityPosture: () =>
      invokeValidated<SecurityPosture>(
        IPC_CHANNELS.getSecurityPosture,
        {},
        parseSecurityPostureResult,
      ),
    requestClose: () =>
      invokeValidated<CloseRequestResult>(IPC_CHANNELS.requestClose, {}, parseCloseRequestResult),
  },
};

contextBridge.exposeInMainWorld('vpp', freezeDeep(bridge));

/**
 * The narrow host bridge the canonical frontend asks for capabilities through.
 * It carries the launch token that identifies this window to its own
 * application server, plus genuinely native affordances. It deliberately
 * exposes nothing about the product itself.
 */
const hostTokenArgument =
  process.argv.find((argument) => argument.startsWith('--vpp-host-token=')) ?? '';
const hostToken = hostTokenArgument.slice('--vpp-host-token='.length);

contextBridge.exposeInMainWorld(
  'vppHost',
  freezeDeep({
    hostToken,
    chooseExportDirectory: (suggestedName: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.chooseExportDirectory, { suggestedName }) as Promise<{
        readonly path: string | null;
      }>,
    revealInFileManager: (path: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.revealInFileManager, { path }) as Promise<void>,
    notify: (title: string, body: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.notify, { title, body }) as Promise<void>,
  }),
);
