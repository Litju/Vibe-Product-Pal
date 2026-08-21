import type { RuntimeTurnInput } from '@vibeproductpal/contracts';

export type VisualContextArena = RuntimeTurnInput['arena'];
export type VisualContextSource =
  | 'system-canvas'
  | 'design-canvas'
  | 'prototype-surface'
  | 'export-visual';
export type VisualMediaType = 'image/png' | 'image/jpeg';

/**
 * Trusted, derived visual evidence. The image payload is transport-neutral
 * base64; Eve/provider adapters decide how to serialize it for a model.
 */
export interface VisualContext {
  readonly projectId: string;
  readonly arena: VisualContextArena;
  readonly canonicalRevision: number;
  readonly workingRevision?: number;
  readonly workspaceFingerprint: string;
  readonly captureId: string;
  readonly imageHash: string;
  readonly imageBase64: string;
  readonly mediaType: VisualMediaType;
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
  readonly source: VisualContextSource;
  readonly evidenceReference?: string;
}

export interface VisualContextCaptureTarget {
  readonly selector: string;
  readonly source: VisualContextSource;
}

export interface VisualContextCaptureRequest {
  readonly projectId: string;
  readonly arena: VisualContextArena;
  readonly canonicalRevision: number;
  readonly workingRevision: number;
  readonly workspaceFingerprint: string;
  readonly target?: VisualContextCaptureTarget;
}

export interface VisualContextCaptureResult {
  readonly context?: VisualContext;
  readonly snapshotSyncMs: number;
  readonly captureMs: number;
  readonly imageEncodeMs: number;
}

/** Platform adapters produce trusted evidence through this one seam. */
export interface VisualContextPort {
  readonly capture: (input: VisualContextCaptureRequest) => Promise<VisualContextCaptureResult>;
}

export const visualContextBindingMatches = (
  context: VisualContext,
  expected: {
    readonly projectId: string;
    readonly arena: VisualContextArena;
    readonly canonicalRevision: number;
    readonly workingRevision: number;
    readonly workspaceFingerprint: string;
  },
): boolean =>
  context.projectId === expected.projectId &&
  context.arena === expected.arena &&
  context.canonicalRevision === expected.canonicalRevision &&
  context.workingRevision === expected.workingRevision &&
  context.workspaceFingerprint === expected.workspaceFingerprint;

/** Compatibility name retained only for Gate 2C consumers during convergence. */
export type ProductPalVisualContext = VisualContext;
