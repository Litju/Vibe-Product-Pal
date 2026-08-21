import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { delimiter, join } from 'node:path';

const run = (command, args) => {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32' && command === 'pnpm.cmd',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};

const windowsPnpmScript =
  process.platform === 'win32'
    ? (process.env.PATH ?? '')
        .split(delimiter)
        .map((directory) => join(directory, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'))
        .find((candidate) => existsSync(candidate))
    : undefined;
const pnpm =
  windowsPnpmScript !== undefined
    ? { command: process.execPath, prefix: [windowsPnpmScript] }
    : { command: process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', prefix: [] };
const runPnpm = (args) => run(pnpm.command, [...pnpm.prefix, ...args]);

if (process.env.VERCEL_ENV === 'production') {
  if (!process.env.DATABASE_URL?.trim()) {
    console.error('DATABASE_URL_REQUIRED_FOR_AUTH_MIGRATION');
    process.exit(2);
  }
  runPnpm(['--dir', '../../packages/infrastructure', 'db:migrate']);
}

runPnpm(['exec', 'next', 'build']);
