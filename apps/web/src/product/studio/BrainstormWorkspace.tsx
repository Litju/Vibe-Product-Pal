import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ProductPalSuggestion } from '@vibeproductpal/domain';
import { ConfirmationReview } from '../components/ConfirmationReview';
import {
  type BrainstormDecision,
  type BrainstormDecisionState,
  type BrainstormArenaSession,
  type BrainstormSessionSnapshot,
} from './arena-sessions';

/**
 * A brief field is written, explicitly rejected, or not yet answered. The
 * filter row that used to sit above the brief offered buckets nothing could
 * ever land in — no code transitioned a field into Proposed or Superseded — so
 * it has been removed along with those states.
 */
const toneFor = (status: BrainstormDecisionState): string =>
  status === 'Confirmed'
    ? 'decision-confirmed'
    : status === 'Rejected' || status === 'Unresolved'
      ? 'decision-blocked'
      : 'decision-muted';

/**
 * A single plan field row: state dot, value, and the edit affordances.
 */
const LedgerEntry = ({
  decision,
  onSave,
  onReject,
  onReopen,
  pendingConfirmation,
}: {
  readonly decision: BrainstormDecision;
  readonly onSave: (value: string) => void;
  readonly onReject: () => void;
  readonly onReopen: () => void;
  readonly pendingConfirmation: BrainstormSessionSnapshot['pendingConfirmation'];
}) => {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(decision.value);
  const written = decision.value.trim() !== '';
  return (
    <li className="ledger-entry" data-bucket={written ? 'Written' : 'Open'}>
      <article className="brainstorm-decision" aria-label={`${decision.label} brief field`}>
        <div className="ledger-entry-summary">
          <span className={`ledger-dot ${toneFor(decision.status)}`} aria-hidden="true" />
          <span className="ledger-entry-body">
            {/* One owner per fact: the strong line is the value when there is
                one and the field name when there is not — never both. */}
            <strong>{decision.value || decision.label}</strong>
            <small>{written ? decision.label : 'Not written yet'}</small>
          </span>
        </div>
        {
          <div className="ledger-entry-detail">
            {pendingConfirmation?.decisionId === decision.id && (
              <p className="lineage-note" role="status">
                Saving…
              </p>
            )}
            {editing ? (
              <form
                className="decision-editor"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!value.trim()) return;
                  onSave(value.trim());
                  setEditing(false);
                }}
              >
                <label htmlFor={`decision-${decision.id}`}>Edit {decision.label}</label>
                <textarea
                  id={`decision-${decision.id}`}
                  value={value}
                  onChange={(event) => setValue(event.currentTarget.value)}
                  rows={3}
                  autoFocus
                />
                <div className="inline-actions">
                  <button className="button button-accent" type="submit">
                    Save and confirm
                  </button>
                  <button
                    className="button button-quiet"
                    type="button"
                    onClick={() => setEditing(false)}
                  >
                    Cancel edit
                  </button>
                </div>
              </form>
            ) : (
              <div className="inline-actions">
                <button
                  className="text-button"
                  type="button"
                  onClick={() => {
                    setValue(decision.value);
                    setEditing(true);
                  }}
                >
                  {decision.value ? 'Edit' : 'Write'}
                </button>
                {decision.status !== 'Rejected' && decision.status !== 'Not discussed' && (
                  <button className="text-button" type="button" onClick={onReject}>
                    Reject
                  </button>
                )}
                {(decision.status === 'Confirmed' || decision.status === 'Rejected') && (
                  <button className="text-button" type="button" onClick={onReopen}>
                    Reopen
                  </button>
                )}
              </div>
            )}
          </div>
        }
      </article>
    </li>
  );
};

export const BrainstormWorkspace = ({
  brainstorm,
}: {
  readonly brainstorm: BrainstormArenaSession;
  readonly webMode?: boolean;
}) => {
  const state = useSyncExternalStore(
    brainstorm.subscribe,
    brainstorm.getSnapshot,
    brainstorm.getSnapshot,
  );
  const [reviewing, setReviewing] = useState(false);
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const reviewButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => headingRef.current?.focus(), []);

  const decisions = state.payload.decisions;

  if (reviewing)
    return (
      <ConfirmationReview
        snapshot={state}
        onBack={() => {
          setReviewing(false);
          globalThis.setTimeout(() => reviewButtonRef.current?.focus(), 0);
        }}
        onAccept={() => {
          brainstorm.acceptSnapshot();
          setReviewing(false);
        }}
      />
    );

  const written = decisions.filter((decision) => decision.value.trim() !== '');
  const open = decisions.filter((decision) => decision.value.trim() === '');

  return (
    <div className="brainstorm-workspace">
      <header className="brainstorm-workspace-header">
        <h1 ref={headingRef} tabIndex={-1}>
          Start with the idea.
        </h1>
        <p>
          Describe what you want to make in your own words. The assistant writes it into the brief
          below, and you can edit any line yourself.
        </p>
      </header>

      <p className="sr-announcement" role="status" aria-live="polite">
        {state.lastOutcome}
      </p>

      {state.lastError && (
        <div className="brainstorm-alert" role="alert">
          <strong>Change not applied</strong>
          <span>{state.lastError}</span>
        </div>
      )}

      {/* The brief is the artifact of this step, so it owns the surface. Every
          field is shown in its real state: written, or still open. Nothing is
          asserted on the person's behalf. */}
      <section className="product-brief" aria-labelledby="decisions-title">
        <div className="section-heading-row">
          <h2 id="decisions-title">Product brief</h2>
          <span className="panel-count">
            {written.length} of {decisions.length} written
          </span>
        </div>
        <ol className="ledger-entries brainstorm-decisions">
          {decisions.map((decision) => (
            <LedgerEntry
              key={decision.id}
              decision={decision}
              onSave={(value) => brainstorm.applyManual(decision.id, value)}
              onReject={() => brainstorm.applyManual(decision.id, decision.value, 'Rejected')}
              onReopen={() => brainstorm.applyManual(decision.id, decision.value, 'Unresolved')}
              pendingConfirmation={state.pendingConfirmation}
            />
          ))}
        </ol>
        {written.length === 0 && (
          <p className="brief-hint">
            Nothing written yet. Tell the assistant what you want to make, who it is for, or what
            problem it solves — or write any line here yourself.
          </p>
        )}
      </section>

      <div className="brainstorm-commit-bar">
        <div>
          {state.acceptedSnapshot ? (
            <div className="accepted-snapshot-card" role="status">
              <strong>Plan saved</strong>
              <span>Ready to build the structure</span>
            </div>
          ) : (
            <p className="system-lock">
              {open.length} of {decisions.length} lines still open. Save the plan when it reads
              right to you.
            </p>
          )}
        </div>
        <div className="brainstorm-actions">
          <button
            ref={reviewButtonRef}
            className="button button-accent"
            type="button"
            onClick={() => setReviewing(true)}
          >
            Review and save plan
          </button>
        </div>
      </div>
    </div>
  );
};
