import { describe, expect, it } from 'vitest';
import {
  claimedCoverageFrom,
  provenCoverageFrom,
  type AcceptanceEvidence,
  type AcceptancePredicate,
} from '../src';

const predicate = (id: string): AcceptancePredicate => ({
  id,
  kind: 'api-delete',
  statement: `${id} holds.`,
  requirementIds: [],
  target: 'room.delete',
});
const spec = { specFingerprint: 'plan-1', predicates: [predicate('a'), predicate('b')] };
const evidence = (change: Partial<AcceptanceEvidence> = {}): AcceptanceEvidence => ({
  format: 'vpp-acceptance.v1',
  environment: 'container',
  sourceFingerprint: 'source-1',
  specFingerprint: 'plan-1',
  startedAt: '2026-12-23T10:00:00.000Z',
  finishedAt: '2026-12-23T10:01:00.000Z',
  complete: true,
  observations: [
    { predicateId: 'a', status: 'proved', detail: 'seen' },
    { predicateId: 'b', status: 'proved', detail: 'seen' },
  ],
  ...change,
});

describe('what the evidence proves', () => {
  it('counts predicates the evaluator observed for exactly this source and plan', () => {
    expect(provenCoverageFrom(spec, evidence(), 'source-1')).toEqual({
      total: 2,
      passed: 2,
      unproven: [],
      basis: 'evaluator',
    });
  });

  it('counts nothing from evidence about other source, another plan or an unfinished run', () => {
    const proved = (change: Partial<AcceptanceEvidence>, source = 'source-1') =>
      provenCoverageFrom(spec, evidence(change), source).passed;
    expect(proved({}, 'source-2')).toBe(0);
    expect(proved({ specFingerprint: 'plan-0' })).toBe(0);
    expect(proved({ complete: false })).toBe(0);
    expect(proved({ format: 'other' as never })).toBe(0);
  });

  it('needs an observation of its own for each predicate, and lets a failure stand', () => {
    const only = (observations: AcceptanceEvidence['observations']) =>
      provenCoverageFrom(spec, evidence({ observations }), 'source-1').unproven;
    expect(only([{ predicateId: 'a', status: 'proved', detail: '' }])).toEqual(['b holds.']);
    expect(only([{ predicateId: 'a', status: 'not-observed', detail: '' }])).toHaveLength(2);
    expect(only([{ predicateId: 'unknown', status: 'proved', detail: '' }])).toHaveLength(2);
    expect(
      only([
        { predicateId: 'a', status: 'failed', detail: '' },
        { predicateId: 'a', status: 'proved', detail: '' },
        { predicateId: 'b', status: 'proved', detail: '' },
      ]),
    ).toEqual(['a holds.']);
  });
});

describe('what the app says about itself', () => {
  it('stays a claim, even when the output names every requirement', () => {
    const forged = 'noise\nRequirement results: {"passed":["a","b","other"],"failed":[]}\n';
    expect(claimedCoverageFrom(spec.predicates, forged)).toEqual({
      total: 2,
      passed: 2,
      unproven: [],
      basis: 'app-claim',
    });
  });

  it('claims nothing when the line is missing or unreadable', () => {
    for (const output of ['', 'all good', 'Requirement results: {oops'])
      expect(claimedCoverageFrom(spec.predicates, output).passed).toBe(0);
  });
});
