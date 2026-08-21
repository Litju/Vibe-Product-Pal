import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(dirname(fileURLToPath(import.meta.url)));
await import('./.output/server/index.mjs');

const keepAlive = setInterval(() => undefined, 60_000);
const shutdown = () => {
  clearInterval(keepAlive);
  process.exit(0);
};

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
process.send?.({ type: 'eve.runtime.ready', nodeVersion: process.versions.node });
