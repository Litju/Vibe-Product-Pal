import { describe, expect, it } from 'vitest';
import { ProductPalContextAssemblerV1, ProductPalMemoryServiceV1 } from '../src';

describe('Product Pal context assembler', () => {
  it('bounds conversation context, ranks accepted dependencies, and redacts content', () => {
    const memory = new ProductPalMemoryServiceV1({ now: () => '2026-08-09T00:00:00.000Z' });
    let persistence = memory.create('project-1');
    for (let index = 0; index < 10; index += 1) {
      persistence = memory.appendTurn(persistence, {
        turnId: `turn-${index}`,
        projectId: 'project-1',
        arena: 'design',
        actor: index % 2 === 0 ? 'user' : 'product-pal',
        content: index === 9 ? 'apiKey=hidden' : `turn ${index}`,
        status: 'completed',
      }).persistence;
    }
    const assembler = new ProductPalContextAssemblerV1();
    const packet = assembler.assemble(
      {
        projectId: 'project-1',
        identity: persistence.identity,
        activeArena: 'design',
        userIntent: 'Continue the design direction.',
        coreConstraints: ['Accepted state is authoritative.'],
        acceptedUpstream: [
          { id: 'product-accepted', arena: 'product', accepted: true, summary: 'later' },
          { id: 'system-accepted', arena: 'system', accepted: true, summary: 'upstream' },
        ],
        recentConversation: persistence.conversation,
      },
      '2026-08-09T00:00:00.000Z',
    );
    expect(packet.recentConversation.summary).toContain('[REDACTED]');
    expect(packet.recentConversation.refs).toHaveLength(8);
    expect(packet.acceptedUpstream.map((section) => section.sectionId)).toEqual([
      'system-accepted',
      'product-accepted',
    ]);
    expect(assembler.fingerprint(packet)).toBe(assembler.fingerprint(packet));
  });
});
