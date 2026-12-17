import assert from 'node:assert/strict';
import test from 'node:test';
import { createOpenAI } from '@ai-sdk/openai';
import { statelessOpenCodeModel } from './opencode-model.ts';

test('replays assistant history before serialization and redacts a provider rejection', async () => {
  let request;
  const openCode = createOpenAI({
    apiKey: 'test-key',
    fetch: async (_url, init) => {
      request = JSON.parse(init.body);
      return Response.json(
        { error: { message: 'raw provider payload', type: 'invalid_request_error' } },
        { status: 400 },
      );
    },
  });

  const model = statelessOpenCodeModel(openCode.responses('gpt-5.6-luna'));
  await assert.rejects(
    model.doStream({
      prompt: [
        {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: 'Prior answer to retain in the conversation',
              providerOptions: { openai: { itemId: 'msg_previous' } },
            },
          ],
        },
        { role: 'user', content: [{ type: 'text', text: 'A follow-up question' }] },
      ],
    }),
    (error) => {
      assert.equal(error.message, 'OpenCode provider request failed (HTTP 400).');
      assert.equal(error.requestBodyValues, undefined);
      assert.equal(error.cause, undefined);
      return true;
    },
  );

  assert.equal(request.store, false);
  assert.ok(request.input.every((item) => item.type !== 'item_reference'));
  assert.match(JSON.stringify(request.input), /Prior answer to retain in the conversation/u);
});
