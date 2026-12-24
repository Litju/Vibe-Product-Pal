import type { RuntimeTurnInput } from '@vibeproductpal/contracts';
import type { AppPageReport } from './app-browser';

export type VisualContextArena = RuntimeTurnInput['arena'];
export type VisualContextSource =
  | 'system-canvas'
  | 'design-canvas'
  | 'prototype-surface'
  /** Real pixels of the running generated app, taken by a browser the host controls. */
  | 'running-app'
  | 'export-visual';
export type VisualMediaType = 'image/png' | 'image/jpeg';

/** The one running app a picture belongs to. A picture whose app changed is refused. */
export interface RunningAppBinding {
  readonly origin: string;
  readonly sandboxId: string;
  /** New on every start, so a restart on the same port is still another app. */
  readonly runId: string;
  readonly sourceFingerprint: string;
  /** 'other' is a prepared change, or source older than what is saved. */
  readonly source: 'saved' | 'other';
}

/** Why a frame has one single colour. It is a finding, not proof that the app is empty. */
export interface BlankFrame {
  readonly kind: 'empty-page' | 'page-error' | 'still-loading' | 'content-not-visible';
  readonly detail: string;
}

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
  /** Set for source 'running-app'. */
  readonly app?: RunningAppBinding;
  /** Set when the frame is one single colour. */
  readonly blank?: BlankFrame;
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
  /** What Product Pal is told about the picture, or about why there is none. Never page text. */
  readonly note?: string;
  /** What the browser found in the running app. Written by the app, so only ever data. */
  readonly page?: AppPageReport;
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
