import { describe, expect, it } from 'vitest';
import {
  asksForAccessControl,
  newAccessProblem,
  parseNewSystemDataModel,
  parseSystemDataModel,
  type SystemAccess,
  type SystemDataModel,
  type SystemEntity,
} from '../src';
import { buildLifecycleApp, lifecycleApp, type LifecycleApp } from './support/lifecycle-app';

const folder: SystemEntity = {
  name: 'folder',
  plural: 'folders',
  label: 'Folder',
  description: 'A folder.',
  fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
  operations: ['list', 'read', 'create', 'update', 'delete'],
  invariants: [],
  brainstormRefs: [],
};
const note: SystemEntity = {
  name: 'note',
  plural: 'notes',
  label: 'Note',
  description: 'A note.',
  fields: [
    { name: 'body', label: 'Body', type: 'text', required: true },
    {
      name: 'folder_id',
      label: 'Folder',
      type: 'reference',
      required: true,
      references: 'folder',
      onDelete: 'restrict',
    },
    {
      name: 'state',
      label: 'State',
      type: 'enum',
      required: true,
      values: ['open', 'done'],
      defaultValue: 'open',
    },
  ],
  operations: ['list', 'read', 'create', 'update', 'delete'],
  invariants: [],
  brainstormRefs: [],
};
const all = ['admin', 'member'];
const everything = { list: all, read: all, create: all, update: all, delete: all };
const access: SystemAccess = {
  roles: [
    { name: 'admin', label: 'Administrator' },
    { name: 'member', label: 'Member' },
  ],
  entities: [
    { entity: 'folder', allow: { ...everything, delete: ['admin'] } },
    {
      entity: 'note',
      allow: everything,
      ownRows: { roles: ['member'], operations: ['update', 'delete'] },
      guards: [
        { id: 'close', field: 'state', values: ['done'], roles: ['admin'], message: 'Ask first.' },
      ],
    },
  ],
  brainstormRefs: [],
};
const model: SystemDataModel = { entities: [folder, note], access };

type Loose = Record<string, unknown>;
/** The model with one passage changed, as untrusted input. */
const changed = (change: (copy: { entities: Loose[]; access: Loose }) => void): unknown => {
  const copy = JSON.parse(JSON.stringify(model)) as { entities: Loose[]; access: Loose };
  change(copy);
  return copy;
};
const rule = (copy: { access: Loose }, index: number) => (copy.access.entities as Loose[])[index]!;

describe('the access contract', () => {
  it('is accepted next to the entities, and a model without it stays as it was', () => {
    expect(parseSystemDataModel(model)).toEqual({ ok: true, value: model });
    expect(parseSystemDataModel({ entities: [folder, note] }).ok).toBe(true);
  });

  const refusals: readonly [string, unknown, string, RegExp][] = [
    ['null', changed((m) => (m.access = null as never)), 'access', /must be an object/u],
    ['an unknown key', changed((m) => (m.access.open = true)), 'access', /unknown key "open"/u],
    [
      'no member role',
      changed((m) => ((m.access.roles as Loose[])[1]!.name = 'guest')),
      'access.roles',
      /"member" is required/u,
    ],
    [
      'a role twice',
      changed((m) => (m.access.roles as Loose[]).push({ name: 'member', label: 'Again' })),
      'access.roles[2].name',
      /used twice/u,
    ],
    [
      'a role name that is not an identifier',
      changed((m) => (m.access.roles as Loose[]).push({ name: "x'); drop", label: 'X' })),
      'access.roles[2].name',
      /snake_case/u,
    ],
    [
      'an entity without a rule',
      changed((m) => (m.access.entities as Loose[]).pop()),
      'access.entities',
      /"note" has no rule/u,
    ],
    [
      'an entity with two rules',
      changed((m) => (rule(m, 0).entity = 'note')),
      'access.entities[1].entity',
      /two rules/u,
    ],
    [
      'a rule for something else',
      changed((m) => (rule(m, 0).entity = 'ghost')),
      'access.entities[0].entity',
      /not an entity/u,
    ],
    [
      'an operation nobody decided',
      changed((m) => delete (rule(m, 0).allow as Loose).update),
      'access.entities[0].allow',
      /missing required key "update"/u,
    ],
    [
      'an operation the entity does not have',
      changed((m) => (m.entities[0]!.operations = ['list', 'read', 'create', 'delete'])),
      'access.entities[0].allow',
      /unknown key "update"/u,
    ],
    [
      'an unknown role',
      changed((m) => ((rule(m, 0).allow as Loose).list = ['admin', 'boss'])),
      'access.entities[0].allow.list',
      /distinct roles from admin, member/u,
    ],
    [
      'an operation without the administrator',
      changed((m) => ((rule(m, 0).allow as Loose).list = ['member'])),
      'access.entities[0].allow.list',
      /include admin/u,
    ],
    [
      'an administrator limited to own rows',
      changed((m) => ((rule(m, 1).ownRows as Loose).roles = ['admin'])),
      'access.entities[1].ownRows.roles',
      /cannot include admin/u,
    ],
    [
      'a guard on the value a row starts at',
      changed((m) => ((rule(m, 1).guards as Loose[])[0]!.values = ['open'])),
      'access.entities[1].guards[0].values',
      /starts at/u,
    ],
    [
      'a guard on a field that is not an enum',
      changed((m) => ((rule(m, 1).guards as Loose[])[0]!.field = 'body')),
      'access.entities[1].guards[0].field',
      /enum field/u,
    ],
    [
      'a role that must choose a row it cannot see',
      changed((m) => ((rule(m, 0).allow as Loose).list = ['admin'])),
      'access.entities[1].allow.create',
      /must also be allowed to list folder/u,
    ],
    [
      'a delete that reaches rows the role may not delete',
      changed((m) => {
        (m.entities[1]!.fields as Loose[])[1]!.onDelete = 'cascade';
        (rule(m, 0).allow as Loose).delete = all;
      }),
      'access.entities[0].allow.delete',
      /also deletes every note/u,
    ],
    [
      'a plural the accounts use',
      changed((m) => (m.entities[0]!.plural = 'sessions')),
      'entities[0].plural',
      /used by the generated accounts/u,
    ],
    [
      'a field the accounts use',
      changed((m) => ((m.entities[0]!.fields as Loose[])[0]!.name = 'organization_id')),
      'entities[0].fields[0].name',
      /generated automatically/u,
    ],
  ];
  it.each(refusals)('refuses %s', (_name, value, path, message) => {
    const result = parseSystemDataModel(value);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.path).toBe(`dataModel.${path}`);
    expect(result.message).toMatch(message);
  });

  it('lets an administrator delete what a member may not', () => {
    const value = changed((m) => ((m.entities[1]!.fields as Loose[])[1]!.onDelete = 'cascade'));
    expect(parseSystemDataModel(value).ok).toBe(true);
  });
});

describe('what a child entity may not undo in a new contract', () => {
  const claim: SystemEntity = { ...note, name: 'claim', plural: 'claims' };
  const receipt: SystemEntity = {
    ...note,
    name: 'receipt',
    plural: 'receipts',
    fields: [
      { name: 'shop', label: 'Shop', type: 'text', required: true },
      {
        name: 'claim_id',
        label: 'Claim',
        type: 'reference',
        required: true,
        references: 'claim',
        onDelete: 'restrict',
      },
    ],
  };
  const own = { roles: ['member'], operations: ['read'] } as const;
  const guards = [
    { id: 'answer', field: 'state', values: ['done'], roles: ['admin'], message: 'Ask first.' },
  ];
  const office = ['admin'];
  const asked = (
    claimRule: Partial<SystemAccess['entities'][number]>,
    receiptRule: Partial<SystemAccess['entities'][number]>,
    onDelete: 'restrict' | 'cascade' = 'restrict',
  ): SystemDataModel => {
    const value: SystemDataModel = {
      entities: [
        folder,
        claim,
        {
          ...receipt,
          fields: receipt.fields.map((field) =>
            field.type === 'reference' ? { ...field, onDelete } : field,
          ),
        },
      ],
      access: {
        ...access,
        entities: [
          { entity: 'folder', allow: { ...everything, delete: office } },
          { entity: 'claim', allow: everything, ...claimRule },
          { entity: 'receipt', allow: everything, ...receiptRule },
        ],
      },
    };
    // Whatever is refused as new, a project that was saved with it still opens.
    const read = parseSystemDataModel(value);
    expect(read.ok ? '' : `${read.path}: ${read.message}`).toBe('');
    return value;
  };

  it('refuses rows that show, change or delete what hangs on a hidden row', () => {
    const problem = newAccessProblem(asked({ ownRows: own }, {}));
    expect(problem?.path).toBe('dataModel.access.entities[2].ownRows');
    // What Structure composes goes through this check.
    expect(parseNewSystemDataModel(asked({ ownRows: own }, {}))).toEqual({ ok: false, ...problem });
    expect(problem?.message).toContain('Add ownRows to receipt with roles ["member"]');
    const listOnly = { ...everything, read: office, update: office, delete: office };
    expect(newAccessProblem(asked({ ownRows: own }, { allow: listOnly }))?.message).toContain(
      'may list every receipt',
    );
    const partly = { roles: ['member'], operations: ['update', 'delete'] } as const;
    expect(newAccessProblem(asked({ ownRows: own }, { ownRows: partly }))?.message).toContain(
      'may list every receipt',
    );
  });

  it('accepts it once the child has the rule too', () => {
    expect(newAccessProblem(asked({ ownRows: own }, { ownRows: own }))).toBeNull();
    // Everyone may read the parent, so what others wrote about it is no secret.
    const changes = { roles: ['member'], operations: ['update', 'delete'] } as const;
    expect(newAccessProblem(asked({ ownRows: changes }, {}))).toBeNull();
  });

  it('refuses changes to what belongs to a row that a guard has closed', () => {
    // Deleting a claim deletes its receipts, so only the office may.
    const kept = { ownRows: own, guards, allow: { ...everything, delete: office } };
    const problem = newAccessProblem(asked(kept, { ownRows: own }, 'cascade'));
    expect(problem?.path).toBe('dataModel.access.entities[2].allow.update');
    expect(problem?.message).toContain('Remove "member" from allow.update of receipt');
    const added = { ...everything, update: office, delete: office };
    expect(newAccessProblem(asked(kept, { ownRows: own, allow: added }, 'cascade'))).toBeNull();
    // A loan names its tool and does not belong to it: it can be returned after the tool is retired.
    expect(newAccessProblem(asked({ guards }, {}))).toBeNull();
    // A role that never works with the parent loses nothing to its guard.
    const readers = { ...everything, create: office, update: office, delete: office };
    expect(newAccessProblem(asked({ allow: readers, guards }, {}, 'cascade'))).toBeNull();
  });

  it('has nothing against the applications of this repository', () => {
    const { spec } = buildLifecycleApp(lifecycleApp('claimwell'));
    expect(newAccessProblem(spec.dataModel)).toBeNull();
    expect(newAccessProblem({ entities: [folder] })).toBeNull();
  });
});

/** Claimwell with another boundaries decision, and with its access rules changed or left out. */
const claimwell = (
  boundaries?: string,
  change: (access: Record<string, unknown>) => Record<string, unknown> | undefined = (same) => same,
): LifecycleApp => {
  const app = lifecycleApp('claimwell');
  const { access: rules, entities } = app.architecture.dataModel!;
  const next = change(rules as never);
  return {
    ...app,
    brief: app.brief.map(([id, value]) =>
      id === 'constraints-and-boundaries' && boundaries !== undefined
        ? ([id, boundaries] as const)
        : ([id, value] as const),
    ),
    architecture: {
      ...app.architecture,
      dataModel: { entities, ...(next === undefined ? {} : { access: next as never }) },
    },
  };
};
const accessGaps = (app: LifecycleApp) =>
  buildLifecycleApp(app)
    .spec.gaps.filter(({ id }) => id.endsWith('-access-control'))
    .map(({ reason }) => reason);

describe('what the plan says about access', () => {
  it('leaves no access gap when the contract carries what was asked for', () => {
    const { spec } = buildLifecycleApp(claimwell());
    expect(asksForAccessControl(spec.requirements[5]!.statement)).toBe(true);
    expect(accessGaps(claimwell())).toEqual([]);
    const auth = spec.predicates.filter(({ kind }) => /^(auth-|ui-auth)/u.test(kind));
    expect(auth.length).toBeGreaterThan(20);
    expect(
      auth.every(({ requirementIds }) => requirementIds.includes('constraints-and-boundaries')),
    ).toBe(true);
    const component = spec.traces.find(
      ({ sourceKind, paths }) => sourceKind === 'component' && paths[0]?.startsWith('server/auth/'),
    );
    expect(component?.paths).toContain('server/auth/policy.ts');
  });

  it('keeps every gap when there is no contract', () => {
    const gaps = accessGaps(claimwell(undefined, () => undefined));
    expect(gaps).toHaveLength(2);
    expect(gaps.join(' ')).toContain('anyone who can open it can read and change everything');
  });

  it('keeps the gap when the contract does not say that it answers the decision', () => {
    const gaps = accessGaps(claimwell(undefined, (rules) => ({ ...rules, traceIds: [] })));
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toContain('do not say that they answer it');
  });

  it.each([
    ['People confirm their email address.', 'email verification'],
    ['People can reset a forgotten password.', 'password recovery'],
    ['People sign in with Google.', 'another service'],
    ['Administrators need two-factor sign-in.', 'second sign-in factor'],
    ['One person can work in several organizations.', 'several organizations'],
  ])('keeps a gap for what is never generated: %s', (statement, reason) => {
    const gaps = accessGaps(claimwell(statement));
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toContain(reason);
  });

  it('says nothing about what a decision rules out', () => {
    expect(
      accessGaps(claimwell('People sign in with a password. No single sign-on is needed.')),
    ).toEqual([]);
  });

  it('keeps a gap when the rules limit nobody although the decision does', () => {
    const open = (rules: Record<string, unknown>) => ({
      ...rules,
      entities: (rules.entities as SystemAccess['entities']).map(({ entity, allow }) => ({
        entity,
        allow: Object.fromEntries(
          Object.keys(allow).map((operation) => [operation, ['admin', 'finance', 'member']]),
        ),
      })),
    });
    const [gap] = accessGaps(claimwell(undefined, open));
    expect(gap).toContain('limits people to their own rows, but no access rule does');
    expect(gap).toContain('no access rule for it does');
  });

  it('refuses rules that trace a decision nobody accepted', () => {
    expect(() =>
      buildLifecycleApp(claimwell(undefined, (rules) => ({ ...rules, traceIds: ['made-up'] }))),
    ).toThrow(/access rules trace decisions/u);
  });
});
