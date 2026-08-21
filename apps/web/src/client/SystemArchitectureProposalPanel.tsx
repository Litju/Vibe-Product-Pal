'use client';

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import type { JsonValue } from '@vibeproductpal/domain';
import {
  systemArchitectureProposalStore,
  type SystemArchitectureProposal,
} from './system-architecture-proposal';
import { canonicalRequestHeaders } from '../product/platform/canonical-request';

const headers = canonicalRequestHeaders;

const isRecord = (value: unknown): value is Readonly<Record<string, JsonValue>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const list = (value: JsonValue | undefined): readonly Readonly<Record<string, JsonValue>>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

const label = (element: Readonly<Record<string, JsonValue>>): string =>
  typeof element.name === 'string' ? element.name : String(element.id ?? 'Unnamed');

const SECTIONS = [
  ['components', 'Parts'],
  ['actors', 'People and tools'],
  ['capabilities', 'What it does'],
  ['responsibilities', 'Who handles it'],
  ['relationships', 'Connections'],
  ['flows', 'How things move'],
  ['rules', 'Rules'],
  ['stateModels', 'Stages'],
  ['constraints', 'Limits'],
  ['failureModes', 'What can go wrong'],
] as const;

const detailFor = (
  collection: string,
  element: Readonly<Record<string, JsonValue>>,
): string | null => {
  const candidate =
    collection === 'components'
      ? element.boundary
      : collection === 'actors'
        ? element.summary
        : collection === 'capabilities'
          ? element.outcome
          : element.description;
  return typeof candidate === 'string' ? candidate : null;
};

/**
 * Shows a proposed architecture before it becomes canonical.
 *
 * The panel renders the prospective System payload the server composed, so the
 * user inspects exactly what applying would produce. Applying posts the original
 * draft back and the server recomposes it; rejecting simply drops the proposal
 * and leaves canonical System untouched.
 */
export const SystemArchitectureProposalPanel = ({
  projectId,
  onApplied,
}: {
  readonly projectId: string;
  readonly onApplied: () => void;
}) => {
  const streamed = useSyncExternalStore<SystemArchitectureProposal | null>(
    systemArchitectureProposalStore.subscribe,
    systemArchitectureProposalStore.get,
    () => null,
  );
  const [fetched, setFetched] = useState<SystemArchitectureProposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The proposal is held by the server, because VPP tool results return over the
  // trusted callback rather than the Eve event stream. Polling for it also means
  // a reload still shows an architecture that was proposed but not yet applied.
  useEffect(() => {
    let cancelled = false;
    const read = async () => {
      try {
        const response = await fetch(`/api/projects/${projectId}/system-proposal`, {
          headers: headers(),
          cache: 'no-store',
        });
        if (!response.ok) return;
        const body = (await response.json()) as {
          readonly proposal?: { readonly draft?: JsonValue; readonly prospective?: JsonValue };
        };
        if (cancelled) return;
        const next = body.proposal;
        setFetched(
          next === null || next === undefined || next.draft === undefined
            ? null
            : { projectId, draft: next.draft, prospective: next.prospective ?? {} },
        );
      } catch {
        // A failed read simply leaves the panel as it is.
      }
    };
    void read();
    const timer = globalThis.setInterval(() => void read(), 3_000);
    return () => {
      cancelled = true;
      globalThis.clearInterval(timer);
    };
  }, [projectId]);

  const proposal = streamed ?? fetched;
  if (proposal === null || proposal.projectId !== projectId) return null;
  const prospective = isRecord(proposal.prospective) ? proposal.prospective : {};
  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      const workspace = await fetch(`/api/projects/${projectId}/workspace/System`, {
        headers: headers(),
      });
      const current = (await workspace.json()) as { readonly workingRevision?: number };
      const response = await fetch(`/api/projects/${projectId}/commands/system`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          action: 'compose',
          mode: 'apply',
          draft: proposal.draft,
          expectedWorkingRevision: current.workingRevision ?? 0,
        }),
      });
      const body = (await response.json()) as {
        readonly success?: boolean;
        readonly error?: { readonly message?: string };
      };
      if (!response.ok || body.success !== true) {
        setError(body.error?.message ?? 'The structure could not be saved.');
        return;
      }
      await fetch(`/api/projects/${projectId}/system-proposal`, {
        method: 'DELETE',
        headers: headers(),
      }).catch(() => undefined);
      systemArchitectureProposalStore.set(null);
      setFetched(null);
      onApplied();
    } catch {
      setError('The structure could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="system-architecture-proposal" aria-label="Suggested structure">
      <header className="section-heading-row">
        <div>
          <p className="eyebrow">A change is ready</p>
          <h2>Review the structure</h2>
          <p>The assistant built this from your plan. Nothing has changed yet.</p>
        </div>
      </header>

      {error !== null && (
        <div className="brainstorm-alert" role="alert">
          {error}
        </div>
      )}

      <div className="system-proposal-sections">
        {SECTIONS.map(([collection, heading]) => {
          const elements = list(prospective[collection]);
          if (elements.length === 0) return null;
          return (
            <section key={collection} aria-label={`Proposed ${heading}`}>
              <h3>
                {heading} <span className="panel-count">{elements.length}</span>
              </h3>
              <ul className="system-proposal-list">
                {elements.map((element) => {
                  const detail = detailFor(collection, element);
                  const kind = typeof element.kind === 'string' ? element.kind : null;
                  const technology =
                    typeof element.technology === 'string' ? element.technology : null;
                  return (
                    <li key={String(element.id)}>
                      <strong>{label(element)}</strong>
                      {kind !== null && <span className="decision-status">{kind}</span>}
                      {technology !== null && <small> · {technology}</small>}
                      {detail !== null && <p>{detail}</p>}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      <footer className="brainstorm-actions">
        <button className="button button-accent" type="button" disabled={busy} onClick={apply}>
          {busy ? 'Saving…' : 'Save structure'}
        </button>
        <button
          className="button button-quiet"
          type="button"
          disabled={busy}
          onClick={() => {
            void fetch(`/api/projects/${projectId}/system-proposal`, {
              method: 'DELETE',
              headers: headers(),
            }).catch(() => undefined);
            systemArchitectureProposalStore.set(null);
            setFetched(null);
          }}
        >
          Dismiss
        </button>
      </footer>
    </section>
  );
};
