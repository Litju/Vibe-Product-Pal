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

  it('round-trips a plan with and without discovery items', () => {
    const old = artifact();
    expect(parseBrainstormArtifact(JSON.parse(JSON.stringify(old)))).toEqual({
      ok: true,
      value: old,
    });
    const discovery = {
      schemaVersion: 1,
      items: [
        {
          id: 'evidence-001',
          kind: 'evidence',
          version: 1,
          content: { text: 'Two tools went missing', strength: 'reported', links: ['direction'] },
          stamp: { authority: 'user', why: '', at: '2026-12-23T10:00:00.000Z', revision: 2 },
          history: [],
        },
      ],
    };
    const next = { ...old, discovery };
    expect(parseBrainstormArtifact(JSON.parse(JSON.stringify(next)))).toEqual({
      ok: true,
      value: next,
    });
    const [item] = discovery.items;
    expect(
      parseBrainstormArtifact({
        ...old,
        discovery: { ...discovery, items: [{ ...item, content: { text: 'x', links: ['nope'] } }] },
      }),
    ).toMatchObject({ ok: false, error: { path: 'discovery.items[0]' } });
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
