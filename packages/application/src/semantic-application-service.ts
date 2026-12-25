import {
  ARENAS,
  applyDesignSceneMutation,
  applyDiscoveryChanges,
  briefLineIds,
  discoveryAuthorityOf,
  readPlanDiscovery,
  applySystemOperation,
  createDesignSceneArtifact,
  buildFullstackSource,
  createFullstackProductArtifact,
  createProductPrototypeArtifact,
  deriveImplementationSpec,
  reconcileGeneratedSource,
  validateProductPrototype,
  type ImplementationSpecV1,
  type ReconciliationEntry,
  dataModelFromSystemPayload,
  createSystemPayloadFromBrainstorm,
  currentAcceptedSnapshot,
  editArenaWorking,
  predecessorArena,
  systemPayloadAsJson,
  systemPayloadForAcceptedBrief,
  composeSystemArchitecture,
  reopenArena,
  parseSystemPayload,
  sha256CanonicalJson,
  validateDesignScene,
  type Arena,
  type DesignBindingV1,
  type DesignNodeKind,
  type DesignSceneNodeV1,
  type DesignSceneArtifactV1,
  type DesignSceneMutation,
  type JsonValue,
  type SystemArchitectureDraft,
  type ProductProject,
  type SystemComponent,
  type SystemOperation,
} from '@vibeproductpal/domain';
import {
  parseBrainstormArtifact,
  parseSystemGraphArtifact,
  type SystemGraphArtifactV1,
} from '@vibeproductpal/contracts';
import {
  DISCOVERY_STANDING,
  planDiscoveryChanges,
  readinessForAgent,
  type DiscoveryRequest,
  planTexts,
} from './discovery-requests';
import { personWordsFrom, replaces, saysNowOrAgrees, wordsBehind } from './person-words';
import { questionFor } from './said';
import { ExportService, type ExportPackage, type ExportSnapshotInput } from './export-service';
import {
  CanonicalProjectService,
  canonicalProjectFingerprint,
  type CanonicalCommandReceipt,
  type CanonicalProjectRecord,
} from './canonical-project-service';

/**
 * What the opening Design scaffold is allowed to say.
 *
 * Every value comes from the System the person accepted, which in turn carries
 * the Brainstorm decisions they confirmed. Nothing here invents product facts:
 * where the upstream is silent the scaffold falls back to a visible
 * placeholder rather than to words VibeProductPal made up.
 */
const designContextFromSystem = (
  acceptedSystem: JsonValue,
): {
  readonly productName?: string;
  readonly capabilitySummary?: string;
  readonly headline?: string;
  readonly primaryAction?: string;
  readonly dataModel?: NonNullable<ReturnType<typeof dataModelFromSystemPayload>>;
} => {
  const dataModel = dataModelFromSystemPayload(acceptedSystem);
  const parsed = parseSystemPayload(acceptedSystem);
  if (!parsed.ok) return dataModel === undefined ? {} : { dataModel };
  const decision = (id: string): string | undefined =>
    parsed.value.brainstormAuthority.acceptedDecisions.find((entry) => entry.id === id)?.value;
  const capability = parsed.value.capabilities[0];
  return {
    ...(decision('product-direction') === undefined
      ? {}
      : { productName: decision('product-direction') as string }),
    ...(decision('value-proposition') === undefined
      ? {}
      : { headline: decision('value-proposition') as string }),
    ...(capability === undefined
      ? {}
      : { capabilitySummary: capability.outcome, primaryAction: capability.name }),
    ...(dataModel === undefined ? {} : { dataModel }),
  };
};

export const SEMANTIC_APPLICATION_ERROR_CODES = [
  'STALE_REVISION',
  'FINGERPRINT_MISMATCH',
  'INVALID_OPERATION',
  'TARGET_NOT_FOUND',
  'PERSISTENCE_FAILED',
  'AUTHORITY_REJECTED',
  'CONFLICT',
] as const;

export type SemanticApplicationErrorCode = (typeof SEMANTIC_APPLICATION_ERROR_CODES)[number];

export interface SemanticApplicationError {
  readonly code: SemanticApplicationErrorCode;
  readonly message: string;
}

export interface SemanticAuthority {
  readonly classification: 'user-directed' | 'agent-initiated';
  readonly sourceUserInstructionId?: string;
}

export interface SemanticCommandContext {
  readonly projectId: string;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly expectedWorkingRevision: number;
  readonly workspaceFingerprint?: string;
  readonly authority: SemanticAuthority;
  readonly consumeArchitectureProposalId?: string;
  readonly reopenDesignForEdit?: boolean;
}

export type BrainstormField =
  | 'product-direction'
  | 'primary-user'
  | 'problem'
  | 'value-proposition'
  | 'core-use-cases'
  | 'constraints-and-boundaries'
  | 'success-signals'
  | 'open-decisions';

export interface UpdateBrainstormCommand extends SemanticCommandContext {
  readonly arena: 'Brainstorm';
  readonly field: BrainstormField;
  readonly value: string | readonly string[];
  readonly status?: 'Confirmed' | 'Rejected' | 'Unresolved';
}

/**
 * Writes several brief fields as one governed change.
 *
 * Synthesizing a brief from a discovery conversation touches most of the ledger
 * at once. Doing that as one operation keeps it a single revision the user can
 * accept or reject, instead of a burst of unrelated single-field writes.
 */
export interface UpdateBrainstormFieldsCommand extends SemanticCommandContext {
  readonly arena: 'Brainstorm';
  readonly changes: Partial<Record<BrainstormField, string | readonly string[]>>;
  /** Lines Product Pal worked out itself. They stay proposals until the person agrees. */
  readonly suggested?: readonly BrainstormField[];
}

/** Adds, revises, removes, confirms or settles discovery items as one change. */
export interface RecordDiscoveryCommand extends SemanticCommandContext {
  readonly arena: 'Brainstorm';
  readonly actor: 'person' | 'product-pal';
  readonly request: DiscoveryRequest;
}

export interface RecordedDiscovery {
  readonly items: readonly {
    readonly id: string;
    readonly action: string;
    readonly text: string;
    readonly standing: string;
  }[];
  readonly notes: readonly string[];
  readonly readiness: ReturnType<typeof readinessForAgent>;
}

export interface SystemPatchChanges {
  readonly name?: string;
  readonly responsibility?: string;
  readonly technology?: string;
  readonly description?: string;
  readonly notes?: string;
  readonly x?: number;
  readonly y?: number;
}

export interface AcknowledgeSystemPartsCommand extends SemanticCommandContext {
  readonly arena: 'System';
  readonly partIds: readonly string[];
}

export interface CreateSystemElementCommand extends SemanticCommandContext {
  readonly arena: 'System';
  readonly element: Pick<SystemComponent, 'id' | 'name' | 'boundary'> &
    Partial<Pick<SystemComponent, 'kind' | 'technology' | 'x' | 'y'>>;
}

export interface PatchSystemCommand extends SemanticCommandContext {
  readonly arena: 'System';
  readonly targetId: string;
  readonly changes: SystemPatchChanges;
}

/**
 * Composes a whole architecture from a proposed draft.
 *
 * `preview` computes the prospective System payload and returns it without
 * touching canonical state, so the user can inspect a proposal before deciding.
 * `apply` performs the same composition as a governed mutation. The draft is the
 * only thing that crosses the boundary in either mode: the server recomposes
 * from it on apply, so a client can never hand back a payload of its own.
 */
export interface SystemComposePreview {
  readonly mode: 'preview';
  readonly prospective: JsonValue;
}

export interface ComposeSystemArchitectureCommand extends SemanticCommandContext {
  readonly arena: 'System';
  readonly mode: 'preview' | 'apply';
  readonly draft: SystemArchitectureDraft;
}

export interface ConnectSystemNodesCommand extends SemanticCommandContext {
  readonly arena: 'System';
  readonly sourceId: string;
  readonly targetId: string;
  readonly relationship: string;
  readonly label?: string;
}

export interface RemoveSystemElementCommand extends SemanticCommandContext {
  readonly arena: 'System';
  readonly targetId: string;
}

export type DesignElementKind =
  | 'frame'
  | 'component'
  | 'text'
  | 'shape'
  | 'image-placeholder'
  | 'button'
  | 'input'
  | 'card'
  | 'navigation';

export interface DesignFrameInput {
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
}

export type DesignStyleInput = Readonly<Record<string, JsonValue>>;

export interface CreateDesignElementCommand extends SemanticCommandContext {
  readonly arena: 'Design';
  readonly kind: DesignElementKind;
  readonly parentId?: string;
  readonly name?: string;
  readonly text?: string;
  readonly frame?: DesignFrameInput;
  readonly style?: DesignStyleInput;
  /** Connects the element to an entity, field or metric of the accepted data model. */
  readonly binding?: DesignBindingV1;
  readonly action?: DesignSceneNodeV1['action'];
}

export interface RegenerateProductCommand extends SemanticCommandContext {
  readonly arena: 'Product';
}
export interface ProductRegeneration {
  readonly specFingerprint: string;
  readonly entries: readonly ReconciliationEntry[];
  /** Files both edited by hand and changed by the new contract. The edits were kept. */
  readonly conflicts: readonly string[];
}

/** The arenas a person can start from an accepted predecessor. */
export type StartableArena = 'System' | 'Design' | 'Product';

export interface StartArenaCommand extends SemanticCommandContext {
  readonly arena: StartableArena;
}

export interface CreateDesignScreenCommand extends SemanticCommandContext {
  readonly arena: 'Design';
  readonly name: string;
  readonly route: string;
}

export interface PatchDesignElementChanges {
  readonly name?: string;
  readonly text?: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly opacity?: number;
  readonly visible?: boolean;
  readonly style?: DesignStyleInput;
  readonly action?: DesignSceneNodeV1['action'];
  readonly binding?: DesignBindingV1;
}

export interface PatchDesignElementCommand extends SemanticCommandContext {
  readonly arena: 'Design';
  readonly targetId: string;
  readonly changes: PatchDesignElementChanges;
}

export interface RemoveDesignElementCommand extends SemanticCommandContext {
  readonly arena: 'Design';
  readonly targetId: string;
}

export interface ConfigureExportCommand extends SemanticCommandContext {
  readonly arena: 'Export';
  readonly materializationProfile: 'complete-project' | 'clean-source';
}

export interface SemanticMutationSuccess<T = undefined> {
  readonly success: true;
  readonly canonicalRevision: number;
  readonly workingRevision: number;
  readonly workspaceFingerprint: string;
  readonly changedArena: Arena;
  readonly historyReference: string;
  readonly downstreamInvalidations: readonly Arena[];
  readonly changed: readonly { readonly id: string; readonly summary: string }[];
  readonly data?: T;
}

export interface SemanticMutationFailure {
  readonly success: false;
  readonly error: SemanticApplicationError;
}

export type SemanticMutationResult<T = undefined> =
  | SemanticMutationSuccess<T>
  | SemanticMutationFailure;

export interface SemanticWorkspaceQuery {
  readonly projectId: string;
  readonly arena: Arena;
}

export interface SemanticSelectionQuery extends SemanticWorkspaceQuery {
  readonly targetId: string;
}

export interface SemanticWorkspaceView {
  readonly projectId: string;
  readonly activeArena: Arena;
  readonly canonicalRevision: number;
  readonly workingRevision: number;
  readonly artifact: JsonValue | null;
}

export interface SemanticSelectionView extends SemanticWorkspaceView {
  readonly selection: JsonValue;
}

export interface SemanticQuerySuccess<T> {
  readonly success: true;
  readonly canonicalRevision: number;
  readonly workingRevision: number;
  readonly workspaceFingerprint: string;
  readonly data: T;
}

export type SemanticQueryResult<T> = SemanticQuerySuccess<T> | SemanticMutationFailure;

export interface SemanticApplicationServiceOptions {
  readonly now: () => string;
  readonly exportService?: ExportService;
}

type CandidateSuccess<T> = {
  readonly ok: true;
  readonly project: ProductProject;
  readonly changed: readonly { readonly id: string; readonly summary: string }[];
  readonly data?: T;
};
type Candidate<T> =
  | CandidateSuccess<T>
  | { readonly ok: false; readonly error: SemanticApplicationError };

const failure = (code: SemanticApplicationErrorCode, message: string): SemanticMutationFailure => ({
  success: false,
  error: { code, message },
});

const candidateFailure = <T = never>(
  code: SemanticApplicationErrorCode,
  message: string,
): Candidate<T> => ({ ok: false, error: { code, message } });

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isJsonValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isRecord(value) && Object.values(value).every(isJsonValue);
};

const isSemanticApplicationErrorCode = (value: unknown): value is SemanticApplicationErrorCode =>
  typeof value === 'string' &&
  (SEMANTIC_APPLICATION_ERROR_CODES as readonly string[]).includes(value);

const isNonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const semanticResultFromReceipt = (value: JsonValue): SemanticMutationResult<unknown> | null => {
  if (!isRecord(value) || typeof value.success !== 'boolean') return null;
  if (value.success === false) {
    if (
      !isRecord(value.error) ||
      !isSemanticApplicationErrorCode(value.error.code) ||
      typeof value.error.message !== 'string' ||
      value.error.message.trim().length === 0
    )
      return null;
    return {
      success: false,
      error: { code: value.error.code, message: value.error.message },
    };
  }
  if (
    !isNonNegativeSafeInteger(value.canonicalRevision) ||
    !isNonNegativeSafeInteger(value.workingRevision) ||
    typeof value.workspaceFingerprint !== 'string' ||
    value.workspaceFingerprint.trim().length === 0 ||
    typeof value.changedArena !== 'string' ||
    !ARENAS.includes(value.changedArena as Arena) ||
    typeof value.historyReference !== 'string' ||
    value.historyReference.trim().length === 0 ||
    !Array.isArray(value.downstreamInvalidations) ||
    !value.downstreamInvalidations.every(
      (arena): arena is Arena => typeof arena === 'string' && ARENAS.includes(arena as Arena),
    ) ||
    !Array.isArray(value.changed) ||
    !value.changed.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.id === 'string' &&
        entry.id.trim().length > 0 &&
        typeof entry.summary === 'string' &&
        entry.summary.trim().length > 0,
    )
  )
    return null;
  return value as unknown as SemanticMutationResult<unknown>;
};

const semanticCommandInput = (input: unknown): JsonValue => {
  if (!isRecord(input)) return input as JsonValue;
  const {
    commandId: _commandId,
    idempotencyKey: _idempotencyKey,
    expectedWorkingRevision: _expectedWorkingRevision,
    workspaceFingerprint: _workspaceFingerprint,
    authority: _authority,
    ...operation
  } = input;
  return operation as JsonValue;
};

const records = (value: unknown): readonly Readonly<Record<string, unknown>>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

const text = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback;

const strings = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

const numberValue = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const safeIdentifierPart = (value: string): string => {
  const normalized = value
    .replace(/[^A-Za-z0-9_-]/gu, '-')
    .replace(/-+/gu, '-')
    .slice(-48);
  return normalized === '' ? 'command' : normalized;
};

const isMutationContext = (value: SemanticCommandContext): SemanticMutationFailure | null => {
  if (
    value.projectId.trim() === '' ||
    value.commandId.trim() === '' ||
    value.idempotencyKey.trim() === '' ||
    !Number.isSafeInteger(value.expectedWorkingRevision) ||
    value.expectedWorkingRevision < 0
  )
    return failure('INVALID_OPERATION', 'A bounded semantic command context is required.');
  if (
    value.workspaceFingerprint !== undefined &&
    !/^[a-f0-9]{64}$/u.test(value.workspaceFingerprint)
  )
    return failure('INVALID_OPERATION', 'The workspace fingerprint is not valid.');
  if (value.authority.classification !== 'user-directed')
    return failure('AUTHORITY_REJECTED', 'Only trusted user-directed commands may mutate state.');
  if (
    value.authority.sourceUserInstructionId === undefined ||
    value.authority.sourceUserInstructionId.trim() === ''
  )
    return failure(
      'AUTHORITY_REJECTED',
      'A user-directed command requires its source instruction.',
    );
  return null;
};

const mapCanonicalFailure = (code: string, message: string): SemanticMutationFailure => {
  if (code === 'STALE_BASE_FINGERPRINT') return failure('FINGERPRINT_MISMATCH', message);
  if (
    code === 'STALE_BASE_REVISION' ||
    code === 'STALE_PROJECT_REVISION' ||
    code === 'EXPECTED_REVISION_MISMATCH'
  )
    return failure('STALE_REVISION', message);
  if (code === 'PROJECT_NOT_FOUND') return failure('TARGET_NOT_FOUND', message);
  if (code === 'REPOSITORY_FAILURE') return failure('PERSISTENCE_FAILED', message);
  if (code === 'PROJECT_MISMATCH') return failure('CONFLICT', message);
  return failure('CONFLICT', message);
};

const mapDomainFailure = (code: string, message: string): SemanticMutationFailure => {
  if (code === 'STALE_WORKING_REVISION') return failure('STALE_REVISION', message);
  if (
    code === 'UNKNOWN_SYSTEM_ELEMENT' ||
    (code === 'INVALID_VALUE' && /target|node|screen/iu.test(message))
  )
    return failure('TARGET_NOT_FOUND', message);
  if (
    code === 'SYSTEM_ELEMENT_REFERENCED' ||
    code === 'DUPLICATE_SYSTEM_IDENTIFIER' ||
    code === 'ARENA_LOCKED'
  )
    return failure('CONFLICT', message);
  return failure('INVALID_OPERATION', message);
};

const candidateDomainFailure = <T = never>(code: string, message: string): Candidate<T> => {
  const mapped = mapDomainFailure(code, message);
  return candidateFailure(mapped.error.code, mapped.error.message);
};

const workingOrigin = 'user-directed-agent' as const;

const lineageEntry = (
  command: SemanticCommandContext,
  revision: number,
  at: string,
): JsonValue => ({
  origin: workingOrigin,
  revision,
  at,
  ...(command.authority.sourceUserInstructionId === undefined
    ? {}
    : { instructionReference: command.authority.sourceUserInstructionId }),
});

/** What a brief line said before this change, so a revision never loses the earlier words. */
const previousValue = (
  line: Readonly<Record<string, unknown>>,
  value: unknown,
): { readonly previousValue?: string } =>
  typeof line.value === 'string' && line.value.trim() !== '' && line.value !== value
    ? { previousValue: line.value }
    : {};

const stylePatch = (style: DesignStyleInput | undefined): Record<string, JsonValue> => {
  if (style === undefined) return {};
  const allowed = [
    'color',
    'backgroundColor',
    'fontSize',
    'fontWeight',
    'textAlign',
    'opacity',
    'borderRadius',
    'layout',
    'gap',
    'padding',
    'componentKey',
    'locked',
    'visible',
  ];
  return Object.fromEntries(allowed.flatMap((key) => (key in style ? [[key, style[key]!]] : [])));
};

const designKind = (kind: DesignElementKind): DesignNodeKind =>
  kind === 'text'
    ? 'Text'
    : kind === 'image-placeholder'
      ? 'Image'
      : kind === 'component'
        ? 'Container'
        : kind === 'button'
          ? 'Button'
          : kind === 'input'
            ? 'Input'
            : kind === 'card'
              ? 'Card'
              : kind === 'navigation'
                ? 'Navigation'
                : 'Frame';

const relationshipType = (
  value: string,
): 'collaboration' | 'dependency' | 'ownership' | 'request' | 'data' | 'event' => {
  const lower = value.toLowerCase();
  return (
    (['collaboration', 'dependency', 'ownership', 'request', 'data', 'event'] as const).find(
      (candidate) => lower.includes(candidate),
    ) ?? 'dependency'
  );
};

/**
 * The implementation contract over the exact accepted snapshots.
 *
 * `null` means the accepted System stores no data, which keeps the frontend-only
 * profile. An unchanged Design stays accepted when only the System changes; any
 * entity it does not show yet still gets a generated screen and a reported gap.
 */
const acceptedImplementationSpec = (
  project: ProductProject,
  designSnapshotId: string,
  design: DesignSceneArtifactV1,
):
  | { readonly ok: true; readonly value: ImplementationSpecV1 | null }
  | { readonly ok: false; readonly message: string } => {
  const accepted = currentAcceptedSnapshot(project, 'System');
  const system = accepted === null ? null : parseSystemPayload(accepted.payload, project.projectId);
  if (accepted === null || system === null || !system.ok) return { ok: true, value: null };
  if ((system.value.dataModel?.entities.length ?? 0) === 0) return { ok: true, value: null };
  return {
    ok: true,
    value: deriveImplementationSpec({
      projectId: project.projectId,
      brainstormSnapshotId: system.value.brainstormAuthority.snapshotId,
      systemSnapshotId: accepted.id,
      designSnapshotId,
      system: system.value,
      design,
    }),
  };
};

const acceptedDesignById = (
  project: ProductProject,
  snapshotId: string,
): DesignSceneArtifactV1 | undefined => {
  const snapshot = project.arenas.Design.acceptedSnapshots.find(({ id }) => id === snapshotId);
  const parsed = snapshot === undefined ? null : validateDesignScene(snapshot.payload);
  return parsed !== null && parsed.ok ? parsed.value : undefined;
};

/** What the generator produced last time, rebuilt from the stored contract. */
const regeneratedBase = (project: ProductProject, previous: ImplementationSpecV1) => {
  const design = acceptedDesignById(project, previous.upstream.designSnapshotId);
  return design === undefined ? undefined : buildFullstackSource(previous, design).source;
};

const manifestFields = (content: string) => {
  const parsed = JSON.parse(content) as Record<string, unknown>;
  const strings = (value: unknown): Readonly<Record<string, string>> =>
    isRecord(value)
      ? Object.fromEntries(
          Object.entries(value).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      : {};
  return {
    scripts: strings(parsed.scripts),
    dependencies: strings(parsed.dependencies),
    devDependencies: strings(parsed.devDependencies),
  };
};

/** The plan says who stands behind each item. What they typed stays in the project. */
const withoutConversation = (value: JsonValue): JsonValue =>
  Array.isArray(value)
    ? value.map(withoutConversation)
    : isRecord(value)
      ? (Object.fromEntries(
          Object.entries(value)
            .filter(
              ([key]) =>
                !('authority' in value) || (key !== 'quote' && key !== 'instructionReference'),
            )
            .map(([key, entry]) => [key, withoutConversation(entry as JsonValue)]),
        ) as JsonValue)
      : value;

const acceptedExportPayload = (
  projectId: string,
  arena: ExportSnapshotInput['arena'],
  snapshotId: string,
  payload: JsonValue,
  brainstormSnapshotId: string,
): JsonValue => {
  if (arena === 'brainstorm') {
    const parsed = parseBrainstormArtifact(payload);
    if (parsed.ok) return parsed.value as unknown as JsonValue;
    const source = isRecord(payload) ? payload : {};
    const decisionRecords = records(source.decisions);
    const directionRecords = records(source.directions);
    return {
      projectId,
      decisions: decisionRecords.map((decision, index) => ({
        id: `decision-${index + 1}`,
        category: text(decision.id, `decision-${index + 1}`),
        title: text(decision.label, `Decision ${index + 1}`),
        value: text(decision.value),
        status:
          decision.status === 'Confirmed'
            ? 'confirmed'
            : decision.status === 'Rejected'
              ? 'rejected'
              : decision.status === 'Exploring' || decision.status === 'Proposed'
                ? 'exploring'
                : 'unresolved',
        rationale: '',
        priority: index + 1,
      })),
      directions: directionRecords.map((direction, index) => ({
        id: `direction-${index + 1}`,
        title: text(direction.title, `Direction ${index + 1}`),
        summary: text(direction.summary),
      })),
      alternatives: directionRecords.map((direction, index) => ({
        id: `alternative-${index + 1}`,
        title: text(direction.title, `Alternative ${index + 1}`),
        summary: text(direction.summary),
        tradeoff: text(direction.tradeoff),
      })),
      unresolvedItems: strings(source.unresolvedItems),
      contradictions: strings(source.contradictions),
      notes: [],
      ...(source.discovery === undefined ? {} : { discovery: source.discovery }),
    } as unknown as JsonValue;
  }
  if (arena !== 'system') return payload;
  const parsed = parseSystemGraphArtifact(payload);
  if (parsed.ok) return parsed.value as unknown as JsonValue;
  const source = isRecord(payload) ? payload : {};
  const components = records(source.components);
  const ids = new Map<string, string>();
  const nodes = components.map((component, index) => {
    const legacyId = text(component.id, `component-${index + 1}`);
    const id = `node-${index + 1}`;
    ids.set(legacyId, id);
    const kind = text(component.kind, 'Service');
    const graphKinds = [
      'Client',
      'Service',
      'API',
      'Database',
      'Auth',
      'Worker',
      'Storage',
      'ExternalService',
    ] as const;
    return {
      id,
      kind: graphKinds.includes(kind as (typeof graphKinds)[number])
        ? (kind as (typeof graphKinds)[number])
        : 'Service',
      title: text(component.name, `Service ${index + 1}`),
      description: text(component.boundary),
      technology: text(component.technology),
      configuration: {},
      x: numberValue(component.x, index * 240),
      y: numberValue(component.y, 0),
    };
  });
  const edges = records(source.relationships).flatMap((relationship, index) => {
    const from = isRecord(relationship.from) ? relationship.from : {};
    const to = isRecord(relationship.to) ? relationship.to : {};
    const sourceNodeId = ids.get(text(from.id));
    const targetNodeId = ids.get(text(to.id));
    if (sourceNodeId === undefined || targetNodeId === undefined) return [];
    const kind = relationshipType(text(relationship.relationshipType));
    return [
      {
        id: `edge-${index + 1}`,
        sourceNodeId,
        targetNodeId,
        kind: (kind === 'collaboration' || kind === 'ownership' ? 'request' : kind) as
          | 'request'
          | 'data'
          | 'event'
          | 'dependency',
        label: text(relationship.description),
      },
    ];
  });
  const result: SystemGraphArtifactV1 = {
    projectId,
    upstreamBrainstormSnapshotId: brainstormSnapshotId || snapshotId,
    nodes,
    edges,
    notes: [],
  };
  return result as unknown as JsonValue;
};

const findById = (value: JsonValue, targetId: string): JsonValue | null => {
  if (isRecord(value) && value.id === targetId) return value as JsonValue;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findById(item, targetId);
      if (found !== null) return found;
    }
  } else if (isRecord(value)) {
    for (const item of Object.values(value)) {
      if (item === null || typeof item !== 'object') continue;
      const found = findById(item as JsonValue, targetId);
      if (found !== null) return found;
    }
  }
  return null;
};

export class SemanticApplicationService {
  private readonly exportService: ExportService;
  private readonly idempotency = new Map<
    string,
    { readonly fingerprint: string; readonly result: SemanticMutationResult<unknown> }
  >();
  private readonly projectCommandQueues = new Map<string, Promise<void>>();

  public constructor(
    private readonly canonical: CanonicalProjectService,
    private readonly options: SemanticApplicationServiceOptions,
  ) {
    this.exportService = options.exportService ?? new ExportService();
  }

  public async updateBrainstorm(command: UpdateBrainstormCommand): Promise<SemanticMutationResult> {
    const value = Array.isArray(command.value)
      ? command.value.every((item) => typeof item === 'string')
        ? command.value.join('\n')
        : undefined
      : command.value;
    if (value === undefined)
      return failure('INVALID_OPERATION', 'Brainstorm values must be strings or string arrays.');
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const current = record.project.arenas.Brainstorm.workingState?.payload;
      if (!isRecord(current) || !Array.isArray(current.decisions))
        return candidateFailure('INVALID_OPERATION', 'Brainstorm working state is unavailable.');
      const decision = current.decisions.find(
        (candidate) =>
          isRecord(candidate) &&
          (candidate.id === command.field || candidate.category === command.field),
      );
      if (!isRecord(decision))
        return candidateFailure('TARGET_NOT_FOUND', 'The Brainstorm decision does not exist.');
      const revision = command.expectedWorkingRevision + 1;
      const nextDecisions = current.decisions.map((candidate) => {
        if (!isRecord(candidate) || candidate !== decision) return candidate;
        const status = command.status ?? 'Confirmed';
        if ('label' in candidate || 'lineage' in candidate)
          return {
            ...candidate,
            value,
            status,
            lineage: [
              ...(Array.isArray(candidate.lineage) ? candidate.lineage : []),
              {
                ...(lineageEntry(command, revision, this.options.now()) as object),
                ...previousValue(candidate, value),
              },
            ],
          } as unknown as JsonValue;
        return { ...candidate, value, status: status.toLowerCase() } as unknown as JsonValue;
      });
      const edited = editArenaWorking(
        record.project,
        command.projectId,
        'Brainstorm',
        { ...current, decisions: nextDecisions } as unknown as JsonValue,
        command.expectedWorkingRevision,
        workingOrigin,
        this.options.now(),
      );
      if (!edited.ok) return candidateDomainFailure(edited.error.code, edited.error.message);
      return {
        ok: true,
        project: edited.value.project,
        changed: [{ id: command.field, summary: `Brainstorm decision ${command.field} updated.` }],
      };
    });
  }

  public async updateBrainstormFields(
    command: UpdateBrainstormFieldsCommand,
  ): Promise<SemanticMutationResult<{ readonly notes: readonly string[] }>> {
    const entries = Object.entries(command.changes).flatMap(([field, raw]) => {
      const value = Array.isArray(raw) ? raw.join('\n') : raw;
      return typeof value === 'string' && value.trim().length > 0 ? [[field, value] as const] : [];
    });
    if (entries.length === 0)
      return failure('INVALID_OPERATION', 'A Brainstorm update needs at least one field value.');
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const current = record.project.arenas.Brainstorm.workingState?.payload;
      if (!isRecord(current) || !Array.isArray(current.decisions))
        return candidateFailure('INVALID_OPERATION', 'Brainstorm working state is unavailable.');
      const decisions = current.decisions;
      const updates = new Map(entries);
      const unknown = [...updates.keys()].filter(
        (field) =>
          !decisions.some(
            (candidate) =>
              isRecord(candidate) && (candidate.id === field || candidate.category === field),
          ),
      );
      if (unknown.length > 0)
        return candidateFailure(
          'TARGET_NOT_FOUND',
          `The Brainstorm brief has no field named ${unknown.join(', ')}.`,
        );
      const person = {
        ...personWordsFrom(record.productPal, command.authority.sourceUserInstructionId),
        beside: [...updates.values(), ...planTexts(current)],
      };
      const suggested = new Set<string>(command.suggested ?? []);
      const overwritten = decisions.flatMap((candidate) => {
        if (!isRecord(candidate) || typeof candidate.id !== 'string') return [];
        const next = updates.get(candidate.id) ?? updates.get(String(candidate.category));
        const before = String(candidate.value);
        if (
          next === undefined ||
          next === before ||
          String(candidate.status).toLowerCase() !== 'confirmed'
        )
          return [];
        return suggested.has(candidate.id) || !replaces(person, before, next)
          ? [{ id: candidate.id, before, next }]
          : [];
      });
      if (overwritten.length > 0)
        return candidateFailure(
          'AUTHORITY_REJECTED',
          `The person already confirmed ${overwritten.map(({ id }) => id).join(', ')}. Keep the words, or ask for one line at a time, as your only question: ${questionFor('change', [overwritten[0]!.before, overwritten[0]!.next])} After a yes, send that line alone. The person can also edit it in the plan.`,
        );
      /**
       * A line is the person's when they agreed to it, or wrote all of what it says. Sending an
       * unconfirmed proposal again does not confirm it.
       */
      const standsBehind = (
        candidate: Readonly<Record<string, unknown>>,
        field: string,
        value: string,
      ): boolean => {
        if (candidate.status === 'Proposed' && candidate.value === value)
          return wordsBehind(person, value, undefined) !== null;
        if (suggested.has(field)) return false;
        return (
          saysNowOrAgrees(person, value) || replaces(person, String(candidate.value ?? ''), value)
        );
      };
      const proposed: string[] = [];
      const revision = command.expectedWorkingRevision + 1;
      const nextDecisions = decisions.map((candidate) => {
        if (!isRecord(candidate)) return candidate;
        const field = [...updates.keys()].find(
          (key) => candidate.id === key || candidate.category === key,
        );
        if (field === undefined) return candidate;
        const value = updates.get(field)!;
        const confirmed = standsBehind(candidate, field, value);
        if (!confirmed) proposed.push(field);
        if ('label' in candidate || 'lineage' in candidate)
          return {
            ...candidate,
            value,
            status: confirmed ? 'Confirmed' : 'Proposed',
            lineage: [
              ...(Array.isArray(candidate.lineage) ? candidate.lineage : []),
              {
                ...(lineageEntry(command, revision, this.options.now()) as object),
                authority: confirmed ? 'user' : 'product-pal',
                ...previousValue(candidate, value),
              },
            ],
          } as unknown as JsonValue;
        return {
          ...candidate,
          value,
          status: confirmed ? 'confirmed' : 'exploring',
        } as unknown as JsonValue;
      });
      const edited = editArenaWorking(
        record.project,
        command.projectId,
        'Brainstorm',
        { ...current, decisions: nextDecisions } as unknown as JsonValue,
        command.expectedWorkingRevision,
        workingOrigin,
        this.options.now(),
      );
      if (!edited.ok) return candidateDomainFailure(edited.error.code, edited.error.message);
      return {
        ok: true,
        project: edited.value.project,
        changed: entries.map(([field]) => ({
          id: field,
          summary: `Brainstorm decision ${field} updated.`,
        })),
        ...(proposed.length === 0
          ? {}
          : {
              data: {
                notes: [
                  `Kept as your proposals until the person agrees: ${proposed.join(', ')}. Show them these lines. When they say yes, confirm each with brainstorm_revise.`,
                ],
              },
            }),
      };
    });
  }

  /**
   * Changes the discovery part of the plan. The same path serves the workspace, where the
   * person's own edit is their word, and Product Pal, whose claims are checked against what
   * the person wrote.
   */
  public async recordDiscovery(
    command: RecordDiscoveryCommand,
  ): Promise<SemanticMutationResult<RecordedDiscovery>> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const area = record.project.arenas.Brainstorm;
      const current = area.workingState?.payload;
      if (!isRecord(current) || !Array.isArray(current.decisions))
        return candidateFailure('INVALID_OPERATION', 'Brainstorm working state is unavailable.');
      const at = this.options.now();
      const revision = command.expectedWorkingRevision + 1;
      const planned = planDiscoveryChanges(current, command.request, {
        actor: command.actor,
        person: personWordsFrom(record.productPal, command.authority.sourceUserInstructionId),
        at,
        revision,
        ...(command.authority.sourceUserInstructionId === undefined
          ? {}
          : { instructionReference: command.authority.sourceUserInstructionId }),
      });
      if (!planned.ok) return candidateFailure('INVALID_OPERATION', planned.message);
      const before = readPlanDiscovery(current);
      if (!before.ok) return candidateFailure('INVALID_OPERATION', before.error.message);
      const applied = applyDiscoveryChanges(before.value, planned.changes, {
        lineIds: briefLineIds(current),
        reservedIds: area.acceptedSnapshots.flatMap(({ payload }) => {
          const accepted = readPlanDiscovery(payload);
          return accepted.ok ? (accepted.value?.items ?? []).map(({ id }) => id) : [];
        }),
      });
      if (!applied.ok)
        return candidateFailure(
          'INVALID_OPERATION',
          `Nothing was saved. ${applied.error.message} Correct that and send the whole call again.`,
        );
      const confirmed = new Map(planned.confirmedLines.map((line) => [line.id, line.stamp]));
      const payload = {
        ...current,
        decisions: current.decisions.map((decision) => {
          const agreed =
            isRecord(decision) && typeof decision.id === 'string'
              ? confirmed.get(decision.id)
              : undefined;
          return !isRecord(decision) || agreed === undefined
            ? decision
            : {
                ...decision,
                status: 'Confirmed',
                lineage: [
                  ...(Array.isArray(decision.lineage) ? decision.lineage : []),
                  {
                    ...(lineageEntry(command, revision, at) as object),
                    authority: agreed.authority,
                    ...(agreed.quote === undefined ? {} : { quote: agreed.quote }),
                  },
                ],
              };
        }),
        ...(applied.value.discovery.items.length === 0
          ? {}
          : { discovery: applied.value.discovery }),
      } as unknown as JsonValue;
      const items = new Map(applied.value.discovery.items.map((item) => [item.id, item]));
      const real = applied.value.changed.filter(({ action }) => action !== 'unchanged');
      if (real.length + confirmed.size === 0)
        return candidateFailure(
          'INVALID_OPERATION',
          `Nothing changed: the plan already says this. ${planned.notes.join(' ')}`.trim(),
        );
      const edited = editArenaWorking(
        record.project,
        command.projectId,
        'Brainstorm',
        payload,
        command.expectedWorkingRevision,
        command.actor === 'person' ? 'user-manual' : workingOrigin,
        at,
      );
      if (!edited.ok) return candidateDomainFailure(edited.error.code, edited.error.message);
      return {
        ok: true,
        project: edited.value.project,
        changed: [
          ...real.map(({ id, action }) => ({ id, summary: `${id} ${action}.` })),
          ...[...confirmed.keys()].map((id) => ({ id, summary: `${id} confirmed.` })),
        ],
        data: {
          items: real.map(({ id, action }) => {
            const item = items.get(id)!;
            return {
              id,
              action,
              text: item.content.text,
              standing: DISCOVERY_STANDING[discoveryAuthorityOf(item)],
            };
          }),
          notes: planned.notes,
          readiness: readinessForAgent(payload),
        },
      };
    });
  }

  public async patchSystem(command: PatchSystemCommand): Promise<SemanticMutationResult> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const parsed = parseSystemPayload(
        record.project.arenas.System.workingState?.payload,
        command.projectId,
      );
      if (!parsed.ok) return candidateFailure('INVALID_OPERATION', parsed.error.message);
      const component = parsed.value.components.find(({ id }) => id === command.targetId);
      if (component === undefined)
        return candidateFailure('TARGET_NOT_FOUND', 'The System component does not exist.');
      const boundary =
        command.changes.responsibility ?? command.changes.description ?? component.boundary;
      const element: SystemComponent = {
        ...component,
        ...(command.changes.name === undefined ? {} : { name: command.changes.name }),
        boundary,
        ...(command.changes.technology === undefined
          ? {}
          : { technology: command.changes.technology }),
        ...(command.changes.x === undefined ? {} : { x: command.changes.x }),
        ...(command.changes.y === undefined ? {} : { y: command.changes.y }),
      };
      const operation: SystemOperation = {
        type: 'update-system-element',
        collection: 'components',
        elementId: component.id,
        element,
      };
      return this.commitSystemOperation(record, command, parsed.value, operation);
    });
  }

  /** The person looked at parts the changed plan put in doubt, and they still fit. */
  public async acknowledgeSystemParts(
    command: AcknowledgeSystemPartsCommand,
  ): Promise<SemanticMutationResult> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const parsed = parseSystemPayload(
        record.project.arenas.System.workingState?.payload,
        command.projectId,
      );
      if (!parsed.ok) return candidateFailure('INVALID_OPERATION', parsed.error.message);
      return this.commitSystemOperation(record, command, parsed.value, {
        type: 'acknowledge-system-parts',
        partIds: [...new Set(command.partIds)],
      });
    });
  }

  public async createSystemElement(
    command: CreateSystemElementCommand,
  ): Promise<SemanticMutationResult> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const parsed = parseSystemPayload(
        record.project.arenas.System.workingState?.payload,
        command.projectId,
      );
      if (!parsed.ok) return candidateFailure('INVALID_OPERATION', parsed.error.message);
      const element: SystemComponent = {
        ...command.element,
        capabilityRefs: [],
        brainstormRefs: parsed.value.brainstormAuthority.acceptedDecisions
          .slice(0, 1)
          .map(({ id }) => id),
      };
      return this.commitSystemOperation(record, command, parsed.value, {
        type: 'create-system-element',
        collection: 'components',
        element,
      });
    });
  }

  public async composeSystemArchitecture(
    command: ComposeSystemArchitectureCommand,
  ): Promise<SemanticMutationResult<SystemComposePreview | undefined>> {
    if (command.mode === 'preview') {
      const loaded = await this.canonical.read(command.projectId);
      if (!loaded.ok) return mapCanonicalFailure(loaded.error.code, loaded.error.message);
      const record = loaded.value;
      if (record === null)
        return failure('TARGET_NOT_FOUND', 'The project could not be opened for preview.');
      if (
        command.workspaceFingerprint !== undefined &&
        command.workspaceFingerprint !== canonicalProjectFingerprint(record)
      )
        return failure('FINGERPRINT_MISMATCH', 'The proposal workspace changed.');
      const parsed = systemPayloadForAcceptedBrief(record.project);
      if (!parsed.ok) return failure('INVALID_OPERATION', parsed.error.message);
      const composed = composeSystemArchitecture(parsed.value, command.draft, command.projectId);
      if (!composed.ok) return failure('INVALID_OPERATION', composed.error.message);
      return {
        success: true,
        canonicalRevision: record.project.revision,
        workingRevision: record.project.arenas.System.workingRevision,
        workspaceFingerprint: canonicalProjectFingerprint(record),
        changedArena: 'System',
        historyReference: 'system-compose-preview',
        downstreamInvalidations: [],
        // A preview changes nothing, so it reports no changes and returns the
        // prospective payload for inspection only.
        changed: [],
        data: { mode: 'preview' as const, prospective: composed.value as unknown as JsonValue },
      };
    }
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const parsed = systemPayloadForAcceptedBrief(record.project);
      if (!parsed.ok) return candidateFailure('INVALID_OPERATION', parsed.error.message);
      let editingRecord = record;
      if (
        record.project.activeArena !== 'System' &&
        command.consumeArchitectureProposalId !== undefined
      ) {
        const reopened = reopenArena(
          record.project,
          command.projectId,
          record.project.activeArena,
          'System',
          this.options.now(),
        );
        if (!reopened.ok)
          return candidateDomainFailure(reopened.error.code, reopened.error.message);
        // Reopen and compose are recorded as one canonical change.
        editingRecord = {
          ...record,
          project: { ...reopened.value.project, revision: record.project.revision },
        };
      }
      return this.commitSystemOperation(editingRecord, command, parsed.value, {
        type: 'compose-system-architecture',
        draft: command.draft,
      });
    });
  }

  public async connectSystemNodes(
    command: ConnectSystemNodesCommand,
  ): Promise<SemanticMutationResult> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const parsed = parseSystemPayload(
        record.project.arenas.System.workingState?.payload,
        command.projectId,
      );
      if (!parsed.ok) return candidateFailure('INVALID_OPERATION', parsed.error.message);
      const source = parsed.value.components.find(({ id }) => id === command.sourceId);
      const target = parsed.value.components.find(({ id }) => id === command.targetId);
      if (source === undefined || target === undefined)
        return candidateFailure('TARGET_NOT_FOUND', 'A System connection target does not exist.');
      const relationship = {
        id: `relationship-${safeIdentifierPart(command.commandId)}`,
        name: command.label ?? command.relationship,
        relationshipType: relationshipType(command.relationship),
        from: {
          projectId: command.projectId,
          arena: 'System' as const,
          kind: 'component' as const,
          id: source.id,
        },
        to: {
          projectId: command.projectId,
          arena: 'System' as const,
          kind: 'component' as const,
          id: target.id,
        },
        description: command.relationship,
        brainstormRefs: [...new Set([...source.brainstormRefs, ...target.brainstormRefs])],
      };
      const operation: SystemOperation = { type: 'relate-system-elements', relationship };
      return this.commitSystemOperation(record, command, parsed.value, operation);
    });
  }

  public async removeSystemElement(
    command: RemoveSystemElementCommand,
  ): Promise<SemanticMutationResult> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const parsed = parseSystemPayload(
        record.project.arenas.System.workingState?.payload,
        command.projectId,
      );
      if (!parsed.ok) return candidateFailure('INVALID_OPERATION', parsed.error.message);
      const element = parsed.value.components.find(({ id }) => id === command.targetId);
      if (element === undefined)
        return candidateFailure('TARGET_NOT_FOUND', 'The System component does not exist.');
      const operation: SystemOperation = {
        type: 'remove-system-element',
        collection: 'components',
        elementId: element.id,
      };
      return this.commitSystemOperation(record, command, parsed.value, operation);
    });
  }

  public async createDesignElement(
    command: CreateDesignElementCommand,
  ): Promise<SemanticMutationResult> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const scene = validateDesignScene(
        record.project.arenas.Design.workingState?.payload,
        command.projectId,
      );
      if (!scene.ok) return candidateFailure('INVALID_OPERATION', scene.error.message);
      const parent =
        command.parentId === undefined
          ? undefined
          : scene.value.nodes.find(({ id }) => id === command.parentId);
      if (command.parentId !== undefined && parent === undefined)
        return candidateFailure('TARGET_NOT_FOUND', 'The Design parent node does not exist.');
      const screen =
        parent === undefined
          ? scene.value.screens[0]
          : scene.value.screens.find(({ id }) => id === parent.screenId);
      if (screen === undefined)
        return candidateFailure(
          'INVALID_OPERATION',
          'Design has no screen available for creation.',
        );
      const frame = command.frame ?? {};
      const parentId = parent?.id ?? screen.rootNodeId;
      const nodeId = `node-${safeIdentifierPart(command.commandId)}`;
      if (scene.value.nodes.some(({ id }) => id === nodeId))
        return candidateFailure('CONFLICT', 'The Design command identifier is already in use.');
      const node = {
        id: nodeId,
        screenId: screen.id,
        parentId,
        order: scene.value.nodes.filter(({ parentId: candidate }) => candidate === parentId).length,
        kind: designKind(command.kind),
        x: numberValue(frame.x, 24),
        y: numberValue(frame.y, 24),
        width: numberValue(frame.width, 240),
        height: numberValue(frame.height, 120),
        ...(command.name === undefined ? {} : { label: command.name }),
        ...(command.text === undefined ? {} : { text: command.text }),
        ...(command.action === undefined ? {} : { action: command.action }),
        ...(command.binding === undefined ? {} : { binding: command.binding }),
        ...stylePatch(command.style),
      };
      const mutation: DesignSceneMutation = { type: 'add-node', node };
      const next = applyDesignSceneMutation(scene.value, mutation);
      if (!next.ok) return candidateDomainFailure(next.error.code, next.error.message);
      return this.commitDesignScene(record, command, next.value, nodeId, 'created');
    });
  }

  /**
   * Creates the working state for a downstream arena from the snapshot the
   * person actually accepted.
   *
   * This is deliberately separate from accepting: starting an arena derives
   * editable work from the accepted predecessor, and never accepts anything on
   * the person's behalf. It refuses to run at all unless the predecessor
   * carries a genuine accepted snapshot, so no seeded or fabricated authority
   * can stand in for the real thing. The derived artifact records the exact
   * accepted snapshot id it came from, which is what later lets a changed
   * upstream mark this work stale rather than silently replace it.
   */
  public async startArena(command: StartArenaCommand): Promise<SemanticMutationResult> {
    return this.commitSemanticCommand(command, command.arena, command, (record) =>
      this.prepareArenaStart(record.project, command.arena, this.options.now()),
    );
  }

  public prepareArenaStart(
    project: ProductProject,
    arena: StartableArena,
    now: string,
  ): Candidate<never> {
    const predecessor = predecessorArena(arena);
    if (predecessor === null)
      return candidateFailure('INVALID_OPERATION', `${arena} has no predecessor arena.`);
    const area = project.arenas[arena];
    if (area.workingState !== null)
      return candidateFailure('CONFLICT', `${arena} has already been started.`);
    const accepted = currentAcceptedSnapshot(project, predecessor);
    if (accepted === null)
      return candidateFailure(
        'INVALID_OPERATION',
        `Accept ${predecessor} before starting ${arena}.`,
      );
    const derived = this.derivedWorkingPayload(project, arena, accepted);
    if (!derived.ok) return candidateFailure(derived.error.code, derived.error.message);
    const edited = editArenaWorking(
      project,
      project.projectId,
      arena,
      derived.value,
      area.workingRevision,
      workingOrigin,
      now,
    );
    if (!edited.ok) return candidateDomainFailure(edited.error.code, edited.error.message);
    return {
      ok: true,
      project: edited.value.project,
      changed: [{ id: accepted.id, summary: `${arena} started from ${accepted.id}.` }],
    };
  }

  /** Derives one arena's opening working payload from its accepted upstream. */
  private derivedWorkingPayload(
    project: ProductProject,
    arena: StartableArena,
    accepted: { readonly id: string; readonly payload: JsonValue },
  ):
    | { readonly ok: true; readonly value: JsonValue }
    | {
        readonly ok: false;
        readonly error: { readonly code: 'INVALID_OPERATION'; readonly message: string };
      } {
    const projectId = project.projectId;
    const invalid = (message: string) =>
      ({ ok: false, error: { code: 'INVALID_OPERATION' as const, message } }) as const;
    if (arena === 'System') {
      const payload = createSystemPayloadFromBrainstorm(projectId, accepted as never);
      return payload.ok
        ? { ok: true, value: systemPayloadAsJson(payload.value) }
        : invalid(payload.error.message);
    }
    if (arena === 'Design')
      return {
        ok: true,
        value: createDesignSceneArtifact(
          projectId,
          accepted.id,
          designContextFromSystem(accepted.payload),
        ) as unknown as JsonValue,
      };
    const design = validateDesignScene(accepted.payload, projectId);
    if (!design.ok) return invalid(design.error.message);
    const spec = acceptedImplementationSpec(project, accepted.id, design.value);
    if (!spec.ok) return invalid(spec.message);
    if (spec.value !== null) {
      const artifact = createFullstackProductArtifact(spec.value, design.value);
      const valid = validateProductPrototype(artifact, projectId);
      return valid.ok
        ? { ok: true, value: artifact as unknown as JsonValue }
        : invalid(valid.error.message);
    }
    return {
      ok: true,
      value: createProductPrototypeArtifact(
        projectId,
        accepted.id,
        design.value,
      ) as unknown as JsonValue,
    };
  }

  /**
   * Rebuilds generated source after the accepted architecture or design changed.
   *
   * Files nobody edited follow the new contract. Edited files are kept exactly as
   * they are, and any the new contract also changed are returned as conflicts for
   * the person to review -- nothing is overwritten silently.
   */
  public async regenerateProduct(
    command: RegenerateProductCommand,
  ): Promise<SemanticMutationResult<ProductRegeneration>> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const project = record.project;
      const area = project.arenas.Product;
      const working = validateProductPrototype(area.workingState?.payload, project.projectId);
      if (!working.ok) return candidateFailure('INVALID_OPERATION', working.error.message);
      const accepted = currentAcceptedSnapshot(project, 'Design');
      if (accepted === null)
        return candidateFailure('INVALID_OPERATION', 'Accept Design before regenerating the app.');
      const design = validateDesignScene(accepted.payload, project.projectId);
      if (!design.ok) return candidateFailure('INVALID_OPERATION', design.error.message);
      const spec = acceptedImplementationSpec(project, accepted.id, design.value);
      if (!spec.ok) return candidateFailure('INVALID_OPERATION', spec.message);
      if (spec.value === null)
        return candidateFailure(
          'INVALID_OPERATION',
          'The accepted architecture has no data model, so there is no full-stack app to regenerate.',
        );
      const previous = working.value.implementation;
      const next = createFullstackProductArtifact(spec.value, design.value);
      const base =
        previous === undefined
          ? createProductPrototypeArtifact(
              project.projectId,
              working.value.upstreamDesignSnapshotId,
              acceptedDesignById(project, working.value.upstreamDesignSnapshotId),
            ).source
          : regeneratedBase(project, previous);
      if (base === undefined)
        return candidateFailure(
          'INVALID_OPERATION',
          'The design this app was generated from is no longer available, so edits cannot be told apart from generated code.',
        );
      const current = working.value.source;
      // A file still marked as generated was never edited, whatever today's generator would
      // have written for it. Rebuilding is only needed to judge the edited ones.
      const untouched = new Map(
        (current?.files ?? [])
          .filter(({ origin }) => origin === 'materialized')
          .map((file) => [file.path, file]),
      );
      const reconciled = reconcileGeneratedSource({
        current: current?.files ?? [],
        base: [...base.files.filter(({ path }) => !untouched.has(path)), ...untouched.values()],
        next: next.source!.files,
      });
      // An earlier version of this product wrote the files nobody edited otherwise than this one
      // would. What it wrote of an edited file is not known, so the person has to look at each.
      const written = new Map(base.files.map((file) => [file.path, file.content]));
      const byEarlier = [...untouched.values()].some(
        ({ path, content }) => written.has(path) && written.get(path) !== content,
      );
      const wanted = new Set(next.source!.files.map(({ path }) => path));
      const conflicts = byEarlier
        ? reconciled.entries
            .filter(
              ({ path, outcome }) =>
                outcome === 'conflict' || (outcome === 'kept-edited' && wanted.has(path)),
            )
            .map(({ path }) => path)
        : reconciled.conflicts;
      // The same plan gives other files when a newer version of this product generates them.
      const contents = (files: readonly { readonly path: string; readonly content: string }[]) =>
        new Map(files.map(({ path, content }) => [path, content]));
      const [now, then] = [contents(reconciled.files), contents(current?.files ?? [])];
      if (
        previous?.specFingerprint === spec.value.specFingerprint &&
        now.size === then.size &&
        [...now].every(([path, content]) => then.get(path) === content)
      )
        return candidateFailure('CONFLICT', 'The app already matches the accepted architecture.');
      const source = {
        ...next.source!,
        files: reconciled.files,
        revision: (current?.revision ?? 0) + 1,
      };
      const manifest = reconciled.files.find(({ path }) => path === 'package.json');
      const artifact = {
        ...next,
        source:
          manifest === undefined ? source : { ...source, ...manifestFields(manifest.content) },
      };
      const valid = validateProductPrototype(artifact, project.projectId);
      if (!valid.ok) return candidateFailure('INVALID_OPERATION', valid.error.message);
      const edited = editArenaWorking(
        project,
        project.projectId,
        'Product',
        artifact as unknown as JsonValue,
        command.expectedWorkingRevision,
        workingOrigin,
        this.options.now(),
      );
      if (!edited.ok) return candidateDomainFailure(edited.error.code, edited.error.message);
      return {
        ok: true,
        project: edited.value.project,
        changed: reconciled.entries.map(({ path, outcome }) => ({ id: path, summary: outcome })),
        data: {
          specFingerprint: spec.value.specFingerprint,
          entries: reconciled.entries.map((entry) =>
            conflicts.includes(entry.path) ? { ...entry, outcome: 'conflict' as const } : entry,
          ),
          conflicts,
        },
      };
    });
  }

  /** Adds a whole artboard, so a product can own more than one screen. */
  public async createDesignScreen(
    command: CreateDesignScreenCommand,
  ): Promise<SemanticMutationResult> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const scene = validateDesignScene(
        record.project.arenas.Design.workingState?.payload,
        command.projectId,
      );
      if (!scene.ok) return candidateFailure('INVALID_OPERATION', scene.error.message);
      const part = safeIdentifierPart(command.commandId);
      const screenId = `screen-${part}`;
      const rootNodeId = `node-${part}-root`;
      if (scene.value.screens.some(({ id }) => id === screenId))
        return candidateFailure('CONFLICT', 'The Design command identifier is already in use.');
      if (scene.value.screens.some(({ route }) => route === command.route))
        return candidateFailure('CONFLICT', 'That Design route is already in use.');
      const next = applyDesignSceneMutation(scene.value, {
        type: 'add-screen',
        screen: { id: screenId, name: command.name, route: command.route, rootNodeId },
        rootNode: {
          id: rootNodeId,
          screenId,
          parentId: null,
          order: 0,
          kind: 'Screen',
          x: 0,
          y: 0,
          width: 1024,
          height: 768,
          label: command.name,
          backgroundColor: '#0d0f11',
          layout: 'free',
        },
      });
      if (!next.ok) return candidateDomainFailure(next.error.code, next.error.message);
      return this.commitDesignScene(record, command, next.value, screenId, 'created');
    });
  }

  public async patchDesignElement(
    command: PatchDesignElementCommand,
  ): Promise<SemanticMutationResult> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const scene = validateDesignScene(
        record.project.arenas.Design.workingState?.payload,
        command.projectId,
      );
      if (!scene.ok) return candidateFailure('INVALID_OPERATION', scene.error.message);
      const screen = scene.value.screens.find(({ id }) => id === command.targetId);
      const node = scene.value.nodes.find(({ id }) => id === command.targetId);
      if (screen === undefined && node === undefined)
        return candidateFailure('TARGET_NOT_FOUND', 'The Design target does not exist.');
      if (screen !== undefined) {
        const patch = command.changes.name === undefined ? {} : { name: command.changes.name };
        if (Object.keys(patch).length === 0)
          return candidateFailure('INVALID_OPERATION', 'The Design screen patch is empty.');
        const next = applyDesignSceneMutation(scene.value, {
          type: 'update-screen',
          screenId: screen.id,
          patch,
        });
        if (!next.ok) return candidateDomainFailure(next.error.code, next.error.message);
        return this.commitDesignScene(record, command, next.value, screen.id, 'updated');
      }
      const patch = {
        ...(command.changes.name === undefined ? {} : { label: command.changes.name }),
        ...(command.changes.text === undefined ? {} : { text: command.changes.text }),
        ...(command.changes.x === undefined ? {} : { x: command.changes.x }),
        ...(command.changes.y === undefined ? {} : { y: command.changes.y }),
        ...(command.changes.width === undefined ? {} : { width: command.changes.width }),
        ...(command.changes.height === undefined ? {} : { height: command.changes.height }),
        ...(command.changes.opacity === undefined ? {} : { opacity: command.changes.opacity }),
        ...(command.changes.visible === undefined ? {} : { visible: command.changes.visible }),
        ...(command.changes.action === undefined ? {} : { action: command.changes.action }),
        ...(command.changes.binding === undefined ? {} : { binding: command.changes.binding }),
        ...stylePatch(command.changes.style),
      };
      if (Object.keys(patch).length === 0)
        return candidateFailure('INVALID_OPERATION', 'The Design node patch is empty.');
      const next = applyDesignSceneMutation(scene.value, {
        type: 'update-node',
        nodeId: node!.id,
        patch,
      });
      if (!next.ok) return candidateDomainFailure(next.error.code, next.error.message);
      return this.commitDesignScene(record, command, next.value, node!.id, 'updated');
    });
  }

  public async removeDesignElement(
    command: RemoveDesignElementCommand,
  ): Promise<SemanticMutationResult> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const scene = validateDesignScene(
        record.project.arenas.Design.workingState?.payload,
        command.projectId,
      );
      if (!scene.ok) return candidateFailure('INVALID_OPERATION', scene.error.message);
      if (!scene.value.nodes.some(({ id }) => id === command.targetId))
        return candidateFailure('TARGET_NOT_FOUND', 'The Design node does not exist.');
      const next = applyDesignSceneMutation(scene.value, {
        type: 'remove-node',
        nodeId: command.targetId,
      });
      if (!next.ok) return candidateDomainFailure(next.error.code, next.error.message);
      return this.commitDesignScene(record, command, next.value, command.targetId, 'removed');
    });
  }

  public async configureExport(
    command: ConfigureExportCommand,
  ): Promise<SemanticMutationResult<ExportPackage>> {
    return this.commitSemanticCommand(command, command.arena, command, (record) => {
      const brainstorm = currentAcceptedSnapshot(record.project, 'Brainstorm');
      if (brainstorm === null)
        return candidateFailure('CONFLICT', 'An accepted Brainstorm snapshot is required.');
      const inputs: ExportSnapshotInput[] = [];
      for (const arena of ['Brainstorm', 'System', 'Design', 'Product'] as const) {
        const snapshot = currentAcceptedSnapshot(record.project, arena);
        if (snapshot === null)
          return candidateFailure('CONFLICT', `An accepted ${arena} snapshot is required.`);
        inputs.push({
          id: snapshot.id,
          projectId: snapshot.projectId,
          arena: arena.toLowerCase() as ExportSnapshotInput['arena'],
          payload: (arena === 'Brainstorm' ? withoutConversation : (same: JsonValue) => same)(
            acceptedExportPayload(
              command.projectId,
              arena.toLowerCase() as ExportSnapshotInput['arena'],
              snapshot.id,
              snapshot.payload,
              brainstorm.id,
            ),
          ),
          sourceRevision: snapshot.sourceWorkingRevision,
        });
      }
      const exported = this.exportService.create(
        command.projectId,
        inputs,
        true,
        command.materializationProfile,
      );
      if (!exported.ok) return candidateFailure('INVALID_OPERATION', exported.error.message);
      const edited = editArenaWorking(
        record.project,
        command.projectId,
        'Export',
        exported.data.artifact as unknown as JsonValue,
        command.expectedWorkingRevision,
        workingOrigin,
        this.options.now(),
      );
      if (!edited.ok) return candidateDomainFailure(edited.error.code, edited.error.message);
      return {
        ok: true,
        project: edited.value.project,
        changed: [{ id: 'Export', summary: 'Export package configuration prepared.' }],
        data: exported.data,
      };
    });
  }

  public async inspectWorkspace(
    query: SemanticWorkspaceQuery,
  ): Promise<SemanticQueryResult<SemanticWorkspaceView>> {
    const loaded = await this.canonical.read(query.projectId);
    if (!loaded.ok) return mapCanonicalFailure(loaded.error.code, loaded.error.message);
    if (loaded.value === null) return failure('TARGET_NOT_FOUND', 'The project does not exist.');
    const record = loaded.value;
    const arena = record.project.arenas[query.arena];
    return {
      success: true,
      canonicalRevision: record.project.revision,
      workingRevision: arena.workingRevision,
      workspaceFingerprint: canonicalProjectFingerprint(record),
      data: {
        projectId: query.projectId,
        activeArena: record.project.activeArena,
        canonicalRevision: record.project.revision,
        workingRevision: arena.workingRevision,
        artifact: arena.workingState?.payload ?? null,
      },
    };
  }

  public async inspectSelection(
    query: SemanticSelectionQuery,
  ): Promise<SemanticQueryResult<SemanticSelectionView>> {
    const workspace = await this.inspectWorkspace(query);
    if (!workspace.success) return workspace;
    const selection = findById(workspace.data.artifact, query.targetId);
    if (selection === null)
      return failure('TARGET_NOT_FOUND', 'The selected target does not exist.');
    return {
      ...workspace,
      data: { ...workspace.data, selection },
    };
  }

  private commitSystemOperation(
    record: CanonicalProjectRecord,
    command: SemanticCommandContext,
    payload: Parameters<typeof applySystemOperation>[0] extends infer P ? P : never,
    operation: SystemOperation,
  ): Candidate<undefined> {
    const parsed = applySystemOperation(payload, operation, {
      projectId: command.projectId,
      changeId: command.commandId,
      revision: command.expectedWorkingRevision + 1,
      origin: workingOrigin,
      ...(command.authority.sourceUserInstructionId === undefined
        ? {}
        : { instructionReference: command.authority.sourceUserInstructionId }),
      at: this.options.now(),
    });
    if (!parsed.ok) return candidateDomainFailure(parsed.error.code, parsed.error.message);
    const edited = editArenaWorking(
      record.project,
      command.projectId,
      'System',
      parsed.value as unknown as JsonValue,
      command.expectedWorkingRevision,
      workingOrigin,
      this.options.now(),
    );
    if (!edited.ok) return candidateDomainFailure(edited.error.code, edited.error.message);
    return {
      ok: true,
      project: edited.value.project,
      changed: [{ id: operation.type, summary: `System ${operation.type} applied.` }],
    };
  }

  private commitDesignScene(
    record: CanonicalProjectRecord,
    command: SemanticCommandContext,
    scene: DesignSceneArtifactV1,
    targetId: string,
    verb: string,
  ): Candidate<undefined> {
    const edited = editArenaWorking(
      record.project,
      command.projectId,
      'Design',
      scene as unknown as JsonValue,
      command.expectedWorkingRevision,
      workingOrigin,
      this.options.now(),
    );
    if (!edited.ok) return candidateDomainFailure(edited.error.code, edited.error.message);
    return {
      ok: true,
      project: edited.value.project,
      changed: [{ id: targetId, summary: `Design element ${verb}.` }],
    };
  }

  private withProjectCommandLock = async <T>(
    projectId: string,
    work: () => Promise<T>,
  ): Promise<T> => {
    const previous = this.projectCommandQueues.get(projectId);
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.projectCommandQueues.set(projectId, current);
    if (previous !== undefined) await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.projectCommandQueues.get(projectId) === current)
        this.projectCommandQueues.delete(projectId);
    }
  };

  private async commitSemanticCommand<T>(
    command: SemanticCommandContext,
    arena: Arena,
    input: unknown,
    build: (record: CanonicalProjectRecord) => Candidate<T>,
  ): Promise<SemanticMutationResult<T>> {
    const contextFailure = isMutationContext(command);
    if (contextFailure !== null) return contextFailure;
    const commandFingerprint = sha256CanonicalJson(semanticCommandInput(input));
    if (!commandFingerprint.ok)
      return failure('INVALID_OPERATION', 'The command is not canonical JSON.');
    return this.withProjectCommandLock(command.projectId, () =>
      this.commitSemanticCommandUnlocked(command, arena, commandFingerprint.value, build),
    );
  }

  private async commitSemanticCommandUnlocked<T>(
    command: SemanticCommandContext,
    arena: Arena,
    commandFingerprint: string,
    build: (record: CanonicalProjectRecord) => Candidate<T>,
  ): Promise<SemanticMutationResult<T>> {
    const prior = this.idempotency.get(command.idempotencyKey);
    if (prior !== undefined) {
      if (prior.fingerprint !== commandFingerprint)
        return failure('CONFLICT', 'The idempotency key has conflicting command input.');
      return prior.result as SemanticMutationResult<T>;
    }
    const loaded = await this.canonical.read(command.projectId);
    if (!loaded.ok) return mapCanonicalFailure(loaded.error.code, loaded.error.message);
    if (loaded.value === null) return failure('TARGET_NOT_FOUND', 'The project does not exist.');
    const current = loaded.value;
    const durablePrior = current.commandReceipts?.find(
      (receipt) => receipt.idempotencyKey === command.idempotencyKey,
    );
    if (durablePrior !== undefined) {
      if (durablePrior.fingerprint !== commandFingerprint)
        return failure('CONFLICT', 'The idempotency key has conflicting command input.');
      const replay = semanticResultFromReceipt(durablePrior.result);
      return replay === null
        ? failure('CONFLICT', 'The durable command receipt is invalid.')
        : (replay as SemanticMutationResult<T>);
    }
    if (command.workspaceFingerprint !== undefined) {
      const currentFingerprint = canonicalProjectFingerprint(current);
      if (currentFingerprint !== command.workspaceFingerprint)
        return failure('FINGERPRINT_MISMATCH', 'The command workspace fingerprint is stale.');
    }
    const pendingApproval =
      command.consumeArchitectureProposalId !== undefined &&
      current.pendingArchitectureProposal?.id === command.consumeArchitectureProposalId;
    if (command.consumeArchitectureProposalId !== undefined && !pendingApproval)
      return failure('CONFLICT', 'The architecture proposal is no longer pending.');
    const reopenDesign =
      arena === 'Design' &&
      command.reopenDesignForEdit === true &&
      command.authority.classification === 'user-directed' &&
      !!command.authority.sourceUserInstructionId &&
      command.workspaceFingerprint !== undefined &&
      ARENAS.indexOf(current.project.activeArena) > ARENAS.indexOf(arena);
    if (
      current.project.activeArena !== arena &&
      !(arena === 'System' && pendingApproval) &&
      !reopenDesign
    )
      return failure('CONFLICT', `The ${arena} arena is not currently editable.`);
    if (current.project.arenas[arena].workingRevision !== command.expectedWorkingRevision)
      return failure('STALE_REVISION', 'The semantic command targets a stale working revision.');
    let editing = current;
    if (reopenDesign) {
      const reopened = reopenArena(
        current.project,
        command.projectId,
        current.project.activeArena,
        arena,
        this.options.now(),
      );
      if (!reopened.ok) return failure('CONFLICT', reopened.error.message);
      // A rejected edit must leave both the active arena and downstream review untouched.
      editing = {
        ...current,
        project: { ...reopened.value.project, revision: current.project.revision },
      };
    }
    const candidate = build(editing);
    if (!candidate.ok) return failure(candidate.error.code, candidate.error.message);
    if (candidate.project.revision !== current.project.revision + 1)
      return failure('CONFLICT', 'A semantic command must advance the canonical revision once.');
    const historyReference = `semantic:${command.commandId}`;
    const historyEntry: JsonValue = {
      type: 'semantic-application-command',
      reference: historyReference,
      commandId: command.commandId,
      arena,
      canonicalRevision: candidate.project.revision,
      workingRevision: candidate.project.arenas[arena].workingRevision,
      authority: command.authority.classification,
      ...(reopenDesign ? { reopenedFrom: current.project.activeArena } : {}),
    };
    const projectedRecord: CanonicalProjectRecord = {
      project: candidate.project,
      artifacts: current.artifacts,
      history: [...current.history, historyEntry],
      ...(current.productPal === undefined ? {} : { productPal: current.productPal }),
    };
    const projectedResult: SemanticMutationSuccess<T> = {
      success: true,
      canonicalRevision: candidate.project.revision,
      workingRevision: candidate.project.arenas[arena].workingRevision,
      workspaceFingerprint: canonicalProjectFingerprint(projectedRecord),
      changedArena: arena,
      historyReference,
      downstreamInvalidations: ARENAS.filter(
        (candidateArena) => candidate.project.arenas[candidateArena].downstreamStatus !== 'current',
      ),
      changed: candidate.changed,
      ...(candidate.data === undefined ? {} : { data: candidate.data }),
    };
    const commandReceipt: CanonicalCommandReceipt = {
      idempotencyKey: command.idempotencyKey,
      fingerprint: commandFingerprint,
      result: projectedResult as unknown as JsonValue,
    };
    const committed = await this.canonical.commit({
      projectId: command.projectId,
      project: candidate.project,
      artifacts: current.artifacts,
      history: [...current.history, historyEntry],
      baseRevision: current.project.revision,
      baseFingerprint: canonicalProjectFingerprint(current),
      expectedRevision: candidate.project.revision,
      commandReceipt,
      ...(command.consumeArchitectureProposalId === undefined
        ? {}
        : {
            consumeArchitectureProposalId: command.consumeArchitectureProposalId,
          }),
    });
    if (!committed.ok) {
      if (committed.error.code === 'STALE_PROJECT_REVISION') {
        const reconciled = await this.canonical.read(command.projectId);
        const prior = reconciled.ok
          ? reconciled.value?.commandReceipts?.find(
              (receipt) => receipt.idempotencyKey === command.idempotencyKey,
            )
          : undefined;
        if (prior !== undefined && prior.fingerprint === commandFingerprint) {
          const replay = semanticResultFromReceipt(prior.result);
          if (replay !== null) return replay as SemanticMutationResult<T>;
        }
      }
      return mapCanonicalFailure(committed.error.code, committed.error.message);
    }
    const finalRecord = committed.value.record;
    const result: SemanticMutationSuccess<T> = {
      success: true,
      canonicalRevision: committed.value.canonicalRevision,
      workingRevision: finalRecord.project.arenas[arena].workingRevision,
      workspaceFingerprint: canonicalProjectFingerprint(finalRecord),
      changedArena: arena,
      historyReference,
      downstreamInvalidations: ARENAS.filter(
        (candidateArena) =>
          finalRecord.project.arenas[candidateArena].downstreamStatus !== 'current',
      ),
      changed: candidate.changed,
      ...(candidate.data === undefined ? {} : { data: candidate.data }),
    };
    this.idempotency.set(command.idempotencyKey, {
      fingerprint: commandFingerprint,
      result,
    });
    return result;
  }
}
