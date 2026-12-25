import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

/**
 * The specification a repository is judged against. It is read whole and checked before
 * anything runs: a requirement, predicate or gap that is missing, malformed or contradicts
 * another part is a problem to report, never something to skip.
 */
const HEX = /^[a-f0-9]{64}$/;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';

const FIELD_TYPES = new Set([
  'text',
  'integer',
  'number',
  'boolean',
  'date',
  'datetime',
  'enum',
  'reference',
]);
const INVARIANT_KINDS = new Set([
  'unique-together',
  'ordered',
  'no-overlap',
  'transitions',
  'required-when',
  'locked-when',
  'limit',
]);
const OPERATIONS = new Set(['list', 'read', 'create', 'update', 'delete']);
const GAP_SOURCES = new Set(['requirement', 'system', 'design']);

/** The route a screen or navigation predicate names. */
export const routeNamedBy = (predicate) => {
  const route = / at (\/\S*?)\.?$/.exec(predicate.statement)?.[1];
  return route === undefined ? null : route.length > 1 ? route.replace(/[/]+$/, '') : route;
};
/** The screen name a screen or navigation predicate quotes. */
export const screenNamedBy = (predicate) => /"(.+)"/.exec(predicate.statement)?.[1] ?? null;

/** Who may do what cannot be approved without saying how each rule is shown to hold. */
const accessPredicatesOwedBy = ({ entities, access }) =>
  access === undefined
    ? []
    : [
        'auth-registration:account',
        'auth-sign-in:account',
        'auth-session:sign-out',
        'auth-session:expiry',
        'auth-csrf:origin',
        'auth-rate-limit:sign-in',
        'auth-required:routes',
        'auth-invitation:single-use',
        'auth-invitation:expiry',
        'auth-member:removal',
        'auth-last-admin:organization',
        ...entities.map(({ name }) => `auth-tenant:${name}`),
        ...(access.entities ?? []).flatMap(({ entity, guards }) =>
          (guards ?? []).map(({ id }) => `auth-guard:${entity}.${id}`),
        ),
      ];

/** What the data model alone obliges the specification to have predicates for. */
export const predicatesOwedBy = (model) => [
  ...accessPredicatesOwedBy(model),
  ...model.entities.flatMap((entity) => {
    const can = (operation) => entity.operations.includes(operation);
    const owed = [];
    const owe = (kind, target) => owed.push(`${kind}:${entity.name}.${target}`);
    if (can('create') || can('list')) owe('api-create-read', can('create') ? 'create' : 'list');
    if (can('update')) owe('api-update', 'update');
    if (can('delete')) owe('api-delete', 'delete');
    if (can('create') || can('update')) owe('api-validation', can('create') ? 'create' : 'update');
    if (can('read') || can('update') || can('delete')) owe('api-not-found', 'read');
    if (can('create')) {
      owed.push(`persistence-restart:${entity.name}`);
      owe('ui-form-submit', 'create');
    }
    for (const field of entity.fields) {
      if (field.unique) owe('db-unique', field.name);
      if (field.type === 'reference') owe('db-reference', field.name);
    }
    for (const invariant of entity.invariants)
      owe(invariant.kind === 'unique-together' ? 'db-unique' : 'invariant', invariant.id);
    return owed;
  }),
];

const modelProblems = (model) => {
  if (!isRecord(model) || !Array.isArray(model.entities)) return ['dataModel.entities is missing'];
  const problems = [];
  const names = new Set(model.entities.map((entity) => entity?.name));
  if (names.size !== model.entities.length) problems.push('entity names are not unique');
  for (const entity of model.entities) {
    if (
      !isRecord(entity) ||
      !isText(entity.name) ||
      !isText(entity.plural) ||
      !isText(entity.label) ||
      !Array.isArray(entity.fields) ||
      entity.fields.length === 0 ||
      !Array.isArray(entity.operations) ||
      !Array.isArray(entity.invariants)
    ) {
      problems.push(`entity ${entity?.name ?? '(unnamed)'} is incomplete`);
      continue;
    }
    const fields = new Set();
    for (const field of entity.fields) {
      if (!isText(field?.name) || !isText(field?.label) || typeof field?.required !== 'boolean')
        problems.push(`${entity.name}: a field is incomplete`);
      else if (!FIELD_TYPES.has(field.type))
        problems.push(`${entity.name}.${field.name}: unknown field type ${field.type}`);
      else if (field.type === 'reference' && !names.has(field.references))
        problems.push(`${entity.name}.${field.name}: references no entity in the model`);
      if (fields.has(field?.name)) problems.push(`${entity.name}.${field.name}: field is repeated`);
      fields.add(field?.name);
    }
    for (const operation of entity.operations)
      if (!OPERATIONS.has(operation))
        problems.push(`${entity.name}: unknown operation ${operation}`);
    for (const invariant of entity.invariants)
      if (!isText(invariant?.id) || !INVARIANT_KINDS.has(invariant.kind))
        problems.push(`${entity.name}: unknown invariant ${invariant?.kind ?? invariant?.id}`);
  }
  return problems;
};

/** Every reason this specification cannot be used to judge a repository. Empty when it can. */
export const specProblems = (spec) => {
  if (!isRecord(spec)) return ['the specification is not an object'];
  if (spec.format !== 'vpp-implementation-spec.v1')
    return [`the specification format is ${JSON.stringify(spec.format)}, not a whole plan`];
  const problems = [];
  if (spec.profile !== 'fullstack-hono-pglite.v1')
    problems.push(`profile ${JSON.stringify(spec.profile)} cannot be judged here`);
  if (!HEX.test(String(spec.specFingerprint).replace(/^sha256:/, '')))
    problems.push('specFingerprint is not a SHA-256');
  for (const key of ['brainstormSnapshotId', 'systemSnapshotId', 'designSnapshotId'])
    if (!isText(spec.upstream?.[key])) problems.push(`upstream.${key} is missing`);
  for (const key of ['requirements', 'endpoints', 'predicates', 'traces', 'gaps'])
    if (!Array.isArray(spec[key])) problems.push(`${key} is missing`);
  problems.push(...modelProblems(spec.dataModel));
  if (problems.length > 0) return problems;
  if (spec.dataModel.entities.length === 0) problems.push('the data model has no entity');
  if (spec.requirements.length === 0) problems.push('no requirement is listed');

  const requirements = new Set();
  for (const requirement of spec.requirements) {
    if (!isText(requirement?.id) || !isText(requirement?.statement))
      problems.push(`requirement ${requirement?.id ?? '(unnamed)'} is incomplete`);
    if (requirements.has(requirement?.id))
      problems.push(`requirement ${requirement.id} is repeated`);
    requirements.add(requirement?.id);
  }

  const ids = new Set();
  for (const predicate of spec.predicates) {
    if (
      !isText(predicate?.id) ||
      !isText(predicate?.kind) ||
      !isText(predicate?.statement) ||
      !isText(predicate?.target) ||
      !Array.isArray(predicate?.requirementIds)
    ) {
      problems.push(`predicate ${predicate?.id ?? '(unnamed)'} is incomplete`);
      continue;
    }
    if (ids.has(predicate.id)) problems.push(`predicate ${predicate.id} is repeated`);
    ids.add(predicate.id);
    for (const id of predicate.requirementIds)
      if (!requirements.has(id))
        problems.push(`predicate ${predicate.id} names the unknown requirement ${id}`);
    if (
      (predicate.kind === 'ui-screen' || predicate.kind === 'ui-navigation') &&
      (routeNamedBy(predicate) === null || screenNamedBy(predicate) === null)
    )
      problems.push(`predicate ${predicate.id} names no screen and address`);
  }
  const { access } = spec.dataModel;
  if (access !== undefined && (!Array.isArray(access?.roles) || !Array.isArray(access?.entities)))
    problems.push('the access contract is incomplete');
  const present = new Set(spec.predicates.map(({ kind, target }) => `${kind}:${target}`));
  for (const owed of predicatesOwedBy(spec.dataModel))
    if (!present.has(owed)) problems.push(`the data model calls for ${owed}, which is not listed`);

  for (const gap of spec.gaps)
    if (
      !isText(gap?.id) ||
      !isText(gap?.reason) ||
      !isText(gap?.sourceId) ||
      !GAP_SOURCES.has(gap?.source)
    )
      problems.push(`gap ${gap?.id ?? '(unnamed)'} is incomplete`);
  // A requirement no predicate exercises is unproven, so the plan must say so itself.
  const exercised = new Set(spec.predicates.flatMap(({ requirementIds }) => requirementIds));
  const admitted = new Set(
    spec.gaps.filter(({ source }) => source === 'requirement').map(({ sourceId }) => sourceId),
  );
  for (const { id, scope } of spec.requirements)
    if (!exercised.has(id) && !admitted.has(id) && scope !== 'later' && scope !== 'out')
      problems.push(`requirement ${id} has neither a predicate nor a declared gap`);
  return problems;
};

/**
 * Gaps that stop a repository from qualifying, however well the rest works: access control that
 * was asked for and not built, and any requirement the plan marks as one it cannot do without.
 */
export const blockingGaps = (spec) => {
  const vital = new Set(
    spec.requirements.filter(({ priority }) => priority === 'must').map(({ id }) => id),
  );
  return spec.gaps.filter(
    (gap) =>
      gap.id.endsWith('-access-control') ||
      (gap.source === 'requirement' && vital.has(gap.sourceId)),
  );
};

const stable = (value) =>
  JSON.stringify(value, (_key, item) =>
    isRecord(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );

/**
 * Differences between the plan the evaluator was given and the plan the export says it was built
 * from. A stripped gap or a dropped predicate in either one shows here.
 */
export const planMismatch = (spec, exported) => {
  if (!isRecord(exported)) return ['the export carries no plan'];
  return [...new Set([...Object.keys(spec), ...Object.keys(exported)])]
    .filter((key) => stable(spec[key]) !== stable(exported[key]))
    .map((key) => `${key} differs between the given plan and the export's own plan`);
};

/** Keys in code-unit order at every depth, no spaces: the form the product hashes. */
const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (!isRecord(value)) return JSON.stringify(value);
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
};

/**
 * The fingerprint this plan must have, worked out as deriveImplementationSpec does. It covers the
 * snapshots, the data model, the design and versioned requirements. The predicates, traces and
 * gaps follow from the accepted System, which an export does not carry, so they are not in it.
 */
export const specFingerprintOf = (spec, design) => {
  const { upstream, dataModel, requirements } = spec;
  const versioned = requirements.some(({ version }) => version !== undefined);
  return createHash('sha256')
    .update(canonical({ upstream, dataModel, design, ...(versioned ? { requirements } : {}) }))
    .digest('hex');
};

/** The whole specification, exactly as written, with every problem found in it. */
export const loadSpec = async (path) => {
  if (!path) return { spec: null, problems: ['no specification was given'] };
  let spec;
  try {
    spec = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    return { spec: null, problems: [`the specification cannot be read: ${error.message}`] };
  }
  return { spec, problems: specProblems(spec) };
};
