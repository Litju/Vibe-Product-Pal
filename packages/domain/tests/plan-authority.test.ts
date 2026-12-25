import { describe, expect, it } from 'vitest';
import {
  BRIEF_LINE_IDS,
  applyDiscoveryChanges,
  applySystemOperation,
  buildFullstackSource,
  composeSystemArchitecture,
  createDesignSceneArtifact,
  createProject,
  createSystemPayloadFromBrainstorm,
  deriveImplementationSpec,
  outdatedRequirements,
  parseSystemPayload,
  systemPayloadAsJson,
  systemPayloadForAcceptedBrief,
  type AcceptedSnapshot,
  type DiscoveryChange,
  type DiscoveryStamp,
  type JsonValue,
  type ProductDiscovery,
  type SystemPayloadV1,
} from '../src';

const at = '2026-12-23T10:00:00.000Z';
const user: DiscoveryStamp = { authority: 'user', why: '', at, revision: 2 };
const pal: DiscoveryStamp = { ...user, authority: 'product-pal' };

const change = (current: ProductDiscovery | undefined, changes: readonly DiscoveryChange[]) => {
  const result = applyDiscoveryChanges(current, changes, { lineIds: BRIEF_LINE_IDS });
  if (!result.ok) throw new Error(result.error.message);
  return result.value.discovery;
};
const discovery = change(undefined, [
  { type: 'add', kind: 'requirement', content: { text: 'Lend a tool' }, stamp: user },
  { type: 'add', kind: 'requirement', content: { text: 'Keep a tool list' }, stamp: pal },
  {
    type: 'add',
    kind: 'requirement',
    content: { text: 'Answers within a second', type: 'nonfunctional' },
    stamp: user,
  },
  { type: 'add', kind: 'requirement', content: { text: 'Remind', scope: 'later' }, stamp: user },
  { type: 'add', kind: 'requirement', content: { text: 'Sign-in', scope: 'out' }, stamp: user },
  {
    type: 'add',
    kind: 'criterion',
    content: { text: 'A lent tool shows as out', links: ['req-001'] },
    stamp: user,
  },
  { type: 'add', kind: 'decision', content: { text: 'One shared phone' }, stamp: user },
  { type: 'add', kind: 'decision', content: { text: 'Paid plans' }, stamp: pal },
  {
    type: 'add',
    kind: 'question',
    content: { text: 'How long is a loan?', links: ['req-001', 'req-004'] },
    stamp: pal,
  },
  {
    type: 'add',
    kind: 'assumption',
    content: { text: 'Everyone has a phone' },
    stamp: { ...user, authority: 'assumption' },
  },
]);

const snapshot = (items: ProductDiscovery | undefined, id = 'snap-1'): AcceptedSnapshot => ({
  id,
  projectId: 'p1',
  arena: 'Brainstorm',
  version: 1,
  sourceWorkingRevision: 2,
  acceptedAt: at,
  origin: 'user-manual',
  dependencySnapshotIds: [],
  payload: {
    decisions: [
      { id: 'product-direction', label: 'Direction', value: 'A tool library', status: 'Confirmed' },
      { id: 'problem', label: 'Problem', value: 'Lost tools', status: 'Confirmed' },
    ],
    directions: [],
    unresolvedItems: [],
    contradictions: [],
    ...(items === undefined ? {} : { discovery: items as unknown as JsonValue }),
  },
});

const entity = (name: string, traceIds: readonly string[]) => ({
  name,
  plural: `${name}s`,
  label: name === 'loan' ? 'Loan' : 'Tool',
  description: 'A record.',
  fields: [{ name: 'title', label: 'Title', type: 'text', required: true, maxLength: 80 }],
  operations: ['list', 'read', 'create', 'update', 'delete'],
  invariants: [],
  traceIds,
});
const architecture = (from: AcceptedSnapshot, access?: object): SystemPayloadV1 => {
  const base = createSystemPayloadFromBrainstorm('p1', from);
  if (!base.ok) throw new Error(base.error.message);
  const composed = composeSystemArchitecture(
    base.value,
    {
      actors: [{ name: 'Volunteer', summary: 'Runs the desk.', traceIds: ['problem'] }],
      components: [
        { name: 'Loans', boundary: 'Lends.', kind: 'API', traceIds: ['req-001', 'problem'] },
        { name: 'Catalogue', boundary: 'Lists.', kind: 'API', traceIds: ['req-002'] },
      ],
      dataModel: {
        entities: [entity('loan', ['req-001']), entity('tool', ['req-002'])],
        ...(access === undefined ? {} : { access }),
      } as never,
    },
    'p1',
  );
  if (!composed.ok) throw new Error(composed.error.message);
  return composed.value;
};
const projectWith = (accepted: AcceptedSnapshot, system: SystemPayloadV1) => {
  const project = createProject('p1', at);
  return {
    ...project,
    arenas: {
      ...project.arenas,
      Brainstorm: {
        ...project.arenas.Brainstorm,
        acceptedSnapshots: [accepted],
        currentAcceptedSnapshotId: accepted.id,
      },
      System: {
        ...project.arenas.System,
        workingState: {
          revision: 1,
          updatedAt: at,
          payload: systemPayloadAsJson(system),
          origin: 'user-manual' as const,
        },
      },
    },
  };
};
const followed = (next: ProductDiscovery, system = architecture(snapshot(discovery))) => {
  const result = systemPayloadForAcceptedBrief(projectWith(snapshot(next, 'snap-2'), system));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};
const spec = (system: SystemPayloadV1) =>
  deriveImplementationSpec({
    projectId: 'p1',
    brainstormSnapshotId: system.brainstormAuthority.snapshotId,
    systemSnapshotId: 'sys-1',
    designSnapshotId: 'des-1',
    system,
    design: createDesignSceneArtifact('p1', 'sys-1'),
  });

describe('what the accepted plan hands to Structure', () => {
  it('passes first-version requirements with their version and checks, and keeps the rest apart', () => {
    const { brainstormAuthority, unresolvedItems } = architecture(snapshot(discovery));
    expect(brainstormAuthority.acceptedDecisions.map(({ id }) => id)).toEqual([
      'product-direction',
      'problem',
      'req-001',
      'req-002',
      'req-003',
      'decision-001',
    ]);
    expect(brainstormAuthority.acceptedDecisions[2]).toEqual({
      id: 'req-001',
      label: 'Lend a tool',
      value: 'Lend a tool',
      status: 'Confirmed',
      requirement: {
        version: 1,
        type: 'functional',
        priority: 'should',
        authority: 'user',
        criteria: [
          { id: 'ac-001', version: 1, text: 'A lent tool shows as out', priority: 'must' },
        ],
      },
    });
    // The person accepted the plan, but Product Pal's proposal is still told apart.
    expect(brainstormAuthority.acceptedDecisions[3]?.requirement?.authority).toBe('product-pal');
    expect(brainstormAuthority.deferredRequirements).toEqual([
      { id: 'req-004', version: 1, text: 'Remind', scope: 'later' },
      { id: 'req-005', version: 1, text: 'Sign-in', scope: 'out' },
    ]);
    expect(unresolvedItems.map(({ summary, brainstormRefs }) => [summary, brainstormRefs])).toEqual(
      [
        ['How long is a loan?', ['req-001']],
        ['Assumed, not confirmed: Everyone has a phone', []],
        ['Proposed, not confirmed: Paid plans', []],
      ],
    );
  });

  it('hands over a plan without discovery items exactly as before', () => {
    const result = createSystemPayloadFromBrainstorm('p1', snapshot(undefined));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.brainstormAuthority).toEqual({
      snapshotId: 'snap-1',
      sourceWorkingRevision: 2,
      acceptedDecisions: [
        {
          id: 'product-direction',
          label: 'Direction',
          value: 'A tool library',
          status: 'Confirmed',
        },
        { id: 'problem', label: 'Problem', value: 'Lost tools', status: 'Confirmed' },
      ],
      carriedUnresolvedItems: [],
    });
  });
});

describe('a plan revised after Structure', () => {
  const revised = change(discovery, [
    { type: 'revise', id: 'req-001', content: { text: 'Lend for 14 days' }, stamp: user },
    { type: 'revise', id: 'question-001', content: { resolution: '14 days' }, stamp: user },
  ]);

  it('marks exactly the parts that trace the revised requirement', () => {
    const before = architecture(snapshot(discovery));
    const after = followed(revised, before);
    expect(after.staleParts).toEqual([
      {
        partId: before.components[0]!.id,
        partName: 'Loans',
        partKind: 'components',
        requirementId: 'req-001',
        change: 'revised',
      },
      {
        partId: 'loan',
        partName: 'Loan',
        partKind: 'entities',
        requirementId: 'req-001',
        change: 'revised',
      },
    ]);
    expect(after.components).toEqual(before.components);
    expect(after.unresolvedItems.map(({ summary }) => summary)).not.toContain(
      'How long is a loan?',
    );
    expect(parseSystemPayload(JSON.parse(JSON.stringify(after)), 'p1').ok).toBe(true);
  });

  it('counts a changed check as a change, and a confirmation as none', () => {
    const check = change(discovery, [
      { type: 'revise', id: 'ac-001', content: { text: 'It shows who has it' }, stamp: user },
    ]);
    expect(followed(check).staleParts?.map(({ partId }) => partId)).toContain('loan');
    const agreed = change(discovery, [{ type: 'confirm', id: 'req-002', stamp: user }]);
    expect(followed(agreed).staleParts).toBeUndefined();
  });

  it('drops the trace to a requirement that left the first version', () => {
    const smaller = change(discovery, [
      { type: 'revise', id: 'req-001', content: { scope: 'later' }, stamp: user },
    ]);
    const after = followed(smaller);
    expect(after.staleParts?.map(({ partId, change: how }) => [partId, how])).toEqual([
      [after.components[0]!.id, 'removed'],
      ['loan', 'removed'],
    ]);
    expect(after.components[0]!.brainstormRefs).toEqual(['problem']);
    expect(after.dataModel?.entities[0]?.brainstormRefs).toEqual([]);
  });

  it('clears a part once it is changed or looked at, not when it is only moved', () => {
    const stale = followed(revised);
    const [component] = stale.components;
    const context = {
      projectId: 'p1',
      changeId: 'c1',
      revision: 3,
      origin: 'user-manual',
      at,
    } as const;
    const run = (operation: unknown, on: SystemPayloadV1 = stale) => {
      const result = applySystemOperation(on, operation, context);
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    };
    const update = (patch: object) => ({
      type: 'update-system-element',
      collection: 'components',
      elementId: component!.id,
      element: { ...component, ...patch },
    });
    expect(run(update({ x: 500, y: 20 })).staleParts).toHaveLength(2);
    const changed = run(update({ boundary: 'Lends for 14 days.' }));
    expect(changed.staleParts?.map(({ partId }) => partId)).toEqual(['loan']);
    const looked = run({ type: 'acknowledge-system-parts', partIds: ['loan'] }, changed);
    expect(looked).not.toHaveProperty('staleParts');
    expect(looked.lineage.at(-1)?.operationType).toBe('acknowledge-system-parts');
    expect(
      applySystemOperation(stale, { type: 'acknowledge-system-parts', partIds: ['tool'] }, context),
    ).toMatchObject({ ok: false, error: { code: 'UNKNOWN_SYSTEM_ELEMENT' } });
  });
});

describe('access rules made for a requirement', () => {
  const asked = change(discovery, [
    {
      type: 'add',
      kind: 'requirement',
      content: { text: 'Only admins can delete loans' },
      stamp: user,
    },
  ]);
  const rule = asked.items.at(-1)!.id;
  const all = ['admin', 'member'];
  const allow = { list: all, read: all, create: all, update: all, delete: ['admin'] };
  const before = architecture(snapshot(asked), {
    roles: [
      { name: 'admin', label: 'Admin' },
      { name: 'member', label: 'Member' },
    ],
    entities: ['loan', 'tool'].map((name) => ({ entity: name, allow })),
    traceIds: [rule],
  });

  it.each([
    ['removed', { type: 'retire', id: rule, stamp: user }],
    ['removed', { type: 'revise', id: rule, content: { scope: 'later' }, stamp: user }],
    [
      'revised',
      {
        type: 'revise',
        id: rule,
        content: { text: 'Members can delete their own loans' },
        stamp: user,
      },
    ],
  ] as const)('are marked for another look when it is %s, and stay usable', (how, step) => {
    const after = followed(change(asked, [step]), before);
    expect(after.staleParts).toEqual([
      {
        partId: 'access-rules',
        partName: 'Who may do what',
        partKind: 'access',
        requirementId: rule,
        change: how,
      },
    ]);
    expect(after.dataModel?.access?.brainstormRefs).toEqual(how === 'removed' ? [] : [rule]);
    expect(spec(after).gaps.map(({ id }) => id)).toContain(`gap-system-access-rules-${rule}-stale`);
  });
});

describe('the implementation spec', () => {
  it('says what nobody can check, and what no generated app does', () => {
    const texts = [
      'Text the member a reminder by SMS two days before the loan is due',
      'Members pay online',
      'Attach a photo of the tool',
      'Notify the owner when a loan is late',
      'Pagar en línea con tarjeta',
      'Show which tools are out',
      'No email notifications are needed',
      'Members log a habit every day',
      'Show the loans of every week in one list',
      'The admin gets a list of members with their email',
      'Store the email the member gave',
      'Record card payments made at the desk',
    ];
    const items = change(
      undefined,
      texts.map((text) => ({
        type: 'add',
        kind: 'requirement',
        content: { text, priority: 'must' },
        stamp: user,
      })),
    );
    const base = architecture(snapshot(items));
    const { gaps } = spec({
      ...base,
      dataModel: {
        ...base.dataModel!,
        entities: base.dataModel!.entities.map((part) => ({
          ...part,
          brainstormRefs: items.items.map(({ id }) => id),
        })),
      },
    });
    const about = gaps.filter(({ sourceId }) => /^req-\d+(?:-unchecked)?$/u.test(sourceId));
    expect(about.map(({ sourceId }) => sourceId)).toEqual([
      'req-001',
      'req-002',
      'req-003',
      'req-004',
      'req-005',
      ...['06', '07', '08', '09', '10', '11', '12'].map((id) => `req-0${id}-unchecked`),
    ]);
    expect(about[0]!.reason).toContain('send messages');
    expect(about[1]!.reason).toContain('take payments');
    expect(about[2]!.reason).toContain('keep uploaded files');
  });

  it('carries versions and checks, and reports only what the first version is missing', () => {
    const derived = spec(architecture(snapshot(discovery)));
    expect(derived.requirements.find(({ id }) => id === 'req-001')).toMatchObject({
      version: 1,
      type: 'functional',
      criteria: [{ id: 'ac-001' }],
    });
    expect(derived.traces.find(({ sourceId }) => sourceId === 'req-001')?.paths).toContain(
      'server/routes/loans.ts',
    );
    const gaps = derived.gaps.map(({ id }) => id);
    expect(gaps).toContain('gap-requirement-req-003');
    expect(gaps).toContain('gap-requirement-req-001-criteria');
    expect(gaps).not.toContain('gap-requirement-req-001');
    expect(gaps).not.toContain('gap-requirement-req-002');
    expect(gaps.filter((id) => /req-00[45]/u.test(id))).toEqual([]);
    const docs = buildFullstackSource(derived, createDesignSceneArtifact('p1', 'sys-1'))
      .source.files.map(({ content }) => content)
      .join('\n');
    expect(docs).toContain('| ac-001 | req-001 v1 | must | A lent tool shows as out |');
  });

  it('says so when a part was accepted without a second look', () => {
    const revised = change(discovery, [
      { type: 'revise', id: 'req-001', content: { text: 'Lend for 14 days' }, stamp: user },
    ]);
    const before = spec(architecture(snapshot(discovery)));
    const system = followed(revised);
    const after = spec(system);
    expect(after.specFingerprint).not.toBe(before.specFingerprint);
    expect(after.gaps.map(({ id }) => id)).toContain('gap-system-loan-req-001-stale');
    const outdated = outdatedRequirements(before, system.brainstormAuthority.acceptedDecisions);
    expect(outdated.added).toEqual([]);
    expect(outdated.changed.map(({ id, change: how }) => [id, how])).toEqual([
      ['req-001', 'revised'],
    ]);
    expect(outdated.changed[0]?.paths).toContain('server/routes/loans.ts');
    expect(outdated.changed[0]?.paths).not.toContain('server/routes/tools.ts');
  });
});
