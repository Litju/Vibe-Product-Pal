/**
 * Which of the evaluator's own receipts prove each requirement predicate.
 *
 * Nothing the repository prints is used here. A predicate is proved only when every receipt
 * named for it was produced by this run and passed. A kind this table does not know is unproved.
 */
const API = {
  'api-create-read': ({ entity, name }) =>
    entity.operations.includes('create')
      ? [
          `${name}:create`,
          ...(entity.operations.includes('read') ? [`${name}:read`] : []),
          ...(entity.operations.includes('list') ? [`${name}:list-and-pagination`] : []),
        ]
      : [`${name}:list-only`],
  'api-update': ({ name }) => [`${name}:update`],
  'api-delete': ({ name }) => [`${name}:delete`],
  'api-validation': ({ name }) => [`${name}:validation`],
  'api-not-found': ({ name }) => [`${name}:not-found`],
  'db-unique': ({ entity, name, member }) =>
    entity.fields.some((field) => field.name === member && field.unique)
      ? [`${name}:unique:${member}`]
      : [`${name}:invariant:${member}`],
  'db-reference': ({ name, member }) => [`${name}:reference:${member}`],
  invariant: ({ name, member }) => [`${name}:invariant:${member}`],
  'persistence-restart': ({ name }) => [`${name}:persistence`],
};
/** Steps of auth-checks.mjs. `*` stands for the entity the predicate names. */
const AUTH = {
  'auth-registration:account': ['sign-up'],
  'auth-sign-in:account': ['uniform-sign-in', 'cookie'],
  'auth-session:sign-out': ['session-revoked', 'session-fixation'],
  'auth-session:everywhere': ['session-revoked'],
  'auth-session:password': ['session-revoked', 'password-race'],
  'auth-session:expiry': ['session-expiry'],
  'auth-csrf:origin': ['forged-origin'],
  'auth-rate-limit:sign-in': ['rate-limit'],
  'auth-required:routes': ['anonymous'],
  'auth-invitation:single-use': ['invitations'],
  'auth-invitation:expiry': ['invitations', 'invitation-expiry'],
  'auth-member:role': ['members'],
  'auth-member:removal': ['members'],
  'auth-last-admin:organization': ['last-administrator'],
  'auth-tenant': ['second-organization', 'account-tenant', '*:tenant'],
  'auth-role': ['*:roles'],
  'auth-own-rows': ['*:own-rows'],
};
const BROWSER = {
  'ui-auth': (target) => [`browser:auth:${target}`],
  'ui-screen': (target) => [`browser:screen:${target}`],
  'ui-navigation': (target) => [`browser:navigation:${target}`],
  'ui-form-submit': (target) => [`browser:form:${target.split('.')[0]}`],
};

/** Receipt ids that together prove the predicate, or null when nothing here can prove it. */
export const evidenceFor = (predicate, spec, { prefix = 'api', extra = {} } = {}) => {
  if (Object.hasOwn(extra, predicate.kind)) return extra[predicate.kind](predicate, prefix);
  if (Object.hasOwn(BROWSER, predicate.kind)) return BROWSER[predicate.kind](predicate.target);
  if (predicate.kind === 'auth-guard') {
    const [entityName, guard] = predicate.target.split('.');
    return [`${prefix}:auth:${entityName}:guard:${guard}`];
  }
  const auth = AUTH[`${predicate.kind}:${predicate.target}`] ?? AUTH[predicate.kind];
  if (auth !== undefined)
    return auth.map((step) => `${prefix}:auth:${step.replace('*', () => predicate.target)}`);
  if (!Object.hasOwn(API, predicate.kind)) return null;
  const [name, member] = predicate.target.split('.');
  const entity = spec.dataModel.entities.find((candidate) => candidate.name === name);
  if (entity === undefined) return null;
  return API[predicate.kind]({ entity, name, member }).map((id) => `${prefix}:${id}`);
};

/** Every predicate with its verdict and the receipts it rests on. */
export const coverageOf = (spec, receipts, options) => {
  const status = new Map();
  // A step that ran twice counts by its worst result, so a retry cannot hide a failure.
  for (const receipt of receipts)
    if (status.get(receipt.id) === undefined || status.get(receipt.id) === 'passed')
      status.set(receipt.id, receipt.status);
  return spec.predicates.map((predicate) => {
    const evidence = evidenceFor(predicate, spec, options);
    const results = (evidence ?? []).map((id) => status.get(id) ?? 'not-run');
    return {
      id: predicate.id,
      kind: predicate.kind,
      statement: predicate.statement,
      requirementIds: predicate.requirementIds,
      evidence: evidence ?? [],
      status:
        results.length === 0
          ? 'not-covered'
          : results.includes('failed')
            ? 'failed'
            : results.every((result) => result === 'passed')
              ? 'proved'
              : 'not-covered',
    };
  });
};
