import type {
  ActiveProjectStore,
  AgentOperationProposalStore,
  IdGenerator,
  IdempotencyRecord,
  IdempotencyStore,
  OperationIdempotencyRecord,
  OperationIdempotencyStore,
  ProductPalSuggestionStore,
  SuggestionIdempotencyRecord,
  SuggestionIdempotencyStore,
  SourceUserInstructionStore,
} from '@vibeproductpal/application';
import type {
  AgentOperationProposalRecord,
  SourceUserInstruction,
} from '@vibeproductpal/contracts';
import type { Arena, JsonValue, ProductProject } from '@vibeproductpal/domain';
import type { ProductPalSuggestion } from '@vibeproductpal/domain';

export class FixedClock {
  public constructor(private current: string = '2026-01-01T00:00:00.000Z') {}
  public now = (): string => this.current;
  public advance = (next: string): void => {
    this.current = next;
  };
}

export class SequenceIdGenerator implements IdGenerator {
  private counter = 0;
  public next = (kind: 'project' | 'snapshot' | 'change' | 'proposal' | 'suggestion'): string =>
    `${kind}-${++this.counter}`;
}

export class InMemoryActiveProjectStore implements ActiveProjectStore {
  private active: ProductProject | undefined;
  public writes = 0;
  public getActive = (): ProductProject | undefined => this.active;
  public putActive = (project: ProductProject): void => {
    this.active = project;
    this.writes += 1;
  };
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly values = new Map<string, IdempotencyRecord>();
  public writes = 0;
  public get = (key: string): IdempotencyRecord | undefined => this.values.get(key);
  public put = (key: string, record: IdempotencyRecord): void => {
    this.values.set(key, record);
    this.writes += 1;
  };
}

export class InMemorySourceUserInstructionStore implements SourceUserInstructionStore {
  private readonly values = new Map<string, SourceUserInstruction>();
  public seed = (instruction: SourceUserInstruction): void => {
    this.values.set(instruction.id, instruction);
  };
  public get = (id: string): SourceUserInstruction | undefined => this.values.get(id);
}

export class InMemoryAgentOperationProposalStore implements AgentOperationProposalStore {
  public readonly values: AgentOperationProposalRecord[] = [];
  public writes = 0;
  public get = (id: string): AgentOperationProposalRecord | undefined =>
    this.values.find((proposal) => proposal.id === id);
  public put = (proposal: AgentOperationProposalRecord): void => {
    this.values.push(proposal);
    this.writes += 1;
  };
}

export class InMemoryProductPalSuggestionStore implements ProductPalSuggestionStore {
  private readonly values = new Map<string, ProductPalSuggestion>();
  public writes = 0;
  public get = (id: string): ProductPalSuggestion | undefined => this.values.get(id);
  public put = (suggestion: ProductPalSuggestion): void => {
    this.values.set(suggestion.id, suggestion);
    this.writes += 1;
  };
}

export class InMemorySuggestionIdempotencyStore implements SuggestionIdempotencyStore {
  private readonly values = new Map<string, SuggestionIdempotencyRecord>();
  public writes = 0;
  public get = (key: string): SuggestionIdempotencyRecord | undefined => this.values.get(key);
  public put = (key: string, record: SuggestionIdempotencyRecord): void => {
    this.values.set(key, record);
    this.writes += 1;
  };
}

export class InMemoryOperationIdempotencyStore implements OperationIdempotencyStore {
  private readonly values = new Map<string, OperationIdempotencyRecord>();
  public writes = 0;
  public get = (key: string): OperationIdempotencyRecord | undefined => this.values.get(key);
  public put = (key: string, record: OperationIdempotencyRecord): void => {
    this.values.set(key, record);
    this.writes += 1;
  };
}

export const makePorts = () => {
  const clock = new FixedClock();
  const ids = new SequenceIdGenerator();
  const projects = new InMemoryActiveProjectStore();
  const idempotency = new InMemoryIdempotencyStore();
  return { clock, ids, projects, idempotency };
};

export const sampleWorkingPayload = (arena: Arena, title = 'Sample product'): JsonValue => ({
  arena,
  title,
  decisions: [],
  assumptions: [],
  constraints: [],
  unresolvedQuestions: [],
});

export * from './runtime';
