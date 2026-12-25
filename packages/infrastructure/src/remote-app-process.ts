import { readinessProbeScript, type PreviewPlan } from './preview-profile';

/** Given to an app when it is started, and inherited by everything it starts itself. */
export const APP_RUN_ENV = 'VPP_APP_RUN';

export interface ServedPorts {
  /** Whoever listens here is an app, whatever it looks like. */
  readonly app: readonly number[];
  /** Set only while the evaluator's own copy may listen here. It is no app a person started. */
  readonly copy?: number;
}

/**
 * Finds the processes of an app inside a sandbox. The app may have moved away from its folder,
 * or the folder may have been replaced under it, so three signs count: what it was started
 * with, where it runs, and who listens on the ports an app is served on. An app can hide its
 * processes, for example by running as another user, but not that a port of its own is open.
 */
const appProcesses = (root: string, ports: ServedPorts): string => String.raw`
const { readdirSync, readFileSync, readlinkSync } = require('node:fs');
const text = (path) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
const root = ${JSON.stringify(root)};
const served = new Set(${JSON.stringify(ports.app)});
const listening = () => new Set(['tcp', 'tcp6'].flatMap((kind) =>
  text('/proc/net/' + kind).split('\n').slice(1).map((line) => line.trim().split(/\s+/))
    .filter((cell) => cell[3] === '0A' && served.has(parseInt(cell[1].split(':').pop(), 16)))
    .map((cell) => 'socket:[' + cell[9] + ']')));
const folderOf = (pid) => {
  try { return readlinkSync('/proc/' + pid + '/cwd').replace(/ \(deleted\)$/, ''); } catch { return ''; }
};
const others = () => readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid);
const isServed = () => listening().size > 0;
const environmentOf = (pid) => text('/proc/' + pid + '/environ').split('\0');
const apps = () => {
  const sockets = listening();
  return others().filter((pid) => {
    const environment = environmentOf(pid);
    if (environment.some((entry) => entry.startsWith('${APP_RUN_ENV}='))) return true;
    try {
      if (sockets.size > 0 && readdirSync('/proc/' + pid + '/fd').some((fd) => {
        try { return sockets.has(readlinkSync('/proc/' + pid + '/fd/' + fd)); } catch { return false; }
      })) return true;
    } catch {
      // It belongs to someone else, or has ended.
    }
    if (environment.includes('PORT=${ports.copy === undefined ? 'none' : String(ports.copy)}')) return false;
    const line = text('/proc/' + pid + '/cmdline').split('\0').join(' ');
    return folderOf(pid) === root && / server\/index\.ts\b| --port \d+/.test(line);
  });
};
`;

/**
 * Ends the app a sandbox serves and leaves everything else in it alone, prepared changes
 * included. Exit code 0 means an app was ended, 3 that none was running, and 1 that one is
 * still there: a process, or a port that still answers for one nobody can see. With `everything`, whatever else runs in the folder ends too, such as a build.
 */
export const stopAppScript = (
  root: string,
  ports: ServedPorts,
  options: { readonly everything?: boolean } = {},
): string => `${appProcesses(root, ports)}
const inside = (folder) => folder === root || folder.startsWith(root + '/');
const found = () => ${
  options.everything === true
    ? '[...new Set([...apps(), ...others().filter((pid) => inside(folderOf(pid)))])]'
    : 'apps()'
};
const send = (signal) => found().forEach((pid) => {
  try { process.kill(Number(pid), signal); } catch { /* It ended by itself. */ }
});
const gone = async (ms) => {
  for (const until = Date.now() + ms; found().length > 0 || isServed(); ) {
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
};
(async () => {
  if (found().length === 0 && !isServed()) { process.exitCode = 3; return; }
  send('SIGTERM');
  if (await gone(3000)) return;
  send('SIGKILL');
  if (!(await gone(3000))) process.exitCode = 1;
})();
`;

/** Exit code 0: this run answers. 3: no app runs. 4: something runs, but not this, or silently. */
export const appStateScript = (
  root: string,
  ports: ServedPorts,
  run: {
    readonly id: string;
    readonly port: number;
    readonly plan: Pick<PreviewPlan, 'healthPath' | 'requireStatus200'>;
  } | null,
): string => `${appProcesses(root, ports)}
const running = apps();
if (running.length === 0) process.exitCode = isServed() ? 4 : 3;
${
  run === null
    ? 'else process.exitCode = 4;'
    : `else if (!running.some((pid) => environmentOf(pid).includes(${JSON.stringify(`${APP_RUN_ENV}=${run.id}`)}))) process.exitCode = 4;
else {
process.on('exit', () => { if (process.exitCode !== 0) process.exitCode = 4; });
${readinessProbeScript(run.port, run.plan)}
}`
}
`;
