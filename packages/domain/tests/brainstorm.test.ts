import { describe, expect, it } from 'vitest';
import {
  applyBrainstormMutation,
  createBrainstormArtifact,
  validateBrainstormArtifact,
} from '../src';

describe('brainstorm.v1 domain', () => {
  it('seeds deterministically and applies typed decisions without mutation', () => {
    const first = createBrainstormArtifact('project-1', 'A bounded idea');
    const second = createBrainstormArtifact('project-1', 'A bounded idea');
    expect(first).toEqual(second);
    const result = applyBrainstormMutation(first, {
      type: 'set-decision',
      decisionId: 'product-direction',
      value: 'A clearer outcome',
      status: 'confirmed',
    });
    expect(result).toMatchObject({
      ok: true,
      value: { decisions: [{ value: 'A clearer outcome', status: 'confirmed' }] },
    });
    expect(first.decisions[0]!.value).toBe('A bounded idea');
  });

  it('rejects cross-project values and duplicate IDs', () => {
    const artifact = createBrainstormArtifact('project-1');
    expect(validateBrainstormArtifact(artifact, 'project-2')).toMatchObject({
      ok: false,
      error: { code: 'PROJECT_MISMATCH' },
    });
    expect(
      validateBrainstormArtifact(
        { ...artifact, directions: [{ id: 'product-direction', title: 'Duplicate', summary: '' }] },
        'project-1',
      ),
    ).toMatchObject({ ok: false, error: { code: 'DUPLICATE_ID' } });
  });
});
