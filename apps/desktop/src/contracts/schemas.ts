import type {
  BridgeResult,
  CloseRequestResult,
  RuntimeInfo,
  SecurityPosture,
} from '@vibeproductpal/contracts';
import { z } from 'zod';

/**
 * Validation for everything crossing the host bridge.
 *
 * The bridge carries host facts and window lifecycle, so this is all it needs
 * to describe. Project shapes, arena payloads and Product Pal turns are
 * validated by the canonical application server, which is the only thing that
 * ever sees them.
 */
export const emptyRequestSchema = z.object({}).strict();

export const runtimeInfoSchema = z
  .object({
    apiVersion: z.literal('1.0'),
    appName: z.literal('VibeProductPal'),
    appVersion: z.string().min(1),
    electronVersion: z.string().min(1),
    chromiumVersion: z.string().min(1),
    nodeVersion: z.string().min(1),
    platform: z.literal('win32'),
    architecture: z.literal('x64'),
    packaged: z.boolean(),
  })
  .strict();

export const securityPostureSchema = z
  .object({
    apiVersion: z.literal('1.0'),
    contextIsolation: z.literal(true),
    sandbox: z.literal(true),
    nodeIntegration: z.literal(false),
    webSecurity: z.literal(true),
    allowRunningInsecureContent: z.literal(false),
    webviewTag: z.literal(false),
    navigationPolicy: z.literal('deny-by-default'),
    newWindowPolicy: z.literal('deny'),
    permissionPolicy: z.literal('deny'),
    protocol: z.literal('vpp-app'),
  })
  .strict();

export const closeRequestResultSchema = z.object({ accepted: z.literal(true) }).strict();

export const bridgeErrorSchema = z
  .object({
    code: z.enum(['INVALID_REQUEST', 'UNAUTHORIZED_SENDER', 'INTERNAL_ERROR']),
    message: z.string().min(1).max(240),
  })
  .strict();

export const bridgeResultSchema = <T extends z.ZodType>(dataSchema: T) =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), data: dataSchema }).strict(),
    z.object({ ok: z.literal(false), error: bridgeErrorSchema }).strict(),
  ]);

export const runtimeInfoResultSchema = bridgeResultSchema(runtimeInfoSchema);
export const securityPostureResultSchema = bridgeResultSchema(securityPostureSchema);
export const closeRequestResultResultSchema = bridgeResultSchema(closeRequestResultSchema);

export const parseRuntimeInfoResult = (value: unknown): BridgeResult<RuntimeInfo> =>
  runtimeInfoResultSchema.parse(value) as BridgeResult<RuntimeInfo>;
export const parseSecurityPostureResult = (value: unknown): BridgeResult<SecurityPosture> =>
  securityPostureResultSchema.parse(value) as BridgeResult<SecurityPosture>;
export const parseCloseRequestResult = (value: unknown): BridgeResult<CloseRequestResult> =>
  closeRequestResultResultSchema.parse(value) as BridgeResult<CloseRequestResult>;
