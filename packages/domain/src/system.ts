import {
  currentAcceptedSnapshot,
  type AcceptedSnapshot,
  type JsonValue,
  type ProductProject,
  type WorkingChangeOrigin,
} from './model';
import { acceptedDiscovery, changedDecisions } from './plan-authority';
import {
  DISCOVERY_AUTHORITIES,
  REQUIREMENT_PRIORITIES,
  REQUIREMENT_TYPES,
  type DiscoveryAuthority,
  type RequirementPriority,
  type RequirementType,
} from './product-discovery';
// Composition lives in its own module because it is large; the cycle between the
// two is type-level plus a call inside `applySystemOperation`, never evaluated at
// module load.
import { composeSystemArchitecture, type SystemArchitectureDraft } from './system-composition';
import { parseSystemDataModel, type SystemDataModel } from './system-data-model';

export const SYSTEM_COLLECTIONS = [
  'actors',
  'responsibilities',
  'capabilities',
  'components',
  'relationships',
  'flows',
  'rules',
  'stateModels',
  'constraints',
  'failureModes',
] as const;

export type SystemCollection = (typeof SYSTEM_COLLECTIONS)[number];
export type SystemReferenceKind = 'actor' | 'capability' | 'component' | 'rule' | 'state-model';
export const SYSTEM_COMPONENT_KINDS = [
  'Client',
  'Service',
  'API',
  'Database',
  'Auth',
  'Worker',
  'Queue',
  'Storage',
  'ExternalService',
  'Boundary',
] as const;
export type SystemComponentKind = (typeof SYSTEM_COMPONENT_KINDS)[number];

export interface SystemReference {
  readonly projectId: string;
  readonly arena: 'System';
  readonly kind: SystemReferenceKind;
  readonly id: string;
}

interface TracedElement {
  readonly id: string;
  readonly name: string;
  readonly brainstormRefs: readonly string[];
}

export interface SystemActor extends TracedElement {
  readonly summary: string;
}

export interface SystemResponsibility extends TracedElement {
  readonly description: string;
  readonly owner: SystemReference;
  readonly capabilityRefs: readonly SystemReference[];
}

export interface SystemCapability extends TracedElement {
  readonly outcome: string;
  readonly componentRefs: readonly SystemReference[];
}

export interface SystemComponent extends TracedElement {
  readonly boundary: string;
  readonly capabilityRefs: readonly SystemReference[];
  readonly kind?: SystemComponentKind;
  readonly technology?: string;
  readonly x?: number;
  readonly y?: number;
  readonly endpoints?: readonly string[];
}

export interface SystemRelationship extends TracedElement {
  readonly relationshipType:
    | 'collaboration'
    | 'dependency'
    | 'ownership'
    | 'request'
    | 'data'
    | 'event';
  readonly from: SystemReference;
  readonly to: SystemReference;
  readonly description: string;
}

export interface SystemFlowStep {
  readonly id: string;
  readonly from: SystemReference;
  readonly to: SystemReference;
  readonly description: string;
}

export interface SystemFlow extends TracedElement {
  readonly flowType: 'information' | 'control';
  readonly steps: readonly SystemFlowStep[];
}

/** Prose that something generated can enforce. */
export interface EnforceableElement extends TracedElement {
  /** Rules of the data model, as `entity.rule_id`, or `access`. Without it this stays prose. */
  readonly enforcedBy?: readonly string[];
}

export interface SystemRule extends EnforceableElement {
  readonly condition: string;
  readonly effect: string;
  readonly appliesTo: readonly SystemReference[];
}

export interface SystemState {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

export interface SystemStateTransition {
  readonly id: string;
  readonly fromStateId: string;
  readonly toStateId: string;
  readonly trigger: string;
  readonly ruleRefs: readonly SystemReference[];
}

export interface SystemStateModel extends TracedElement {
  readonly subject: SystemReference;
  readonly states: readonly SystemState[];
  readonly initialStateId: string;
  readonly transitions: readonly SystemStateTransition[];
}

export interface SystemConstraint extends EnforceableElement {
  readonly description: string;
  readonly appliesTo: readonly SystemReference[];
}

export interface SystemFailureMode extends EnforceableElement {
  readonly description: string;
  readonly affectedComponentRefs: readonly SystemReference[];
  readonly mitigations: readonly string[];
  readonly detection: string;
}

export interface SystemUnresolvedItem {
  readonly id: string;
  readonly summary: string;
  readonly source: 'brainstorm' | 'system';
  readonly carryForward: boolean;
  readonly brainstormRefs: readonly string[];
}

export interface SystemContradiction {
  readonly id: string;
  readonly summary: string;
  readonly severity: 'warning' | 'blocking';
  readonly acknowledged: boolean;
  readonly brainstormRefs: readonly string[];
}

export interface SystemLineageEntry {
  readonly changeId: string;
  readonly revision: number;
  readonly origin: WorkingChangeOrigin;
  readonly operationType: SystemOperation['type'];
  readonly targetId?: string;
  readonly instructionReference?: string;
  readonly suggestionId?: string;
  readonly at: string;
}

/** What an accepted requirement carries beyond its text. */
export interface AcceptedRequirementDetail {
  readonly version: number;
  readonly type: RequirementType;
  readonly priority: RequirementPriority;
  readonly authority: DiscoveryAuthority;
  readonly criteria: readonly {
    readonly id: string;
    readonly version: number;
    readonly text: string;
    readonly priority: RequirementPriority;
  }[];
}

/** One thing the person accepted: a brief line, a confirmed decision, or an MVP requirement. */
export interface AcceptedDecision {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  /** In the accepted snapshot. Who first said it is `requirement.authority`. */
  readonly status: 'Confirmed';
  readonly requirement?: AcceptedRequirementDetail;
}

export interface BrainstormAuthorityTransfer {
  readonly snapshotId: string;
  readonly sourceWorkingRevision: number;
  readonly acceptedDecisions: readonly AcceptedDecision[];
  readonly carriedUnresolvedItems: readonly string[];
  /** Requirements kept for later or ruled out, so nobody designs for them by mistake. */
  readonly deferredRequirements?: readonly {
    readonly id: string;
    readonly version: number;
    readonly text: string;
    readonly scope: 'later' | 'out';
  }[];
}

/** One System part whose accepted requirement changed after the part was designed. */
export interface StaleSystemPart {
  /** An element id, the name of a data model entity, or `access-rules` for who may do what. */
  readonly partId: string;
  readonly partName: string;
  readonly partKind: SystemCollection | 'entities' | 'access';
  readonly requirementId: string;
  readonly change: 'revised' | 'removed';
}

export interface SystemPayloadV1 {
  readonly schemaVersion: 1;
  readonly brainstormAuthority: BrainstormAuthorityTransfer;
  readonly actors: readonly SystemActor[];
  readonly responsibilities: readonly SystemResponsibility[];
  readonly capabilities: readonly SystemCapability[];
  readonly components: readonly SystemComponent[];
  readonly relationships: readonly SystemRelationship[];
  readonly flows: readonly SystemFlow[];
  readonly rules: readonly SystemRule[];
  readonly stateModels: readonly SystemStateModel[];
  readonly constraints: readonly SystemConstraint[];
  readonly failureModes: readonly SystemFailureMode[];
  readonly unresolvedItems: readonly SystemUnresolvedItem[];
  readonly contradictions: readonly SystemContradiction[];
  readonly lineage: readonly SystemLineageEntry[];
  /** The executable model. Optional so every V1 payload parses unchanged. */
  readonly dataModel?: SystemDataModel;
  /** Parts to look at again since the plan changed. Absent when there are none. */
  readonly staleParts?: readonly StaleSystemPart[];
}

export type SystemElementByCollection = {
  readonly actors: SystemActor;
  readonly responsibilities: SystemResponsibility;
  readonly capabilities: SystemCapability;
  readonly components: SystemComponent;
  readonly relationships: SystemRelationship;
  readonly flows: SystemFlow;
  readonly rules: SystemRule;
  readonly stateModels: SystemStateModel;
  readonly constraints: SystemConstraint;
  readonly failureModes: SystemFailureMode;
};

export type AnySystemElement = SystemElementByCollection[SystemCollection];

export type SystemOperation =
  | {
      readonly type: 'create-system-element';
      readonly collection: SystemCollection;
      readonly element: AnySystemElement;
    }
  | {
      readonly type: 'update-system-element';
      readonly collection: SystemCollection;
      readonly elementId: string;
      readonly element: AnySystemElement;
    }
  | {
      readonly type: 'remove-system-element';
      readonly collection: SystemCollection;
      readonly elementId: string;
    }
  | {
      readonly type: 'relate-system-elements';
      readonly relationship: SystemRelationship;
    }
  | {
      /**
       * Replaces the architecture collections wholesale from a proposed draft.
       *
       * The draft carries no identifiers: composition mints them. This is the
       * operation Product Pal uses to lay down a first architecture derived from
       * the accepted Brainstorm brief, and it is governed exactly like any other
       * System operation.
       */
      readonly type: 'compose-system-architecture';
      readonly draft: SystemArchitectureDraft;
    }
  | {
      /** The person looked at these stale parts and they still fit the changed plan. */
      readonly type: 'acknowledge-system-parts';
      readonly partIds: readonly string[];
    };

export interface ExplainSystemElementRequest {
  readonly type: 'explain-system-element';
  readonly collection: SystemCollection;
  readonly elementId: string;
}

export interface SystemLineageContext {
  readonly projectId: string;
  readonly changeId: string;
  readonly revision: number;
  readonly origin: WorkingChangeOrigin;
  readonly instructionReference?: string;
  readonly suggestionId?: string;
  readonly at: string;
}

export type SystemErrorCode =
  | 'INVALID_SYSTEM_PAYLOAD'
  | 'INVALID_SYSTEM_OPERATION'
  | 'INVALID_SYSTEM_IDENTIFIER'
  | 'DUPLICATE_SYSTEM_IDENTIFIER'
  | 'UNKNOWN_SYSTEM_ELEMENT'
  | 'DANGLING_SYSTEM_REFERENCE'
  | 'CROSS_PROJECT_REFERENCE'
  | 'CROSS_ARENA_REFERENCE'
  | 'REFERENCE_KIND_MISMATCH'
  | 'SYSTEM_ELEMENT_REFERENCED'
  | 'BRAINSTORM_AUTHORITY_MISMATCH'
  | 'SYSTEM_NOT_READY';

export type SystemResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly error: { readonly code: SystemErrorCode; readonly message: string };
    };

const ok = <T>(value: T): SystemResult<T> => ({ ok: true, value });
const fail = (code: SystemErrorCode, message: string): SystemResult<never> => ({
  ok: false,
  error: { code, message },
});
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key)) &&
  keys.every((key) => Object.hasOwn(value, key));
const exactOptional = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): boolean =>
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 500;
export const isSystemIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 64 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(value);
const revision = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const stringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every(text) && new Set(value).size === value.length;

const isReference = (value: unknown): value is SystemReference =>
  record(value) &&
  exact(value, ['projectId', 'arena', 'kind', 'id']) &&
  text(value.projectId) &&
  text(value.arena) &&
  ['actor', 'capability', 'component', 'rule', 'state-model'].includes(String(value.kind)) &&
  isSystemIdentifier(value.id);

const refs = (value: unknown): value is readonly SystemReference[] =>
  Array.isArray(value) &&
  value.every(isReference) &&
  new Set(value.map((entry) => JSON.stringify(entry))).size === value.length;

const traced = (value: Record<string, unknown>, extra: readonly string[]): boolean =>
  exact(value, ['id', 'name', 'brainstormRefs', ...extra]) &&
  isSystemIdentifier(value.id) &&
  text(value.name) &&
  stringArray(value.brainstormRefs);
const tracedOptional = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): boolean =>
  exactOptional(value, ['id', 'name', 'brainstormRefs', ...required], optional) &&
  isSystemIdentifier(value.id) &&
  text(value.name) &&
  stringArray(value.brainstormRefs);

const isActor = (value: unknown): value is SystemActor =>
  record(value) && traced(value, ['summary']) && text(value.summary);
const isResponsibility = (value: unknown): value is SystemResponsibility =>
  record(value) &&
  traced(value, ['description', 'owner', 'capabilityRefs']) &&
  text(value.description) &&
  isReference(value.owner) &&
  refs(value.capabilityRefs);
const isCapability = (value: unknown): value is SystemCapability =>
  record(value) &&
  traced(value, ['outcome', 'componentRefs']) &&
  text(value.outcome) &&
  refs(value.componentRefs);
const isComponent = (value: unknown): value is SystemComponent =>
  record(value) &&
  tracedOptional(
    value,
    ['boundary', 'capabilityRefs'],
    ['kind', 'technology', 'x', 'y', 'endpoints'],
  ) &&
  text(value.boundary) &&
  refs(value.capabilityRefs) &&
  (value.kind === undefined ||
    SYSTEM_COMPONENT_KINDS.includes(value.kind as SystemComponentKind)) &&
  (value.technology === undefined || typeof value.technology === 'string') &&
  (value.x === undefined || (typeof value.x === 'number' && Number.isFinite(value.x))) &&
  (value.y === undefined || (typeof value.y === 'number' && Number.isFinite(value.y))) &&
  (value.endpoints === undefined || stringArray(value.endpoints));
const isRelationship = (value: unknown): value is SystemRelationship =>
  record(value) &&
  traced(value, ['relationshipType', 'from', 'to', 'description']) &&
  ['collaboration', 'dependency', 'ownership', 'request', 'data', 'event'].includes(
    String(value.relationshipType),
  ) &&
  isReference(value.from) &&
  isReference(value.to) &&
  text(value.description);
const isFlowStep = (value: unknown): value is SystemFlowStep =>
  record(value) &&
  exact(value, ['id', 'from', 'to', 'description']) &&
  isSystemIdentifier(value.id) &&
  isReference(value.from) &&
  isReference(value.to) &&
  text(value.description);
const isFlow = (value: unknown): value is SystemFlow =>
  record(value) &&
  traced(value, ['flowType', 'steps']) &&
  ['information', 'control'].includes(String(value.flowType)) &&
  Array.isArray(value.steps) &&
  value.steps.length > 0 &&
  value.steps.every(isFlowStep) &&
  new Set(value.steps.map((step) => step.id)).size === value.steps.length;
const isEnforceable = (value: Record<string, unknown>, required: readonly string[]): boolean =>
  tracedOptional(value, required, ['enforcedBy']) &&
  (value.enforcedBy === undefined || stringArray(value.enforcedBy));
const isRule = (value: unknown): value is SystemRule =>
  record(value) &&
  isEnforceable(value, ['condition', 'effect', 'appliesTo']) &&
  text(value.condition) &&
  text(value.effect) &&
  refs(value.appliesTo);
const isState = (value: unknown): value is SystemState =>
  record(value) &&
  exact(value, ['id', 'name', 'description']) &&
  isSystemIdentifier(value.id) &&
  text(value.name) &&
  text(value.description);
const isTransition = (value: unknown): value is SystemStateTransition =>
  record(value) &&
  exact(value, ['id', 'fromStateId', 'toStateId', 'trigger', 'ruleRefs']) &&
  isSystemIdentifier(value.id) &&
  isSystemIdentifier(value.fromStateId) &&
  isSystemIdentifier(value.toStateId) &&
  text(value.trigger) &&
  refs(value.ruleRefs);
const isStateModel = (value: unknown): value is SystemStateModel =>
  record(value) &&
  traced(value, ['subject', 'states', 'initialStateId', 'transitions']) &&
  isReference(value.subject) &&
  Array.isArray(value.states) &&
  value.states.length > 0 &&
  value.states.every(isState) &&
  new Set(value.states.map((state) => state.id)).size === value.states.length &&
  isSystemIdentifier(value.initialStateId) &&
  Array.isArray(value.transitions) &&
  value.transitions.every(isTransition) &&
  new Set(value.transitions.map((transition) => transition.id)).size === value.transitions.length;
const isConstraint = (value: unknown): value is SystemConstraint =>
  record(value) &&
  isEnforceable(value, ['description', 'appliesTo']) &&
  text(value.description) &&
  refs(value.appliesTo);
const isFailureMode = (value: unknown): value is SystemFailureMode =>
  record(value) &&
  isEnforceable(value, ['description', 'affectedComponentRefs', 'mitigations', 'detection']) &&
  text(value.description) &&
  refs(value.affectedComponentRefs) &&
  stringArray(value.mitigations) &&
  value.mitigations.length > 0 &&
  text(value.detection);

const validators: Readonly<Record<SystemCollection, (value: unknown) => boolean>> = {
  actors: isActor,
  responsibilities: isResponsibility,
  capabilities: isCapability,
  components: isComponent,
  relationships: isRelationship,
  flows: isFlow,
  rules: isRule,
  stateModels: isStateModel,
  constraints: isConstraint,
  failureModes: isFailureMode,
};

export const isSystemCollection = (value: unknown): value is SystemCollection =>
  typeof value === 'string' && (SYSTEM_COLLECTIONS as readonly string[]).includes(value);

export const isSystemElement = (
  collection: SystemCollection,
  value: unknown,
): value is AnySystemElement => validators[collection](value);

export const isSystemOperation = (value: unknown): value is SystemOperation => {
  if (!record(value) || !text(value.type)) return false;
  if (value.type === 'compose-system-architecture')
    return exact(value, ['type', 'draft']) && record(value.draft);
  if (value.type === 'acknowledge-system-parts')
    return (
      exact(value, ['type', 'partIds']) && stringArray(value.partIds) && value.partIds.length > 0
    );
  if (value.type === 'relate-system-elements')
    return exact(value, ['type', 'relationship']) && isRelationship(value.relationship);
  if (!isSystemCollection(value.collection)) return false;
  if (value.type === 'create-system-element')
    return (
      exact(value, ['type', 'collection', 'element']) &&
      isSystemElement(value.collection, value.element)
    );
  if (value.type === 'update-system-element')
    return (
      exact(value, ['type', 'collection', 'elementId', 'element']) &&
      isSystemIdentifier(value.elementId) &&
      isSystemElement(value.collection, value.element) &&
      value.element.id === value.elementId
    );
  return (
    value.type === 'remove-system-element' &&
    exact(value, ['type', 'collection', 'elementId']) &&
    isSystemIdentifier(value.elementId)
  );
};

export const isExplainSystemElementRequest = (
  value: unknown,
): value is ExplainSystemElementRequest =>
  record(value) &&
  exact(value, ['type', 'collection', 'elementId']) &&
  value.type === 'explain-system-element' &&
  isSystemCollection(value.collection) &&
  isSystemIdentifier(value.elementId);

const isUnresolved = (value: unknown): value is SystemUnresolvedItem =>
  record(value) &&
  exact(value, ['id', 'summary', 'source', 'carryForward', 'brainstormRefs']) &&
  isSystemIdentifier(value.id) &&
  text(value.summary) &&
  ['brainstorm', 'system'].includes(String(value.source)) &&
  typeof value.carryForward === 'boolean' &&
  stringArray(value.brainstormRefs);
const isContradiction = (value: unknown): value is SystemContradiction =>
  record(value) &&
  exact(value, ['id', 'summary', 'severity', 'acknowledged', 'brainstormRefs']) &&
  isSystemIdentifier(value.id) &&
  text(value.summary) &&
  ['warning', 'blocking'].includes(String(value.severity)) &&
  typeof value.acknowledged === 'boolean' &&
  stringArray(value.brainstormRefs);
const isLineage = (value: unknown): value is SystemLineageEntry =>
  record(value) &&
  exactOptional(
    value,
    ['changeId', 'revision', 'origin', 'operationType', 'at'],
    ['targetId', 'instructionReference', 'suggestionId'],
  ) &&
  text(value.changeId) &&
  revision(value.revision) &&
  ['user-manual', 'user-directed-agent', 'agent-initiated-approved'].includes(
    String(value.origin),
  ) &&
  [
    'create-system-element',
    'update-system-element',
    'remove-system-element',
    'acknowledge-system-parts',
    'relate-system-elements',
    'compose-system-architecture',
  ].includes(String(value.operationType)) &&
  text(value.at) &&
  (value.targetId === undefined || isSystemIdentifier(value.targetId)) &&
  (value.instructionReference === undefined || text(value.instructionReference)) &&
  (value.suggestionId === undefined || text(value.suggestionId));
const decisionText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const versionNumber = (value: unknown): boolean => revision(value) && value > 0;
const isPriority = (value: unknown): boolean =>
  (REQUIREMENT_PRIORITIES as readonly unknown[]).includes(value);
const isAcceptedRequirement = (value: unknown): value is AcceptedRequirementDetail =>
  record(value) &&
  exact(value, ['version', 'type', 'priority', 'authority', 'criteria']) &&
  versionNumber(value.version) &&
  (REQUIREMENT_TYPES as readonly unknown[]).includes(value.type) &&
  isPriority(value.priority) &&
  (DISCOVERY_AUTHORITIES as readonly unknown[]).includes(value.authority) &&
  Array.isArray(value.criteria) &&
  value.criteria.every(
    (criterion) =>
      record(criterion) &&
      exact(criterion, ['id', 'version', 'text', 'priority']) &&
      isSystemIdentifier(criterion.id) &&
      versionNumber(criterion.version) &&
      decisionText(criterion.text) &&
      isPriority(criterion.priority),
  );
const isDeferredRequirement = (value: unknown): boolean =>
  record(value) &&
  exact(value, ['id', 'version', 'text', 'scope']) &&
  isSystemIdentifier(value.id) &&
  versionNumber(value.version) &&
  decisionText(value.text) &&
  (value.scope === 'later' || value.scope === 'out');
const isStalePart = (value: unknown): value is StaleSystemPart =>
  record(value) &&
  exact(value, ['partId', 'partName', 'partKind', 'requirementId', 'change']) &&
  text(value.partId) &&
  text(value.partName) &&
  (value.partKind === 'entities' ||
    value.partKind === 'access' ||
    isSystemCollection(value.partKind)) &&
  isSystemIdentifier(value.requirementId) &&
  (value.change === 'revised' || value.change === 'removed');

const isBrainstormAuthority = (value: unknown): value is BrainstormAuthorityTransfer =>
  record(value) &&
  exactOptional(
    value,
    ['snapshotId', 'sourceWorkingRevision', 'acceptedDecisions', 'carriedUnresolvedItems'],
    ['deferredRequirements'],
  ) &&
  (value.deferredRequirements === undefined ||
    (Array.isArray(value.deferredRequirements) &&
      value.deferredRequirements.every(isDeferredRequirement))) &&
  text(value.snapshotId) &&
  revision(value.sourceWorkingRevision) &&
  Array.isArray(value.acceptedDecisions) &&
  value.acceptedDecisions.every(
    (decision) =>
      record(decision) &&
      exactOptional(decision, ['id', 'label', 'value', 'status'], ['requirement']) &&
      (decision.requirement === undefined || isAcceptedRequirement(decision.requirement)) &&
      isSystemIdentifier(decision.id) &&
      text(decision.label) &&
      decisionText(decision.value) &&
      decision.status === 'Confirmed',
  ) &&
  new Set(value.acceptedDecisions.map((decision) => decision.id)).size ===
    value.acceptedDecisions.length &&
  stringArray(value.carriedUnresolvedItems);

const allReferences = (payload: SystemPayloadV1): readonly SystemReference[] => [
  ...payload.responsibilities.flatMap((item) => [item.owner, ...item.capabilityRefs]),
  ...payload.capabilities.flatMap((item) => item.componentRefs),
  ...payload.components.flatMap((item) => item.capabilityRefs),
  ...payload.relationships.flatMap((item) => [item.from, item.to]),
  ...payload.flows.flatMap((item) => item.steps.flatMap((step) => [step.from, step.to])),
  ...payload.rules.flatMap((item) => item.appliesTo),
  ...payload.stateModels.flatMap((item) => [
    item.subject,
    ...item.transitions.flatMap((transition) => transition.ruleRefs),
  ]),
  ...payload.constraints.flatMap((item) => item.appliesTo),
  ...payload.failureModes.flatMap((item) => item.affectedComponentRefs),
];

const kindFor: Readonly<Partial<Record<SystemCollection, SystemReferenceKind>>> = {
  actors: 'actor',
  capabilities: 'capability',
  components: 'component',
  rules: 'rule',
  stateModels: 'state-model',
};

const validateIntegrity = (
  payload: SystemPayloadV1,
  projectId?: string,
): SystemResult<SystemPayloadV1> => {
  const ids = new Set<string>();
  for (const collection of SYSTEM_COLLECTIONS) {
    for (const element of payload[collection]) {
      if (ids.has(element.id))
        return fail('DUPLICATE_SYSTEM_IDENTIFIER', `Duplicate System identifier: ${element.id}.`);
      ids.add(element.id);
    }
  }
  const brainstormIds = new Set(
    payload.brainstormAuthority.acceptedDecisions.map((decision) => decision.id),
  );
  const traced: { readonly brainstormRefs: readonly string[] }[] = [
    ...payload.unresolvedItems,
    ...payload.contradictions,
  ];
  for (const collection of SYSTEM_COLLECTIONS)
    for (const element of payload[collection]) traced.push(element);
  for (const entity of payload.dataModel?.entities ?? []) traced.push(entity);
  if (payload.dataModel?.access !== undefined) traced.push(payload.dataModel.access);
  for (const item of traced)
    for (const reference of item.brainstormRefs)
      if (!brainstormIds.has(reference))
        return fail(
          'BRAINSTORM_AUTHORITY_MISMATCH',
          `Unknown accepted Brainstorm decision reference: ${reference}.`,
        );
  for (const reference of allReferences(payload)) {
    if (projectId !== undefined && reference.projectId !== projectId)
      return fail('CROSS_PROJECT_REFERENCE', 'System references cannot cross projects.');
    if (reference.arena !== 'System')
      return fail('CROSS_ARENA_REFERENCE', 'System references cannot cross arenas.');
    const matchingCollection = SYSTEM_COLLECTIONS.find(
      (collection) =>
        kindFor[collection] === reference.kind &&
        payload[collection].some((element) => element.id === reference.id),
    );
    if (matchingCollection === undefined) {
      const existsWithAnotherKind = SYSTEM_COLLECTIONS.some((collection) =>
        payload[collection].some((element) => element.id === reference.id),
      );
      return fail(
        existsWithAnotherKind ? 'REFERENCE_KIND_MISMATCH' : 'DANGLING_SYSTEM_REFERENCE',
        `System reference does not resolve: ${reference.kind}:${reference.id}.`,
      );
    }
  }
  for (const model of payload.stateModels) {
    const states = new Set(model.states.map((state) => state.id));
    if (!states.has(model.initialStateId))
      return fail('DANGLING_SYSTEM_REFERENCE', 'State model initial state does not resolve.');
    for (const transition of model.transitions)
      if (!states.has(transition.fromStateId) || !states.has(transition.toStateId))
        return fail('DANGLING_SYSTEM_REFERENCE', 'State transition endpoint does not resolve.');
  }
  return ok(payload);
};

export const parseSystemPayload = (
  value: unknown,
  projectId?: string,
): SystemResult<SystemPayloadV1> => {
  if (
    !record(value) ||
    !exactOptional(
      value,
      [
        'schemaVersion',
        'brainstormAuthority',
        ...SYSTEM_COLLECTIONS,
        'unresolvedItems',
        'contradictions',
        'lineage',
      ],
      ['dataModel', 'staleParts'],
    ) ||
    value.schemaVersion !== 1 ||
    !isBrainstormAuthority(value.brainstormAuthority) ||
    (value.staleParts !== undefined &&
      (!Array.isArray(value.staleParts) || !value.staleParts.every(isStalePart)))
  )
    return fail('INVALID_SYSTEM_PAYLOAD', 'System payload shape is invalid.');
  if (value.dataModel !== undefined) {
    const model = parseSystemDataModel(value.dataModel);
    if (!model.ok)
      return fail('INVALID_SYSTEM_PAYLOAD', `System data model ${model.path}: ${model.message}`);
  }
  for (const collection of SYSTEM_COLLECTIONS)
    if (
      !Array.isArray(value[collection]) ||
      !value[collection].every((element) => isSystemElement(collection, element))
    )
      return fail('INVALID_SYSTEM_PAYLOAD', `System collection ${collection} is invalid.`);
  if (
    !Array.isArray(value.unresolvedItems) ||
    !value.unresolvedItems.every(isUnresolved) ||
    !Array.isArray(value.contradictions) ||
    !value.contradictions.every(isContradiction) ||
    !Array.isArray(value.lineage) ||
    !value.lineage.every(isLineage)
  )
    return fail('INVALID_SYSTEM_PAYLOAD', 'System issues or lineage are invalid.');
  return validateIntegrity(value as unknown as SystemPayloadV1, projectId);
};

const clone = <T>(value: T): T => {
  if (Array.isArray(value)) return value.map((entry) => clone(entry)) as T;
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, clone(nested)]),
    ) as T;
  return value;
};
const readPlanItems = (payload: JsonValue): boolean => acceptedDiscovery(payload) !== null;
const freeze = <T>(value: T): T => {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) freeze(nested);
  }
  return value;
};

const targetId = (operation: SystemOperation): string =>
  operation.type === 'compose-system-architecture'
    ? 'architecture'
    : operation.type === 'relate-system-elements'
      ? operation.relationship.id
      : operation.type === 'create-system-element'
        ? operation.element.id
        : operation.type === 'acknowledge-system-parts'
          ? 'stale-parts'
          : operation.elementId;

/** Without the entries `gone` matches; the field goes away with its last entry. */
const withoutStaleParts = (
  payload: SystemPayloadV1,
  gone: (part: StaleSystemPart) => boolean,
): SystemPayloadV1 => {
  const { staleParts, ...rest } = payload;
  const left = (staleParts ?? []).filter((part) => !gone(part));
  return left.length === 0 ? rest : { ...rest, staleParts: left };
};
/** Moving a part on the canvas is not looking at it again. */
const sameDesign = (left: AnySystemElement, right: AnySystemElement): boolean => {
  const { x: _lx, y: _ly, ...a } = left as SystemComponent;
  const { x: _rx, y: _ry, ...b } = right as SystemComponent;
  return JSON.stringify(a) === JSON.stringify(b);
};

export const applySystemOperation = (
  input: unknown,
  operation: unknown,
  context: SystemLineageContext,
): SystemResult<SystemPayloadV1> => {
  const parsed = parseSystemPayload(input, context.projectId);
  if (!parsed.ok) return parsed;
  if (!isSystemOperation(operation))
    return fail('INVALID_SYSTEM_OPERATION', 'System operation is malformed or unsupported.');
  const payload = clone(parsed.value);
  if (
    operation.type === 'compose-system-architecture' ||
    operation.type === 'acknowledge-system-parts'
  ) {
    const unknown =
      operation.type === 'acknowledge-system-parts'
        ? operation.partIds.filter(
            (partId) => !payload.staleParts?.some((part) => part.partId === partId),
          )
        : [];
    if (unknown.length > 0)
      return fail(
        'UNKNOWN_SYSTEM_ELEMENT',
        `These parts are not waiting for a second look: ${unknown.join(', ')}.`,
      );
    const composed =
      operation.type === 'acknowledge-system-parts'
        ? ok(withoutStaleParts(payload, ({ partId }) => operation.partIds.includes(partId)))
        : composeSystemArchitecture(payload, operation.draft, context.projectId);
    if (!composed.ok) return composed;
    const next = {
      ...composed.value,
      lineage: [
        ...payload.lineage,
        {
          changeId: context.changeId,
          revision: context.revision,
          origin: context.origin,
          operationType: operation.type,
          targetId: targetId(operation),
          ...(context.instructionReference === undefined
            ? {}
            : { instructionReference: context.instructionReference }),
          ...(context.suggestionId === undefined ? {} : { suggestionId: context.suggestionId }),
          at: context.at,
        },
      ],
    };
    const validated = parseSystemPayload(next, context.projectId);
    return validated.ok ? ok(freeze(next as SystemPayloadV1)) : validated;
  }
  const collection =
    operation.type === 'relate-system-elements' ? 'relationships' : operation.collection;
  const elements = [...payload[collection]] as AnySystemElement[];
  const id = targetId(operation);
  const index = elements.findIndex((element) => element.id === id);
  let looked = operation.type === 'remove-system-element';
  if (operation.type === 'create-system-element' || operation.type === 'relate-system-elements') {
    if (SYSTEM_COLLECTIONS.some((key) => payload[key].some((element) => element.id === id)))
      return fail('DUPLICATE_SYSTEM_IDENTIFIER', `Duplicate System identifier: ${id}.`);
    elements.push(
      clone(
        operation.type === 'relate-system-elements' ? operation.relationship : operation.element,
      ),
    );
  } else if (index < 0) {
    return fail('UNKNOWN_SYSTEM_ELEMENT', `System element does not exist: ${id}.`);
  } else if (operation.type === 'update-system-element') {
    looked = !sameDesign(elements[index]!, operation.element);
    elements[index] = clone(operation.element);
  } else {
    const referenced = allReferences(payload).some((reference) => reference.id === id);
    if (referenced)
      return fail('SYSTEM_ELEMENT_REFERENCED', 'Referenced System elements cannot be removed.');
    elements.splice(index, 1);
  }
  const next = {
    ...(looked ? withoutStaleParts(payload, ({ partId }) => partId === id) : payload),
    [collection]: elements,
    lineage: [
      ...payload.lineage,
      {
        changeId: context.changeId,
        revision: context.revision,
        origin: context.origin,
        operationType: operation.type,
        targetId: id,
        ...(context.instructionReference === undefined
          ? {}
          : { instructionReference: context.instructionReference }),
        ...(context.suggestionId === undefined ? {} : { suggestionId: context.suggestionId }),
        at: context.at,
      },
    ],
  };
  const validated = parseSystemPayload(next, context.projectId);
  return validated.ok ? ok(freeze(next as SystemPayloadV1)) : validated;
};

export const deterministicSystemId = (
  collection: SystemCollection,
  payload: SystemPayloadV1,
): string => {
  const singular: Readonly<Record<SystemCollection, string>> = {
    actors: 'actor',
    responsibilities: 'responsibility',
    capabilities: 'capability',
    components: 'component',
    relationships: 'relationship',
    flows: 'flow',
    rules: 'rule',
    stateModels: 'state-model',
    constraints: 'constraint',
    failureModes: 'failure-mode',
  };
  const used = new Set(SYSTEM_COLLECTIONS.flatMap((key) => payload[key].map((item) => item.id)));
  let sequence = 1;
  while (used.has(`${singular[collection]}-${String(sequence).padStart(3, '0')}`)) sequence += 1;
  return `${singular[collection]}-${String(sequence).padStart(3, '0')}`;
};

export const makeSystemReference = (
  projectId: string,
  kind: SystemReferenceKind,
  id: string,
): SystemReference => ({ projectId, arena: 'System', kind, id });

/**
 * Initializes System authority from an accepted Brainstorm Snapshot.
 *
 * This transfers traceability only. It deliberately does not invent an
 * architecture: the components, relationships and flows of a project belong to
 * that project, and a derivation that emitted a fixed skeleton would put one
 * product's architecture into every other product's System arena.
 *
 * The result is therefore a structurally valid but empty System. It carries the
 * accepted decisions and any unresolved items forward, and `systemReadiness`
 * keeps it unacceptable until a real architecture has actually been composed.
 */
export const createSystemPayloadFromBrainstorm = (
  projectId: string,
  snapshot: AcceptedSnapshot,
): SystemResult<SystemPayloadV1> => {
  if (
    snapshot.projectId !== projectId ||
    snapshot.arena !== 'Brainstorm' ||
    !record(snapshot.payload)
  )
    return fail(
      'BRAINSTORM_AUTHORITY_MISMATCH',
      'System requires the active project accepted Brainstorm Snapshot.',
    );
  const lines = (
    Array.isArray(snapshot.payload.decisions) ? snapshot.payload.decisions : []
  ).flatMap((decision): AcceptedDecision[] => {
    if (
      !record(decision) ||
      !isSystemIdentifier(decision.id) ||
      !decisionText(decision.value) ||
      typeof decision.status !== 'string' ||
      decision.status.toLowerCase() !== 'confirmed'
    )
      return [];
    return [
      {
        id: decision.id,
        label: text(decision.label)
          ? decision.label
          : text(decision.title)
            ? decision.title
            : decision.id,
        value: decision.value,
        status: 'Confirmed' as const,
      },
    ];
  });
  const discovery = acceptedDiscovery(snapshot.payload);
  const refsFor = new Map(discovery?.unresolved.map(({ summary, refs }) => [summary, refs]));
  const unresolved = [
    ...new Set([
      ...(Array.isArray(snapshot.payload.unresolvedItems)
        ? snapshot.payload.unresolvedItems.filter(text)
        : []),
      ...refsFor.keys(),
    ]),
  ];
  const payload: SystemPayloadV1 = {
    schemaVersion: 1,
    brainstormAuthority: {
      snapshotId: snapshot.id,
      sourceWorkingRevision: snapshot.sourceWorkingRevision,
      acceptedDecisions: [...lines, ...(discovery?.decisions ?? [])],
      carriedUnresolvedItems: unresolved,
      ...(discovery === null || discovery.deferred.length === 0
        ? {}
        : { deferredRequirements: discovery.deferred }),
    },
    actors: [],
    responsibilities: [],
    capabilities: [],
    components: [],
    relationships: [],
    flows: [],
    rules: [],
    stateModels: [],
    constraints: [],
    failureModes: [],
    unresolvedItems: unresolved.map((summary, index) => ({
      id: `unresolved-${String(index + 1).padStart(3, '0')}`,
      summary,
      source: 'brainstorm' as const,
      carryForward: true,
      brainstormRefs: [...(refsFor.get(summary) ?? [])],
    })),
    contradictions: [],
    lineage: [],
  };
  return parseSystemPayload(payload, projectId);
};

/**
 * Moves an existing architecture onto a changed plan. Only the parts that trace a decision
 * that changed are marked, and a trace to a requirement that is gone is dropped, so the rest
 * of the canvas stays exactly as it was.
 */
const followPlanChanges = (
  existing: SystemPayloadV1,
  next: BrainstormAuthorityTransfer,
): SystemPayloadV1 => {
  const changes = new Map(
    changedDecisions(existing.brainstormAuthority.acceptedDecisions, next.acceptedDecisions).map(
      ({ id, change }) => [id, change],
    ),
  );
  if (changes.size === 0) return existing;
  const stale: StaleSystemPart[] = [];
  const follow = <T extends { readonly brainstormRefs: readonly string[] }>(
    part: T,
    describe?: Pick<StaleSystemPart, 'partId' | 'partName' | 'partKind'>,
  ): T => {
    const hit = part.brainstormRefs.filter((id) => changes.has(id));
    if (hit.length === 0) return part;
    if (describe !== undefined)
      for (const requirementId of hit)
        stale.push({ ...describe, requirementId, change: changes.get(requirementId)! });
    return {
      ...part,
      brainstormRefs: part.brainstormRefs.filter((id) => changes.get(id) !== 'removed'),
    };
  };
  const collections = Object.fromEntries(
    SYSTEM_COLLECTIONS.map((collection) => [
      collection,
      (existing[collection] as readonly AnySystemElement[]).map((element) =>
        follow(element, { partId: element.id, partName: element.name, partKind: collection }),
      ),
    ]),
  );
  const dataModel =
    existing.dataModel === undefined
      ? undefined
      : {
          ...existing.dataModel,
          entities: existing.dataModel.entities.map((entity) =>
            follow(entity, { partId: entity.name, partName: entity.label, partKind: 'entities' }),
          ),
          ...(existing.dataModel.access === undefined
            ? {}
            : {
                access: follow(existing.dataModel.access, {
                  partId: 'access-rules',
                  partName: 'Who may do what',
                  partKind: 'access',
                }),
              }),
        };
  // The latest change to the same requirement replaces an earlier note about it.
  const earlier = (existing.staleParts ?? []).filter(
    (prior) =>
      !stale.some(
        (part) => part.partId === prior.partId && part.requirementId === prior.requirementId,
      ),
  );
  return {
    ...existing,
    ...collections,
    ...(dataModel === undefined ? {} : { dataModel }),
    unresolvedItems: existing.unresolvedItems.map((item) => follow(item)),
    contradictions: existing.contradictions.map((item) => follow(item)),
    ...(earlier.length + stale.length === 0 ? {} : { staleParts: [...earlier, ...stale] }),
  };
};

// Use the accepted brief even when an existing System canvas predates that checkpoint.
export const systemPayloadForAcceptedBrief = (
  project: ProductProject,
): SystemResult<SystemPayloadV1> => {
  const snapshot = currentAcceptedSnapshot(project, 'Brainstorm');
  if (snapshot === null)
    return fail(
      'BRAINSTORM_AUTHORITY_MISMATCH',
      'Accept the Product Brief before designing Structure.',
    );
  const fresh = createSystemPayloadFromBrainstorm(project.projectId, snapshot);
  if (!fresh.ok) return fresh;
  if (fresh.value.brainstormAuthority.acceptedDecisions.length === 0)
    return fail(
      'BRAINSTORM_AUTHORITY_MISMATCH',
      'The accepted Product Brief has no confirmed decisions.',
    );

  const working = project.arenas.System.workingState;
  if (working === null) return fresh;
  const parsed = parseSystemPayload(working.payload, project.projectId);
  if (!parsed.ok) return parsed;
  const prior = parsed.value.brainstormAuthority;
  // Only a plan with discovery items can say which ones changed or were settled.
  const versioned =
    readPlanItems(snapshot.payload) || prior.acceptedDecisions.some((item) => item.requirement);
  const existing = {
    value: versioned
      ? followPlanChanges(parsed.value, fresh.value.brainstormAuthority)
      : parsed.value,
  };
  const settled = new Set(
    versioned
      ? prior.carriedUnresolvedItems.filter(
          (summary) => !fresh.value.brainstormAuthority.carriedUnresolvedItems.includes(summary),
        )
      : [],
  );
  const unresolvedItems = existing.value.unresolvedItems.filter(
    (item) => item.source !== 'brainstorm' || !settled.has(item.summary),
  );
  for (const item of fresh.value.unresolvedItems) {
    if (
      unresolvedItems.some(
        (prior) =>
          prior.source === 'brainstorm' && prior.carryForward && prior.summary === item.summary,
      )
    )
      continue;
    let id = item.id;
    for (let suffix = 2; unresolvedItems.some((prior) => prior.id === id); suffix++)
      id = `${item.id}-${suffix}`;
    unresolvedItems.push({ ...item, id });
  }
  return parseSystemPayload(
    {
      ...existing.value,
      brainstormAuthority: fresh.value.brainstormAuthority,
      unresolvedItems,
    },
    project.projectId,
  );
};

export const systemReadiness = (
  payload: unknown,
  projectId: string,
  currentBrainstormSnapshotId: string,
): SystemResult<SystemPayloadV1> => {
  const parsed = parseSystemPayload(payload, projectId);
  if (!parsed.ok) return parsed;
  if (parsed.value.brainstormAuthority.snapshotId !== currentBrainstormSnapshotId)
    return fail(
      'BRAINSTORM_AUTHORITY_MISMATCH',
      'System working authority traces an obsolete Brainstorm Snapshot.',
    );
  if (SYSTEM_COLLECTIONS.some((collection) => parsed.value[collection].length === 0))
    return fail('SYSTEM_NOT_READY', 'Every required System concept needs at least one element.');
  if (
    parsed.value.brainstormAuthority.carriedUnresolvedItems.some(
      (summary) =>
        !parsed.value.unresolvedItems.some(
          (item) => item.source === 'brainstorm' && item.summary === summary && item.carryForward,
        ),
    )
  )
    return fail(
      'SYSTEM_NOT_READY',
      'Every carried Brainstorm unresolved item must remain visible.',
    );
  if (
    parsed.value.contradictions.some((item) => item.severity === 'blocking' && !item.acknowledged)
  )
    return fail('SYSTEM_NOT_READY', 'Blocking System contradictions must be acknowledged.');
  return parsed;
};

export const systemPayloadAsJson = (payload: SystemPayloadV1): JsonValue =>
  payload as unknown as JsonValue;
