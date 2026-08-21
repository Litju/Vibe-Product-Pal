import { describe, expect, it } from 'vitest';
import { parseBrainstormArtifact } from '../src';

const artifact = () => ({
  projectId: 'project-1',
  decisions: [
    {
      id: 'decision-1',
      category: 'direction',
      title: 'Direction',
      value: 'Build it',
      status: 'confirmed',
      rationale: 'Clear user value.',
      priority: 1,
    },
  ],
  directions: [{ id: 'direction-1', title: 'Focused workflow', summary: 'One bounded outcome.' }],
  alternatives: [
    {
      id: 'alternative-1',
      title: 'Manual first',
      summary: 'Keep the first release small.',
      tradeoff: 'Less automation.',
    },
  ],
  unresolvedItems: ['Packaging'],
  contradictions: [],
  notes: ['Captured from the user conversation.'],
});

describe('brainstorm.v1 contract', () => {
  it('accepts the exact payload and preserves stable identity', () => {
    expect(parseBrainstormArtifact(artifact())).toMatchObject({
      ok: true,
      value: { projectId: 'project-1', decisions: [{ id: 'decision-1' }] },
    });
  });

  it('rejects unknown fields and duplicate stable IDs', () => {
    expect(parseBrainstormArtifact({ ...artifact(), rendererOnly: true })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_FIELD' },
    });
    expect(
      parseBrainstormArtifact({
        ...artifact(),
        directions: [{ id: 'decision-1', title: 'Collision', summary: '' }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
  });

  it('rejects malformed identifiers and non-finite priorities', () => {
    expect(
      parseBrainstormArtifact({
        ...artifact(),
        decisions: [{ ...artifact().decisions[0], id: 'not safe' }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
    expect(
      parseBrainstormArtifact({
        ...artifact(),
        decisions: [{ ...artifact().decisions[0], priority: Number.NaN }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
  });
});
