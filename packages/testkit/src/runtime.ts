import {
  DeterministicProductPalRuntimeAdapter,
  type RuntimeIdGenerator,
  type RuntimeIdKind,
} from '@vibeproductpal/application';
import type { ProductPalError, ProductPalTurnHandle } from '@vibeproductpal/contracts';

export class SequenceRuntimeIdGenerator implements RuntimeIdGenerator {
  private counter = 0;

  public next = (kind: RuntimeIdKind): string => `${kind}-${++this.counter}`;
}

export const makeDeterministicRuntime = () =>
  new DeterministicProductPalRuntimeAdapter(new SequenceRuntimeIdGenerator());

export const runtimeTextDelta = (turn: ProductPalTurnHandle, delta: string, eventId?: string) => ({
  type: 'text.delta' as const,
  turnId: turn.turnId,
  delta,
  ...(eventId === undefined ? {} : { eventId }),
});

export const runtimeCompleted = (turn: ProductPalTurnHandle) => ({
  type: 'turn.completed' as const,
  turnId: turn.turnId,
});

export const runtimeFailed = (turn: ProductPalTurnHandle, error: ProductPalError) => ({
  type: 'turn.failed' as const,
  turnId: turn.turnId,
  error,
});
