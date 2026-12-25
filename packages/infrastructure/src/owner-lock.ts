import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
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
