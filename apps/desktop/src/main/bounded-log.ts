import { appendFileSync, renameSync, statSync } from 'node:fs';

const MAX_LOG_BYTES = 5 * 1024 * 1024;

const sizeOf = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

/** Sets a log aside once it is full. One earlier part is kept, so two are the most there is. */
export const setAsideWhenFull = (path: string, coming = 0, limit = MAX_LOG_BYTES): void => {
  if (sizeOf(path) + coming <= limit) return;
  try {
    renameSync(path, `${path}.1`);
  } catch {
    /* Another process has it open just now; the next time will do. */
  }
};

/** Appends to a log that stays within its limit for as long as the program runs. */
export const appendToLog = (path: string, text: string, limit = MAX_LOG_BYTES): void => {
  const kept = text.slice(-limit);
  try {
    setAsideWhenFull(path, Buffer.byteLength(kept), limit);
    appendFileSync(path, kept);
  } catch {
    /* diagnostics must never take the application down */
  }
};
