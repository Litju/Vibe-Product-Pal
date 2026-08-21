import type {
  ProductPalSessionEventListener,
  ProductPalSessionPort,
} from '@vibeproductpal/contracts';

export type RuntimeEventListener = ProductPalSessionEventListener;

/** Gate 2B source compatibility; the portable contract is ProductPalSessionPort. */
export type ProductPalRuntimePort = ProductPalSessionPort;

export type { ProductPalSessionPort } from '@vibeproductpal/contracts';

export type RuntimeIdKind = 'runtime-session' | 'runtime-turn' | 'runtime-event';

export interface RuntimeIdGenerator {
  readonly next: (kind: RuntimeIdKind) => string;
}
