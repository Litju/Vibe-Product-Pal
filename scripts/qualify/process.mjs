import { spawn, execFile } from 'node:child_process';
import { createServer, connect } from 'node:net';

/** Only these variables reach a generated repository. Everything else is dropped. */
const ALLOWED = [
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'SYSTEMROOT',
  'windir',
  'COMSPEC',
  'ComSpec',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'HOME',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
];

export const scrubbedEnv = (extra = {}) => {
  const env = {};
  for (const key of ALLOWED) if (process.env[key] !== undefined) env[key] = process.env[key];
  return { ...env, CI: '1', ...extra };
};

export const redact = (text, secrets) =>
  secrets.filter(Boolean).reduce((out, secret) => out.split(secret).join('***'), String(text));

/** Run a shell command line; resolves with its exit code and output tail. */
export const run = (commandLine, { cwd, env, timeoutMs = 600_000 }) =>
  new Promise((resolve) => {
    const child = spawn(commandLine, { cwd, env, shell: true, windowsHide: true });
    let output = '';
    const keep = (chunk) => {
      output = (output + chunk.toString()).slice(-8000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      killTree(child.pid);
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? -1, output });
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ exitCode: -1, output: String(error.message) });
    });
  });

/** Start a long-running command in its own process group. */
export const spawnLong = (commandLine, { cwd, env }) => {
  const child = spawn(commandLine, {
    cwd,
    env,
    shell: true,
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  const state = { output: '', exited: false, exitCode: null };
  const keep = (chunk) => {
    state.output = (state.output + chunk.toString()).slice(-8000);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  child.on('exit', (code) => {
    state.exited = true;
    state.exitCode = code;
  });
  return { child, state };
};

/** Kill a process and its descendants. Windows needs taskkill for the tree. */
export const killTree = (pid) =>
  new Promise((resolve) => {
    if (!pid) return resolve();
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () =>
        resolve(),
      );
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* already gone */
        }
      }
      resolve();
    }
  });

export const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

export const portOpen = (port) =>
  new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.setTimeout(1000, () => {
      socket.destroy();
      resolve(false);
    });
  });

export const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));

export const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
