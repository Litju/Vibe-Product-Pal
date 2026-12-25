/** Everything that ever happened, one line each. What is there now is worked out from it. */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';

export const openJournal = (file) => {
  mkdirSync(dirname(file), { recursive: true });
  const entries = [];
  if (existsSync(file))
    for (const line of readFileSync(file, 'utf8').split('\n'))
      try {
        entries.push(JSON.parse(line));
      } catch {
        // The power failed while the last line was written, so nobody was told it was saved.
      }
  const handle = openSync(file, 'a');
  return {
    entries,
    append(entry) {
      writeSync(handle, `\n${JSON.stringify(entry)}`);
      fsyncSync(handle);
    },
    close: () => closeSync(handle),
  };
};
