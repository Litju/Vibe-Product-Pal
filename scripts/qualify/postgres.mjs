import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { sleep } from './process.mjs';

export const IMAGE = 'postgres:18.7-alpine';

const docker = (args, timeout = 180000) =>
  new Promise((resolve) => {
    execFile('docker', args, { windowsHide: true, timeout }, (error, stdout, stderr) => {
      resolve({
        exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        stdout: String(stdout),
        stderr: String(stderr),
      });
    });
  });

/**
 * A disposable PostgreSQL container with a random name, a random loopback port
 * and a throwaway password. Only this exact name is ever removed.
 */
export const startDisposablePostgres = async () => {
  const name = `vpp-qualify-${randomBytes(5).toString('hex')}`;
  const password = randomBytes(18).toString('hex');
  const started = await docker([
    'run',
    '-d',
    '--name',
    name,
    '-e',
    `POSTGRES_PASSWORD=${password}`,
    '-p',
    '127.0.0.1::5432',
    IMAGE,
  ]);
  if (started.exitCode !== 0) {
    return {
      ok: false,
      name,
      password,
      detail: started.stderr.trim() || 'docker run failed',
      remove: async () => {},
    };
  }
  const mapping = await docker(['port', name, '5432']);
  const match = /:(\d+)\s*$/m.exec(mapping.stdout);
  if (!match)
    return {
      ok: false,
      name,
      password,
      detail: 'no published port',
      remove: () => removeContainer(name),
    };
  const port = Number(match[1]);
  const deadline = Date.now() + 120000;
  let ready = false;
  while (!ready && Date.now() < deadline) {
    const probe = await docker(['exec', name, 'pg_isready', '-U', 'postgres'], 15000);
    ready = probe.exitCode === 0;
    if (!ready) await sleep(1000);
  }
  if (!ready)
    return {
      ok: false,
      name,
      password,
      detail: 'PostgreSQL did not become ready',
      remove: () => removeContainer(name),
    };
  return {
    ok: true,
    name,
    password,
    port,
    url: `postgres://postgres:${password}@127.0.0.1:${port}/postgres`,
    remove: () => removeContainer(name),
  };
};

export const removeContainer = async (name) => {
  if (!/^vpp-qualify-[0-9a-f]{10}$/.test(name)) throw new Error(`refusing to remove ${name}`);
  await docker(['rm', '-f', name], 60000);
  const listed = await docker([
    'ps',
    '-a',
    '--filter',
    `name=^/${name}$`,
    '--format',
    '{{.Names}}',
  ]);
  return listed.stdout.trim() === '';
};
