import {
  makeSystemReference,
  parseSystemPayload,
  type SystemActor,
  type SystemCapability,
  type SystemComponent,
  type SystemComponentKind,
  type SystemConstraint,
  type SystemFailureMode,
  type SystemFlow,
  type SystemPayloadV1,
  type SystemReference,
  type SystemRelationship,
  type SystemResponsibility,
  type SystemResult,
  type SystemRule,
  type SystemStateModel,
  SYSTEM_COMPONENT_KINDS,
} from './system';
import type { SystemAccess } from './system-access';
import { parseNewSystemDataModel } from './seed-rules';
import { enforcementTargets, type SystemDataModel, type SystemEntity } from './system-data-model';

/**
 * A proposed architecture, as authored by Product Pal.
 *
 * Everything here is untrusted content. Drafts name their elements and refer to
 * each other by those names; they never carry identifiers, project ids, arena
 * markers, revisions or lineage. Composition resolves the names, mints every
 * canonical identifier, and stamps authority itself, so a model can describe an
 * architecture without being able to forge one.
 */
export interface SystemArchitectureDraft {
  readonly actors?: readonly DraftActor[];
  readonly capabilities?: readonly DraftCapability[];
  readonly responsibilities?: readonly DraftResponsibility[];
  readonly components?: readonly DraftComponent[];
  readonly relationships?: readonly DraftRelationship[];
  readonly flows?: readonly DraftFlow[];
  readonly rules?: readonly DraftRule[];
  readonly stateModels?: readonly DraftStateModel[];
  readonly constraints?: readonly DraftConstraint[];
  readonly failureModes?: readonly DraftFailureMode[];
  /**
   * The executable model. Replaces any previous model; omitting it leaves the System
   * without one, exactly as composing a new architecture replaces everything else.
   */
  readonly dataModel?: DraftDataModel;
}

/** A model entity as authored: traces are named `traceIds` and verified against the accepted decisions. */
export type DraftDataEntity = Omit<SystemEntity, 'brainstormRefs'> & {
  readonly traceIds?: readonly string[];
};
export type DraftAccess = Omit<SystemAccess, 'brainstormRefs'> & {
  readonly traceIds?: readonly string[];
};
export interface DraftDataModel {
  readonly entities: readonly DraftDataEntity[];
  /** Sign-in, roles and separate organizations. */
  readonly access?: DraftAccess;
}

interface DraftBase {
  readonly name: string;
  /** Ids of accepted Brainstorm decisions this element answers to. */
  readonly traceIds?: readonly string[];
}

export interface DraftActor extends DraftBase {
  readonly summary: string;
}
export interface DraftCapability extends DraftBase {
  readonly outcome: string;
  readonly components?: readonly string[];
}
export interface DraftResponsibility extends DraftBase {
  readonly description: string;
  readonly owner: string;
  readonly capabilities?: readonly string[];
}
export interface DraftComponent extends DraftBase {
  readonly boundary: string;
  readonly kind?: string;
  readonly technology?: string;
  readonly capabilities?: readonly string[];
  readonly endpoints?: readonly string[];
}
export interface DraftEndpoint {
  readonly kind: 'actor' | 'component';
  readonly name: string;
}
export interface DraftRelationship extends DraftBase {
  readonly relationshipType: string;
  readonly from: DraftEndpoint;
  readonly to: DraftEndpoint;
  readonly description: string;
}
export interface DraftFlowStep {
  readonly from: DraftEndpoint;
  readonly to: DraftEndpoint;
  readonly description: string;
}
export interface DraftFlow extends DraftBase {
  readonly flowType: string;
  readonly steps: readonly DraftFlowStep[];
}
/** `enforcedBy` names what makes the server keep it: `entity.rule_id` from the data model, or `access`. */
interface DraftEnforceable extends DraftBase {
  readonly enforcedBy?: readonly string[];
}
export interface DraftRule extends DraftEnforceable {
  readonly condition: string;
  readonly effect: string;
  readonly appliesTo?: readonly DraftEndpoint[];
}
export interface DraftState {
  readonly name: string;
  readonly description: string;
}
export interface DraftTransition {
  readonly from: string;
  readonly to: string;
  readonly trigger: string;
  readonly rules?: readonly string[];
}
export interface DraftStateModel extends DraftBase {
  readonly subject: DraftEndpoint;
  readonly states: readonly DraftState[];
  readonly initialState: string;
  readonly transitions?: readonly DraftTransition[];
}
export interface DraftConstraint extends DraftEnforceable {
  readonly description: string;
  readonly appliesTo?: readonly DraftEndpoint[];
}
export interface DraftFailureMode extends DraftEnforceable {
  readonly description: string;
  readonly affectedComponents?: readonly string[];
  readonly mitigations?: readonly string[];
  readonly detection: string;
}

const fail = (code: 'INVALID_SYSTEM_OPERATION', message: string): SystemResult<never> => ({
  ok: false,
  error: { code, message },
});

const RELATIONSHIP_TYPES = [
  'collaboration',
  'dependency',
  'ownership',
  'request',
  'data',
  'event',
] as const;

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const key = (value: string): string => value.trim().toLowerCase();

const numbered = (prefix: string, index: number): string =>
  `${prefix}-${String(index + 1).padStart(3, '0')}`;

/** Lays elements out on a readable grid so a composed graph is legible immediately. */
const gridPosition = (index: number): { readonly x: number; readonly y: number } => ({
  x: 55 + (index % 4) * 275,
  y: 50 + Math.floor(index / 4) * 190,
});

const componentKind = (value: unknown): SystemComponentKind | undefined =>
  typeof value === 'string' && (SYSTEM_COMPONENT_KINDS as readonly string[]).includes(value)
    ? (value as SystemComponentKind)
    : undefined;

/**
 * Composes a proposed architecture into a System payload.
 *
 * The existing payload's Brainstorm authority, unresolved items, contradictions
 * and lineage are preserved untouched; only the architecture collections are
 * replaced. Traceability is verified rather than trusted: a draft may only cite
 * decision ids that the accepted Brainstorm Snapshot actually carries.
 */
export const composeSystemArchitecture = (
  payload: SystemPayloadV1,
  draft: SystemArchitectureDraft,
  projectId: string,
): SystemResult<SystemPayloadV1> => {
  const acceptedIds = new Set(
    payload.brainstormAuthority.acceptedDecisions.map((decision) => decision.id),
  );

  const traceFor = (element: DraftBase): SystemResult<readonly string[]> => {
    const requested = element.traceIds ?? [];
    const unknown = requested.filter((id) => !acceptedIds.has(id));
    if (unknown.length > 0)
      return fail(
        'INVALID_SYSTEM_OPERATION',
        `"${element.name}" traces decisions that the accepted Brainstorm Snapshot does not contain: ${unknown.join(', ')}.`,
      );
    return { ok: true, value: [...requested] };
  };

  const actorsDraft = draft.actors ?? [];
  const capabilitiesDraft = draft.capabilities ?? [];
  const componentsDraft = draft.components ?? [];
  const responsibilitiesDraft = draft.responsibilities ?? [];

  for (const [label, entries] of [
    ['actor', actorsDraft],
    ['capability', capabilitiesDraft],
    ['component', componentsDraft],
    ['responsibility', responsibilitiesDraft],
  ] as const) {
    const seen = new Set<string>();
    for (const entry of entries) {
      if (!text(entry.name))
        return fail('INVALID_SYSTEM_OPERATION', `Every ${label} needs a name.`);
      if (seen.has(key(entry.name)))
        return fail(
          'INVALID_SYSTEM_OPERATION',
          `Two ${label}s share the name "${entry.name}"; names must be distinct so references resolve.`,
        );
      seen.add(key(entry.name));
    }
  }

  const actorIds = new Map<string, string>();
  const capabilityIds = new Map<string, string>();
  const componentIds = new Map<string, string>();
  const ruleIds = new Map<string, string>();
  actorsDraft.forEach((entry, index) => actorIds.set(key(entry.name), numbered('actor', index)));
  capabilitiesDraft.forEach((entry, index) =>
    capabilityIds.set(key(entry.name), numbered('capability', index)),
  );
  componentsDraft.forEach((entry, index) =>
    componentIds.set(key(entry.name), numbered('component', index)),
  );
  (draft.rules ?? []).forEach((entry, index) =>
    ruleIds.set(key(entry.name), numbered('rule', index)),
  );

  const componentRef = (name: string, context: string): SystemResult<SystemReference> => {
    const id = componentIds.get(key(name));
    return id === undefined
      ? fail('INVALID_SYSTEM_OPERATION', `${context} refers to unknown component "${name}".`)
      : { ok: true, value: makeSystemReference(projectId, 'component', id) };
  };

  const capabilityRef = (name: string, context: string): SystemResult<SystemReference> => {
    const id = capabilityIds.get(key(name));
    return id === undefined
      ? fail('INVALID_SYSTEM_OPERATION', `${context} refers to unknown capability "${name}".`)
      : { ok: true, value: makeSystemReference(projectId, 'capability', id) };
  };

  const endpointRef = (
    endpoint: DraftEndpoint | undefined,
    context: string,
  ): SystemResult<SystemReference> => {
    if (endpoint === undefined || !text(endpoint.name))
      return fail('INVALID_SYSTEM_OPERATION', `${context} is missing an endpoint.`);
    if (endpoint.kind === 'actor') {
      const id = actorIds.get(key(endpoint.name));
      return id === undefined
        ? fail('INVALID_SYSTEM_OPERATION', `${context} refers to unknown actor "${endpoint.name}".`)
        : { ok: true, value: makeSystemReference(projectId, 'actor', id) };
    }
    return componentRef(endpoint.name, context);
  };

  const actors: SystemActor[] = [];
  for (const [index, entry] of actorsDraft.entries()) {
    const trace = traceFor(entry);
    if (!trace.ok) return trace;
    if (!text(entry.summary))
      return fail('INVALID_SYSTEM_OPERATION', `Actor "${entry.name}" needs a summary.`);
    actors.push({
      id: numbered('actor', index),
      name: entry.name,
      summary: entry.summary,
      brainstormRefs: trace.value,
    });
  }

  const components: SystemComponent[] = [];
  for (const [index, entry] of componentsDraft.entries()) {
    const trace = traceFor(entry);
    if (!trace.ok) return trace;
    if (!text(entry.boundary))
      return fail('INVALID_SYSTEM_OPERATION', `Component "${entry.name}" needs a boundary.`);
    const refs: SystemReference[] = [];
    for (const name of entry.capabilities ?? []) {
      const resolved = capabilityRef(name, `Component "${entry.name}"`);
      if (!resolved.ok) return resolved;
      refs.push(resolved.value);
    }
    const kind = componentKind(entry.kind);
    const position = gridPosition(index);
    components.push({
      id: numbered('component', index),
      name: entry.name,
      boundary: entry.boundary,
      capabilityRefs: refs,
      brainstormRefs: trace.value,
      ...(kind === undefined ? {} : { kind }),
      ...(text(entry.technology) ? { technology: entry.technology } : {}),
      x: position.x,
      y: position.y,
      endpoints: (entry.endpoints ?? []).filter(text),
    });
  }

  const capabilities: SystemCapability[] = [];
  for (const [index, entry] of capabilitiesDraft.entries()) {
    const trace = traceFor(entry);
    if (!trace.ok) return trace;
    if (!text(entry.outcome))
      return fail('INVALID_SYSTEM_OPERATION', `Capability "${entry.name}" needs an outcome.`);
    const refs: SystemReference[] = [];
    for (const name of entry.components ?? []) {
      const resolved = componentRef(name, `Capability "${entry.name}"`);
      if (!resolved.ok) return resolved;
      refs.push(resolved.value);
    }
    capabilities.push({
      id: numbered('capability', index),
      name: entry.name,
      outcome: entry.outcome,
      componentRefs: refs,
      brainstormRefs: trace.value,
    });
  }

  const responsibilities: SystemResponsibility[] = [];
  for (const [index, entry] of responsibilitiesDraft.entries()) {
    const trace = traceFor(entry);
    if (!trace.ok) return trace;
    if (!text(entry.description))
      return fail(
        'INVALID_SYSTEM_OPERATION',
        `Responsibility "${entry.name}" needs a description.`,
      );
    const owner = endpointRef(
      { kind: 'actor', name: entry.owner ?? '' },
      `Responsibility "${entry.name}"`,
    );
    if (!owner.ok) return owner;
    const refs: SystemReference[] = [];
    for (const name of entry.capabilities ?? []) {
      const resolved = capabilityRef(name, `Responsibility "${entry.name}"`);
      if (!resolved.ok) return resolved;
      refs.push(resolved.value);
    }
    responsibilities.push({
      id: numbered('responsibility', index),
      name: entry.name,
      description: entry.description,
      owner: owner.value,
      capabilityRefs: refs,
      brainstormRefs: trace.value,
    });
  }

  const relationships: SystemRelationship[] = [];
  for (const [index, entry] of (draft.relationships ?? []).entries()) {
    const trace = traceFor(entry);
    if (!trace.ok) return trace;
    const context = `Relationship "${entry.name}"`;
    if (!(RELATIONSHIP_TYPES as readonly string[]).includes(entry.relationshipType))
      return fail(
        'INVALID_SYSTEM_OPERATION',
        `${context} has unsupported type "${entry.relationshipType}".`,
      );
    const from = endpointRef(entry.from, context);
    if (!from.ok) return from;
    const to = endpointRef(entry.to, context);
    if (!to.ok) return to;
    relationships.push({
      id: numbered('relationship', index),
      name: entry.name,
      relationshipType: entry.relationshipType as SystemRelationship['relationshipType'],
      from: from.value,
      to: to.value,
      description: text(entry.description) ? entry.description : entry.name,
      brainstormRefs: trace.value,
    });
  }

  const flows: SystemFlow[] = [];
  for (const [index, entry] of (draft.flows ?? []).entries()) {
    const trace = traceFor(entry);
    if (!trace.ok) return trace;
    const context = `Flow "${entry.name}"`;
    const flowType = entry.flowType === 'control' ? 'control' : 'information';
    const flowId = numbered('flow', index);
    const steps = [];
    for (const [stepIndex, step] of (entry.steps ?? []).entries()) {
      const from = endpointRef(step.from, context);
      if (!from.ok) return from;
      const to = endpointRef(step.to, context);
      if (!to.ok) return to;
      steps.push({
        id: `${flowId}-step-${String(stepIndex + 1).padStart(3, '0')}`,
        from: from.value,
        to: to.value,
        description: text(step.description) ? step.description : context,
      });
    }
    if (steps.length === 0)
      return fail('INVALID_SYSTEM_OPERATION', `${context} needs at least one step.`);
    flows.push({ id: flowId, name: entry.name, flowType, steps, brainstormRefs: trace.value });
  }

  const rules = [];
  for (const [index, entry] of (draft.rules ?? []).entries()) {
    const trace = traceFor(entry);
    if (!trace.ok) return trace;
    const context = `Rule "${entry.name}"`;
    if (!text(entry.condition) || !text(entry.effect))
      return fail('INVALID_SYSTEM_OPERATION', `${context} needs a condition and an effect.`);
    const appliesTo: SystemReference[] = [];
    for (const endpoint of entry.appliesTo ?? []) {
      const resolved = endpointRef(endpoint, context);
      if (!resolved.ok) return resolved;
      appliesTo.push(resolved.value);
    }
    rules.push({
      id: numbered('rule', index),
      name: entry.name,
      condition: entry.condition,
      effect: entry.effect,
      appliesTo,
      brainstormRefs: trace.value,
      ...enforcement(entry),
    } satisfies SystemRule);
  }

  const stateModels: SystemStateModel[] = [];
  for (const [index, entry] of (draft.stateModels ?? []).entries()) {
    const trace = traceFor(entry);
    if (!trace.ok) return trace;
    const context = `State model "${entry.name}"`;
    const subject = endpointRef(entry.subject, context);
    if (!subject.ok) return subject;
    const stateIds = new Map<string, string>();
    const states = (entry.states ?? []).map((state, stateIndex) => {
      const id = `state-${String(stateIndex + 1).padStart(3, '0')}`;
      stateIds.set(key(state.name), id);
      return { id, name: state.name, description: state.description };
    });
    if (states.length === 0)
      return fail('INVALID_SYSTEM_OPERATION', `${context} needs at least one state.`);
    const initialStateId = stateIds.get(key(entry.initialState ?? ''));
    if (initialStateId === undefined)
      return fail(
        'INVALID_SYSTEM_OPERATION',
        `${context} names an initial state that it does not define.`,
      );
    const transitions = [];
    for (const [transitionIndex, transition] of (entry.transitions ?? []).entries()) {
      const fromStateId = stateIds.get(key(transition.from));
      const toStateId = stateIds.get(key(transition.to));
      if (fromStateId === undefined || toStateId === undefined)
        return fail('INVALID_SYSTEM_OPERATION', `${context} transitions between undefined states.`);
      const ruleRefs: SystemReference[] = [];
      for (const ruleName of transition.rules ?? []) {
        const id = ruleIds.get(key(ruleName));
        if (id === undefined)
          return fail(
            'INVALID_SYSTEM_OPERATION',
            `${context} refers to unknown rule "${ruleName}". Reference a rule by its name; this proposal defines: ${
              [...ruleIds.keys()].length === 0
                ? 'no rules'
                : (draft.rules ?? []).map((rule) => `"${rule.name}"`).join(', ')
            }.`,
          );
        ruleRefs.push(makeSystemReference(projectId, 'rule', id));
      }
      transitions.push({
        id: numbered('transition', transitionIndex),
        fromStateId,
        toStateId,
        trigger: text(transition.trigger) ? transition.trigger : 'Unspecified trigger',
        ruleRefs,
      });
    }
    stateModels.push({
      id: numbered('state-model', index),
      name: entry.name,
      subject: subject.value,
      states,
      initialStateId,
      transitions,
      brainstormRefs: trace.value,
    });
  }

  const constraints: SystemConstraint[] = [];
  for (const [index, entry] of (draft.constraints ?? []).entries()) {
    const trace = traceFor(entry);
    if (!trace.ok) return trace;
    const context = `Constraint "${entry.name}"`;
    if (!text(entry.description))
      return fail('INVALID_SYSTEM_OPERATION', `${context} needs a description.`);
    const appliesTo: SystemReference[] = [];
    for (const endpoint of entry.appliesTo ?? []) {
      const resolved = endpointRef(endpoint, context);
      if (!resolved.ok) return resolved;
      appliesTo.push(resolved.value);
    }
    constraints.push({
      id: numbered('constraint', index),
      name: entry.name,
      description: entry.description,
      appliesTo,
      brainstormRefs: trace.value,
      ...enforcement(entry),
    });
  }

  const failureModes: SystemFailureMode[] = [];
  for (const [index, entry] of (draft.failureModes ?? []).entries()) {
    const trace = traceFor(entry);
    if (!trace.ok) return trace;
    const context = `Failure mode "${entry.name}"`;
    if (!text(entry.description) || !text(entry.detection))
      return fail('INVALID_SYSTEM_OPERATION', `${context} needs a description and a detection.`);
    const affected: SystemReference[] = [];
    for (const name of entry.affectedComponents ?? []) {
      const resolved = componentRef(name, context);
      if (!resolved.ok) return resolved;
      affected.push(resolved.value);
    }
    failureModes.push({
      id: numbered('failure-mode', index),
      name: entry.name,
      description: entry.description,
      affectedComponentRefs: affected,
      mitigations: (entry.mitigations ?? []).filter(text),
      detection: entry.detection,
      brainstormRefs: trace.value,
      ...enforcement(entry),
    });
  }

  // An accepted brief exists to be answered. A whole architecture that cites
  // none of its decisions is untraceable by construction, so it is refused
  // rather than quietly stored without lineage.
  if (
    acceptedIds.size > 0 &&
    [actors, capabilities, components, responsibilities].every((collection) =>
      collection.every((element) => element.brainstormRefs.length === 0),
    )
  )
    return fail(
      'INVALID_SYSTEM_OPERATION',
      `No element traces back to an accepted Brainstorm decision. Set traceIds on the actors, capabilities, components and responsibilities this architecture answers to, using these decision ids: ${[
        ...acceptedIds,
      ].join(', ')}.`,
    );

  // Replaces the previous model rather than merging with it: a data model is part of the
  // architecture it was composed for, so an omitted one must not survive a recomposition.
  // Parts waiting for a second look are answered by the new architecture too.
  const { dataModel: _previousModel, staleParts: _staleParts, ...carried } = payload;
  void _previousModel;
  void _staleParts;
  const model = composeDataModel(draft.dataModel, acceptedIds);
  if (!model.ok) return model;
  const targets = enforcementTargets(model.value ?? { entities: [] });
  const claims = [
    ...(draft.rules ?? []),
    ...(draft.constraints ?? []),
    ...(draft.failureModes ?? []),
  ];
  for (const { name, enforcedBy } of claims) {
    if (enforcedBy === undefined) continue;
    const missing = Array.isArray(enforcedBy)
      ? enforcedBy.filter((target) => !targets.includes(target))
      : ['(not a list)'];
    if (missing.length > 0)
      return fail(
        'INVALID_SYSTEM_OPERATION',
        `"${name}" says it is enforced by ${missing.join(', ')}, which this data model does not have. Add that invariant, or leave enforcedBy out so that the rule is reported as not enforced. There is: ${targets.join(', ') || 'nothing yet'}.`,
      );
  }

  return parseSystemPayload(
    {
      ...carried,
      actors,
      responsibilities,
      capabilities,
      components,
      relationships,
      flows,
      rules,
      stateModels,
      constraints,
      failureModes,
      ...(model.value === undefined ? {} : { dataModel: model.value }),
    },
    projectId,
  );
};

const enforcement = ({ enforcedBy }: DraftEnforceable): Pick<DraftEnforceable, 'enforcedBy'> =>
  enforcedBy === undefined || enforcedBy.length === 0 ? {} : { enforcedBy };

const composeDataModel = (
  draft: DraftDataModel | undefined,
  acceptedIds: ReadonlySet<string>,
): SystemResult<SystemDataModel | undefined> => {
  if (draft === undefined) return { ok: true, value: undefined };
  if (
    draft === null ||
    typeof draft !== 'object' ||
    !Array.isArray((draft as DraftDataModel).entities)
  )
    return fail(
      'INVALID_SYSTEM_OPERATION',
      'dataModel must be an object with an "entities" array.',
    );
  const entities: SystemEntity[] = [];
  for (const [index, entry] of draft.entities.entries()) {
    const at = `dataModel.entities[${index}]`;
    if (entry === null || typeof entry !== 'object')
      return fail('INVALID_SYSTEM_OPERATION', `${at} must be an object.`);
    const { traceIds, ...rest } = entry;
    if (traceIds !== undefined && !Array.isArray(traceIds))
      return fail('INVALID_SYSTEM_OPERATION', `${at}.traceIds must be a list of decision ids.`);
    const unknown = (traceIds ?? []).filter((id) => !acceptedIds.has(id));
    if (unknown.length > 0)
      return fail(
        'INVALID_SYSTEM_OPERATION',
        `Entity "${String(rest.name)}" traces decisions that the accepted Brainstorm Snapshot does not contain: ${unknown.join(', ')}.`,
      );
    entities.push({ ...rest, brainstormRefs: [...(traceIds ?? [])] } as SystemEntity);
  }
  let access: SystemAccess | undefined;
  if (draft.access !== undefined) {
    if (draft.access === null || typeof draft.access !== 'object')
      return fail('INVALID_SYSTEM_OPERATION', 'dataModel.access must be an object.');
    const { traceIds, ...rest } = draft.access;
    if (traceIds !== undefined && !Array.isArray(traceIds))
      return fail(
        'INVALID_SYSTEM_OPERATION',
        'dataModel.access.traceIds must be a list of decision ids.',
      );
    const unknown = (traceIds ?? []).filter((id) => !acceptedIds.has(id));
    if (unknown.length > 0)
      return fail(
        'INVALID_SYSTEM_OPERATION',
        `The access rules trace decisions that the accepted Brainstorm Snapshot does not contain: ${unknown.join(', ')}.`,
      );
    access = { ...rest, brainstormRefs: [...(traceIds ?? [])] };
  }
  const parsed = parseNewSystemDataModel({ entities, ...(access === undefined ? {} : { access }) });
  if (!parsed.ok)
    return fail('INVALID_SYSTEM_OPERATION', `dataModel ${parsed.path}: ${parsed.message}`);
  return { ok: true, value: parsed.value };
};
