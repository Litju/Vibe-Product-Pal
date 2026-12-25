import type { DesignSceneArtifactV1, SystemAccess, SystemEntity } from '@vibeproductpal/domain';

interface Shown {
  readonly path: string;
  readonly text: string;
}

export declare const unplannedAddress: (route: string, token: string) => string | null;
export declare const withoutAddresses: (text: string, paths: readonly string[]) => string;
export declare const isFallback: (shown: Shown, unplanned: Shown) => boolean;
export declare const listingsOf: (
  design: Pick<DesignSceneArtifactV1, 'screens' | 'nodes'> | undefined,
  entity: SystemEntity,
  access: SystemAccess | undefined,
) => readonly { readonly route: string; readonly fields: readonly string[] }[];
export declare const holdsText: (shown: string, value: string) => boolean;
export declare const FURTHER_ROWS: RegExp;
