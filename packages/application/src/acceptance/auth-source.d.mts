import type { ImplementationSpecV1 } from '@vibeproductpal/domain';
import type { AuthLedger } from './auth-checks.mjs';

export interface AuthSourceInput {
  readonly spec: Pick<ImplementationSpecV1, 'dataModel'>;
  /** The exported repository, from path to text. */
  readonly files: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  /** A database after use, as text, such as the output of pg_dump. */
  readonly dump?: string;
  /** Passwords and tokens that were used against that database. */
  readonly secrets?: readonly string[];
}

/** What HTTP cannot see: how secrets are stored and what the database enforces. */
export declare const authSourceFindings: (input: AuthSourceInput) => {
  readonly problems: readonly string[];
  readonly unproved: readonly string[];
};

/** The same as one receipt with the id `auth-source`. */
export declare const runAuthSourceStep: (
  input: AuthSourceInput & {
    readonly ledger: Pick<AuthLedger, 'step'>;
    readonly requires?: readonly string[];
  },
) => Promise<'passed' | 'failed' | 'not-run'>;
