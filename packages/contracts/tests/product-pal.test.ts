import { describe, expect, it } from 'vitest';
import {
  parseProductPalIdentityV1,
  parseProductPalPersistenceV1,
  parseProductPalConversationTurnV1,
} from '../src';

const identity = {
  schemaVersion: 1 as const,
  identityId: 'product-pal-project-1',
  projectId: 'project-1',
  displayName: 'Product Pal' as const,
  createdAt: '2026-08-09T00:00:00.000Z',
};

const turn = {
  schemaVersion: 1 as const,
  turnId: 'turn-1',
  sequence: 0,
  projectId: 'project-1',
  productPalIdentityId: identity.identityId,
  arena: 'brainstorm' as const,
  actor: 'user' as const,
  content: 'Keep the outcome explicit.',
  createdAt: '2026-08-09T00:00:00.000Z',
  status: 'completed' as const,
  artifactRefs: [
    { kind: 'artifact' as const, id: 'brainstorm-project-1', arena: 'brainstorm' as const },
  ],
  proposalIds: [],
};

describe('Product Pal V1 contracts', () => {
  it('accepts canonical identities and conversation turns with millisecond UTC timestamps', () => {
    expect(parseProductPalIdentityV1(identity)).toMatchObject({ ok: true });
    expect(parseProductPalConversationTurnV1(turn)).toMatchObject({ ok: true });
    expect(
      parseProductPalPersistenceV1({ identity, conversation: [turn], impactRecords: [] }),
    ).toMatchObject({ ok: true });
  });

  it('rejects foreign conversation ownership and unknown fields', () => {
    expect(
      parseProductPalPersistenceV1({
        identity,
        conversation: [{ ...turn, projectId: 'project-2' }],
        impactRecords: [],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
    expect(parseProductPalIdentityV1({ ...identity, unexpected: true })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_FIELD' },
    });
  });
});
