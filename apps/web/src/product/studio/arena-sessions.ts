'use client';

import type { ExportPackage } from '@vibeproductpal/application';
import type {
  ApplicationResult,
  DesignSceneArtifactV1,
  ProductPrototypeArtifactV1,
} from '@vibeproductpal/contracts';
import type { CheckProfile, CheckStep } from './app-status';
import type {
  AcceptedSnapshot,
  Arena,
  ProductDiscovery,
  ProductPalSuggestion,
  ProductProject,
  SystemPayloadV1,
  WorkingChangeOrigin,
  WorkspaceOperation,
  RequirementCoverage,
} from '@vibeproductpal/domain';

/**
 * The canonical arena session contract.
 *
 * Arena components render against these interfaces and nothing else. The
 * canonical application is server-authoritative: a session holds the latest
 * canonical response and forwards intent to the application commands behind the
 * Next routes. It owns no domain authority of its own, which is why there is
 * exactly one implementation of it.
 */
export const BRAINSTORM_CATEGORIES = [
  'product-direction',
  'primary-user',
  'problem',
  'value-proposition',
  'core-use-cases',
  'constraints-and-boundaries',
  'success-signals',
  'open-decisions',
] as const;

export type BrainstormCategory = (typeof BRAINSTORM_CATEGORIES)[number];

/** The states a brief field can actually be in. */
export const DECISION_STATES = [
  'Not discussed',
  'Proposed',
  'Confirmed',
  'Rejected',
  'Unresolved',
] as const;

export type BrainstormDecisionState = (typeof DECISION_STATES)[number];

export interface BrainstormLineageEntry {
  readonly origin: WorkingChangeOrigin;
  readonly revision: number;
  readonly at: string;
  readonly instructionReference?: string;
  readonly suggestionId?: string;
}

export interface BrainstormDecision {
  readonly id: BrainstormCategory;
  readonly label: string;
  readonly value: string;
  readonly status: BrainstormDecisionState;
  readonly lineage: readonly BrainstormLineageEntry[];
}

export interface BrainstormDirection {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly tradeoff: string;
  readonly state: 'Exploring' | 'Rejected' | 'Dismissed';
}

export interface BrainstormPayload {
  readonly decisions: readonly BrainstormDecision[];
  readonly directions: readonly BrainstormDirection[];
  readonly unresolvedItems: readonly string[];
  readonly contradictions: readonly string[];
  /** Requirements and everything behind them. Absent in plans saved before it existed. */
  readonly discovery?: ProductDiscovery;
}

export interface ProductRuntimeView {
  readonly status: string;
  readonly previewUrl?: string;
}

export interface SourceDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly file: string;
  readonly message: string;
}

export interface SourceProposal {
  readonly proposalId?: string;
  readonly path: string;
  readonly before: string;
  readonly after: string;
  readonly rationale: string;
  readonly expectedSourceRevision: number;
}

interface ArenaSnapshotBase {
  readonly project: ProductProject;
  readonly lastOutcome: string;
  readonly lastError: string | null;
}

export interface BrainstormSessionSnapshot extends ArenaSnapshotBase {
  readonly payload: BrainstormPayload;
  readonly acceptedSnapshot: AcceptedSnapshot | null;
  readonly pendingConfirmation: {
    readonly decisionId: BrainstormCategory;
    readonly origin: 'agent-initiated-approved';
  } | null;
}

export interface SystemSessionSnapshot extends ArenaSnapshotBase {
  readonly payload: SystemPayloadV1 | null;
  readonly acceptedSnapshot: AcceptedSnapshot | null;
}

export interface DesignSessionSnapshot extends ArenaSnapshotBase {
  readonly artifact: DesignSceneArtifactV1 | null;
  readonly acceptedSnapshot: AcceptedSnapshot | null;
}

export type PrototypeVerification = 'not-checked' | 'running' | 'passed' | 'failed' | 'stale';

/**
 * `ended` is an app that was running and no longer is, without anyone pressing Stop. `unknown`
 * is when the server cannot say whether one runs, so stopping it is still offered.
 */
export type AppPreviewStatus =
  | 'idle'
  | 'preparing'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'failed'
  | 'unknown'
  | 'ended';

/** The running app, as the server reported it. `outOfDate` once the source changed under it. */
export interface AppPreviewState {
  readonly status: AppPreviewStatus;
  readonly url: string | null;
  readonly error: string | null;
  readonly outOfDate: boolean;
}

/** What the last rebuild from the approved plan did, and which hand edits it kept. */
export interface RegenerationOutcome {
  readonly conflicts: readonly string[];
  readonly entries: number;
}

export interface ProductSessionSnapshot extends ArenaSnapshotBase {
  readonly artifact: ProductPrototypeArtifactV1 | null;
  readonly runtime: ProductRuntimeView | null;
  readonly acceptedSnapshot: AcceptedSnapshot | null;
  readonly diagnostics: readonly SourceDiagnostic[];
  readonly verification: PrototypeVerification;
  readonly canAccept: boolean;
  readonly accepting: boolean;
  readonly sourceDrafts: ReadonlyMap<string, string>;
  readonly sourceSaveError: string | null;
  /** Which checks ran, and each one's result. Full-stack apps run more of them. */
  readonly checkProfile: CheckProfile;
  readonly checkSteps: readonly CheckStep[];
  /** Which of the plan's requirements the app's own tests proved, once they ran. */
  readonly requirements?: RequirementCoverage | null;
  readonly appPreview: AppPreviewState;
  readonly regeneration: RegenerationOutcome | null;
}

export interface ExportSessionSnapshot extends ArenaSnapshotBase {
  readonly package: ExportPackage | null;
}

export type ExportMaterializationProfile = 'complete-project' | 'clean-source';

export type SessionOutcome = { readonly ok: boolean };

/** Everything every arena session can do, regardless of which arena it serves. */
export interface ArenaSessionBase<TSnapshot> {
  readonly arena: Arena;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => TSnapshot;
  readonly getProject: () => ProductProject;
  readonly initialize: () => void;
  readonly refreshFromAuthority: () => void;
  readonly ensureArenaEditable: (arena: Arena) => boolean;
  readonly acceptSnapshot: () => SessionOutcome;
  readonly recordInstruction: (messageId: string, text: string) => void;
  /** A person's direct edit in this arena. */
  readonly applyManual: (
    command: Readonly<Record<string, unknown>> | string,
    value?: string,
    status?: string,
  ) => SessionOutcome;
  /** A change the person directed Product Pal to make. */
  readonly applyUserDirected: (...args: readonly unknown[]) => SessionOutcome;
  readonly apply: (command: Readonly<Record<string, unknown>>) => SessionOutcome;
}

export interface BrainstormArenaSession extends ArenaSessionBase<BrainstormSessionSnapshot> {
  readonly applyBrainstorm: (decisionId: string, value: string) => SessionOutcome;
  /** The person adds or changes what is behind the brief. */
  readonly applyDiscovery: (request: {
    readonly add?: readonly Readonly<Record<string, unknown>>[];
    readonly change?: readonly Readonly<Record<string, unknown>>[];
  }) => SessionOutcome;
  readonly continueToSystem: () => boolean;
}

export interface SystemArenaSession extends ArenaSessionBase<SystemSessionSnapshot> {
  readonly reopenBrainstorm: () => SessionOutcome;
  /** The person looked at parts the changed plan put in doubt, and they still fit. */
  readonly keepParts: (partIds: readonly string[]) => SessionOutcome;
  readonly continueToDesign: () => boolean;
}

export interface DesignArenaSession extends ArenaSessionBase<DesignSessionSnapshot> {
  readonly continueToProduct: () => boolean;
}

export interface ProductArenaSession extends ArenaSessionBase<ProductSessionSnapshot> {
  readonly continueToExport: () => boolean;
  readonly runChecks: () => SessionOutcome;
  /** Starts, restarts or stops the running app. Starting can take minutes. */
  readonly startAppPreview: (action: 'start' | 'restart' | 'stop') => SessionOutcome;
  /** One-time download that lets this computer run apps. Only offered when it is missing. */
  readonly setUpComputer: () => SessionOutcome;
  /** Asks the server whether the app shown as running still is. */
  readonly checkAppPreview: () => Promise<void>;
  /** Asks the server whether this project runs an app, also one this page did not start. */
  readonly findRunningApp: () => Promise<void>;
  /** Rebuilds the app from the approved System and Design, keeping hand edits that conflict. */
  readonly regenerateProduct: () => Promise<SessionOutcome>;
  readonly stageSourceEdit: (path: string, content: string) => void;
  readonly flushSourceEdits: () => Promise<boolean>;
  /**
   * Makes a change Product Pal prepared in the working sandbox canonical.
   *
   * Patching the prototype's working tree and promoting it to canonical state
   * are deliberately separate: the assistant can prepare a change, and the
   * person decides whether it becomes the product.
   */
  readonly promoteSourceChange: (promotion: unknown) => Promise<SessionOutcome>;
  /**
   * Creates, renames or deletes app files through the save command. Each
   * operation names the bytes it replaces, so a stale tree is refused rather
   * than overwritten. Deletion needs the caller to have confirmed with the person.
   */
  readonly applyWorkspaceOperations?: (
    operations: readonly WorkspaceOperation[],
  ) => Promise<SessionOutcome>;
  readonly applyUserDirectedSourceSet: (
    changes: readonly unknown[],
    expectedWorkingRevision?: number,
  ) => Promise<SessionOutcome>;
  readonly applyUserDirectedSourceChange: (
    path?: string,
    content?: string,
    expectedWorkingRevision?: number,
  ) => Promise<SessionOutcome>;
}

export interface ExportArenaSession extends ArenaSessionBase<ExportSessionSnapshot> {
  readonly prepare: (
    expectedWorkingRevision?: number,
    materializationProfile?: ExportMaterializationProfile,
  ) => SessionOutcome;
  readonly materialize: (destination?: string, overwrite?: boolean) => Promise<boolean>;
}

export type AnyArenaSession =
  | BrainstormArenaSession
  | SystemArenaSession
  | DesignArenaSession
  | ProductArenaSession
  | ExportArenaSession;

export interface ArenaSessions {
  readonly brainstorm: BrainstormArenaSession;
  readonly system: SystemArenaSession;
  readonly design: DesignArenaSession;
  readonly product: ProductArenaSession;
  readonly exportSession: ExportArenaSession;
}

export type { ApplicationResult, DesignSceneArtifactV1, ProductPrototypeArtifactV1 };
export type {
  SystemComponent,
  SystemPayloadV1,
  SystemRelationship,
  SystemArchitectureDraft,
  ExplainSystemElementRequest,
} from '@vibeproductpal/domain';
