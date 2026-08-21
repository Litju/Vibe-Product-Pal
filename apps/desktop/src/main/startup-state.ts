import type {
  BridgeErrorCode,
  RuntimeInfo,
  SecurityPosture,
  VppBridge,
} from '@vibeproductpal/contracts';
import { runtimeInfoSchema, securityPostureSchema } from '../contracts/schemas';

export type StartupState =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready';
      readonly runtimeInfo: RuntimeInfo;
      readonly securityPosture: SecurityPosture;
    }
  | {
      readonly kind: 'fatal';
      readonly code: BridgeErrorCode | 'BRIDGE_UNAVAILABLE' | 'INCOMPATIBLE_API';
      readonly message: string;
    };

type FatalCode = BridgeErrorCode | 'BRIDGE_UNAVAILABLE' | 'INCOMPATIBLE_API';

export const loadingState: StartupState = { kind: 'loading' };

const safeFatal = (code: FatalCode): StartupState => ({
  kind: 'fatal',
  code,
  message: 'We couldn’t open this workspace. Try again.',
});

export const resolveStartup = (runtimeValue: unknown, securityValue: unknown): StartupState => {
  const runtime = runtimeInfoSchema.safeParse(runtimeValue);
  const security = securityPostureSchema.safeParse(securityValue);
  if (!runtime.success || !security.success) return safeFatal('INTERNAL_ERROR');
  if (runtime.data.apiVersion !== '1.0' || security.data.apiVersion !== '1.0')
    return safeFatal('INCOMPATIBLE_API');
  if (runtime.data.platform !== 'win32' || runtime.data.architecture !== 'x64')
    return safeFatal('INTERNAL_ERROR');
  return { kind: 'ready', runtimeInfo: runtime.data, securityPosture: security.data };
};

export const loadStartup = async (bridge: VppBridge | undefined): Promise<StartupState> => {
  if (!bridge || bridge.version !== '1.0') return safeFatal('BRIDGE_UNAVAILABLE');
  try {
    const [runtime, security] = await Promise.all([
      bridge.app.getRuntimeInfo(),
      bridge.app.getSecurityPosture(),
    ]);
    if (!runtime.ok) return safeFatal(runtime.error.code);
    if (!security.ok) return safeFatal(security.error.code);
    return resolveStartup(runtime.data, security.data);
  } catch {
    return safeFatal('INTERNAL_ERROR');
  }
};
