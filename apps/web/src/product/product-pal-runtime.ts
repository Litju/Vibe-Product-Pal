import type { ProductPalRecordTurnRequest, ProductPalTurnHandle } from '@vibeproductpal/contracts';
import type { ProductPalRuntimePort } from '@vibeproductpal/application';

/**
 * The one Product Pal runtime seam the product renders against.
 *
 * Both hosts resolve Product Pal through the canonical application server the
 * window is served from, so there is a single implementation behind this: the
 * browser Eve session adapter. No host supplies a runtime of its own.
 */
export interface ProductPalRuntimeHarness {
  readonly runtime: ProductPalRuntimePort;
  readonly driveTurn: (handle: ProductPalTurnHandle, prompt: string) => void;
  readonly persistTurn?: (request: ProductPalRecordTurnRequest) => Promise<boolean>;
  readonly dispose: () => void;
}
