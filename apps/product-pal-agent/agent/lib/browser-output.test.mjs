import assert from 'node:assert/strict';
import test from 'node:test';
import { createOpenAI } from '@ai-sdk/openai';
import { observationParts } from './browser-output.ts';
import { statelessOpenCodeModel } from './opencode-model.ts';

const image = { mediaType: 'image/png', base64: 'aGVsbG8=' };

test('the picture leaves the report, and anything else stays as it was', () => {
  const output = { ok: true, revision: 3, data: { available: true, untrustedPage: {}, image } };
  assert.deepEqual(observationParts(output), {
    report: { ok: true, revision: 3, data: { available: true, untrustedPage: {} } },
    image,
  });
  for (const other of [
    { ok: false, code: 'APP_CHANGED', message: 'x', recoverable: false },
    { ok: true, data: { available: false, reason: 'no browser' } },
    null,
  ])
    assert.deepEqual(observationParts(other), { report: other, image: null });
  // Nothing but a picture is ever sent as one.
  assert.equal(
    observationParts({ data: { image: { mediaType: 'text/html', base64: 'eA==' } } }).image,
    null,
  );
});

test('the provider receives the picture as an image, not as text', async () => {
  let request;
  const openCode = createOpenAI({
    apiKey: 'test-key',
    fetch: async (_url, init) => {
      request = JSON.parse(init.body);
      return Response.json({ error: { message: 'stop here', type: 'x' } }, { status: 400 });
    },
  });
  const model = statelessOpenCodeModel(openCode.responses('gpt-5.6-luna'));
  const call = { toolCallId: 'call-1', toolName: 'prototype_browser' };
  await assert.rejects(
    model.doStream({
      prompt: [
        { role: 'user', content: [{ type: 'text', text: 'Look at it' }] },
        { role: 'assistant', content: [{ type: 'tool-call', ...call, input: {} }] },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              ...call,
              output: {
                type: 'content',
                value: [
                  { type: 'text', text: '{"ok":true}' },
                  {
                    type: 'file',
                    data: { type: 'data', data: image.base64 },
                    mediaType: image.mediaType,
                  },
                ],
              },
            },
          ],
        },
      ],
    }),
  );
  const result = request.input.find(({ type }) => type === 'function_call_output');
  assert.deepEqual(
    result.output.map(({ type }) => type),
    ['input_text', 'input_image'],
  );
  assert.equal(result.output[1].image_url, `data:image/png;base64,${image.base64}`);
});
