/**
 * The one door between a measured run and the model provider.
 *
 * A limit read from a log after the fact cannot stop the request that breaks it: one run
 * capped at 60 sent 66. Here a request reaches the provider only after it has taken a
 * numbered slot on disk, so request N+1 has nowhere to go, whoever sends it: a parallel
 * step, an SDK retry, a workflow redelivery, or a second process sharing the ledger.
 *
 * This is `scripts/provider-gateway.mjs` with two more limits: tokens and time. A request is sent
 * only while both have something left. The size of an answer is not known beforehand, so tokens can
 * go over by the requests that were under way when the limit was crossed. That is recorded.
 *
 * Ledger directory:
 *   run.json         the run id, limit and model, written once and never changed
 *   opened.json      when the door was opened, from which the time counts
 *   slots/0001.json  taken before dispatch, exclusively, and flushed to disk
 *   done/0001.json   how that request ended; a slot without one still counts
 *   answers/         recorded answers, so an identical redelivery is answered, not resent
 *   events.jsonl     refusals, replays and cancellation
 *
 * Request headers are never written, because they carry the credential.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const MAX_BODY_BYTES = 32 * 1024 * 1024;

/** Outcomes a request can end in. `client-closed` is the caller giving up or being cancelled. */
export const OUTCOMES = Object.freeze([
  'answered',
  'provider-error',
  'provider-timeout',
  'connection-lost',
  'client-closed',
  'task-ended',
  'run-cancelled',
]);

/** Plain text has four or so bytes to a token. A report of less than one for sixteen is not true. */
const FEWEST_BYTES = 16;
/**
 * Tokens as the provider reports them in the answer, streamed or not. A side it reports nothing or
 * nought for counts by its bytes, three to a token, so a silent provider can never make a run look
 * cheap. When the answer broke off, what came in counts at least as much, because a report given
 * on the way does not hold the rest. `text` is what was sent without its pictures.
 */
export const tokensOf = (sentBytes, answer, { broken = false, text = 0 } = {}) => {
  let input = null;
  let output = null;
  for (const [, name, count] of answer.matchAll(
    /"(prompt_tokens|input_tokens|completion_tokens|output_tokens)"\s*:\s*(\d+)/gu,
  )) {
    if (name.startsWith('prompt') || name.startsWith('input'))
      input = Math.max(input ?? 0, Number(count));
    else output = Math.max(output ?? 0, Number(count));
  }
  const received = Buffer.byteLength(answer);
  if (!input && !output)
    return {
      reported: input === null && output === null ? null : { input: 0, output: 0 },
      counted: Math.ceil((sentBytes + received) / 3),
    };
  const sent = Math.max(input || Math.ceil(sentBytes / 3), Math.ceil(text / FEWEST_BYTES));
  const back = Math.ceil(received / 3);
  return {
    reported: { input: input ?? 0, output: output ?? 0 },
    counted: sent + (broken ? Math.max(output ?? 0, back) : output || back),
  };
};

/** Creates a file only when it does not exist, and returns once it is on disk. */
const writeOnce = (path, value) => {
  let handle;
  try {
    handle = openSync(path, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeSync(handle, typeof value === 'string' ? value : JSON.stringify(value));
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  return true;
};

const slotName = (slot) => `${String(slot).padStart(4, '0')}.json`;

/** Everything the ledger proves about a run, read from disk only. */
export const readLedger = (directory) => {
  const run = JSON.parse(readFileSync(join(directory, 'run.json'), 'utf8'));
  const slots = readdirSync(join(directory, 'slots'))
    .sort()
    .map((name) => {
      const done = join(directory, 'done', name);
      return {
        ...JSON.parse(readFileSync(join(directory, 'slots', name), 'utf8')),
        ...(existsSync(done)
          ? JSON.parse(readFileSync(done, 'utf8'))
          : { outcome: 'unknown-in-flight-at-exit' }),
      };
    });
  const eventsPath = join(directory, 'events.jsonl');
  const events = existsSync(eventsPath)
    ? readFileSync(eventsPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  // A request whose end is not known is counted by what was sent.
  const tokens = slots.reduce(
    (sum, slot) => sum + (slot.tokens?.counted ?? Math.ceil((slot.bytes ?? 0) / 3)),
    0,
  );
  return { ...run, used: slots.length, tokens, slots, events };
};

export const startProviderGateway = async ({
  directory,
  runId,
  limit,
  model,
  tokenLimit,
  deadlineMs,
  upstream,
  requestTimeoutMs = 130_000,
  callerWaitsMs = 120_000,
  closed = false,
  perTask = false,
}) => {
  for (const amount of [limit, tokenLimit, deadlineMs])
    if (!Number.isInteger(amount) || amount < 1) throw new Error('GATEWAY_LIMIT_INVALID');
  for (const part of ['slots', 'done', 'answers'])
    mkdirSync(join(directory, part), { recursive: true });
  const declared = { runId, limit, tokenLimit, deadlineMs, model };
  if (!writeOnce(join(directory, 'run.json'), declared)) {
    // A restart continues the same allowance. It can never open a new or larger one.
    const existing = JSON.parse(readFileSync(join(directory, 'run.json'), 'utf8'));
    if (JSON.stringify(existing) !== JSON.stringify(declared))
      throw new Error('GATEWAY_RUN_ALREADY_DECLARED_DIFFERENTLY');
  }
  // The clock starts once, when the door opens. A restart does not wind it back.
  let opened = null;
  let clock;
  const open = () => {
    if (opened !== null) return;
    writeOnce(join(directory, 'opened.json'), { at: Date.now() });
    opened = JSON.parse(readFileSync(join(directory, 'opened.json'), 'utf8')).at;
    // An answer that is still coming in when the time is up is stopped as well.
    clock = setTimeout(() => cancel('time-limit'), Math.max(0, opened + deadlineMs - Date.now()));
    clock.unref();
  };
  const timeIsUp = () => opened !== null && Date.now() - opened >= deadlineMs;

  const used = () => readdirSync(join(directory, 'slots')).length;
  const event = (type, detail = {}) =>
    appendFileSync(
      join(directory, 'events.jsonl'),
      `${JSON.stringify({ at: new Date().toISOString(), type, ...detail })}\n`,
    );
  const reserve = (detail) => {
    for (let slot = 1; slot <= limit; slot += 1) {
      const path = join(directory, 'slots', slotName(slot));
      if (existsSync(path)) continue;
      if (writeOnce(path, { slot, at: new Date().toISOString(), ...detail })) return slot;
    }
    return null;
  };

  const inFlight = new Map();
  const controllers = new Set();
  let cancelled = null;
  let tokens = 0;
  // With `perTask`, requests are allowed only inside a task, up to that task's own limit.
  let task = null;
  const secret = randomBytes(24).toString('base64url');
  const prefix = `/${secret}`;

  // 403 is not in the SDK's list of statuses worth retrying, so a refusal is final.
  const refuse = (response, code, message) => {
    event('refused', { code });
    response
      .writeHead(403, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: { type: 'run_policy', code, message } }));
  };
  const send = (response, answer) =>
    response.writeHead(answer.status, { 'content-type': answer.contentType }).end(answer.body);

  const recordedAnswer = (key) => {
    const path = join(directory, 'answers', `${key}.json`);
    if (!existsSync(path)) return null;
    const { status, contentType, body } = JSON.parse(readFileSync(path, 'utf8'));
    return { status, contentType, body: Buffer.from(body, 'base64') };
  };

  const dispatch = async ({ slot, key, path, headers, body, response }) => {
    const controller = new AbortController();
    controllers.add(controller);
    let reason = null;
    const abort = (why) => {
      reason ??= why;
      controller.abort();
    };
    controller.cancelRun = () => abort('run-cancelled');
    controller.endTask = () => abort('task-ended');
    const from = Date.now();
    const chunks = [];
    const spentOn = (broken) =>
      tokensOf(body.length, Buffer.concat(chunks).toString('utf8'), {
        broken,
        text: Buffer.byteLength(body.toString('utf8').replace(/data:[^"]*/gu, '')),
      });
    const timer = setTimeout(() => abort('provider-timeout'), requestTimeoutMs);
    response.once('close', () => {
      // The product waits so long and no longer. Then it was the provider that did not answer.
      if (!response.writableFinished)
        abort(Date.now() - from >= callerWaitsMs - 1000 ? 'provider-timeout' : 'client-closed');
    });
    const finish = (outcome, detail = {}) => {
      writeOnce(join(directory, 'done', slotName(slot)), {
        outcome,
        ms: Date.now() - from,
        ...detail,
      });
      return outcome;
    };
    try {
      const reply = await fetch(`${upstream}${path}`, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
        redirect: 'error',
      });
      const contentType = reply.headers.get('content-type') ?? 'application/json';
      response.writeHead(reply.status, { 'content-type': contentType });
      for await (const chunk of reply.body ?? []) {
        chunks.push(Buffer.from(chunk));
        response.write(chunk);
      }
      const answer = { status: reply.status, contentType, body: Buffer.concat(chunks) };
      const requestId = reply.headers.get('x-request-id') ?? undefined;
      // Recorded before the caller sees the end, so a redelivery can never race past it.
      if (reply.ok)
        writeOnce(join(directory, 'answers', `${key}.json`), {
          ...answer,
          body: answer.body.toString('base64'),
        });
      const spent = spentOn(false);
      tokens += spent.counted;
      finish(reply.ok ? 'answered' : 'provider-error', {
        status: reply.status,
        requestId,
        tokens: spent,
      });
      response.end();
      return reply.ok ? answer : null;
    } catch (error) {
      // What was sent and what came back was spent, whether or not the answer had an end.
      const spent = spentOn(true);
      tokens += spent.counted;
      const outcome = finish(reason ?? 'connection-lost', {
        tokens: spent,
        error: error instanceof Error ? (error.cause?.code ?? error.name) : 'unknown',
      });
      if (response.headersSent) response.destroy();
      else if (outcome === 'run-cancelled')
        refuse(response, 'RUN_CANCELLED', 'This run was cancelled.');
      else
        response.writeHead(outcome === 'provider-timeout' ? 504 : 502).end(
          JSON.stringify({
            error: { type: 'gateway', code: outcome.toUpperCase().replaceAll('-', '_') },
          }),
        );
      return null;
    } finally {
      clearTimeout(timer);
      controllers.delete(controller);
    }
  };

  // A restart goes on from what the ledger already holds.
  tokens = readLedger(directory).tokens;

  if (!closed || existsSync(join(directory, 'opened.json'))) open();

  const server = createServer((request, response) => {
    void (async () => {
      const path = request.url ?? '/';
      if (request.method !== 'POST' || !path.startsWith(`${prefix}/`)) {
        response.writeHead(404).end();
        return;
      }
      const parts = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          refuse(response, 'REQUEST_TOO_LARGE', 'The request is larger than this run allows.');
          return;
        }
        parts.push(chunk);
      }
      const body = Buffer.concat(parts);
      let asked;
      try {
        asked = JSON.parse(body.toString('utf8')).model;
      } catch {
        asked = undefined;
      }
      if (asked !== model) {
        refuse(response, 'MODEL_NOT_ALLOWED', `This run may use only ${model}.`);
        return;
      }
      const session = String(request.headers['x-opencode-session'] ?? '');
      const route = path.slice(prefix.length);
      // The same conversation sending the same bytes is the same step delivered again: each
      // step's request carries everything before it, so a new step never repeats an old one.
      // The runtime sends no request id that could tell more.
      const key = createHash('sha256').update(`${session}\n${route}\n`).update(body).digest('hex');
      for (;;) {
        const recorded = recordedAnswer(key);
        if (recorded !== null) {
          event('replayed', { key: key.slice(0, 16) });
          send(response, recorded);
          return;
        }
        if (opened === null) {
          refuse(response, 'NOT_OPEN_YET', 'This run has not begun, so nothing may be sent.');
          return;
        }
        if (timeIsUp()) {
          refuse(response, 'RUN_TIME_LIMIT', 'The time of this run is up.');
          return;
        }
        if (tokens >= tokenLimit) {
          refuse(response, 'RUN_TOKEN_LIMIT', `This run has used its ${tokenLimit} tokens.`);
          return;
        }
        if (cancelled !== null) {
          refuse(response, 'RUN_CANCELLED', 'This run was cancelled.');
          return;
        }
        const first = inFlight.get(key);
        if (first === undefined) break;
        // Wait for the delivery already under way. If it failed, this one is a real retry.
        await first;
      }
      if (perTask && task === null) {
        refuse(response, 'NO_ACTIVE_TASK', 'No task is running, so nothing may be sent.');
        return;
      }
      if (task !== null && task.used >= task.limit) {
        task.refused += 1;
        refuse(response, 'TASK_REQUEST_LIMIT', `This task has used its ${task.limit} requests.`);
        return;
      }
      // Counted before the first wait after the check, so parallel requests cannot share a slot.
      if (task !== null) task.used += 1;
      const slot = reserve({
        key: key.slice(0, 16),
        session,
        bytes: body.length,
        route,
        ...(task === null ? {} : { task: task.label }),
      });
      if (slot === null) {
        if (task !== null) task.used -= 1;
        refuse(response, 'RUN_REQUEST_LIMIT', `This run has used all ${limit} model requests.`);
        return;
      }
      const headers = Object.fromEntries(
        ['authorization', 'content-type', 'accept', 'user-agent', 'x-opencode-session']
          .filter((name) => typeof request.headers[name] === 'string')
          .map((name) => [name, request.headers[name]]),
      );
      const work = dispatch({ slot, key, path: route, headers, body, response });
      inFlight.set(key, work);
      await work.finally(() => inFlight.delete(key));
    })().catch((error) => {
      // The ledger could not be used, so nothing may be sent.
      event('failed-closed', { error: error instanceof Error ? error.message : 'unknown' });
      if (response.headersSent) response.destroy();
      else refuse(response, 'LEDGER_UNAVAILABLE', 'The request ledger could not be used.');
    });
  });
  server.requestTimeout = 0;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const cancel = (reason) => {
    if (cancelled !== null) return;
    cancelled = reason;
    event('cancelled', { reason });
    for (const controller of controllers) controller.cancelRun();
  };
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}${prefix}`,
    limit,
    used,
    tokens: () => tokens,
    exhausted: () => used() >= limit || tokens >= tokenLimit || timeIsUp(),
    activeRequests: () => controllers.size,
    open,
    cancel,
    beginTask: (label, taskLimit) => {
      if (task !== null) throw new Error('GATEWAY_TASK_ALREADY_RUNNING');
      if (!Number.isInteger(taskLimit) || taskLimit < 0) throw new Error('GATEWAY_LIMIT_INVALID');
      // What this task already used, before a restart or in another process, still counts.
      const already = readLedger(directory).slots.filter((slot) => slot.task === label).length;
      task = { label, limit: taskLimit, used: already, refused: 0 };
    },
    taskUse: () => (task === null ? null : { ...task }),
    /** Ends the task: its open requests are stopped, and later ones have no task to run in. */
    endTask: async () => {
      if (task === null) return null;
      const { label, limit: taskLimit, used: taken, refused } = task;
      task = null;
      for (const controller of controllers) controller.endTask();
      await Promise.allSettled([...inFlight.values()]);
      const outcomes = {};
      for (const slot of readLedger(directory).slots)
        if (slot.task === label) outcomes[slot.outcome] = (outcomes[slot.outcome] ?? 0) + 1;
      event('task-ended', { task: label, used: taken, refused });
      return { label, limit: taskLimit, used: taken, refused, outcomes };
    },
    ledger: () => readLedger(directory),
    stop: async () => {
      clearTimeout(clock);
      cancel('gateway stopped');
      await Promise.allSettled([...inFlight.values()]);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
};
