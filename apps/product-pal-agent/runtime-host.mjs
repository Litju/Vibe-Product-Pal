import { mkdir, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pruneRuntimeState, RUN_IN_USE_MS } from './runtime-state.mjs';

// Eve keeps what it remembers of conversations under the folder it is started in, whatever
// its environment says. A desktop names one in the person's data directory. Up to 1.1.0 that
// was the installation folder, where every screenshot stayed for good.
const installed = dirname(fileURLToPath(import.meta.url));
const named = process.env.VPP_RUNTIME_DIRECTORY?.trim() ?? '';
if (named !== '' && isAbsolute(named)) {
  await mkdir(named, { recursive: true });
  process.chdir(named);
  const conversations = join(named, '.eve', '.workflow-data');
  await pruneRuntimeState(conversations).catch(() => undefined);
  // A program can stay open for weeks, so the limits also hold while it runs.
  setInterval(
    () => void pruneRuntimeState(conversations, { inUseMs: RUN_IN_USE_MS }).catch(() => undefined),
    RUN_IN_USE_MS,
  ).unref();
  for (const left of [
    join('.eve', '.workflow-data'),
    join('.eve', 'sandbox-cache', 'just-bash', 'sessions'),
  ])
    await rm(join(installed, left), { recursive: true, force: true }).catch(() => undefined);
} else process.chdir(installed);

// The local workflow queue drives a turn through an HTTP request to itself and
// gives up after 30 seconds by default. A turn that installs, builds or tests an
// app takes longer, and the redelivery then runs the same step again beside the
// first: duplicate model calls, and a turn the workspace believes has ended.
const LONGEST_TURN_STEP_MS = String(15 * 60_000);
process.env.WORKFLOW_LOCAL_HEADERS_TIMEOUT_MS ??= LONGEST_TURN_STEP_MS;
process.env.WORKFLOW_LOCAL_BODY_TIMEOUT_MS ??= LONGEST_TURN_STEP_MS;

await import('./.output/server/index.mjs');

const keepAlive = setInterval(() => undefined, 60_000);
const shutdown = () => {
  clearInterval(keepAlive);
  process.exit(0);
};

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
process.send?.({ type: 'eve.runtime.ready', nodeVersion: process.versions.node });
