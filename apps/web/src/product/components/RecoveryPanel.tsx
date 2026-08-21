import type { RefObject } from 'react';

export type RecoveryOperation =
  | { readonly kind: 'idle' }
  | { readonly kind: 'streaming' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'canceled' }
  | { readonly kind: 'succeeded' };

export const RecoveryPanel = ({
  operation,
  onStop,
  onRetry,
  recoveryHeadingRef,
}: {
  readonly operation: RecoveryOperation;
  readonly onStop: () => void;
  readonly onRetry: () => void;
  readonly recoveryHeadingRef: RefObject<HTMLHeadingElement | null>;
}) => {
  if (operation.kind === 'idle' || operation.kind === 'succeeded') return null;
  const failed = operation.kind === 'failed' || operation.kind === 'malformed';
  return (
    <section className="status-card recovery-card" aria-labelledby="recovery-title">
      <p className="eyebrow">Try again</p>
      <h2 id="recovery-title" ref={recoveryHeadingRef} tabIndex={-1}>
        {operation.kind === 'streaming'
          ? 'Working…'
          : operation.kind === 'canceled'
            ? 'Stopped'
            : 'Something went wrong'}
      </h2>
      <p role="status" aria-live="polite">
        {operation.kind === 'streaming'
          ? 'Working on it.'
          : operation.kind === 'canceled'
            ? 'Nothing was changed.'
            : operation.kind === 'malformed'
              ? 'The response was not usable. Nothing was changed.'
              : 'Nothing was changed.'}
      </p>
      <div className="recovery-actions">
        {operation.kind === 'streaming' && (
          <button className="button button-dark" type="button" onClick={onStop}>
            Stop
          </button>
        )}
        {failed && (
          <button className="button button-dark" type="button" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    </section>
  );
};
