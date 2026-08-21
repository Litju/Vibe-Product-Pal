import { useEffect, useRef } from 'react';
import type { BrainstormSessionSnapshot } from '../studio/arena-sessions';

export const ConfirmationReview = ({
  snapshot,
  onBack,
  onAccept,
}: {
  readonly snapshot: BrainstormSessionSnapshot;
  readonly onBack: () => void;
  readonly onAccept: () => void;
}) => {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  const confirmed = snapshot.payload.decisions.filter(
    (decision) => decision.status === 'Confirmed',
  );
  return (
    <section className="review-surface brainstorm-review" aria-labelledby="review-title">
      <div className="review-intro">
        <p className="eyebrow accent-eyebrow">Review</p>
        <h2 id="review-title" ref={headingRef} tabIndex={-1}>
          Review your plan
        </h2>
        <p>This is the plan the rest of the app will use.</p>
      </div>
      <div className="review-grid">
        <div>
          <h3>What we know</h3>
          <ul>
            {confirmed.map((decision) => (
              <li key={decision.id}>
                <strong>{decision.label}:</strong> {decision.value}
              </li>
            ))}
            {confirmed.length === 0 && <li>Nothing is set yet.</li>}
          </ul>
        </div>
        <div>
          <h3>Still to decide</h3>
          <ul>
            {snapshot.payload.unresolvedItems.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      </div>
      <div className="review-actions">
        <button className="button button-quiet" onClick={onBack}>
          Back
        </button>
        <button className="button button-accent" onClick={onAccept}>
          Save plan
        </button>
      </div>
    </section>
  );
};
