import type { DesignSceneArtifactV1 } from './design-scene';
import { sha256CanonicalJson } from './artifacts';
import {
  parseSystemDataModel,
  enforcementTargets,
  type EntityInvariant,
  type EntityOperation,
  type SystemDataModel,
  type SystemEntity,
} from './system-data-model';
import { changedDecisions, type DecisionChange } from './plan-authority';
import type {
  AcceptedDecision,
  AcceptedRequirementDetail,
  EnforceableElement,
  SystemPayloadV1,
  SystemStateModel,
} from './system';
import { entityAccessFor, type SystemAccess } from './system-access';
import { ACCESS_PATHS, endpointPath, entityPaths, screenFile } from './fullstack/naming';

/**
 * What the Product arena is built from: one derived, versioned contract over the
 * exact accepted Brainstorm, System and Design snapshots.
 *
 * It is derived, never authored, so it cannot become a second authority. When an
 * accepted upstream snapshot changes, `specFingerprint` changes and everything
 * recorded against the old value is stale.
 */
export const IMPLEMENTATION_PROFILES = ['frontend-only.v1', 'fullstack-hono-pglite.v1'] as const;
export type ImplementationProfile = (typeof IMPLEMENTATION_PROFILES)[number];

export interface ImplementationRequirement {
  /** The accepted Brainstorm decision id. */
  readonly id: string;
  readonly title: string;
  readonly statement: string;
  /** Present for a versioned requirement: exactly which one was built, and its checks. */
  readonly version?: number;
  readonly type?: AcceptedRequirementDetail['type'];
  readonly priority?: AcceptedRequirementDetail['priority'];
  readonly authority?: AcceptedRequirementDetail['authority'];
  readonly criteria?: AcceptedRequirementDetail['criteria'];
}

export interface ImplementationEndpoint {
  /** `<entity>.<operation>`, for example `booking.create`. */
  readonly id: string;
  readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** OpenAPI style, for example `/api/bookings/{id}`. */
  readonly path: string;
  readonly entity: string;
  readonly successStatus: 200 | 201 | 204;
  readonly errorStatuses: readonly (400 | 401 | 403 | 404 | 409 | 415 | 422)[];
}

export type AcceptancePredicateKind =
  | 'api-create-read'
  | 'api-update'
  | 'api-delete'
  | 'api-validation'
  | 'api-not-found'
  | 'db-unique'
  | 'db-reference'
  | 'invariant'
  | 'persistence-restart'
  | 'ui-screen'
  | 'ui-navigation'
  | 'ui-form-submit'
  /** Only where the data model has an `access` contract. */
  | 'auth-registration'
  | 'auth-sign-in'
  | 'auth-session'
  | 'auth-csrf'
  | 'auth-rate-limit'
  | 'auth-required'
  | 'auth-invitation'
  | 'auth-member'
  | 'auth-last-admin'
  | 'auth-tenant'
  | 'auth-role'
  | 'auth-own-rows'
  | 'auth-guard'
  | 'ui-auth';

export interface AcceptancePredicate {
  readonly id: string;
  readonly kind: AcceptancePredicateKind;
  readonly statement: string;
  readonly requirementIds: readonly string[];
  /** Entity, endpoint, invariant, screen or node id that is exercised. */
  readonly target: string;
}

export interface ImplementationTrace {
  readonly sourceId: string;
  readonly sourceKind:
    | 'requirement'
    | 'component'
    | 'entity'
    | 'endpoint'
    | 'invariant'
    | 'rule'
    | 'screen';
  readonly paths: readonly string[];
}

/** Something approved upstream that generation did not implement. Never silently dropped. */
export interface ImplementationGap {
  readonly id: string;
  readonly source: 'requirement' | 'system' | 'design';
  readonly sourceId: string;
  readonly reason: string;
}

export interface ImplementationSpecV1 {
  readonly format: 'vpp-implementation-spec.v1';
  readonly profile: ImplementationProfile;
  readonly projectId: string;
  readonly productName: string;
  readonly upstream: {
    readonly brainstormSnapshotId: string;
    readonly systemSnapshotId: string;
    readonly designSnapshotId: string;
  };
  readonly specFingerprint: string;
  readonly requirements: readonly ImplementationRequirement[];
  readonly dataModel: SystemDataModel;
  readonly endpoints: readonly ImplementationEndpoint[];
  readonly predicates: readonly AcceptancePredicate[];
  readonly traces: readonly ImplementationTrace[];
  readonly gaps: readonly ImplementationGap[];
}

/** One generated file, before it becomes a Product source file. */
export interface GeneratedFile {
  readonly path: string;
  readonly content: string;
}

export interface DeriveImplementationSpecInput {
  readonly projectId: string;
  readonly brainstormSnapshotId: string;
  readonly systemSnapshotId: string;
  readonly designSnapshotId: string;
  readonly system: SystemPayloadV1;
  readonly design: DesignSceneArtifactV1;
}

const METHOD_FOR: Readonly<Record<EntityOperation, ImplementationEndpoint['method']>> = {
  list: 'GET',
  read: 'GET',
  create: 'POST',
  update: 'PATCH',
  delete: 'DELETE',
};
const SUCCESS_FOR: Readonly<Record<EntityOperation, ImplementationEndpoint['successStatus']>> = {
  list: 200,
  read: 200,
  create: 201,
  update: 200,
  delete: 204,
};
/** Every operation can fail with 400 only when it reads a body; see docs/GENERATED_FULLSTACK_PROFILE.md. */
const ERRORS_FOR: Readonly<Record<EntityOperation, ImplementationEndpoint['errorStatuses']>> = {
  list: [422],
  read: [404],
  create: [400, 409, 422],
  update: [400, 404, 409, 422],
  delete: [404, 409],
};

/** With sign-in, any request can lack a session or permission, and a body must be sent as JSON. */
const withAccessErrors = (operation: EntityOperation): ImplementationEndpoint['errorStatuses'] =>
  [
    ...ERRORS_FOR[operation],
    ...([401, 403] as const),
    ...(operation === 'create' || operation === 'update' ? ([415] as const) : []),
  ].sort((left, right) => left - right);

const endpointsFor = (entity: SystemEntity, signedIn: boolean): ImplementationEndpoint[] =>
  entity.operations.map((operation) => {
    const oneRow = operation === 'read' || operation === 'update' || operation === 'delete';
    return {
      id: `${entity.name}.${operation}`,
      method: METHOD_FOR[operation],
      path: endpointPath(entity, oneRow),
      entity: entity.name,
      successStatus: SUCCESS_FOR[operation],
      errorStatuses: signedIn ? withAccessErrors(operation) : ERRORS_FOR[operation],
    };
  });

const productNameFrom = (input: DeriveImplementationSpecInput): string => {
  const direction = input.system.brainstormAuthority.acceptedDecisions.find(
    (decision) => decision.id === 'product-direction',
  );
  const sentence = direction?.value.split(/[.!?\n]/u)[0]?.trim() ?? '';
  return sentence.length > 0 ? sentence.slice(0, 60) : input.projectId;
};

/** Words for a way in, or for kinds of user. These can be ruled out: "no sign-in is needed". */
const SIGN_IN =
  /\b(?:sign(?:s|ed|ing)?[ -]?(?:in|up)|log(?:s|ged|ging)?[ -]?(?:in|on)|passwords?|user accounts?|roles?|permissions?|admins?|administrators?|tenants?)\b/giu;
const RULED_OUT_BEFORE =
  /\b(?:no|not|without|never|(?:don|doesn|isn|aren|won)['’]t)\b[^,:]{0,24}$/iu;
const RULED_OUT_AFTER =
  /^[^,:]{0,16}\b(?:not|isn['’]t|aren['’]t) (?:needed|required|wanted|necessary)\b/iu;
/** Limits on who may do or see something. Here "not" is the limit itself, so it rules nothing out. */
const RESTRICTION = new RegExp(
  [
    String.raw`\bonly (?:the |an? )?\w+(?: \w+)? (?:can|may|should|is allowed to|are allowed to) (?:see|view|read|edit|change|delete|approve|access|manage)\b`,
    String.raw`\b(?:can|may|should) only (?:see|view|read|edit|change|delete|access|manage) (?:their|his|her|its|his or her) own\b`,
    String.raw`\b(?:see|view|read|edit|change|delete|access|manage)s? only (?:their|his|her) own\b`,
    String.raw`\b(?:users?|people|staff|members?|employees?|volunteers?|customers?|clients?|patients?|visitors?|guests?|viewers?|editors?|managers?|others?|anyone else|nobody else|no one else) (?:\w+ ){0,3}(?:can|may|must|should)(?: ?not|['’]t)? (?:see|view|read|edit|change|delete|approve|access)\b`,
    String.raw`\b(?:private|confidential) to\b`,
  ].join('|'),
  'iu',
);

/**
 * Whether an accepted decision asks for sign-in, roles or private data. It errs towards
 * saying yes, because a needless warning costs a line and a missing one leaves data open.
 */
export const asksForAccessControl = (statement: string): boolean =>
  statement
    .split(/[.;!?\n]/u)
    .some(
      (sentence) =>
        RESTRICTION.test(sentence) ||
        [...sentence.matchAll(SIGN_IN)].some(
          (match) =>
            !RULED_OUT_BEFORE.test(sentence.slice(0, match.index)) &&
            !RULED_OUT_AFTER.test(sentence.slice(match.index + match[0].length)),
        ),
    );

/** What a generated app cannot do by itself, because it reaches no service and runs nothing later. */
const OUTSIDE_THE_APP: readonly (readonly [RegExp, string])[] = [
  [
    /\b(?:(?:sms|e-?mail|text(?: message)?|push|whatsapp) (?:reminders?|notifications?|alerts?|receipts?|invoices?)|(?:send|sends|sent|sending|remind\w*|notif\w*|alert(?:s|ed)?|(?<!\b(?:the|an?|their|his|her|its|by|with|and|or) )(?:texts?|e-?mails?)) (?:the |a |an |every |each |all )?(?:members?|users?|people|customers?|clients?|patients?|owners?|borrowers?|staff|team|admins?|them|him|her|reminders?|notifications?|invitations?|messages?|newsletters?)\b|(?:told|tell|tells|told|informed?|invited?|reminded|notified) (?:\w+ ){0,4}by (?:sms|e-?mail|text(?: message)?|mail|phone|push|whatsapp)|(?:enviar?|envía|mandar?|avisar?|recordar) (?:\w+ ){0,3}(?:sms|correos?|e-?mails?|mensajes?|avisos?|recordatorios?|notificaciones))\b/giu,
    'send messages',
  ],
  [
    /\b(?:online payments?|pay(?:s|ing)? (?:\w+ )?(?:online|by card|with a card)|take (?:card|credit card) payments?|stripe|paypal|pag(?:ar|os?) (?:en línea|online|con tarjeta))(?!\p{L})/giu,
    'take payments',
  ],
  [
    /\b(?:(?:upload|attach|subir|adjuntar)\w* (?:\w+ ){0,4}(?:files?|photos?|pictures?|images?|documents?|receipts?|pdfs?|scans?|archivos?|fotos?|imágenes)|(?:file|photo|picture|image|document) uploads?)\b/giu,
    'keep uploaded files',
  ],
  [
    /\b(?:(?:nightly|scheduled) (?:job|run|report|backup|export)s?|automatically (?:every|each|after|once) (?:\w+ )?(?:nights?|mornings?|days?|weeks?|months?|hours?)|(?:run|runs|generate|generates|back up|export|exports|delete|deletes|archive|archives) (?:\w+ ){0,4}every (?:night|morning|day|week|month|hour))\b/giu,
    'do something at a set time',
  ],
  [
    /\b(?:sync\w*|integrat\w+|import\w*|export\w*) (?:\w+ ){0,3}(?:with|to|from|into) (?:google|outlook|slack|excel|quickbooks|salesforce|teams|calendar|another (?:app|system|service))\b/giu,
    'talk to another service',
  ],
];
const wantedOutside = (statement: string): readonly string[] =>
  OUTSIDE_THE_APP.filter(([pattern]) =>
    statement
      .split(/[.;!?\n]/u)
      .some((sentence) =>
        [...sentence.matchAll(pattern)].some(
          (match) =>
            !RULED_OUT_BEFORE.test(sentence.slice(0, match.index)) &&
            !RULED_OUT_AFTER.test(sentence.slice(match.index + match[0].length)),
        ),
      ),
  ).map(([, name]) => name);

const beginnings = (text: string): readonly string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).map((word) => word.slice(0, 4));
/** Said by nearly every rule and requirement, so sharing one of these shows nothing. */
const EVERYWHERE = new Set(
  beginnings('that this with from must only when then have been will each'),
);
/** Whether a sentence and a rule of the data model are about the same thing, beyond its entity. */
const aboutTheRule = (prose: string, entity: SystemEntity, rule: EntityInvariant): boolean => {
  const { message, kind: _kind, id, ...parts } = rule;
  void _kind;
  const named = JSON.stringify(parts);
  const names = entity.fields
    .filter(({ name }) => named.includes(`"${name}"`))
    .flatMap(({ label, values = [] }) => [
      label,
      ...values.filter((it) => named.includes(`"${it}"`)),
    ]);
  const own = new Set(beginnings(`${entity.name} ${entity.label} ${entity.plural}`));
  const about = new Set(beginnings([message, ...names].join(' ').replace(/_/gu, ' ')));
  return beginnings(prose).some(
    (word) => about.has(word) && !own.has(word) && !EVERYWHERE.has(word),
  );
};

/** Ways to sign in or recover an account that no generated app has. */
const UNSUPPORTED_SIGN_IN: readonly (readonly [RegExp, string])[] = [
  [
    /\b(?:verif(?:y|ies|ied)|confirm(?:s|ed)?) (?:\w+ ){0,3}e-?mails?\b|\be-?mail (?:address )?(?:verification|confirmation)\b/giu,
    'email verification',
  ],
  [
    /\b(?:reset|recover|forg[oe]t(?:ten)?)\w* (?:\w+ ){0,3}(?:passwords?|accounts?)\b|\b(?:password|account) (?:reset|recovery)\b/giu,
    'password recovery by email',
  ],
  [
    /\b(?:oauth|open ?id|saml|sso|single sign[ -]?on|social (?:login|sign[ -]?in)|(?:sign|log)[ -]?in with (?:google|github|microsoft|apple|facebook))\b/giu,
    'sign-in through another service',
  ],
  [
    /\b(?:mfa|2fa|(?:two|multi)[ -]?factor|authenticator apps?|passkeys?)\b/giu,
    'a second sign-in factor',
  ],
  [/\bmagic links?\b|\bpasswordless\b/giu, 'sign-in without a password'],
  [
    /\b(?:switch(?:es|ing)? (?:between )?|several |multiple |many |more than one )(?:organi[sz]ations?|workspaces?|teams?|tenants?)\b/giu,
    'one account in several organizations',
  ],
];
const OWN_ROWS_ASKED =
  /\b(?:only (?:see|view|read|edit|change|delete|access|manage)|(?:see|view|read|edit|change|delete|access|manage)s? only) (?:their|his|her|its|his or her) own\b/iu;
const RESTRICTED_ROLE_ASKED =
  /\bonly (?:\w+ ){1,8}(?:can|may|should|is allowed to|are allowed to) (see|view|read|edit|change|delete|approve|access|manage)\b/iu;

const names = (sentence: string, { name, plural, label }: SystemEntity): boolean =>
  [name, plural, label].some((word) =>
    new RegExp(String.raw`\b${word.replaceAll('_', '[ _-]').toLowerCase()}s?\b`, 'u').test(
      sentence.toLowerCase(),
    ),
  );

/** Whether some role is kept from doing this with the entity. */
const limitsVerb = (access: SystemAccess, entity: SystemEntity, verb: string): boolean => {
  const rule = entityAccessFor(access, entity.name);
  const guarded = (rule.guards ?? []).length > 0;
  // Approving is giving a row a value that only some may give, which is what a guard is.
  if (verb === 'approve') return guarded;
  const operations: readonly EntityOperation[] =
    verb === 'delete'
      ? ['delete']
      : verb === 'edit' || verb === 'change'
        ? ['update']
        : verb === 'manage'
          ? ['create', 'update', 'delete']
          : ['list', 'read'];
  return (
    (guarded && operations.includes('update')) ||
    (rule.ownRows?.operations ?? []).some((operation) => operations.includes(operation)) ||
    operations.some(
      (operation) =>
        entity.operations.includes(operation) &&
        (rule.allow[operation] ?? []).length < access.roles.length,
    )
  );
};

/**
 * What a decision asks for that the access contract does not carry. The contract is the only
 * evidence: a decision it does not trace to, a rule it does not contain and a way to sign in
 * that is never generated all stay open.
 */
const openAccessRequests = (
  requirement: ImplementationRequirement,
  model: SystemDataModel,
  access: SystemAccess,
): string[] => {
  const { statement } = requirement;
  const open: string[] = [];
  if (asksForAccessControl(statement) && !access.brainstormRefs.includes(requirement.id))
    open.push(
      'asks for sign-in, roles or private data, but the access rules do not say that they answer it.',
    );
  if (
    OWN_ROWS_ASKED.test(statement) &&
    !access.entities.some(({ ownRows }) => ownRows !== undefined)
  )
    open.push('limits people to their own rows, but no access rule does.');
  const limits = model.entities.some((entity) => {
    const rule = entityAccessFor(access, entity.name);
    return (
      rule.ownRows !== undefined ||
      (rule.guards ?? []).length > 0 ||
      entity.operations.some(
        (operation) => (rule.allow[operation] ?? []).length < access.roles.length,
      )
    );
  });
  for (const sentence of statement.split(/[.;!?\n]/u)) {
    const verb = RESTRICTED_ROLE_ASKED.exec(sentence)?.[1]?.toLowerCase();
    if (verb === undefined) continue;
    const named = model.entities.filter((entity) => names(sentence, entity));
    // The rule has to be about the thing the sentence names; one elsewhere answers nothing.
    const unlimited = named.filter((entity) => !limitsVerb(access, entity, verb));
    if (unlimited.length > 0)
      open.push(
        `lets only some roles ${verb} ${unlimited.map(({ label }) => label).join(' and ')}, but no access rule for it does.`,
      );
    else if (named.length === 0 && !limits)
      open.push('limits something to one role, but every role may do everything.');
  }
  const missing = UNSUPPORTED_SIGN_IN.filter(([pattern]) =>
    statement
      .split(/[.;!?\n]/u)
      .some((sentence) =>
        [...sentence.matchAll(pattern)].some(
          (match) =>
            !RULED_OUT_BEFORE.test(sentence.slice(0, match.index)) &&
            !RULED_OUT_AFTER.test(sentence.slice(match.index + match[0].length)),
        ),
      ),
  ).map(([, what]) => what);
  if (missing.length > 0) open.push(`asks for ${missing.join(' and ')}, which is not generated.`);
  return open;
};

/** What the accounts, roles and organizations must be shown to do. */
const accessPredicates = (
  model: SystemDataModel,
  access: SystemAccess,
): readonly AcceptancePredicate[] => {
  const predicates: AcceptancePredicate[] = [];
  const add = (
    kind: AcceptancePredicateKind,
    target: string,
    statement: string,
    refs: readonly string[] = [],
  ) =>
    predicates.push({
      id: `${kind}:${target}`,
      kind,
      statement,
      requirementIds: [...new Set([...access.brainstormRefs, ...refs])],
      target,
    });
  add('auth-registration', 'account', 'Signing up creates one organization and its administrator.');
  add('auth-sign-in', 'account', 'An unknown email and a wrong password get the same refusal.');
  add('auth-session', 'sign-out', 'Signing out ends the session on the server.');
  add('auth-session', 'everywhere', 'Signing out everywhere ends every session of the account.');
  add('auth-session', 'password', 'A new password ends the sessions the old one opened.');
  add('auth-session', 'expiry', 'A session ends when it is idle too long or too old.');
  add('auth-csrf', 'origin', 'A change sent from another site is refused.');
  add('auth-rate-limit', 'sign-in', 'Repeated wrong passwords are refused for a while.');
  add('auth-required', 'routes', 'Every API route without a rule, and every visitor, is refused.');
  add(
    'auth-invitation',
    'single-use',
    'An invitation link works once, even when used twice at once.',
  );
  add('auth-invitation', 'expiry', 'An expired or cancelled invitation link does not work.');
  add('auth-member', 'role', 'A new role applies at once and ends the sessions of the member.');
  add('auth-member', 'removal', 'A removed member loses access at once.');
  add('auth-last-admin', 'organization', 'An organization always keeps an administrator.');
  for (const entity of model.entities) {
    const rule = entityAccessFor(access, entity.name);
    add(
      'auth-tenant',
      entity.name,
      `${entity.label} rows of another organization cannot be seen, changed or referenced.`,
      entity.brainstormRefs,
    );
    if (
      entity.operations.some(
        (operation) => (rule.allow[operation] ?? []).length < access.roles.length,
      )
    )
      add(
        'auth-role',
        entity.name,
        `Each role can do with ${entity.label} rows only what its rule allows.`,
        entity.brainstormRefs,
      );
    if (rule.ownRows?.roles.some((role) => rule.allow.create?.includes(role)))
      add(
        'auth-own-rows',
        entity.name,
        `People limited to their own ${entity.label} rows cannot reach the rows of others.`,
        entity.brainstormRefs,
      );
    for (const guard of rule.guards ?? [])
      add('auth-guard', `${entity.name}.${guard.id}`, guard.message, entity.brainstormRefs);
  }
  add('ui-auth', 'sign-in', 'A visitor sees the sign-in form and no data.');
  add('ui-auth', 'sign-up', 'The sign-up form creates an account and opens the app.');
  add('ui-auth', 'sign-out', 'The sign-out button returns to the sign-in form.');
  add('ui-auth', 'accept-invite', 'An invitation link opens a form that joins the organization.');
  add('ui-auth', 'members', 'An administrator can invite a member and copy the link.');
  return predicates;
};

/**
 * The entity whose status moves exactly as a state model says: the same states, the same start
 * and the same changes, no more and no fewer. Then the server enforces the whole of it.
 */
const transitionsOf = (
  { states, initialStateId, transitions }: SystemStateModel,
  model: SystemDataModel,
): SystemEntity | undefined => {
  const word = (text: string) =>
    text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '_');
  const names = new Map(states.map(({ id, name }) => [id, word(name)]));
  const same = (left: readonly string[], right: readonly string[]) =>
    [...new Set(left)].sort().join() === [...new Set(right)].sort().join();
  return model.entities.find((entity) =>
    entity.invariants.some(
      (rule) =>
        rule.kind === 'transitions' &&
        word(rule.initial) === names.get(initialStateId) &&
        same(entity.fields.find(({ name }) => name === rule.field)?.values?.map(word) ?? [], [
          ...names.values(),
        ]) &&
        same(
          rule.allowed.map(({ from, to }) => `${word(from)}>${word(to)}`),
          transitions.map(
            ({ fromStateId, toStateId }) => `${names.get(fromStateId)}>${names.get(toStateId)}`,
          ),
        ),
    ),
  );
};

/**
 * Derives the implementation contract from exact accepted snapshots.
 *
 * Pure and deterministic: the same snapshots always produce the same spec and the same
 * fingerprint. Every upstream item is either traced to a generated path or reported as a
 * gap, so nothing approved is silently dropped.
 */
export const deriveImplementationSpec = (
  input: DeriveImplementationSpecInput,
): ImplementationSpecV1 => {
  const { system, design } = input;
  const model: SystemDataModel = system.dataModel ?? { entities: [] };
  const hasServer = model.entities.length > 0;
  const access = hasServer ? model.access : undefined;
  const profile: ImplementationProfile = hasServer
    ? 'fullstack-hono-pglite.v1'
    : 'frontend-only.v1';
  const requirements: ImplementationRequirement[] =
    system.brainstormAuthority.acceptedDecisions.map((decision) => ({
      id: decision.id,
      title: decision.label,
      statement: decision.value,
      ...decision.requirement,
    }));
  const endpoints = hasServer
    ? model.entities.flatMap((entity) => endpointsFor(entity, access !== undefined))
    : [];

  const predicates: AcceptancePredicate[] = [];
  for (const entity of hasServer ? model.entities : []) {
    const ops = new Set<EntityOperation>(entity.operations);
    const refs = entity.brainstormRefs;
    const add = (kind: AcceptancePredicateKind, target: string, statement: string) =>
      predicates.push({
        id: `${kind}:${target}`,
        kind,
        statement,
        requirementIds: [...refs],
        target,
      });
    if (ops.has('create') || ops.has('list'))
      add(
        'api-create-read',
        `${entity.name}.${ops.has('create') ? 'create' : 'list'}`,
        `${entity.label} created through the API is returned by read and list.`,
      );
    if (ops.has('update'))
      add(
        'api-update',
        `${entity.name}.update`,
        `${entity.label} updates through PATCH and returns the merged row.`,
      );
    if (ops.has('delete'))
      add(
        'api-delete',
        `${entity.name}.delete`,
        `${entity.label} deletes once, then reads as not found.`,
      );
    if (ops.has('create') || ops.has('update'))
      add(
        'api-validation',
        `${entity.name}.${ops.has('create') ? 'create' : 'update'}`,
        `Invalid ${entity.label} bodies are refused with 422 and a field map.`,
      );
    if (ops.has('read') || ops.has('update') || ops.has('delete'))
      add('api-not-found', `${entity.name}.read`, `Unknown ${entity.label} ids answer 404.`);
    if (ops.has('create'))
      add(
        'persistence-restart',
        entity.name,
        `${entity.label} rows survive a restart of the process.`,
      );
    if (ops.has('create'))
      add(
        'ui-form-submit',
        `${entity.name}.create`,
        `The ${entity.label} form submits to the API and shows the result.`,
      );
    for (const field of entity.fields) {
      if (field.unique)
        add(
          'db-unique',
          `${entity.name}.${field.name}`,
          `Two ${entity.label} rows cannot share ${field.label}.`,
        );
      if (field.type === 'reference')
        add(
          'db-reference',
          `${entity.name}.${field.name}`,
          `${entity.label} ${field.label} must reference an existing row.`,
        );
    }
    for (const invariant of entity.invariants) {
      if (invariant.kind === 'unique-together')
        add('db-unique', `${entity.name}.${invariant.id}`, invariant.message);
      else add('invariant', `${entity.name}.${invariant.id}`, invariant.message);
    }
  }
  if (access !== undefined) predicates.push(...accessPredicates(model, access));
  for (const screen of design.screens) {
    predicates.push({
      id: `ui-screen:${screen.id}`,
      kind: 'ui-screen',
      statement: `Screen "${screen.name}" renders at ${screen.route}.`,
      requirementIds: [],
      target: screen.id,
    });
    predicates.push({
      id: `ui-navigation:${screen.id}`,
      kind: 'ui-navigation',
      statement: `Navigation reaches "${screen.name}" at ${screen.route}.`,
      requirementIds: [],
      target: screen.id,
    });
  }

  const traces: ImplementationTrace[] = [];
  for (const requirement of requirements) {
    const paths = model.entities
      .filter((entity) => entity.brainstormRefs.includes(requirement.id))
      .flatMap((entity) => entityPaths(entity));
    if (access?.brainstormRefs.includes(requirement.id)) paths.push(...ACCESS_PATHS);
    traces.push({
      sourceId: requirement.id,
      sourceKind: 'requirement',
      paths: [...new Set(paths)],
    });
  }
  for (const entity of model.entities) {
    traces.push({ sourceId: entity.name, sourceKind: 'entity', paths: entityPaths(entity) });
    for (const invariant of entity.invariants) {
      const migrationBacked = invariant.kind === 'unique-together' || invariant.kind === 'ordered';
      traces.push({
        sourceId: `${entity.name}.${invariant.id}`,
        sourceKind: 'invariant',
        paths: [
          ...(migrationBacked ? ['drizzle/0000_init.sql'] : []),
          ...entityPaths(entity).filter((path) => path.startsWith('server/routes/')),
        ],
      });
    }
  }
  for (const entity of model.entities)
    for (const operation of entity.operations)
      traces.push({
        sourceId: `${entity.name}.${operation}`,
        sourceKind: 'endpoint',
        paths: entityPaths(entity).filter((path) => path.startsWith('server/routes/')),
      });
  for (const screen of design.screens)
    traces.push({ sourceId: screen.id, sourceKind: 'screen', paths: [screenFile(screen.name)] });
  for (const component of system.components) {
    const paths = componentPaths(component.kind, hasServer, access !== undefined);
    if (paths !== null) traces.push({ sourceId: component.id, sourceKind: 'component', paths });
  }

  for (const element of [...system.rules, ...system.constraints, ...system.failureModes]) {
    const targets = (element.enforcedBy ?? []).filter((target) =>
      enforcementTargets(model).includes(target),
    );
    if (hasServer && targets.length > 0)
      traces.push({
        sourceId: element.id,
        sourceKind: 'rule',
        paths: [
          ...new Set(
            targets.flatMap((target) =>
              target === 'access'
                ? [...ACCESS_PATHS]
                : model.entities
                    .filter(({ name }) => name === target.split('.')[0])
                    .flatMap((entity) => entityPaths(entity))
                    .filter((path) => path.startsWith('server/routes/')),
            ),
          ),
        ],
      });
  }

  const kept = new Map(system.stateModels.map((item) => [item.id, transitionsOf(item, model)]));
  for (const [sourceId, entity] of kept)
    if (hasServer && entity !== undefined)
      traces.push({
        sourceId,
        sourceKind: 'rule',
        paths: entityPaths(entity).filter((path) => path.startsWith('server/routes/')),
      });

  const gaps: ImplementationGap[] = [];
  const gap = (source: ImplementationGap['source'], sourceId: string, reason: string) =>
    gaps.push({ id: `gap-${source}-${sourceId}`, source, sourceId, reason });
  for (const requirement of requirements) {
    const criteria = requirement.criteria?.length ?? 0;
    // A plan from before versioned requirements keeps the specification it was approved with.
    const outside = requirement.version === undefined ? [] : wantedOutside(requirement.statement);
    if (outside.length > 0)
      gap(
        'requirement',
        requirement.id,
        `"${requirement.title}" seems to need the app to ${outside.join(' and ')}. No generated app does that, so check what of it is really built.`,
      );
    else if (requirement.type === 'nonfunctional')
      gap(
        'requirement',
        requirement.id,
        `"${requirement.title}" is a quality of the whole app. No generated code or test shows that it is met, so check it by hand.`,
      );
    else if (
      !model.entities.some((entity) => entity.brainstormRefs.includes(requirement.id)) &&
      !access?.brainstormRefs.includes(requirement.id)
    )
      gap(
        'requirement',
        requirement.id,
        `"${requirement.title}" is not tied to any generated part, so nothing here shows that it is met.`,
      );
    else if (criteria > 0)
      gap(
        'requirement',
        `${requirement.id}-criteria`,
        `"${requirement.title}" has ${criteria} acceptance ${criteria === 1 ? 'check' : 'checks'} written in the plan. The generated tests follow the data model, not that wording, so go through ${criteria === 1 ? 'it' : 'them'} by hand.`,
      );
    else if (requirement.version !== undefined)
      gap(
        'requirement',
        `${requirement.id}-unchecked`,
        `"${requirement.title}" is tied to generated parts, but the plan does not say how to tell that it works. Nothing here shows that it is met.`,
      );
    if (access !== undefined) {
      const open = openAccessRequests(requirement, model, access);
      if (open.length > 0)
        gap(
          'requirement',
          `${requirement.id}-access-control`,
          `"${requirement.title}" ${open.join(' It also ')}`,
        );
    } else if (hasServer && asksForAccessControl(requirement.statement))
      gap(
        'requirement',
        `${requirement.id}-access-control`,
        `"${requirement.title}" asks for sign-in, roles or private data. This app has none of them: anyone who can open it can read and change everything in it.`,
      );
  }
  for (const part of system.staleParts ?? [])
    gap(
      'system',
      `${part.partId}-${part.requirementId}-stale`,
      part.change === 'removed'
        ? `"${part.partName}" was designed for ${part.requirementId}, which is no longer in the first version.`
        : `"${part.partName}" was designed for an earlier version of ${part.requirementId}, and nobody has looked at it since.`,
    );
  /** Whether something generated really enforces it: a rule of the data model, or access control. */
  const enforced = (
    item: EnforceableElement & {
      readonly condition?: string;
      readonly effect?: string;
      readonly description?: string;
    },
  ): boolean => {
    const targets = item.enforcedBy ?? [];
    const prose = [item.condition, item.effect, item.description].filter(Boolean).join('. ');
    return (
      hasServer &&
      targets.length > 0 &&
      targets.every((target) => enforcementTargets(model).includes(target)) &&
      wantedOutside(prose).length === 0 &&
      // Naming a rule is a claim. One about something else enforces nothing of what is written.
      targets.every((target) => {
        const [name, id] = target.split('.');
        const entity = model.entities.find((item) => item.name === name);
        const rule = entity?.invariants.find((item) => item.id === id);
        return (
          entity === undefined ||
          rule === undefined ||
          aboutTheRule(`${item.name}. ${prose}`, entity, rule)
        );
      }) &&
      // Access rules answer only prose about who may do what, and only what they really limit.
      (!targets.includes('access') ||
        (access !== undefined &&
          asksForAccessControl(prose) &&
          openAccessRequests(
            { id: access.brainstormRefs[0] ?? '', title: item.name, statement: prose },
            model,
            access,
          ).length === 0))
    );
  };
  for (const rule of system.rules.filter((item) => !enforced(item)))
    gap(
      'system',
      rule.id,
      `System rule "${rule.name}" is not compiled into generated code; only the data model invariants are enforced. Name the one that says the same, or add one.`,
    );
  for (const constraint of system.constraints.filter((item) => !enforced(item)))
    gap(
      'system',
      constraint.id,
      `Constraint "${constraint.name}" is not enforced by generated code.`,
    );
  for (const failure of system.failureModes.filter((item) => !enforced(item)))
    gap(
      'system',
      failure.id,
      `Failure mode "${failure.name}" has no generated detection or mitigation.`,
    );
  for (const stateModel of system.stateModels.filter(({ id }) => kept.get(id) === undefined))
    gap(
      'system',
      stateModel.id,
      `State model "${stateModel.name}" is not what the generated code enforces: no "transitions" invariant has the same states, start and changes.`,
    );
  for (const flow of system.flows)
    if (flow.flowType === 'control')
      gap(
        'system',
        flow.id,
        `Control flow "${flow.name}" is not generated; generation does not implement orchestration logic.`,
      );
  for (const component of system.components) {
    if (
      (component.kind === 'API' || component.kind === 'Service' || component.kind === 'Database') &&
      !hasServer
    )
      gap(
        'system',
        component.id,
        `${component.kind} component "${component.name}" is not generated in the frontend-only profile; the data model is empty.`,
      );
    if (component.kind === 'Auth' && access === undefined)
      gap(
        'system',
        `${component.id}-access-control`,
        `Auth component "${component.name}" is not generated. This app has no sign-in or roles: anyone who can open it can read and change everything in it.`,
      );
    if (
      component.kind === 'Worker' ||
      component.kind === 'Queue' ||
      component.kind === 'ExternalService' ||
      component.kind === 'Storage'
    )
      gap(
        'system',
        component.id,
        `${component.kind} component "${component.name}" is not generated; background work, queues, external services and file storage are out of scope for this profile.`,
      );
  }

  const fingerprint = sha256CanonicalJson({
    upstream: {
      brainstormSnapshotId: input.brainstormSnapshotId,
      systemSnapshotId: input.systemSnapshotId,
      designSnapshotId: input.designSnapshotId,
    },
    dataModel: model,
    design,
    // Left out for plans without versioned requirements, so their fingerprints never move.
    ...(requirements.some(({ version }) => version !== undefined) ? { requirements } : {}),
  });
  if (!fingerprint.ok)
    throw new Error(`Implementation spec cannot be fingerprinted at ${fingerprint.error.path}.`);

  return {
    format: 'vpp-implementation-spec.v1',
    profile,
    projectId: input.projectId,
    productName: productNameFrom(input),
    upstream: {
      brainstormSnapshotId: input.brainstormSnapshotId,
      systemSnapshotId: input.systemSnapshotId,
      designSnapshotId: input.designSnapshotId,
    },
    specFingerprint: fingerprint.value,
    requirements,
    dataModel: model,
    endpoints,
    predicates,
    traces,
    gaps,
  };
};

export interface OutdatedRequirement extends DecisionChange {
  /** The generated files that trace to it. */
  readonly paths: readonly string[];
}

/** What an app was built from that the accepted plan no longer says, and what it never saw. */
export const outdatedRequirements = (
  spec: Pick<ImplementationSpecV1, 'requirements' | 'traces'>,
  accepted: readonly AcceptedDecision[],
): { readonly changed: readonly OutdatedRequirement[]; readonly added: readonly string[] } => {
  const built = spec.requirements.map(
    ({ id, title, statement, version, type, priority, authority, criteria }): AcceptedDecision => ({
      id,
      label: title,
      value: statement,
      status: 'Confirmed',
      ...(version === undefined
        ? {}
        : {
            requirement: {
              version,
              type: type ?? 'functional',
              priority: priority ?? 'should',
              authority: authority ?? 'product-pal',
              criteria: criteria ?? [],
            },
          }),
    }),
  );
  return {
    changed: changedDecisions(built, accepted).map((change) => ({
      ...change,
      paths:
        spec.traces.find(
          ({ sourceKind, sourceId }) => sourceKind === 'requirement' && sourceId === change.id,
        )?.paths ?? [],
    })),
    added: accepted.map(({ id }) => id).filter((id) => !built.some((was) => was.id === id)),
  };
};

/** Generated paths for a System component; null when the component carries no implementation trace. */
const componentPaths = (
  kind: string | undefined,
  hasServer: boolean,
  signedIn: boolean,
): string[] | null => {
  if (kind === 'Auth') return signedIn ? [...ACCESS_PATHS] : null;
  if (kind === 'Client') return ['src/App.tsx'];
  if (kind === 'API' || kind === 'Service') return hasServer ? ['server/app.ts'] : null;
  if (kind === 'Database') return hasServer ? ['server/db.ts', 'server/schema.ts'] : null;
  return null;
};

/** Structural check for a stored spec. The data model is re-parsed, never trusted. */
export const isImplementationSpec = (value: unknown): value is ImplementationSpecV1 => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const spec = value as Partial<ImplementationSpecV1>;
  const upstream = spec.upstream as Partial<ImplementationSpecV1['upstream']> | undefined;
  return (
    spec.format === 'vpp-implementation-spec.v1' &&
    IMPLEMENTATION_PROFILES.includes(spec.profile as ImplementationProfile) &&
    typeof spec.projectId === 'string' &&
    typeof spec.productName === 'string' &&
    typeof spec.specFingerprint === 'string' &&
    typeof upstream?.brainstormSnapshotId === 'string' &&
    typeof upstream.systemSnapshotId === 'string' &&
    typeof upstream.designSnapshotId === 'string' &&
    [spec.requirements, spec.endpoints, spec.predicates, spec.traces, spec.gaps].every((list) =>
      Array.isArray(list),
    ) &&
    parseSystemDataModel(spec.dataModel).ok
  );
};
