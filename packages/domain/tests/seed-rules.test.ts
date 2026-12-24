import { describe, expect, it } from 'vitest';
import {
  composeSystemArchitecture,
  createSystemPayloadFromBrainstorm,
  isImplementationSpec,
  parseNewSystemDataModel,
  parseSystemDataModel,
  parseSystemPayload,
  type SystemArchitectureDraft,
} from '../src';
import { buildLifecycleApp, lifecycleApp } from './support/lifecycle-app';
import { optionalScopeApp } from './support/optional-scope-app';

type Seeds = Readonly<Record<string, readonly object[]>>;

const model = (seeds: Seeds, change: (entities: any[]) => void = () => undefined): any => {
  const { entities } = structuredClone(optionalScopeApp().architecture.dataModel) as any;
  for (const entity of entities) if (seeds[entity.name]) entity.seed = seeds[entity.name];
  change(entities);
  return {
    entities: entities.map(({ traceIds, ...entity }: any) => ({
      ...entity,
      brainstormRefs: traceIds,
    })),
  };
};
const problem = (seeds: Seeds, change?: (entities: any[]) => void): string => {
  const value = model(seeds, change);
  // What is refused here is always readable as a saved model.
  expect(parseSystemDataModel(value)).toMatchObject({ ok: true });
  const parsed = parseNewSystemDataModel(value);
  return parsed.ok ? '' : `${parsed.path}: ${parsed.message}`;
};

const people = { member: [{ full_name: 'Ann' }], tool: [{ name: 'Saw' }] };
const out = { member_id: 1, tool_id: 1, out_on: '2026-01-01', status: 'out' };
const back = { ...out, status: 'returned', returned_on: '2026-01-02', condition: 'Fine' };

describe('seed rows and the rules of their own model', () => {
  it('accepts rows that keep every rule, closed ones too', () => {
    expect(problem({ ...people, loan: [out, back, { ...out, branch: 'North' }, back, out] })).toBe(
      '',
    );
  });

  it('counts rows for a limit, with nothing and blank as one value', () => {
    expect(
      problem({ ...people, loan: [out, back, { ...out, branch: null }, { ...out, branch: ' ' }] }),
    ).toBe(
      'dataModel.entities[2].seed[3]: Seed row 4 of "loan" breaks the rule "two_at_most": only 2 may share the same member_id, branch, and seed rows 1, 3 do already.',
    );
  });

  it('asks for what a state needs', () => {
    expect(problem({ ...people, loan: [{ ...back, returned_on: null }] })).toContain(
      'Seed row 1 of "loan" breaks the rule "return_date": "returned_on" must be filled in while status is "returned"',
    );
    expect(problem({ ...people, loan: [{ ...back, condition: '  ' }] })).toContain(
      '"condition_noted"',
    );
  });

  it('refuses a state that no row can get to', () => {
    const lost = (entities: any[]) =>
      entities
        .find(({ name }) => name === 'loan')
        .fields.at(-1)
        .values.push('lost');
    expect(problem({ ...people, loan: [{ ...out, status: 'lost' }] }, lost)).toContain(
      'breaks the rule "flow": no row can get to status "lost". Use out or returned',
    );
  });

  it('compares ranges within their scope', () => {
    const stay = (from: string, to: string, more = {}) => ({
      starts_on: `2026-01-${from}`,
      ends_on: `2026-01-${to}`,
      ...more,
    });
    expect(
      problem({ visit: [stay('01', '03'), stay('03', '05'), stay('01', '05', { place: 'N' })] }),
    ).toBe('');
    expect(problem({ visit: [stay('01', '03'), stay('02', '05', { place: '' })] })).toContain(
      'Seed row 2 of "visit" breaks the rule "free": it overlaps seed row 1.',
    );
    expect(problem({ visit: [stay('03', '01')] })).toContain('"starts_on" must come before');
    expect(problem({ visit: [stay('03', '03')] })).toContain('"starts_on" must come before');
  });

  it('compares moments, not how they are written', () => {
    const timed = (entities: any[]) => {
      const visit = entities.find(({ name }) => name === 'visit');
      for (const field of visit.fields.slice(1)) field.type = 'datetime';
      visit.invariants = [
        { kind: 'ordered', id: 'forward', left: 'starts_on', right: 'ends_on', message: 'No.' },
      ];
    };
    const row = { starts_on: '2026-01-01T10:00:00+02:00', ends_on: '2026-01-01T09:00:00Z' };
    expect(problem({ visit: [row] }, timed)).toBe('');
    expect(problem({ visit: [{ ...row, ends_on: '2026-01-01T08:00:00Z' }] }, timed)).toContain(
      'breaks the rule "forward"',
    );
  });

  it('refuses the same values together, and required text that is blank', () => {
    expect(problem({ desk_pass: [{ grade: 1 }, { grade: 2 }, { grade: 1, zone: '' }] })).toContain(
      'Seed row 3 of "desk_pass" breaks the rule "once": it has the same member_id, zone, grade as seed row 1.',
    );
    expect(problem({ member: [{ full_name: ' ' }] })).toContain(
      'Seed row 1 of "member" leaves the required field "full_name" blank.',
    );
  });
});

describe('where the check applies', () => {
  const app = lifecycleApp('lendwell');
  const system = () => {
    const payload = createSystemPayloadFromBrainstorm(app.id, {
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
    if (!payload.ok) throw new Error(payload.error.message);
    return payload.value;
  };
  const withSeeds = (loans: readonly object[]): SystemArchitectureDraft => {
    const draft = structuredClone(app.architecture) as any;
    const seeds: Seeds = { ...people, loan: loans };
    for (const entity of draft.dataModel.entities) entity.seed = seeds[entity.name];
    return draft;
  };

  it('refuses a new architecture and still reads a project saved with the same rows', () => {
    const composed = composeSystemArchitecture(system(), withSeeds([out, out, out]), app.id);
    expect(composed.ok ? '' : composed.error.message).toContain('Seed row 3 of "loan"');

    const saved = composeSystemArchitecture(system(), withSeeds([out, out]), app.id);
    if (!saved.ok) throw new Error(saved.error.message);
    const older = structuredClone(saved.value) as any;
    older.dataModel.entities.at(-1).seed.push(out);
    expect(parseSystemPayload(older, app.id).ok).toBe(true);
    const spec = structuredClone(buildLifecycleApp(app).derived) as any;
    spec.dataModel = older.dataModel;
    expect(isImplementationSpec(spec)).toBe(true);
  });
});
