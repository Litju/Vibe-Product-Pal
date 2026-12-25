import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readlink } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Proof that the process that owns containers still runs. A process number says little: the
 * system gives it to another program later. An address somebody listens on is taken back by the
 * system the moment its owner ends, however it ends.
 */
const addressOf = (instance: string): string => {
  const name = `vpp-sandbox-${instance}`;
  if (process.platform === 'win32') return `\\\\.\\pipe\\${name}`;
  // Linux has names that are not files, so none stays behind.
  return process.platform === 'linux' ? `\0${name}` : join(tmpdir(), `${name}.sock`);
};

/** Held until this process ends. False when this computer does not allow it. */
export const holdOwnerLock = (instance: string): Promise<boolean> =>
  new Promise((resolve) => {
    const server = createServer((socket) => socket.destroy());
    server.once('error', () => resolve(false));
    server.listen(addressOf(instance), () => resolve(true));
    server.unref();
  });

/** Whether its owner still runs, or null when that cannot be said. */
export const ownerLockIsHeld = (instance: string): Promise<boolean | null> =>
  new Promise((resolve) => {
    const socket = connect(addressOf(instance));
    const answer = (held: boolean | null) => {
      socket.destroy();
      resolve(held);
    };
    socket.setTimeout(2_000, () => answer(null));
    socket.once('connect', () => answer(true));
    socket.once('error', ({ code }: NodeJS.ErrnoException) => {
      // Where the address is a file, the file may have been cleaned away under its owner.
      const isFile = process.platform !== 'win32' && process.platform !== 'linux';
      answer(code === 'ECONNREFUSED' || (code === 'ENOENT' && !isFile) ? false : null);
    });
  });

const short = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 12);

const outputOf = (command: string, args: readonly string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(command, [...args], { timeout: 5_000, windowsHide: true }, (error, stdout) =>
      resolve(error === null ? stdout.trim() : ''),
    );
  });

/** The id the system gives this machine. Its name can change with the network it is on. */
export const machineLabel = (id: string, name: string = hostname()): string =>
  short(id === '' ? `name ${name}` : id);

/**
 * Where an owner's name can be asked for: `system.machine.boot.network`. On Linux such a name
 * belongs to one network namespace, so another dev container on the same Docker cannot see it.
 */
export const ownerHost = async (): Promise<string> => {
  const read = (path: string) =>
    readFile(path, 'utf8').then(
      (text) => text.trim(),
      () => '',
    );
  if (process.platform === 'linux') {
    const [machine, boot, network] = await Promise.all([
      read('/etc/machine-id'),
      read('/proc/sys/kernel/random/boot_id'),
      readlink('/proc/self/ns/net').catch(() => ''),
    ]);
    return ['linux', machine === '' ? 'none' : short(machine), short(boot), short(network)].join(
      '.',
    );
  }
  const said =
    process.platform === 'win32'
      ? await outputOf('reg', [
          'query',
          'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
          '/v',
          'MachineGuid',
        ])
      : await outputOf('sysctl', ['-n', 'kern.uuid']);
  const id = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/iu.exec(said)?.[0].toLowerCase() ?? '';
  return [process.platform, machineLabel(id), 'any', 'any'].join('.');
};

/** Whether this address of a Docker engine leads to one on this computer. */
export const isLocalDocker = (endpoint: string): boolean =>
  /^(?:unix|npipe):\/\//u.test(endpoint.trim());

/**
 * Whether an owner on that host is gone, as seen from this one. Null means that it is the same
 * place, where its name can be asked for. Anywhere else it counts as alive, with one exception:
 * this very machine before it was started again, where nothing can still run.
 */
export const ownerHostIsGone = (
  owner: string,
  here: string,
  localDocker: boolean,
): boolean | null => {
  if (owner === here) return null;
  const [system, machine, boot] = owner.split('.');
  const [hereSystem, hereMachine, hereBoot] = here.split('.');
  return (
    // Machines made from one image can share an id, so a Docker that others may use proves nothing.
    localDocker &&
    system === 'linux' &&
    system === hereSystem &&
    machine !== undefined &&
    machine !== 'none' &&
    machine === hereMachine &&
    boot !== undefined &&
    boot !== hereBoot
  );
};
