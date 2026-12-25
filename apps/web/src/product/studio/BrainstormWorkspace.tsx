import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Check, CircleAlert, PenLine, Undo2, X } from 'lucide-react';
import { toast } from 'sonner';
import { planReadiness } from '@vibeproductpal/domain';
import { ConfirmationReview } from '../components/ConfirmationReview';
import {
  Mark,
  ROMAN_LOWER,
  Rosette,
  Spinner,
  StageActions,
  StageLine,
  StageStatus,
  stageStatusFrom,
  type MarkKind,
  type RosetteState,
} from '../components/atelier/Atelier';
import {
  type BrainstormDecision,
  type BrainstormDecisionState,
  type BrainstormArenaSession,
  type BrainstormSessionSnapshot,
} from './arena-sessions';
import { PlanItems } from './PlanItems';

/**
 * A brief field is written, explicitly rejected, reopened, or not yet
 * discussed. Those are the only states the domain has, and the only marks.
 */
const markFor = (decision: BrainstormDecision): MarkKind => {
  if (decision.value.trim() === '') return 'open';
  const status: BrainstormDecisionState = decision.status;
  return status === 'Confirmed'
    ? 'confirmed'
    : status === 'Rejected'
      ? 'rejected'
      : status === 'Unresolved'
        ? 'unresolved'
        : 'open';
};

/**
 * The marginal note beside a line. Only what the product records is said: a
 * reopened line says so. (Lineage does not yet distinguish a person's edit
 * from Product Pal's, so "by you" / "by Product Pal" is not claimed.)
 */
const sourceFor = (decision: BrainstormDecision): string | null => {
  if (decision.value.trim() === '') return null;
  if (decision.status === 'Unresolved') return 'reopened';
  if (decision.status === 'Proposed') return 'proposed by Product Pal';
  const origin = decision.lineage.at(-1)?.origin;
  return origin === 'user-manual' ? 'by you' : null;
};

/** One line of the brief: mark, field, value, and its edit affordances. */
const LedgerEntry = ({
  index,
  decision,
  onSave,
  onReject,
  onReopen,
  onConfirm,
  onEditingChange,
  pendingConfirmation,
}: {
  readonly index: number;
  readonly decision: BrainstormDecision;
  readonly onSave: (value: string) => void;
  readonly onReject: () => void;
  readonly onReopen: () => void;
  readonly onConfirm: () => void;
  readonly onEditingChange?: ((label: string | null) => void) | undefined;
  readonly pendingConfirmation: BrainstormSessionSnapshot['pendingConfirmation'];
}) => {
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) return undefined;
    onEditingChange?.(decision.label);
    return () => onEditingChange?.(null);
  }, [decision.label, editing, onEditingChange]);
  const [value, setValue] = useState(decision.value);
  const written = decision.value.trim() !== '';
  const saving = pendingConfirmation?.decisionId === decision.id;
  const source = sourceFor(decision);
  const mark = markFor(decision);
  return (
    <li
      className="ledger-entry"
      data-bucket={written ? 'Written' : 'Open'}
      data-editing={editing}
      data-state={mark}
    >
      <article className="brainstorm-decision" aria-label={`${decision.label} brief field`}>
        <span className="ledger-entry-mark">
          <Mark kind={mark} r={6} />
        </span>
        <header className="ledger-entry-heading">
          <span className="overline ledger-entry-label">
            <span aria-hidden="true">{ROMAN_LOWER[index]}</span>
            {'  '}
            {decision.label}
          </span>
          {saving ? (
            <span className="ledger-entry-source ledger-entry-saving" role="status">
              Saving…
              <Spinner size={13} />
            </span>
          ) : source === null ? null : (
            <span className="ledger-entry-source">{source}</span>
          )}
        </header>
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
            <label className="screen-reader-only" htmlFor={`decision-${decision.id}`}>
              Edit {decision.label}
            </label>
            <textarea
              id={`decision-${decision.id}`}
              className="decision-editor-input"
              value={value}
              onChange={(event) => setValue(event.currentTarget.value)}
              rows={3}
              autoFocus
            />
            <div className="inline-actions">
              <button className="button button-accent button-sm" type="submit">
                <Check aria-hidden="true" />
                Save and confirm
              </button>
              <button
                className="button button-quiet button-sm"
                type="button"
                onClick={() => setEditing(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <>
            <p className="ledger-entry-value" data-empty={!written}>
              {written ? decision.value : 'Not written yet'}
            </p>
            <div className="ledger-entry-actions">
              <button
                className="icon-button icon-button-raised"
                type="button"
                aria-label={written ? 'Edit' : 'Write'}
                title={written ? `Edit ${decision.label}` : `Write ${decision.label}`}
                onClick={() => {
                  setValue(decision.value);
                  setEditing(true);
                }}
              >
                <PenLine aria-hidden="true" />
              </button>
              {decision.status === 'Proposed' && (
                <button
                  className="icon-button icon-button-raised"
                  type="button"
                  aria-label="Confirm"
                  title={`Confirm ${decision.label}`}
                  onClick={onConfirm}
                >
                  <Check aria-hidden="true" />
                </button>
              )}
              {decision.status !== 'Rejected' && decision.status !== 'Not discussed' && (
                <button
                  className="icon-button icon-button-raised"
                  type="button"
                  aria-label="Reject"
                  title={`Reject ${decision.label}`}
                  onClick={onReject}
                >
                  <X aria-hidden="true" />
                </button>
              )}
              {(decision.status === 'Confirmed' || decision.status === 'Rejected') && (
                <button
                  className="icon-button icon-button-raised"
                  type="button"
                  aria-label="Reopen"
                  title={`Reopen ${decision.label}`}
                  onClick={onReopen}
                >
                  <Undo2 aria-hidden="true" />
                </button>
              )}
            </div>
          </>
        )}
      </article>
    </li>
  );
};

export const BrainstormWorkspace = ({
  brainstorm,
  onReviewChange,
  onEditingChange,
}: {
  readonly brainstorm: BrainstormArenaSession;
  readonly webMode?: boolean;
  /** Review takes the artifact; the shell moves Product Pal to the margin. */
  readonly onReviewChange?: (reviewing: boolean) => void;
  /** The line being written, so Product Pal's context can name it. */
  readonly onEditingChange?: (label: string | null) => void;
}) => {
  const state = useSyncExternalStore(
    brainstorm.subscribe,
    brainstorm.getSnapshot,
    brainstorm.getSnapshot,
  );
  const [reviewing, setReviewingState] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const reviewButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  const setReviewing = (next: boolean) => {
    setReviewingState(next);
    onReviewChange?.(next);
  };
  useEffect(() => () => onReviewChange?.(false), [onReviewChange]);

  const decisions = state.payload.decisions;
  const workingRevision = state.project.arenas?.Brainstorm?.workingRevision;

  // Saving from the review says so once it has happened, and where it leads.
  const savingFrom = useRef<string | null | undefined>(undefined);
  const acceptedId = state.acceptedSnapshot?.id ?? null;
  useEffect(() => {
    if (savingFrom.current === undefined) return;
    if (acceptedId !== savingFrom.current) {
      savingFrom.current = undefined;
      toast.success('Plan saved · Structure is open');
    } else if (state.lastError !== null) savingFrom.current = undefined;
  }, [acceptedId, state.lastError]);

  if (reviewing)
    return (
      <ConfirmationReview
        snapshot={state}
        workingRevision={workingRevision}
        onBack={() => {
          setReviewing(false);
          globalThis.setTimeout(() => reviewButtonRef.current?.focus(), 0);
        }}
        onAccept={() => {
          savingFrom.current = acceptedId;
          brainstorm.acceptSnapshot();
          setReviewing(false);
        }}
      />
    );

  const written = decisions.filter((decision) => decision.value.trim() !== '');
  const open = decisions.length - written.length;
  const rejected = decisions.filter((decision) => decision.status === 'Rejected').length;
  const reopened = decisions.filter(
    (decision) => decision.value.trim() !== '' && decision.status === 'Unresolved',
  ).length;
  const proposed = decisions.filter((decision) => decision.status === 'Proposed').length;
  const toSettle =
    state.payload.discovery === undefined
      ? 0
      : planReadiness(state.payload).findings.filter(({ severity }) => severity === 'blocker')
          .length;
  const rosette: RosetteState[] = decisions.map((decision) =>
    state.pendingConfirmation?.decisionId === decision.id
      ? 'active'
      : (markFor(decision) as RosetteState),
  );
  const saved =
    state.acceptedSnapshot !== null &&
    (workingRevision === undefined ||
      state.acceptedSnapshot.sourceWorkingRevision === workingRevision);
  const pending = stageStatusFrom(state.lastOutcome, state.lastError);
  const status =
    state.lastError !== null || pending.mark === 'spinner'
      ? pending
      : saved
        ? { mark: 'confirmed' as const, text: 'Plan saved' }
        : written.length === 0
          ? { mark: 'open' as const, text: `0 of ${decisions.length} written` }
          : open === 0 && rejected === 0 && reopened === 0 && proposed === 0 && toSettle === 0
            ? {
                mark: 'confirmed' as const,
                text: `${decisions.length} of ${decisions.length} written`,
              }
            : {
                mark: 'unresolved' as const,
                text: [
                  open > 0 ? `${open} open` : null,
                  rejected > 0 ? `${rejected} rejected` : null,
                  reopened > 0 ? `${reopened} reopened` : null,
                  proposed > 0 ? `${proposed} proposed` : null,
                  toSettle > 0 ? `${toSettle} to settle` : null,
                ]
                  .filter(Boolean)
                  .join(' · '),
              };

  return (
    <div className="brainstorm-workspace brief-folio">
      <header className="arena-header brief-folio-header">
        <p className="overline">Step I of V · Plan</p>
        <h1 ref={headingRef} tabIndex={-1} className="arena-title">
          Shape the idea
        </h1>
        <p className="arena-subtitle">
          <span className="copy-wide">The eight lines every later step is built from.</span>
          <span className="copy-narrow">Eight lines every later step builds on.</span>
        </p>
        <div
          className="brief-rosette"
          role="img"
          aria-label={`${written.length} of ${decisions.length} written`}
        >
          <Rosette states={rosette} r={34} count={written.length} />
          <span className="overline">written</span>
        </div>
      </header>

      <p className="sr-announcement" role="status" aria-live="polite">
        {state.lastOutcome}
      </p>

      {state.lastError && (
        <div className="alert brainstorm-alert" role="alert">
          <CircleAlert aria-hidden="true" />
          <div>
            <strong>Change not applied</strong>
            <span>{state.lastError}</span>
          </div>
        </div>
      )}

      {/* The brief is the artifact of this step, so it owns the surface. Every
          field is shown in its real state. Nothing is asserted on the person's behalf. */}
      <section className="product-brief" aria-labelledby="decisions-title">
        <h2 id="decisions-title" className="screen-reader-only">
          Product brief · {written.length} of {decisions.length} written
        </h2>
        <ol className="ledger-entries brainstorm-decisions">
          {decisions.map((decision, index) => (
            <LedgerEntry
              key={decision.id}
              index={index}
              decision={decision}
              onSave={(value) => brainstorm.applyManual(decision.id, value)}
              onReject={() => brainstorm.applyManual(decision.id, decision.value, 'Rejected')}
              onReopen={() => brainstorm.applyManual(decision.id, decision.value, 'Unresolved')}
              onConfirm={() => brainstorm.applyManual(decision.id, decision.value, 'Confirmed')}
              onEditingChange={onEditingChange}
              pendingConfirmation={state.pendingConfirmation}
            />
          ))}
        </ol>
        <PlanItems payload={state.payload} session={brainstorm} />
      </section>

      <StageStatus>
        <StageLine
          mark={status.mark}
          text={status.text}
          {...(saved && state.acceptedSnapshot !== null && pending.mark !== 'spinner'
            ? { revision: `r${state.acceptedSnapshot.sourceWorkingRevision}` }
            : {})}
        />
      </StageStatus>
      {saved ? null : (
        <StageActions>
          <button
            ref={reviewButtonRef}
            className="button"
            type="button"
            onClick={() => setReviewing(true)}
          >
            Review plan
          </button>
        </StageActions>
      )}
    </div>
  );
};
