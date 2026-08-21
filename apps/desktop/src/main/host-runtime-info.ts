import type { BridgeResult, RuntimeInfo } from '@vibeproductpal/contracts';
import { runtimeInfoResultSchema } from '../contracts/schemas';

/**
 * What this host is, as the window is allowed to know it.
 *
 * It is a pure description so it can be checked without starting Electron: the
 * shape is validated against the same contract the window parses, and a payload
 * that does not satisfy it is reported as a failure rather than handed over.
 */
export interface HostRuntimeFacts {
  readonly appVersion: string;
  readonly electronVersion: string | undefined;
  readonly chromiumVersion: string | undefined;
  readonly nodeVersion: string;
  readonly platform: NodeJS.Platform;
  readonly architecture: string;
  readonly packaged: boolean;
}

export const describeHostRuntime = (facts: HostRuntimeFacts): BridgeResult<RuntimeInfo> => {
  if (facts.platform !== 'win32' || facts.architecture !== 'x64')
    return {
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unsupported desktop platform.' },
    };
  const parsed = runtimeInfoResultSchema.safeParse({
    ok: true,
    data: {
      apiVersion: '1.0',
      appName: 'VibeProductPal',
      appVersion: facts.appVersion,
      electronVersion: facts.electronVersion ?? 'unknown',
      chromiumVersion: facts.chromiumVersion ?? 'unknown',
      nodeVersion: facts.nodeVersion,
      platform: 'win32',
      architecture: 'x64',
      packaged: facts.packaged,
    },
  });
  return parsed.success
    ? (parsed.data as BridgeResult<RuntimeInfo>)
    : {
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'The runtime description was invalid.' },
      };
};
