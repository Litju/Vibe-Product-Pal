import type { SystemEntity } from '@vibeproductpal/domain';

/** The evaluator's way to the app's API, as somebody with an account when the app has them. */
export type AcceptanceClient = (
  method: string,
  path: string,
  options?: { readonly body?: unknown },
) => Promise<{ readonly status: number; readonly text: string; readonly json?: unknown }>;

export interface FormEntry {
  readonly name: string;
  readonly label: string;
  readonly required: boolean;
  /** Chosen from a list instead of typed. */
  readonly choose: boolean;
  readonly value: string;
  readonly holds: (stored: unknown) => boolean;
}

export declare class FormEntries {
  constructor(input: {
    readonly url: string;
    readonly entities: readonly SystemEntity[];
    readonly client?: AcceptanceClient;
  });
  entriesFor(entity: SystemEntity): Promise<readonly FormEntry[]>;
  rows(entity: SystemEntity): Promise<readonly Readonly<Record<string, unknown>>[] | null>;
}
