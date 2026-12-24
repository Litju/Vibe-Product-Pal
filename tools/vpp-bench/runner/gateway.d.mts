export interface Spent {
  readonly reported: { readonly input: number; readonly output: number } | null;
  readonly counted: number;
}
export interface LedgerSlot {
  readonly slot: number;
  readonly outcome: string;
  readonly status?: number;
  readonly session?: string;
  readonly tokens?: Spent;
}
export interface RequestLedger {
  readonly runId: string;
  readonly limit: number;
  readonly model: string;
  readonly used: number;
  readonly tokens: number;
  readonly slots: readonly LedgerSlot[];
  readonly events: readonly { readonly type: string; readonly code?: string }[];
}
export interface Gateway {
  readonly baseUrl: string;
  used(): number;
  tokens(): number;
  exhausted(): boolean;
  activeRequests(): number;
  cancel(reason: string): void;
  ledger(): RequestLedger;
  stop(): Promise<void>;
}
export declare function tokensOf(sentBytes: number, answer: string): Spent;
export declare function readLedger(directory: string): RequestLedger;
export declare function startProviderGateway(options: {
  readonly directory: string;
  readonly runId: string;
  readonly limit: number;
  readonly tokenLimit: number;
  readonly deadlineMs: number;
  readonly model: string;
  readonly upstream: string;
  readonly requestTimeoutMs?: number;
}): Promise<Gateway>;
