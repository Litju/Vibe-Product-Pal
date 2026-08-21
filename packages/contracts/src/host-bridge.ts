import type { ProductProject } from '@vibeproductpal/domain';
import type {
  ContextReferenceV1,
  ProductPalConversationTurnStatus,
  ProductPalTurnActor,
} from './product-pal';

export type BridgeErrorCode = 'INVALID_REQUEST' | 'UNAUTHORIZED_SENDER' | 'INTERNAL_ERROR';

export type BridgeResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly error: { readonly code: BridgeErrorCode; readonly message: string };
    };

export interface RuntimeInfo {
  readonly apiVersion: '1.0';
  readonly appName: 'VibeProductPal';
  readonly appVersion: string;
  readonly electronVersion: string;
  readonly chromiumVersion: string;
  readonly nodeVersion: string;
  readonly platform: 'win32';
  readonly architecture: 'x64';
  readonly packaged: boolean;
}

export interface SecurityPosture {
  readonly apiVersion: '1.0';
  readonly contextIsolation: true;
  readonly sandbox: true;
  readonly nodeIntegration: false;
  readonly webSecurity: true;
  readonly allowRunningInsecureContent: false;
  readonly webviewTag: false;
  readonly navigationPolicy: 'deny-by-default';
  readonly newWindowPolicy: 'deny';
  readonly permissionPolicy: 'deny';
  readonly protocol: 'vpp-app';
}

export interface CloseRequestResult {
  readonly accepted: true;
}

/**
 * A Product Pal conversation turn, as the product asks its application server
 * to record it. It is the one product payload this module still describes,
 * because the shape belongs to the contract rather than to either host.
 */
export interface ProductPalRecordTurnRequest {
  readonly projectId: string;
  readonly turnId: string;
  readonly arena: ProductProject['activeArena'];
  readonly actor: ProductPalTurnActor;
  readonly content: string;
  readonly status: ProductPalConversationTurnStatus;
  readonly artifactRefs?: readonly ContextReferenceV1[];
  readonly proposalIds?: readonly string[];
  readonly replyToTurnId?: string;
}

/**
 * The host bridge exposed to the canonical frontend.
 *
 * Host facts and window lifecycle only. There is deliberately no project
 * surface: every project read, project write, application command, revision,
 * proposal and Product Pal turn resolves through the application server the
 * window is served from, so both hosts share one authority rather than two.
 */
export interface VppBridge {
  readonly version: '1.0';
  readonly app: {
    readonly getRuntimeInfo: () => Promise<BridgeResult<RuntimeInfo>>;
    readonly getSecurityPosture: () => Promise<BridgeResult<SecurityPosture>>;
    readonly requestClose: () => Promise<BridgeResult<CloseRequestResult>>;
  };
}
