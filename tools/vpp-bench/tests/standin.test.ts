import { createOpenAI } from '@ai-sdk/openai';
import { generateText, jsonSchema, streamText, tool, type ToolSet } from 'ai';
import { afterEach, describe, expect, it } from 'vitest';
import { type Script, type StandIn, startStandIn } from '../runner/standin.ts';

let standIn: StandIn;
afterEach(async () => await standIn.stop());
/** The same call as in `apps/product-pal-agent/agent/agent.ts`. */
const model = async (script?: Script) => {
  standIn = await startStandIn(script);
  return createOpenAI({ name: 'opencode-go', baseURL: standIn.url, apiKey: 'none' }).responses('m');
};
const patch: ToolSet = {
  prototype_patch: tool({
    inputSchema: jsonSchema({
      type: 'object',
      properties: { path: { type: 'string' } },
    }),
  }),
};
const store = { providerOptions: { openai: { store: false } }, maxRetries: 0 } as const;

describe("the stand-in, read by the product's own client", () => {
  it('says a sentence, whole and streamed, with its tokens', async () => {
    const speaker = await model(() => ({ say: 'Hello there, you.' }));
    const whole = await generateText({ model: speaker, prompt: 'hi', ...store });
    expect(whole.text).toBe('Hello there, you.');
    expect(whole.usage.outputTokens).toBeGreaterThan(0);
    const streamed = streamText({ model: speaker, prompt: 'hi', ...store });
    expect(await streamed.text).toBe('Hello there, you.');
    expect(await streamed.finishReason).toBe('stop');
    expect((await streamed.usage).inputTokens).toBeGreaterThan(0);
  });
  it('calls a tool, whole and streamed, and is told what came of it', async () => {
    const speaker = await model(({ results }) =>
      results.length === 0
        ? { call: 'prototype_patch', with: { path: 'a.ts' } }
        : { say: `It said ${JSON.stringify(results)}.` },
    );
    const whole = await generateText({ model: speaker, prompt: 'go', tools: patch, ...store });
    expect(whole.toolCalls[0]).toMatchObject({
      toolName: 'prototype_patch',
      input: { path: 'a.ts' },
    });
    const streamed = streamText({ model: speaker, prompt: 'go', tools: patch, ...store });
    const [call] = await streamed.toolCalls;
    expect(call).toMatchObject({ toolName: 'prototype_patch', input: { path: 'a.ts' } });
    const next = await generateText({
      model: speaker,
      tools: patch,
      messages: [
        { role: 'user', content: 'go' },
        ...(await streamed.response).messages,
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: call!.toolCallId,
              toolName: 'prototype_patch',
              output: { type: 'json', value: { ok: true } },
            },
          ],
        },
      ],
      ...store,
    });
    expect(next.text).toBe('It said [{"ok":true}].');
    expect(standIn.seen.at(-1)).toMatchObject({ turn: 1, tools: ['prototype_patch'] });
  });
  it('fails when it is told to', async () => {
    const speaker = await model(() => ({ fail: 503 }));
    await expect(generateText({ model: speaker, prompt: 'hi', ...store })).rejects.toMatchObject({
      statusCode: 503,
    });
  });
});
