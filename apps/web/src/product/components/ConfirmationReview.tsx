import { useEffect, useRef } from 'react';
import { ArrowLeft, Check, CircleAlert, ScrollText, Undo2, Workflow } from 'lucide-react';
import { activeDiscoveryItems, discoveryAuthorityOf, planReadiness } from '@vibeproductpal/domain';
import type { BrainstormSessionSnapshot } from '../studio/arena-sessions';
import { Mark, ROMAN_LOWER, StageLine, StageStatus } from './atelier/Atelier';

/**
 * Review is a two-page spread: what the plan says on the left, what is still
 * open on the right. Saving makes it the accepted input for Structure.
 */
export const ConfirmationReview = ({
  snapshot,
  workingRevision,
  onBack,
  onAccept,
}: {
  readonly snapshot: BrainstormSessionSnapshot;
  readonly workingRevision?: number | undefined;
  readonly onBack: () => void;
  readonly onAccept: () => void;
}) => {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  const decisions = snapshot.payload.decisions;
  const confirmed = decisions.filter((decision) => decision.status === 'Confirmed');
  const { discovery } = snapshot.payload;
  const requirements = activeDiscoveryItems(discovery, 'requirement').filter(
    ({ content }) => content.scope === 'mvp',
  );
  const findings = discovery === undefined ? [] : planReadiness(snapshot.payload).findings;
  const blockers = findings.filter(({ severity }) => severity === 'blocker');
  const unresolved = [
    ...snapshot.payload.unresolvedItems,
    ...findings.filter(({ severity }) => severity === 'warning').map(({ message }) => message),
  ];
  return (
    <section className="review-surface brainstorm-review" aria-labelledby="review-title">
      <div className="review-spread">
        <div className="review-page review-page-known">
          <p className="overline">Review · step I of V</p>
          <h2 id="review-title" ref={headingRef} tabIndex={-1} className="review-title">
            What we know
          </h2>
          <p className="review-lede">This is the plan every later step will use.</p>
          <ol className="review-lines">
            {confirmed.map((decision) => (
              <li key={decision.id}>
                <span className="overline">
                  <span aria-hidden="true">
                    {ROMAN_LOWER[decisions.indexOf(decision)] ?? ''}
                    {'  '}
                  </span>
                  {decision.label}
                </span>
                <p>{decision.value}</p>
              </li>
            ))}
            {requirements.map((item) => (
              <li key={item.id}>
                <span className="overline">
                  {item.id}
                  {discoveryAuthorityOf(item) === 'user' ? '' : ' · proposed'}
                </span>
                <p>{item.content.text}</p>
              </li>
            ))}
            {confirmed.length + requirements.length === 0 && (
              <li className="review-empty">Nothing is set yet.</li>
            )}
          </ol>
        </div>
        <div className="review-page review-page-open">
          <p className="overline">Still to decide</p>
          <h3 className="review-title">Open questions</h3>
          <p className="review-lede">Carried forward as unresolved — not as decisions.</p>
          {blockers.length === 0 ? null : (
            <div className="alert" role="alert">
              <CircleAlert aria-hidden="true" />
              <div>
                <strong>Settle this before saving</strong>
                {blockers.map(({ message }) => (
                  <span key={message}>{message} </span>
                ))}
              </div>
            </div>
          )}
          <ul className="review-open">
            {unresolved.map((item) => (
              <li key={item}>
                <Mark kind="unresolved" r={6} />
                <p>{item}</p>
              </li>
            ))}
            {unresolved.length === 0 && <li className="review-empty">Nothing is left open.</li>}
          </ul>
          <div className="review-consequences">
            <p className="overline">When you save</p>
            <ul>
              <li>
                <span className="review-consequence-icon">
                  <ScrollText aria-hidden="true" />
                </span>
                {workingRevision === undefined
                  ? 'The plan becomes an accepted snapshot.'
                  : `The plan becomes revision ${workingRevision} — an accepted snapshot.`}
              </li>
              <li>
                <span className="review-consequence-icon">
                  <Workflow aria-hidden="true" />
                </span>
                Start Structure unlocks and derives parts from it.
              </li>
              <li>
                <span className="review-consequence-icon">
                  <Undo2 aria-hidden="true" />
                </span>
                You can reopen the plan; later steps will say so.
              </li>
            </ul>
          </div>
          <div className="review-actions">
            <button className="button button-quiet button-lg" type="button" onClick={onBack}>
              <ArrowLeft aria-hidden="true" />
              Back to the brief
            </button>
            <button
              className="button button-accent button-lg"
              type="button"
              disabled={blockers.length > 0}
              onClick={onAccept}
            >
              <Check aria-hidden="true" />
              Save plan
            </button>
          </div>
        </div>
      </div>
      <StageStatus>
        <StageLine mark="unresolved" text="Reviewing · nothing is saved until you confirm" />
      </StageStatus>
    </section>
  );
};
