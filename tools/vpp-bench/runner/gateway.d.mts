export interface Spent {
  readonly reported: { readonly input: number; readonly output: number } | null;
  readonly counted: number;
}
export interface LedgerSlot {
  readonly slot: number;
  readonly outcome: string;
  readonly status?: number;
  /** What was asked for, without the address of the provider. */
  readonly route?: string;
  readonly session?: string;
  readonly tokens?: Spent;
}
export interface RequestLedger {
  readonly runId: string;
  readonly limit: number;
  readonly model: string;
  readonly deadlineMs: number;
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
  open(): void;
  cancel(reason: string): void;
  ledger(): RequestLedger;
  stop(): Promise<void>;
}
export declare function tokensOf(
  sentBytes: number,
  answer: string,
  more?: { readonly broken?: boolean; readonly text?: number },
): Spent;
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
  /** How long the product itself waits for an answer. */
  readonly callerWaitsMs?: number;
  /** Nothing is let through before `open` is called, and no time counts. */
  readonly closed?: boolean;
}): Promise<Gateway>;
