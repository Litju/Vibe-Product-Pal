import { createContext, useContext } from 'react';

/**
 * A structure Product Pal composed and the person has not yet decided on.
 * The canvas draws it ghosted; the review sheet lists it. Nothing here is
 * canonical until `apply` succeeds.
 */
export interface SystemProposalElement {
  readonly id: string;
  readonly name: string;
  readonly kind: string | null;
  readonly technology: string | null;
  readonly detail: string | null;
  readonly x?: number;
  readonly y?: number;
  readonly from?: string;
  readonly to?: string;
  readonly relationshipType?: string;
}

export interface SystemProposalSection {
  readonly collection: string;
  readonly heading: string;
  readonly elements: readonly SystemProposalElement[];
}

export interface SystemProposalView {
  readonly sections: readonly SystemProposalSection[];
  readonly busy: boolean;
  readonly error: string | null;
  readonly apply: () => void;
  readonly dismiss: () => void;
}

export const SystemProposalContext = createContext<SystemProposalView | null>(null);

export const useSystemProposal = (): SystemProposalView | null => useContext(SystemProposalContext);
