import type { CanonicalProjectRecord } from '@vibeproductpal/application';
import { type Arena, type JsonValue, type ProductProject } from '@vibeproductpal/domain';

/**
 * The empty decision ledger every new project starts from.
 *
 * These are the eight brief categories the Brainstorm workspace renders, seeded
 * with no content and no confirmation. A new project must never assert product
 * facts the user has not stated: the Brainstorm view already hides decisions
 * whose value is blank, so an untouched project shows an empty brief and a
 * "Forming" confidence until the conversation actually fills it in.
 */
export const BRAINSTORM_CATEGORY_IDS = [
  'product-direction',
  'primary-user',
  'problem',
  'value-proposition',
  'core-use-cases',
  'constraints-and-boundaries',
  'success-signals',
  'open-decisions',
] as const;

const brainstormPayload = (): JsonValue => ({
  decisions: BRAINSTORM_CATEGORY_IDS.map((id, index) => ({
    id,
    label: id
      .split('-')
      .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
      .join(' '),
    value: '',
    status: 'Not discussed',
    lineage: [],
    priority: index + 1,
  })) as JsonValue,
  directions: [],
  unresolvedItems: [],
  contradictions: [],
});

/**
 * Brainstorm starts with a working brief but no accepted snapshot.
 *
 * Acceptance is the user's act, and the downstream arenas key off it: with no
 * accepted snapshot the workspace correctly reports "System locked until you
 * accept a Brainstorm Snapshot" instead of claiming the user already confirmed
 * a brief they have not written yet.
 */
const unacceptedArenaState = (
  project: ProductProject,
  arena: Arena,
  payload: JsonValue,
  at: string,
): ProductProject['arenas'][Arena] => ({
  ...project.arenas[arena],
  workingRevision: 1,
  workingState: { revision: 1, updatedAt: at, payload, origin: 'user-manual' },
  acceptedSnapshots: [],
  dependencySnapshotIds: [],
  downstreamStatus: 'current',
});

export type WebBootstrapHistoryType = 'gate3-development-seed' | 'web-project-bootstrap';

/**
 * Creates the starting workspace for a new project: an empty brief, and
 * nothing else.
 *
 * A fresh project must never claim the person accepted work they have not
 * done, so no arena is given an accepted snapshot here and no downstream
 * arena is given working state. Downstream arenas are created later, one
 * explicit action at a time, from whichever snapshot the person actually
 * accepted -- see startArena in the semantic application service.
 */
export const createWebBootstrapRecord = (
  base: Pick<CanonicalProjectRecord, 'project' | 'artifacts' | 'history'>,
  now: string,
  historyType: WebBootstrapHistoryType,
): Pick<CanonicalProjectRecord, 'project' | 'artifacts' | 'history'> => {
  const brainstorm = brainstormPayload();
  const project: ProductProject = {
    ...base.project,
    arenas: {
      ...base.project.arenas,
      Brainstorm: unacceptedArenaState(base.project, 'Brainstorm', brainstorm, now),
    },
  };
  return {
    project,
    artifacts: { ...base.artifacts, brainstorm },
    history: [...base.history, { type: historyType, at: now }],
  };
};

export const createWebBootstrapCanonicalRecord = (
  base: CanonicalProjectRecord,
  now: string,
  historyType: WebBootstrapHistoryType,
): CanonicalProjectRecord => ({
  ...base,
  ...createWebBootstrapRecord(base, now, historyType),
});

export const isPristineWebProject = (record: CanonicalProjectRecord): boolean =>
  record.project.revision === 0 &&
  record.project.activeArena === 'Brainstorm' &&
  record.history.length === 0 &&
  Object.values(record.project.arenas).every(
    (arena) =>
      arena.workingRevision === 0 &&
      arena.workingState === null &&
      arena.acceptedSnapshots.length === 0,
  ) &&
  Object.values(record.artifacts).every((artifact) => artifact === null);
