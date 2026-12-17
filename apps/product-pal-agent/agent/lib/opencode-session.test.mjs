import assert from 'node:assert/strict';
import test from 'node:test';
import { openCodeSessionHeaders } from './opencode-session.ts';

test('OpenCode Go headers keep the Eve session id stable and conversation-scoped', () => {
  const firstConversation = 'eve-session-opaque-a';
  const secondConversation = 'eve-session-opaque-b';

  assert.equal(openCodeSessionHeaders(firstConversation)['x-opencode-session'], firstConversation);
  assert.equal(openCodeSessionHeaders(firstConversation)['x-opencode-session'], firstConversation);
  assert.equal(
    openCodeSessionHeaders(secondConversation)['x-opencode-session'],
    secondConversation,
  );
  assert.notEqual(
    openCodeSessionHeaders(firstConversation)['x-opencode-session'],
    openCodeSessionHeaders(secondConversation)['x-opencode-session'],
  );
  assert.equal(openCodeSessionHeaders(firstConversation)['user-agent'], 'VibeProductPal/1.0.0');
  assert.equal(openCodeSessionHeaders()['x-opencode-session'], undefined);
  assert.throws(() => openCodeSessionHeaders('  '), /Eve session id is required/u);
});
