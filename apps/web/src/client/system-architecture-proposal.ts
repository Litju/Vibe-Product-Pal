import type { JsonValue } from '@vibeproductpal/domain';

/**
 * The pending architecture proposal for the active project.
 *
 * `system_compose` deliberately does not mutate: it returns the draft it
 * proposed together with the prospective System payload VibeProductPal composed
 * from it. That pair is held here so the workspace can show the user what would
 * change before anything does. Applying sends the *draft* back to the server,
 * never the prospective payload, so identifiers stay server-minted.
 */
export interface SystemArchitectureProposal {
  readonly projectId: string;
  readonly id: string;
  readonly draft: JsonValue;
  readonly prospective: JsonValue;
}

const listeners = new Set<() => void>();
let current: SystemArchitectureProposal | null = null;

export const systemArchitectureProposalStore = {
  get: (): SystemArchitectureProposal | null => current,
  set: (proposal: SystemArchitectureProposal | null): void => {
    current = proposal;
    for (const listener of listeners) listener();
  },
  clearFor: (projectId: string): void => {
    if (current?.projectId === projectId) systemArchitectureProposalStore.set(null);
  },
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

const isRecord = (value: unknown): value is Readonly<Record<string, JsonValue>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Extracts an architecture proposal from a `system_compose` tool result.
 *
 * Returns null for every other tool and for malformed output, so an unexpected
 * shape simply produces no proposal rather than a broken panel.
 */
export const architectureProposalFrom = (
  toolName: string,
  output: JsonValue | null,
  projectId: string,
): SystemArchitectureProposal | null => {
  if (toolName !== 'system_compose' || !isRecord(output)) return null;
  const data = isRecord(output.data) ? output.data : null;
  const proposal = data !== null && isRecord(data.proposal) ? data.proposal : null;
  if (
    proposal === null ||
    proposal.kind !== 'system-architecture' ||
    typeof proposal.id !== 'string'
  )
    return null;
  const draft = proposal.draft;
  const prospective = proposal.prospective;
  if (!isRecord(draft) || !isRecord(prospective)) return null;
  return { projectId, id: proposal.id, draft, prospective };
};
