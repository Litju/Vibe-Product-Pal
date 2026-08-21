import type {
  AgentOperationProposalRecord,
  ApplicationResult,
  OperationResult,
  SuggestionResult,
  SourceUserInstruction,
} from '@vibeproductpal/contracts';
import type { ProductPalSuggestion, ProductProject } from '@vibeproductpal/domain';
import type {
  ArtifactPatchConfirmationUnit,
  ArtifactPatchOperationAdapterPort,
} from './artifact-patch-adapter';

export interface Clock {
  readonly now: () => string;
}

export interface IdGenerator {
  readonly next: (kind: 'project' | 'snapshot' | 'change' | 'proposal' | 'suggestion') => string;
}

export interface ActiveProjectStore {
  readonly getActive: () => ProductProject | undefined;
  readonly putActive: (project: ProductProject) => void;
}

export interface IdempotencyRecord {
  readonly fingerprint: string;
  readonly result: ApplicationResult;
}

export interface IdempotencyStore {
  readonly get: (key: string) => IdempotencyRecord | undefined;
  readonly put: (key: string, record: IdempotencyRecord) => void;
}

export interface ActiveProjectPorts {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly projects: ActiveProjectStore;
  readonly idempotency: IdempotencyStore;
}

export interface SourceUserInstructionStore {
  readonly get: (id: string) => SourceUserInstruction | undefined;
}

export interface AgentOperationProposalStore {
  readonly get: (id: string) => AgentOperationProposalRecord | undefined;
  readonly put: (proposal: AgentOperationProposalRecord) => void;
}

export interface OperationIdempotencyRecord {
  readonly fingerprint: string;
  readonly result: OperationResult;
}

export interface OperationIdempotencyStore {
  readonly get: (key: string) => OperationIdempotencyRecord | undefined;
  readonly put: (key: string, record: OperationIdempotencyRecord) => void;
}

export interface ProductPalOperationPorts {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly projects: ActiveProjectStore;
  readonly instructions: SourceUserInstructionStore;
  readonly proposals: AgentOperationProposalStore;
  readonly idempotency: OperationIdempotencyStore;
  readonly artifactPatch?: ArtifactPatchOperationAdapterPort;
}

export interface ProductPalSuggestionStore {
  readonly get: (id: string) => ProductPalSuggestion | undefined;
  readonly put: (suggestion: ProductPalSuggestion) => void;
}

export interface SuggestionIdempotencyRecord {
  readonly fingerprint: string;
  readonly result: SuggestionResult;
}

export interface SuggestionIdempotencyStore {
  readonly get: (key: string) => SuggestionIdempotencyRecord | undefined;
  readonly put: (key: string, record: SuggestionIdempotencyRecord) => void;
}

export interface ProductPalSuggestionPorts {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly projects: ActiveProjectStore;
  readonly agentProposals: AgentOperationProposalStore;
  readonly suggestions: ProductPalSuggestionStore;
  readonly idempotency: SuggestionIdempotencyStore;
  readonly artifactPatchConfirmation?: ArtifactPatchConfirmationUnit;
}
