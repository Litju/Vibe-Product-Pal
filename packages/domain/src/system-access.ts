import type {
  DataModelFailure,
  EntityOperation,
  SystemDataModel,
  SystemEntity,
} from './system-data-model';

/**
 * Who may do what, as data. An app whose data model carries this contract is generated with
 * accounts, sessions, organizations and invitations, and every rule below is enforced on the
 * server. Nothing is allowed unless a rule here allows it.
 */
export const REQUIRED_ROLES = ['admin', 'member'] as const;
export const ACCESS_LIMITS = Object.freeze({ maxRoles: 8, maxGuardsPerEntity: 8 });

export interface AccessRole {
  /** snake_case identifier. `admin` manages members and invitations; `member` is the plain role. */
  readonly name: string;
  readonly label: string;
}

export const OWN_ROW_OPERATIONS = ['read', 'update', 'delete'] as const;
export type OwnRowOperation = (typeof OWN_ROW_OPERATIONS)[number];

/** These roles may use the operations only on rows they created. `read` covers lists too. */
export interface OwnRowsRule {
  readonly roles: readonly string[];
  readonly operations: readonly OwnRowOperation[];
}

/**
 * Only these roles may give the field one of these values. A row that holds one is theirs to
 * change or delete, so an approved request cannot be edited by the person who sent it.
 */
export interface AccessGuard {
  readonly id: string;
  readonly field: string;
  readonly values: readonly string[];
  readonly roles: readonly string[];
  readonly message: string;
}

export interface EntityAccess {
  readonly entity: string;
  /** The roles allowed for each operation the entity declares. */
  readonly allow: Readonly<Partial<Record<EntityOperation, readonly string[]>>>;
  readonly ownRows?: OwnRowsRule;
  readonly guards?: readonly AccessGuard[];
}

export interface SystemAccess {
  readonly roles: readonly AccessRole[];
  /** Exactly one entry for each entity. */
  readonly entities: readonly EntityAccess[];
  readonly brainstormRefs: readonly string[];
}

/** Table names and URL segments the generated accounts use. */
export const ACCESS_RESERVED_PLURALS: readonly string[] = [
  'auth',
  'users',
  'organizations',
  'memberships',
  'sessions',
  'invitations',
];
export const ACCESS_RESERVED_FIELDS: readonly string[] = ['organization_id', 'created_by'];

export const entityAccessFor = (access: SystemAccess, entity: string): EntityAccess => {
  const found = access.entities.find((candidate) => candidate.entity === entity);
  if (found === undefined) throw new Error(`The access contract has no rule for ${entity}.`);
  return found;
};

export const rolesFor = (rule: EntityAccess, operation: EntityOperation): readonly string[] =>
  rule.allow[operation] ?? [];

/** Whether a role may use the operation only on rows it created. Rows it cannot read are out of reach. */
export const limitedToOwnRows = (
  rule: EntityAccess,
  role: string,
  operation: OwnRowOperation,
): boolean =>
  rule.ownRows !== undefined &&
  rule.ownRows.roles.includes(role) &&
  (rule.ownRows.operations.includes(operation) || rule.ownRows.operations.includes('read'));

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const bad = (path: string, message: string): DataModelFailure => ({ ok: false, path, message });
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= max &&
  !value.includes('\u0000');

const keysProblem = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  path: string,
): DataModelFailure | null => {
  const unknown = Object.keys(value).find((key) => ![...required, ...optional].includes(key));
  if (unknown !== undefined)
    return bad(
      path,
      `unknown key "${unknown}". Allowed keys are ${[...required, ...optional].join(', ')}.`,
    );
  const missing = required.find((key) => !Object.hasOwn(value, key));
  return missing === undefined ? null : bad(path, `missing required key "${missing}".`);
};

/** A non-empty list of distinct values taken from `known`. */
const listProblem = (
  value: unknown,
  known: readonly string[],
  what: string,
  path: string,
): DataModelFailure | null =>
  !Array.isArray(value) ||
  value.length === 0 ||
  new Set(value).size !== value.length ||
  value.some((item) => !known.includes(item as string))
    ? bad(
        path,
        `must be a non-empty list of distinct ${what} from ${known.join(', ') || 'none'}. Got ${JSON.stringify(value)}.`,
      )
    : null;

const guardProblem = (
  guard: unknown,
  path: string,
  entity: SystemEntity,
  roles: readonly string[],
  editors: readonly string[],
): DataModelFailure | null => {
  if (!record(guard)) return bad(path, 'a guard must be an object.');
  const shape = keysProblem(guard, ['id', 'field', 'values', 'roles', 'message'], [], path);
  if (shape) return shape;
  if (typeof guard.id !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/u.test(guard.id))
    return bad(`${path}.id`, 'guard id must be snake_case.');
  if (!text(guard.message, 300))
    return bad(`${path}.message`, 'message must be 1 to 300 characters.');
  const field = entity.fields.find(({ name }) => name === guard.field);
  if (field?.type !== 'enum')
    return bad(`${path}.field`, 'a guard names an enum field of this entity.');
  const values = listProblem(guard.values, field.values ?? [], 'values', `${path}.values`);
  if (values) return values;
  const who = listProblem(guard.roles, roles, 'roles', `${path}.roles`);
  if (who) return who;
  const allowed = guard.roles as string[];
  if (!allowed.includes('admin'))
    return bad(`${path}.roles`, 'must include admin: an administrator can always correct a row.');
  const powerless = allowed.find((role) => !editors.includes(role));
  if (powerless !== undefined)
    return bad(
      `${path}.roles`,
      `"${powerless}" may neither create nor update ${entity.name}, so it can never use this guard.`,
    );
  const flow = entity.invariants.find(
    (invariant) => invariant.kind === 'transitions' && invariant.field === field.name,
  );
  const start = flow?.kind === 'transitions' ? flow.initial : field.defaultValue;
  if (typeof start === 'string' && (guard.values as string[]).includes(start))
    return bad(
      `${path}.values`,
      `"${start}" is the value a new row starts at, so it cannot be kept for some roles.`,
    );
  const locked = entity.invariants.find(
    (rule) =>
      rule.kind === 'locked-when' &&
      rule.when.field === field.name &&
      rule.when.values.some((value) => (guard.values as string[]).includes(value)),
  );
  if (locked !== undefined)
    return bad(
      `${path}.values`,
      `"${locked.id}" already stops everyone from changing such a row, and this guard would let some roles do it. Keep one of the two for that value.`,
    );
  return null;
};

const entityProblem = (
  rule: unknown,
  path: string,
  entities: ReadonlyMap<string, SystemEntity>,
  roles: readonly string[],
): DataModelFailure | null => {
  if (!record(rule)) return bad(path, 'an entity rule must be an object.');
  const shape = keysProblem(rule, ['entity', 'allow'], ['ownRows', 'guards'], path);
  if (shape) return shape;
  const entity = entities.get(String(rule.entity));
  if (entity === undefined)
    return bad(
      `${path}.entity`,
      `"${String(rule.entity)}" is not an entity in this model. Entities: ${[...entities.keys()].join(', ')}.`,
    );
  if (!record(rule.allow)) return bad(`${path}.allow`, 'allow maps each operation to its roles.');
  const operations = keysProblem(rule.allow, entity.operations, [], `${path}.allow`);
  if (operations) return operations;
  for (const operation of entity.operations) {
    const who = listProblem(rule.allow[operation], roles, 'roles', `${path}.allow.${operation}`);
    if (who) return who;
    if (!(rule.allow[operation] as string[]).includes('admin'))
      return bad(`${path}.allow.${operation}`, 'must include admin.');
  }
  if (rule.ownRows !== undefined) {
    const at = `${path}.ownRows`;
    if (!record(rule.ownRows)) return bad(at, 'ownRows is an object with roles and operations.');
    const own = keysProblem(rule.ownRows, ['roles', 'operations'], [], at);
    if (own) return own;
    const who = listProblem(rule.ownRows.roles, roles, 'roles', `${at}.roles`);
    if (who) return who;
    if ((rule.ownRows.roles as string[]).includes('admin'))
      return bad(`${at}.roles`, 'cannot include admin, who works with every row.');
    const what = listProblem(
      rule.ownRows.operations,
      OWN_ROW_OPERATIONS.filter(
        (operation) =>
          entity.operations.includes(operation) ||
          (operation === 'read' && entity.operations.includes('list')),
      ),
      'operations',
      `${at}.operations`,
    );
    if (what) return what;
  }
  if (rule.guards !== undefined) {
    if (!Array.isArray(rule.guards) || rule.guards.length > ACCESS_LIMITS.maxGuardsPerEntity)
      return bad(
        `${path}.guards`,
        `guards is a list of at most ${ACCESS_LIMITS.maxGuardsPerEntity} rules.`,
      );
    const editors = [
      ...((rule.allow.create as string[] | undefined) ?? []),
      ...((rule.allow.update as string[] | undefined) ?? []),
    ];
    const ids = new Set<unknown>();
    for (const [index, guard] of rule.guards.entries()) {
      const at = `${path}.guards[${index}]`;
      const problem = guardProblem(guard, at, entity, roles, editors);
      if (problem) return problem;
      const { id } = guard as AccessGuard;
      if (ids.has(id)) return bad(`${at}.id`, `guard id "${id}" is used twice.`);
      ids.add(id);
    }
  }
  return null;
};

/** Rules that would let one entity's permission reach around another's. */
const referenceProblem = (
  access: SystemAccess,
  entities: ReadonlyMap<string, SystemEntity>,
): DataModelFailure | null => {
  for (const [index, rule] of access.entities.entries()) {
    const entity = entities.get(rule.entity)!;
    for (const field of entity.fields) {
      if (field.type !== 'reference' || field.references === undefined) continue;
      const target = entities.get(field.references)!;
      const targetRule = entityAccessFor(access, target.name);
      // Choosing a row means seeing it.
      for (const operation of ['create', 'update'] as const)
        for (const role of rolesFor(rule, operation))
          for (const look of ['list', 'read'] as const)
            if (target.operations.includes(look) && !rolesFor(targetRule, look).includes(role))
              return bad(
                `dataModel.access.entities[${index}].allow.${operation}`,
                `"${role}" chooses a ${target.name} for ${entity.name}.${field.name}, so it must also be allowed to ${look} ${target.name}.`,
              );
      // Deleting the parent deletes these rows, so it needs the right to delete any of them.
      if (field.onDelete !== 'cascade') continue;
      for (const role of rolesFor(targetRule, 'delete')) {
        const mayDelete = entity.operations.includes('delete')
          ? rolesFor(rule, 'delete').includes(role)
          : role === 'admin';
        if (
          !mayDelete ||
          limitedToOwnRows(rule, role, 'delete') ||
          (rule.guards ?? []).some((guard) => !guard.roles.includes(role))
        )
          return bad(
            `dataModel.access.entities[${access.entities.indexOf(targetRule)}].allow.delete`,
            `"${role}" may delete ${target.name}, which also deletes every ${entity.name} in it, but "${role}" may not delete every ${entity.name}. Use onDelete "restrict" on ${entity.name}.${field.name}, or change the roles.`,
          );
      }
    }
  }
  return null;
};

/**
 * Checks an untrusted access contract against entities that are already valid. Messages are
 * written for the model author, like those of parseSystemDataModel.
 */
export const accessProblem = (
  value: unknown,
  list: readonly SystemEntity[],
): DataModelFailure | null => {
  const path = 'dataModel.access';
  if (!record(value)) return bad(path, 'access must be an object with roles and entities.');
  const shape = keysProblem(value, ['roles', 'entities', 'brainstormRefs'], [], path);
  if (shape) return shape;
  if (list.length === 0) return bad(path, 'access needs at least one entity to protect.');
  const refs = value.brainstormRefs;
  if (
    !Array.isArray(refs) ||
    !refs.every((ref) => typeof ref === 'string' && ref.length > 0 && ref.length <= 128) ||
    new Set(refs).size !== refs.length
  )
    return bad(
      `${path}.brainstormRefs`,
      'brainstormRefs is a list of distinct accepted decision ids.',
    );
  if (!Array.isArray(value.roles) || value.roles.length > ACCESS_LIMITS.maxRoles)
    return bad(`${path}.roles`, `roles is a list of at most ${ACCESS_LIMITS.maxRoles} roles.`);
  const roles: string[] = [];
  for (const [index, role] of value.roles.entries()) {
    const at = `${path}.roles[${index}]`;
    if (!record(role)) return bad(at, 'a role must be an object.');
    const roleShape = keysProblem(role, ['name', 'label'], [], at);
    if (roleShape) return roleShape;
    if (typeof role.name !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/u.test(role.name))
      return bad(`${at}.name`, 'a role name must be snake_case, at most 40 characters.');
    if (roles.includes(role.name)) return bad(`${at}.name`, `role "${role.name}" is used twice.`);
    if (!text(role.label, 60)) return bad(`${at}.label`, 'label must be 1 to 60 characters.');
    roles.push(role.name);
  }
  const absent = REQUIRED_ROLES.find((role) => !roles.includes(role));
  if (absent !== undefined) return bad(`${path}.roles`, `the role "${absent}" is required.`);

  for (const [index, entity] of list.entries()) {
    const at = `dataModel.entities[${index}]`;
    if (ACCESS_RESERVED_PLURALS.includes(entity.plural) || /^auth_/u.test(entity.plural))
      return bad(
        `${at}.plural`,
        `"${entity.plural}" is used by the generated accounts; choose another plural.`,
      );
    if (/^auth_/u.test(entity.name))
      return bad(`${at}.name`, 'names that start with auth_ are used by the generated accounts.');
    const taken = entity.fields.findIndex(({ name }) => ACCESS_RESERVED_FIELDS.includes(name));
    if (taken >= 0)
      return bad(
        `${at}.fields[${taken}].name`,
        `"${entity.fields[taken]!.name}" is generated automatically with access; remove this field.`,
      );
  }

  const entities = new Map(list.map((entity) => [entity.name, entity] as const));
  if (!Array.isArray(value.entities))
    return bad(`${path}.entities`, 'entities is a list with one rule for each entity.');
  const covered = new Set<string>();
  for (const [index, rule] of value.entities.entries()) {
    const at = `${path}.entities[${index}]`;
    const problem = entityProblem(rule, at, entities, roles);
    if (problem) return problem;
    const { entity } = rule as EntityAccess;
    if (covered.has(entity)) return bad(`${at}.entity`, `"${entity}" has two rules.`);
    covered.add(entity);
  }
  const open = list.find(({ name }) => !covered.has(name));
  if (open !== undefined)
    return bad(`${path}.entities`, `"${open.name}" has no rule. Every entity needs one.`);
  return referenceProblem(value as unknown as SystemAccess, entities);
};

/**
 * The entities this one belongs to, and what those belong to in turn, without itself. A row belongs
 * to the one it is deleted with. A loan only names its tool, so closing the tool leaves it open.
 */
const ownersOf = (
  entity: SystemEntity,
  entities: ReadonlyMap<string, SystemEntity>,
): readonly SystemEntity[] => {
  const found = new Set<SystemEntity>([entity]);
  for (const { fields } of found)
    for (const { references, onDelete } of fields) {
      const target =
        references === undefined || onDelete !== 'cascade' ? undefined : entities.get(references);
      if (target !== undefined) found.add(target);
    }
  found.delete(entity);
  return [...found];
};

/**
 * Rules of a new contract that a child entity would undo: rows that hang on a row some role
 * cannot see, or on one it may no longer change. Only for a contract that is being proposed. A
 * project saved before this check keeps opening, so parseSystemDataModel does not ask.
 */
export const newAccessProblem = ({
  entities: list,
  access,
}: SystemDataModel): DataModelFailure | null => {
  if (access === undefined) return null;
  const entities = new Map(list.map((entity) => [entity.name, entity] as const));
  for (const [index, rule] of access.entities.entries()) {
    const entity = entities.get(rule.entity)!;
    const at = `dataModel.access.entities[${index}]`;
    for (const { name: role } of access.roles) {
      const may = (operation: EntityOperation) => rolesFor(rule, operation).includes(role);
      for (const { references } of entity.fields) {
        if (references === undefined || references === entity.name) continue;
        if (!limitedToOwnRows(entityAccessFor(access, references), role, 'read')) continue;
        const open = (['list', 'read', 'update', 'delete'] as const).find(
          (operation) =>
            may(operation) &&
            !limitedToOwnRows(rule, role, operation === 'list' ? 'read' : operation),
        );
        if (open !== undefined)
          return bad(
            `${at}.ownRows`,
            `"${role}" sees only its own ${references} rows, but may ${open} every ${entity.name}, also those of a ${references} it cannot see. Add ownRows to ${entity.name} with roles ["${role}"] and operations ["read"], or remove "${role}" from allow.${open}.`,
          );
      }
      for (const parent of ownersOf(entity, entities)) {
        const parentRule = entityAccessFor(access, parent.name);
        // Someone who never works with the parent has nothing that its guard takes away.
        if (
          !(['create', 'update', 'delete'] as const).some((operation) =>
            rolesFor(parentRule, operation).includes(role),
          )
        )
          continue;
        for (const guard of parentRule.guards ?? []) {
          const open = (['update', 'delete'] as const).find(may);
          if (guard.roles.includes(role) || open === undefined) continue;
          return bad(
            `${at}.allow.${open}`,
            `"${role}" may not change a ${parent.name} whose ${guard.field} is ${guard.values.join(' or ')} (guard "${guard.id}"), but may still ${open} the ${entity.name} rows that belong to it. Remove "${role}" from allow.${open} of ${entity.name}, or keep that data in fields of ${parent.name}.`,
          );
        }
      }
    }
  }
  return null;
};
