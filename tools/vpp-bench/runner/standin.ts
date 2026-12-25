/**
 * Stands in for the model provider, with no model and no network. It speaks the part of the
 * Responses API that the product's own client reads, streamed or not, and says what a script tells
 * it to. What comes out of a trial with it shows whether this harness works, never the product.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type Item = Readonly<Record<string, unknown>>;
/** What one request asks for, as far as a script needs to know. */
export interface Asked {
  /** Sentences the person has said so far, this one included. */
  readonly turn: number;
  readonly said: string;
  /** What the product answered just before that. */
  readonly before: string;
  /** The step of the product the person was looking at, when the product says so. */
  readonly arena: string | undefined;
  /** What the product adds about its own state. */
  readonly context: string;
  /** What the tools called since then gave back, oldest first. */
  readonly results: readonly unknown[];
  readonly tools: readonly string[];
}
export type Step =
  | { readonly say: string }
  | { readonly call: string; readonly with: unknown }
  /** The provider fails with this HTTP status instead of answering. */
  | { readonly fail: number };
export type Script = (asked: Asked) => Step;

export const ONLY_TALK: Script = () => ({ say: 'I noted that. What else should I know?' });
export const alwaysFails =
  (status: number): Script =>
  () => ({ fail: status });

const isItem = (value: unknown): value is Item => value !== null && typeof value === 'object';
const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (isItem(part) ? String(part.text ?? '') : '')).join('\n')
      : '';
const readJson = (text: unknown): unknown => {
  try {
    return JSON.parse(String(text));
  } catch {
    return text;
  }
};
/** The product opens every conversation with this, before anybody has said a word. */
const OPENING = 'Initialize this Product Pal session.';
/** It puts this before the words of the person, and sends its own state as a message beside them. */
const ARENA = /^\[Active arena: (\w+)\]\n/u;

export const askedBy = (body: Item): Asked => {
  const input = (Array.isArray(body.input) ? body.input : []).filter(isItem);
  const told = input
    .map((item, index) => ({ item, index, text: textOf(item.content) }))
    .filter(({ item, text }) => item.role === 'user' && !text.includes(OPENING));
  const marked = told.filter(({ text }) => ARENA.test(text));
  const people = marked.length > 0 ? marked : told;
  const last = people.at(-1);
  return {
    turn: people.length,
    said: last?.text.replace(ARENA, '') ?? '',
    before: textOf(
      input.slice(0, last?.index ?? 0).findLast(({ role }) => role === 'assistant')?.content,
    ),
    arena: ARENA.exec(last?.text ?? '')?.[1],
    context: told.findLast((entry) => !people.includes(entry))?.text ?? '',
    results: input
      .slice(last === undefined ? 0 : last.index)
      .filter(({ type }) => type === 'function_call_output')
      .map(({ output }) => readJson(textOf(output))),
    tools: (Array.isArray(body.tools) ? body.tools : [])
      .filter(isItem)
      .map(({ name }) => String(name)),
  };
};

export interface StandIn {
  readonly url: string;
  /** Every request it got, for a test to look at. */
  readonly seen: readonly Asked[];
  stop(): Promise<void>;
}
export const startStandIn = async (script: Script = ONLY_TALK): Promise<StandIn> => {
  const seen: Asked[] = [];
  let count = 0;
  const answer = (path: string, sent: string, response: ServerResponse): void => {
    const json = (status: number, value: unknown): void =>
      void response
        .writeHead(status, { 'content-type': 'application/json' })
        .end(JSON.stringify(value));
    if (!path.endsWith('/responses')) {
      json(404, { error: { type: 'not_found', code: 'NOT_FOUND', message: `no ${path} here` } });
      return;
    }
    const body = JSON.parse(sent) as Item;
    const asked = askedBy(body);
    seen.push(asked);
    count += 1;
    const step = asked.turn === 0 ? { say: 'Ready.' } : script(asked);
    if ('fail' in step) {
      json(step.fail, {
        error: {
          type: 'server_error',
          code: 'stand_in',
          message: 'The stand-in was told to fail.',
        },
      });
      return;
    }
    const base = { id: `resp_${count}`, created_at: 1, model: String(body.model) };
    const usage = {
      // Pictures are sent as very long text and are not counted as such by anybody.
      input_tokens: Math.ceil(sent.replace(/data:[^"]*/gu, '').length / 4),
      output_tokens: Math.ceil(JSON.stringify(step).length / 4),
    };
    const item =
      'say' in step
        ? {
            type: 'message',
            id: `msg_${count}`,
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: step.say, annotations: [] }],
          }
        : {
            type: 'function_call',
            id: `fc_${count}`,
            call_id: `call_${count}`,
            name: step.call,
            arguments: JSON.stringify(step.with),
            status: 'completed',
          };
    const whole = { ...base, object: 'response', status: 'completed', output: [item], usage };
    if (body.stream !== true) {
      json(200, whole);
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    let number = 0;
    const send = (type: string, value: object): void => {
      response.write(
        `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: number, ...value })}\n\n`,
      );
      number += 1;
    };
    const at = { item_id: item.id, output_index: 0 };
    send('response.created', {
      response: { ...base, object: 'response', status: 'in_progress', output: [] },
    });
    send('response.output_item.added', {
      output_index: 0,
      item:
        'say' in step
          ? { ...item, status: 'in_progress', content: [] }
          : { ...item, status: 'in_progress', arguments: '' },
    });
    if ('say' in step)
      // In two parts, as a real answer never comes in one.
      for (const delta of [
        step.say.slice(0, step.say.length >> 1),
        step.say.slice(step.say.length >> 1),
      ])
        send('response.output_text.delta', { ...at, content_index: 0, delta });
    else
      send('response.function_call_arguments.delta', { ...at, delta: JSON.stringify(step.with) });
    send('response.output_item.done', { output_index: 0, item });
    send('response.completed', { response: whole });
    response.end();
  };
  const server = createServer((request: IncomingMessage, response) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', () => {
      try {
        answer(request.url ?? '/', Buffer.concat(parts).toString('utf8'), response);
      } catch (error) {
        // A script that throws must not look like an answer.
        response.writeHead(500).end(error instanceof Error ? error.message : String(error));
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    stop: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
};
