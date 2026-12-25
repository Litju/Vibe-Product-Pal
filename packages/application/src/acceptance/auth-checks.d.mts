import type { ImplementationSpecV1 } from '@vibeproductpal/domain';
import type { AcceptanceClient } from './form-entries.mjs';

/** The part of Ledger in ledger.mjs that the checks use. */
export interface AuthLedger {
  readonly receipts: readonly {
    readonly id: string;
    readonly status: 'passed' | 'failed' | 'not-run';
    readonly detail: string;
  }[];
  step(step: {
    readonly id: string;
    readonly name: string;
    readonly requires?: readonly string[];
    readonly command?: string | null;
    readonly run: () => Promise<{ readonly ok: boolean; readonly detail?: string }>;
  }): Promise<'passed' | 'failed' | 'not-run'>;
}

interface AuthRun {
  readonly ledger: AuthLedger;
  /** Receipts are called `<prefix>:auth:<step>`. */
  readonly prefix: string;
  readonly base: string;
  readonly spec: Pick<ImplementationSpecV1, 'dataModel'>;
  /** Tells the accounts of this run apart from those of another one. */
  readonly tag: string;
  readonly requires: readonly string[];
}

/** Sign-in, roles, invitations and organizations of a running app with its default settings. */
export declare const runAuthSteps: (
  run: AuthRun,
) => Promise<{ readonly client: AcceptanceClient | undefined }>;

/** Expiry and limits, against an app of its own that was started with these lifetimes in seconds. */
export declare const runAuthLimitSteps: (
  run: AuthRun & {
    readonly lifetimes: {
      readonly idle: number;
      readonly max: number;
      readonly invitation: number;
    };
    /** The app was also started with TRUSTED_PROXIES=1, so several addresses can be played. */
    readonly proxied?: boolean;
  },
) => Promise<void>;

/** Signs up an account whose email and password can be typed into the app's own form. */
export declare const signUpAccount: (
  base: string,
  name: string,
) => Promise<{
  readonly email: string;
  readonly password: string;
  /** The same person, over HTTP. */
  readonly client: AcceptanceClient;
}>;
