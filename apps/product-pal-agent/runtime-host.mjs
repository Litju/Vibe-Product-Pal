import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(dirname(fileURLToPath(import.meta.url)));

// The local workflow queue drives a turn through an HTTP request to itself and
// gives up after 30 seconds by default. A turn that installs, builds or tests an
// app takes longer, and the redelivery then runs the same step again beside the
// first: duplicate model calls, and a turn the workspace believes has ended.
const LONGEST_TURN_STEP_MS = String(15 * 60_000);
process.env.WORKFLOW_LOCAL_HEADERS_TIMEOUT_MS ??= LONGEST_TURN_STEP_MS;
process.env.WORKFLOW_LOCAL_BODY_TIMEOUT_MS ??= LONGEST_TURN_STEP_MS;

// Up to 1.1.0 screenshots were kept here, in the installation folder, and never removed. The
// desktop host now names a folder in the person's data directory; what is left here can go.
if ((process.env.VPP_ATTACHMENT_ROOT ?? '').trim() !== '')
  await rm(join(process.cwd(), '.eve', 'sandbox-cache', 'just-bash', 'sessions'), {
    recursive: true,
    force: true,
  }).catch(() => undefined);

await import('./.output/server/index.mjs');

const keepAlive = setInterval(() => undefined, 60_000);
const shutdown = () => {
  clearInterval(keepAlive);
  process.exit(0);
};

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
process.send?.({ type: 'eve.runtime.ready', nodeVersion: process.versions.node });
