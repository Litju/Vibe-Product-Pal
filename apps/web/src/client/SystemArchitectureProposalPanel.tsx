'use client';

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { parseSystemDataModel, type JsonValue } from '@vibeproductpal/domain';
import {
  systemArchitectureProposalStore,
  type SystemArchitectureProposal,
} from './system-architecture-proposal';
import { proseRulesOf } from '../product/studio/app-status';
import { canonicalRequestHeaders } from '../product/platform/canonical-request';
import {
  SystemProposalContext,
  type SystemProposalElement,
  type SystemProposalSection,
  type SystemProposalView,
} from '../product/studio/system-proposal-context';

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
          : collection === 'rules'
            ? [element.condition, element.effect].filter(Boolean).join(' ')
            : element.description;
  return typeof candidate === 'string' ? candidate : null;
};

/**
 * Holds a proposed architecture before it becomes canonical.
 *
 * The prospective System payload the server composed is what the canvas
 * ghosts and the review sheet lists, so the person inspects exactly what
 * applying would produce. Applying posts the original draft back and the
 * server recomposes it; dismissing drops the proposal and leaves canonical
 * System untouched.
 */
export const useSystemArchitectureProposal = ({
  projectId,
  enabled,
  onApplied,
}: {
  readonly projectId: string;
  readonly enabled: boolean;
  readonly onApplied: () => void;
}): SystemProposalView | null => {
  const streamed = useSyncExternalStore<SystemArchitectureProposal | null>(
    systemArchitectureProposalStore.subscribe,
    systemArchitectureProposalStore.get,
    () => null,
  );
  const [fetched, setFetched] = useState<SystemArchitectureProposal | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The proposal is held by the server, because VPP tool results return over the
  // trusted callback rather than the Eve event stream. Polling for it also means
  // a reload still shows an architecture that was proposed but not yet applied.
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const read = async () => {
      try {
        const response = await fetch(`/api/projects/${projectId}/system-proposal`, {
          headers: headers(),
          cache: 'no-store',
        });
        if (!response.ok) return;
        const body = (await response.json()) as {
          readonly proposal?: {
            readonly id?: string;
            readonly draft?: JsonValue;
            readonly prospective?: JsonValue;
          };
        };
        if (cancelled) return;
        const next = body.proposal;
        setFetched(
          next === null || next === undefined || next.draft === undefined || next.id === undefined
            ? null
            : { projectId, id: next.id, draft: next.draft, prospective: next.prospective ?? {} },
        );
      } catch {
        // A failed read simply leaves the proposal as it is.
      }
    };
    void read();
    const timer = globalThis.setInterval(() => void read(), 3_000);
    return () => {
      cancelled = true;
      globalThis.clearInterval(timer);
    };
  }, [projectId, enabled]);

  const proposal = fetched === undefined ? streamed : fetched;
  if (!enabled || proposal === null || proposal.projectId !== projectId) return null;
  const prospective = isRecord(proposal.prospective) ? proposal.prospective : {};

  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/system-proposal`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ proposalId: proposal.id }),
      });
      const body = (await response.json()) as {
        readonly success?: boolean;
        readonly error?: { readonly message?: string };
      };
      if (!response.ok || body.success !== true) {
        setError(body.error?.message ?? 'The structure could not be saved.');
        return;
      }
      systemArchitectureProposalStore.set(null);
      setFetched(null);
      onApplied();
    } catch {
      setError('The structure could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  const dismiss = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/projects/${projectId}/system-proposal?proposalId=${encodeURIComponent(proposal.id)}`,
        { method: 'DELETE', headers: headers() },
      );
      if (!response.ok) {
        setError('The proposal changed or could not be dismissed.');
        return;
      }
      systemArchitectureProposalStore.set(null);
      setFetched(null);
    } catch {
      setError('The proposal could not be dismissed.');
    } finally {
      setBusy(false);
    }
  };

  const sections: SystemProposalSection[] = SECTIONS.flatMap(([collection, heading]) => {
    const elements = list(prospective[collection]).map((element): SystemProposalElement => {
      const reference = (value: JsonValue | undefined): string | undefined =>
        isRecord(value) && typeof value.id === 'string' ? value.id : undefined;
      const from = reference(element.from);
      const to = reference(element.to);
      return {
        id: String(element.id ?? label(element)),
        name: label(element),
        kind: typeof element.kind === 'string' ? element.kind : null,
        technology: typeof element.technology === 'string' ? element.technology : null,
        detail: detailFor(collection, element),
        ...(typeof element.x === 'number' ? { x: element.x } : {}),
        ...(typeof element.y === 'number' ? { y: element.y } : {}),
        ...(from === undefined ? {} : { from }),
        ...(to === undefined ? {} : { to }),
        ...(typeof element.relationshipType === 'string'
          ? { relationshipType: element.relationshipType }
          : {}),
      };
    });
    return elements.length === 0 ? [] : [{ collection, heading, elements }];
  });

  // A malformed model is shown as no model at all; the rest of the proposal still reads.
  const parsedModel = parseSystemDataModel(prospective.dataModel);
  return {
    sections,
    busy,
    error,
    apply: () => void apply(),
    dismiss,
    dataModel: parsedModel.ok ? parsedModel.value : null,
    prose: proseRulesOf(prospective),
  };
};

/** Mounts the proposal for the Structure step and shares it with the canvas. */
export const SystemArchitectureProposalPanel = ({
  projectId,
  enabled,
  onApplied,
  children,
}: {
  readonly projectId: string;
  readonly enabled: boolean;
  readonly onApplied: () => void;
  readonly children: React.ReactNode;
}) => {
  const view = useSystemArchitectureProposal({ projectId, enabled, onApplied });
  return <SystemProposalContext.Provider value={view}>{children}</SystemProposalContext.Provider>;
};
