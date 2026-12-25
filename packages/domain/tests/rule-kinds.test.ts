import { describe, expect, it } from 'vitest';
import {
  changeTo,
  composeSystemArchitecture,
  createSystemPayloadFromBrainstorm,
  parseSystemDataModel,
  wayTo,
  type SystemArchitectureDraft,
  type SystemDataModel,
} from '../src';
import { buildLifecycleApp, lifecycleApp } from './support/lifecycle-app';

const app = lifecycleApp('lendwell');
const model = (): any => {
  const { entities } = structuredClone(app.architecture.dataModel) as any;
  return {
    entities: entities.map(({ traceIds, ...entity }: any) => ({
      ...entity,
      brainstormRefs: traceIds,
    })),
  };
};
const loanOf = (value: any) => value.entities.find(({ name }: any) => name === 'loan');
const ruleOf = (value: any, id: string) =>
  loanOf(value).invariants.find((rule: any) => rule.id === id);
const problem = (change: (value: any) => void): string => {
  const value = model();
  change(value);
  const parsed = parseSystemDataModel(value);
  return parsed.ok ? '' : parsed.message;
};

describe('rules about a state and limits', () => {
  it('accepts a model that uses all of them', () => {
    expect(problem(() => undefined)).toBe('');
  });

  it('refuses rules that could never hold or never apply, and says what to do', () => {
    expect(problem((value) => (ruleOf(value, 'closed').when.values = ['out']))).toContain(
      'would already apply to a new row',
    );
    expect(problem((value) => (ruleOf(value, 'return_date').field = 'out_on'))).toContain(
      'optional field',
    );
    expect(problem((value) => (ruleOf(value, 'two_at_most').scope = ['status']))).toContain(
      'required reference',
    );
    expect(problem((value) => (ruleOf(value, 'two_at_most').max = 0))).toContain('from 1 to 20');
    // Every new row would be one that does not count, so no test could see the limit.
    expect(
      problem((value) => (ruleOf(value, 'two_at_most').ignoreWhen.values = ['out'])),
    ).toContain('would never be refused');
    // While a loan is closed its other fields are too, so nobody could fill in what reopening needs.
    expect(
      problem((value) => {
        ruleOf(value, 'flow').allowed.push({ from: 'returned', to: 'out' });
        ruleOf(value, 'return_date').when.values = ['returned', 'out'];
      }),
    ).not.toBe('');
    expect(
      problem((value) => {
        loanOf(value).fields.find(({ name }: any) => name === 'member_id').onDelete = 'cascade';
      }),
    ).toContain('Use onDelete "restrict"');
    expect(
      problem((value) => {
        const status = loanOf(value).fields.find(({ name }: any) => name === 'status');
        status.values.push('lost');
        ruleOf(value, 'closed').when.values = ['lost'];
      }),
    ).toContain('no allowed transition leads');
  });

  it('finds the way to a state and what the state needs', () => {
    const parsed = parseSystemDataModel(model());
    if (!parsed.ok) throw new Error(parsed.message);
    const loan = loanOf(parsed.value) as SystemDataModel['entities'][number];
    expect(wayTo(loan, 'status', ['returned'])).toEqual(['returned']);
    expect(Object.keys(changeTo(loan, 'status', 'returned'))).toEqual([
      'status',
      'returned_on',
      'condition',
    ]);
    expect(changeTo(loan, 'status', 'returned', 'returned_on')).toEqual({
      status: 'returned',
      condition: expect.any(String),
    });
  });

  it('enforces them on the server, for changes and for deletes', () => {
    const { files } = buildLifecycleApp(app).source;
    const route = files.find(({ path }) => path === 'server/routes/loans.ts')!.content;
    expect(route).toContain('checkLocked(current, changes);');
    expect(route).toContain('checkLocked(current, null);');
    expect(route).toContain('LOCK TABLE \\"loans\\" IN SHARE ROW EXCLUSIVE MODE');
    expect(route).toContain('Say when the tool came back.');
    // A change of nothing is still a change to a closed row.
    expect(route).toContain('changes === null || Object.keys(changes).join() !== "status"');
  });

  it('lets no rule be skipped by a field left out or left blank', () => {
    const { files } = buildLifecycleApp(app).source;
    const route = files.find(({ path }) => path === 'server/routes/loans.ts')!.content;
    expect(route).toContain(
      '{ returned_on: null, branch: null, condition: null, status: "out", ...toInput(body) }',
    );
    expect(route).toContain('(merged.condition ?? "").trim() === ""');
  });
});

describe('prose rules and what enforces them', () => {
  const gapsOf = (change: (draft: any) => void) => {
    const architecture = structuredClone(app.architecture) as any;
    change(architecture);
    const { derived } = buildLifecycleApp({ ...app, architecture });
    return { gaps: derived.gaps.filter(({ source }) => source === 'system'), derived };
  };

  it('is no gap once a rule of the data model backs it, and is traced to the code', () => {
    const { gaps, derived } = gapsOf(() => undefined);
    expect(gaps).toEqual([]);
    expect(derived.traces.filter(({ sourceKind }) => sourceKind === 'rule')).toHaveLength(3);
    expect(derived.traces.find(({ sourceId }) => sourceId === 'rule-001')?.paths).toEqual([
      'server/routes/loans.ts',
    ]);
  });

  it('lets access rules answer only prose about who may do what, and only what they limit', () => {
    const claims = lifecycleApp('claimwell');
    const gapsWith = (rule: object, change: (draft: any) => void = () => undefined) => {
      const architecture = structuredClone(claims.architecture) as any;
      architecture.rules = [
        { name: 'R', effect: 'It is refused.', enforcedBy: ['access'], ...rule },
      ];
      change(architecture);
      return buildLifecycleApp({ ...claims, architecture }).derived.gaps;
    };
    const has = (gaps: readonly { sourceId: string }[]) =>
      gaps.some(({ sourceId }) => sourceId === 'rule-001');
    expect(has(gapsWith({ condition: 'A claim above 500 needs a second approval.' }))).toBe(true);
    const lead = { condition: 'Only the finance lead can approve a claim.' };
    expect(has(gapsWith(lead))).toBe(false);
    // Without the guard on claims, a limit on something else answers nothing.
    const unguarded = gapsWith(lead, (draft) => {
      for (const entity of draft.dataModel.access.entities) delete entity.guards;
    });
    expect(has(unguarded)).toBe(true);
    expect(unguarded.some(({ id }) => id.endsWith('-access-control'))).toBe(true);
  });

  it('counts a state model as built only when the server moves exactly that way', () => {
    const drawn = (change: (stateModel: any) => void = () => undefined) => {
      const stateModel = {
        name: 'Loan states',
        subject: { kind: 'component', name: app.architecture.components![0]!.name },
        states: [
          { name: 'Out', description: 'With a member.' },
          { name: 'Returned', description: 'Back on the shelf.' },
        ],
        initialState: 'Out',
        transitions: [{ from: 'Out', to: 'Returned', trigger: 'The tool comes back.' }],
        traceIds: ['core-use-cases'],
      };
      change(stateModel);
      return gapsOf((draft) => (draft.stateModels = [stateModel]));
    };
    const { gaps, derived } = drawn();
    expect(gaps).toEqual([]);
    expect(derived.traces.find(({ sourceId }) => sourceId === 'state-model-001')?.paths).toEqual([
      'server/routes/loans.ts',
    ]);
    const differs = (change: (stateModel: any) => void) =>
      drawn(change).gaps.map(({ sourceId }) => sourceId);
    expect(differs((it) => it.states.push({ name: 'Lost', description: 'Gone.' }))).toEqual([
      'state-model-001',
    ]);
    expect(
      differs((it) => it.transitions.push({ from: 'Returned', to: 'Out', trigger: 'Again.' })),
    ).toEqual(['state-model-001']);
    expect(differs((it) => (it.initialState = 'Returned'))).toEqual(['state-model-001']);
  });

  it('stays a gap when the named rule is about something else, or cannot do all of it', () => {
    const claim = (rule: object) =>
      gapsOf((draft) => Object.assign(draft.rules[0], rule)).gaps.map(({ sourceId }) => sourceId);
    expect(
      claim({
        name: 'Late fee',
        condition: 'A loan is late.',
        effect: 'Five euros are added.',
        enforcedBy: ['loan.flow'],
      }),
    ).toEqual(['rule-001']);
    expect(
      claim({ effect: 'A third loan there is refused and the member is told by email.' }),
    ).toEqual(['rule-001']);
  });

  it('stays a gap when nothing is named', () => {
    const { gaps } = gapsOf((draft) => delete draft.rules[0].enforcedBy);
    expect(gaps.map(({ sourceId }) => sourceId)).toEqual(['rule-001']);
  });

  it('refuses a claim that names something the model does not have', () => {
    const system = createSystemPayloadFromBrainstorm(app.id, {
      id: 'b',
      projectId: app.id,
      arena: 'Brainstorm',
      version: 1,
      sourceWorkingRevision: 1,
      acceptedAt: '2026-12-23T00:00:00.000Z',
      origin: 'user-manual',
      dependencySnapshotIds: [],
      payload: {
        decisions: app.brief.map(([id, value]) => ({
          id,
          label: id,
          value,
          status: 'Confirmed',
          lineage: [],
        })),
        directions: [],
        unresolvedItems: [],
        contradictions: [],
      },
    });
    if (!system.ok) throw new Error(system.error.message);
    const draft = structuredClone(app.architecture) as any;
    draft.rules[0].enforcedBy = ['loan.imagined'];
    const composed = composeSystemArchitecture(
      system.value,
      draft as SystemArchitectureDraft,
      app.id,
    );
    expect(composed.ok ? '' : composed.error.message).toContain(
      'loan.imagined, which this data model does not have',
    );
  });
});
