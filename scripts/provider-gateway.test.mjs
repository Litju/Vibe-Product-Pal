import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { readLedger, startProviderGateway } from './provider-gateway.mjs';

/** Offline: the provider here is a local server that counts what really reached it. */
let directory;
let provider;
let received;
let answer;
const gateways = [];

const open = async (options = {}) => {
  const gateway = await startProviderGateway({
    directory,
    runId: 'test-run',
    limit: 3,
    model: 'test-model',
    upstream: `http://127.0.0.1:${provider.address().port}/v1`,
    ...options,
  });
  gateways.push(gateway);
  return gateway;
};
const ask = (gateway, input, { model = 'test-model', session = 's1', signal } = {}) =>
  fetch(`${gateway.baseUrl}/responses`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer very-secret-credential',
      'x-opencode-session': session,
    },
    body: JSON.stringify({ model, input }),
    signal,
  });

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'vpp-gateway-'));
  received = [];
  answer = (_request, response) => response.end('{"ok":true}');
  provider = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      received.push({ body, authorization: request.headers.authorization });
      response.setHeader('content-type', 'application/json');
      answer(request, response, received.length);
    });
  });
  await new Promise((done) => provider.listen(0, '127.0.0.1', done));
});
afterEach(async () => {
  for (const gateway of gateways.splice(0)) await gateway.stop();
  provider.closeAllConnections();
  await new Promise((done) => provider.close(done));
  rmSync(directory, { recursive: true, force: true });
});

test('parallel requests past the limit never reach the provider', async () => {
  const gateway = await open();
  const replies = await Promise.all(
    Array.from({ length: 12 }, (_, index) => ask(gateway, `q${index}`)),
  );
  assert.equal(received.length, 3);
  assert.equal(replies.filter(({ status }) => status === 200).length, 3);
  const refused = replies.filter(({ status }) => status === 403);
  assert.equal(refused.length, 9);
  assert.equal((await refused[0].json()).error.code, 'RUN_REQUEST_LIMIT');
  assert.equal(gateway.ledger().used, 3);
});

test('two processes sharing a ledger share one limit', async () => {
  const here = await open({ limit: 5 });
  const program = `
    import { startProviderGateway } from ${JSON.stringify(new URL('./provider-gateway.mjs', import.meta.url).href)};
    const gateway = await startProviderGateway({ directory: process.argv[1], runId: 'test-run', limit: 5, model: 'test-model', upstream: process.argv[2] });
    console.log(gateway.baseUrl);
    process.stdin.once('data', async () => { await gateway.stop(); process.exit(0); });`;
  const child = spawn(process.execPath, [
    '--input-type=module',
    '-e',
    program,
    directory,
    `http://127.0.0.1:${provider.address().port}/v1`,
  ]);
  try {
    const baseUrl = await new Promise((done) =>
      child.stdout.once('data', (chunk) => done(String(chunk).trim())),
    );
    const replies = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        ask(index % 2 === 0 ? here : { baseUrl }, `q${index}`),
      ),
    );
    assert.equal(replies.filter(({ status }) => status === 200).length, 5);
    assert.equal(received.length, 5);
  } finally {
    child.stdin.write('stop\n');
    await new Promise((done) => child.once('exit', done));
  }
});

test('a restart continues the same allowance and cannot raise it', async () => {
  const first = await open({ limit: 2 });
  await ask(first, 'a');
  await first.stop();
  const second = await open({ limit: 2 });
  assert.equal((await ask(second, 'b')).status, 200);
  assert.equal((await ask(second, 'c')).status, 403);
  await assert.rejects(open({ limit: 99 }), /DECLARED_DIFFERENTLY/u);
  assert.equal(received.length, 2);
});

test('an identical redelivery is answered from the record, in flight or afterwards', async () => {
  answer = (_request, response) => setTimeout(() => response.end('{"n":1}'), 150);
  const gateway = await open();
  const together = await Promise.all([ask(gateway, 'same'), ask(gateway, 'same')]);
  const later = await ask(gateway, 'same');
  for (const reply of [...together, later]) assert.equal(await reply.text(), '{"n":1}');
  assert.equal(received.length, 1);
  assert.equal(gateway.used(), 1);
  // Another conversation asking the same thing is a new request, not a redelivery.
  await ask(gateway, 'same', { session: 's2' });
  assert.equal(received.length, 2);
});

test('a retry after a failure is sent again and counted again', async () => {
  answer = (_request, response, count) => {
    if (count === 1) response.statusCode = 500;
    response.end('{}');
  };
  const gateway = await open();
  assert.equal((await ask(gateway, 'x')).status, 500);
  assert.equal((await ask(gateway, 'x')).status, 200);
  assert.deepEqual(
    gateway.ledger().slots.map(({ outcome }) => outcome),
    ['provider-error', 'answered'],
  );
});

test('each way a request can end is recorded as itself', async () => {
  answer = () => undefined;
  const slow = await open({ limit: 4, requestTimeoutMs: 200 });
  const timedOut = await ask(slow, 'slow');
  assert.equal(timedOut.status, 504);
  assert.equal((await timedOut.json()).error.code, 'PROVIDER_TIMEOUT');
  await assert.rejects(ask(slow, 'given up', { signal: AbortSignal.timeout(60) }));
  answer = (request) => request.socket.destroy();
  assert.equal((await ask(slow, 'dropped')).status, 502);
  await new Promise((done) => setTimeout(done, 100));
  assert.deepEqual(
    slow.ledger().slots.map(({ outcome }) => outcome),
    ['provider-timeout', 'client-closed', 'connection-lost'],
  );
});

test('cancelling stops the request under way and every later one', async () => {
  answer = () => undefined;
  const gateway = await open();
  const pending = ask(gateway, 'long');
  while (received.length === 0) await new Promise((done) => setTimeout(done, 5));
  gateway.cancel('person pressed stop');
  assert.equal((await pending).status, 403);
  assert.equal((await ask(gateway, 'after')).status, 403);
  assert.equal(received.length, 1);
  assert.equal(gateway.ledger().slots[0].outcome, 'run-cancelled');
});

test('another model is refused without using a slot', async () => {
  const gateway = await open();
  const reply = await ask(gateway, 'x', { model: 'expensive-model' });
  assert.equal((await reply.json()).error.code, 'MODEL_NOT_ALLOWED');
  assert.equal(received.length, 0);
  assert.equal(gateway.used(), 0);
});

test('an unusable ledger refuses instead of sending', async () => {
  const gateway = await open();
  rmSync(join(directory, 'slots'), { recursive: true });
  assert.equal((await ask(gateway, 'x')).status, 403);
  assert.equal(received.length, 0);
});

test('the credential is forwarded and never written down', async () => {
  const gateway = await open();
  await ask(gateway, 'x');
  assert.equal(received[0].authorization, 'Bearer very-secret-credential');
  const walk = (path) =>
    readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? walk(join(path, entry.name))
        : [readFileSync(join(path, entry.name), 'utf8')],
    );
  assert.equal(walk(directory).join('\n').includes('very-secret-credential'), false);
  assert.equal(readLedger(directory).used, 1);
});

test('each task has its own hard limit, and nothing is sent between tasks', async () => {
  const gateway = await open({ limit: 10, perTask: true });
  assert.equal((await (await ask(gateway, 'early')).json()).error.code, 'NO_ACTIVE_TASK');
  gateway.beginTask('T1', 2);
  const replies = await Promise.all(['a', 'b', 'c', 'd'].map((input) => ask(gateway, input)));
  assert.equal(replies.filter(({ status }) => status === 200).length, 2);
  assert.deepEqual(await gateway.endTask(), {
    label: 'T1',
    limit: 2,
    used: 2,
    refused: 2,
    outcomes: { answered: 2 },
  });
  assert.equal((await ask(gateway, 'late')).status, 403);
  gateway.beginTask('T2', 1);
  assert.equal((await ask(gateway, 'e')).status, 200);
  assert.equal(received.length, 3);
});

test('ending a task stops the request it left open', async () => {
  answer = () => undefined;
  const gateway = await open({ limit: 10, perTask: true });
  gateway.beginTask('T1', 5);
  const pending = ask(gateway, 'long').catch(() => null);
  while (received.length === 0) await new Promise((done) => setTimeout(done, 5));
  const use = await gateway.endTask();
  await pending;
  assert.deepEqual(use.outcomes, { 'task-ended': 1 });
});

test('a task that begins again after a restart keeps what it had used', async () => {
  const first = await open({ limit: 10, perTask: true });
  first.beginTask('T1', 2);
  await ask(first, 'a');
  await first.stop();
  const second = await open({ limit: 10, perTask: true });
  second.beginTask('T1', 2);
  assert.equal((await ask(second, 'b')).status, 200);
  assert.equal((await ask(second, 'c')).status, 403);
  assert.equal(received.length, 2);
});
