/**
 * Containers for code nobody here wrote. A box has no network, no mounts, no added rights and
 * limits on memory, processors and processes. When Docker is missing this throws: there is no
 * path on which a submission runs on the host.
 *
 * It speaks to the Docker Engine directly. Starting the command line program for each step took
 * longer than the step.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { join } from 'node:path';
import { HarnessError } from '../spec/types.ts';
import { BENCH, tar } from './files.ts';

export const BOX_IMAGE = 'vppbench-box:1';
export const PROBE_IMAGE = 'vppbench-probe:1';
const RUN = randomBytes(4).toString('hex');
const SOCKET =
  process.env.DOCKER_HOST?.replace(/^unix:\/\//u, '').replace(/^npipe:/u, '') ??
  (process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock');

export interface Done {
  readonly code: number;
  readonly out: string;
  readonly timedOut: boolean;
  /** It was killed long before its time was up, as happens when the memory is used up. */
  readonly killed?: boolean;
}
interface Answer {
  readonly status: number;
  readonly body: Buffer;
}

const engine = (
  method: string,
  path: string,
  { json, body, timeoutMs = 180_000 }: { json?: unknown; body?: Buffer; timeoutMs?: number } = {},
): Promise<Answer> =>
  new Promise((done, fail) => {
    const sent = json === undefined ? body : Buffer.from(JSON.stringify(json));
    const call = request(
      {
        socketPath: SOCKET,
        method,
        path,
        headers: {
          host: 'docker',
          'content-type': json === undefined ? 'application/x-tar' : 'application/json',
          'content-length': sent?.length ?? 0,
        },
      },
      (response) => {
        const parts: Buffer[] = [];
        response.on('data', (part: Buffer) => parts.push(part));
        response.on('end', () => {
          clearTimeout(timer);
          done({ status: response.statusCode ?? 0, body: Buffer.concat(parts) });
        });
        response.on('error', stop);
      },
    );
    const stop = (error: Error): void => {
      clearTimeout(timer);
      fail(
        new HarnessError(`Docker did not answer ${method} ${path.split('?')[0]}: ${error.message}`),
      );
    };
    const timer = setTimeout(() => call.destroy(new Error('it took too long')), timeoutMs);
    call.on('error', stop);
    call.end(sent);
  });
const must = async (
  method: string,
  path: string,
  options?: Parameters<typeof engine>[2],
): Promise<Buffer> => {
  let answer = await engine(method, path, options);
  // A loaded engine sometimes answers 500 with no reason given. Asking again is enough.
  for (
    let attempt = 1;
    attempt <= 3 && answer.status === 500 && answer.body.length === 0;
    attempt += 1
  ) {
    await new Promise((done) => setTimeout(done, 1500 * attempt));
    answer = await engine(method, path, options);
  }
  const { status, body } = answer;
  if (status >= 300 && status !== 304)
    throw new HarnessError(
      `Docker answered ${status} to ${method} ${path.split('?')[0]}: ${body.toString('utf8').slice(0, 300)}`,
    );
  return body;
};
const parsed = async <T>(
  method: string,
  path: string,
  options?: Parameters<typeof engine>[2],
): Promise<T> => JSON.parse((await must(method, path, options)).toString('utf8')) as T;

/** Output comes in frames: one byte for the stream, three empty, four for the length. */
export const unframe = (raw: Buffer): string => {
  const parts: Buffer[] = [];
  for (let at = 0; at + 8 <= raw.length; ) {
    const length = raw.readUInt32BE(at + 4);
    parts.push(raw.subarray(at + 8, at + 8 + length));
    at += 8 + length;
  }
  return Buffer.concat(parts).toString('utf8');
};

/** The ids of the two images, or a clear refusal to go on. */
export const checkDocker = async (): Promise<Record<string, string>> => {
  const images: Record<string, string> = {};
  for (const image of [BOX_IMAGE, PROBE_IMAGE]) {
    const answer = await engine('GET', `/images/${image}/json`).catch(() => undefined);
    if (answer?.status !== 200)
      throw new HarnessError(
        `${answer === undefined ? 'Docker is not running' : `The image ${image} is missing`}. Nothing is run on this computer instead. Start Docker and run: pnpm -C tools/vpp-bench run images`,
      );
    images[image] = (JSON.parse(answer.body.toString('utf8')) as { Id: string }).Id;
  }
  return images;
};
export const buildImages = async (): Promise<void> => {
  for (const [target, tag] of [
    ['box', BOX_IMAGE],
    ['probe', PROBE_IMAGE],
  ] as const)
    await new Promise<void>((done, fail) => {
      execFile(
        'docker',
        ['build', '--target', target, '--tag', tag, join(BENCH, 'docker')],
        { windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
        (error, _out, text) =>
          error === null
            ? done()
            : fail(new HarnessError(`building ${tag} failed: ${text.slice(-600)}`)),
      );
    });
};

/** Containers this harness made that still exist: of this process, or of any. */
export const leftovers = async (all = false): Promise<string[]> => {
  const filters = JSON.stringify({ label: [all ? 'vppbench=1' : `vppbench.run=${RUN}`] });
  const found = await parsed<{ Id: string }[]>(
    'GET',
    `/containers/json?all=true&filters=${encodeURIComponent(filters)}`,
  );
  return found.map(({ Id }) => Id);
};
const discard = async (id: string): Promise<void> => {
  const { status } = await engine('DELETE', `/containers/${id}?force=true&v=true`);
  // 404: it is gone already. 409: its removal is under way.
  if (status >= 300 && status !== 404 && status !== 409)
    throw new HarnessError(`a container could not be removed (${status})`);
};
export const removeLeftovers = async (all = false): Promise<number> => {
  const ids = await leftovers(all);
  for (const id of ids) await discard(id);
  return ids.length;
};

/** The settings of a box. A test reads them, and Docker is asked what it made of them. */
export const boxSettings = (network: string): Record<string, unknown> => ({
  NetworkMode: network,
  Binds: [],
  Memory: 1536 * 1024 * 1024,
  MemorySwap: 1536 * 1024 * 1024,
  NanoCpus: 2_000_000_000,
  PidsLimit: 512,
  CapDrop: ['ALL'],
  SecurityOpt: ['no-new-privileges'],
  Init: true,
});

/**
 * At most this many containers at once, over everything that is judged side by side. A computer is
 * shared, and one that is overloaded makes good apps look slow.
 */
export const room = {
  size: 4,
  taken: 0,
  waiting: [] as { places: number; go: () => void }[],
};
const letIn = (): void => {
  // In the order they came, so that one that needs two places is not passed over for ever.
  while (room.waiting[0] !== undefined && room.taken + room.waiting[0].places <= room.size) {
    const next = room.waiting.shift()!;
    room.taken += next.places;
    next.go();
  }
};
/** Waits for places for all the containers a piece of work needs at once, then does the work. */
export const inRoom = async <T>(places: number, work: () => Promise<T>): Promise<T> => {
  if (places > room.size) throw new HarnessError(`this needs room for ${places} containers`);
  await new Promise<void>((go) => {
    room.waiting.push({ places, go });
    letIn();
  });
  try {
    return await work();
  } finally {
    room.taken -= places;
    letIn();
  }
};

let serial = 0;
/** Every container opened by this process, to show at the end that each was removed. */
export const custody = { opened: 0, removed: 0 };

const create = async (
  image: string,
  settings: Record<string, unknown>,
  command?: readonly string[],
): Promise<string> => {
  serial += 1;
  const { Id } = await parsed<{ Id: string }>(
    'POST',
    `/containers/create?name=vppbench-${RUN}-${serial}`,
    {
      json: {
        Image: image,
        ...(command === undefined ? {} : { Cmd: command }),
        Labels: { vppbench: '1', 'vppbench.run': RUN },
        HostConfig: settings,
      },
    },
  );
  custody.opened += 1;
  return Id;
};
const remove = async (id: string): Promise<void> => {
  await discard(id);
  custody.removed += 1;
};
/** Starts a container, waits for it to end by itself, and returns what it printed. */
const finish = async (id: string, timeoutMs: number): Promise<Done> => {
  await must('POST', `/containers/${id}/start`);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void engine('POST', `/containers/${id}/kill`).catch(() => undefined);
  }, timeoutMs);
  const { StatusCode } = await parsed<{ StatusCode: number }>('POST', `/containers/${id}/wait`, {
    timeoutMs: timeoutMs + 120_000,
  }).finally(() => clearTimeout(timer));
  const logs = await must('GET', `/containers/${id}/logs?stdout=true&stderr=true`);
  return { code: StatusCode, out: unframe(logs), timedOut };
};

export class Box {
  readonly id: string;
  private constructor(id: string) {
    this.id = id;
  }

  /** `bridge` is only for fetching the packages a lockfile names. No submission runs there. */
  static async open(network: 'none' | 'bridge' = 'none'): Promise<Box> {
    const box = new Box(await create(BOX_IMAGE, boxSettings(network)));
    await must('POST', `/containers/${box.id}/start`);
    return box;
  }

  /** Files in, one command, output back, and the box is gone. For what needs nothing more. */
  static async once(
    files: Iterable<readonly [string, string | Buffer]>,
    command: readonly string[],
    timeoutMs: number,
  ): Promise<Done> {
    const id = await create(BOX_IMAGE, boxSettings('none'), command);
    try {
      await must('PUT', `/containers/${id}/archive?path=/app`, { body: tar(files) });
      return await finish(id, timeoutMs);
    } finally {
      await remove(id);
    }
  }

  async put(
    folder: string,
    files: Iterable<readonly [string, string | Buffer]>,
    programs?: ReadonlySet<string>,
  ): Promise<void> {
    await must('PUT', `/containers/${this.id}/archive?path=${folder}`, {
      body: tar(files, programs),
    });
  }

  /** What runs in a box can end the whole box. That is its own doing, and no fault of Docker's. */
  async isRunning(): Promise<boolean> {
    const { State } = await parsed<{ State: { Running: boolean } }>(
      'GET',
      `/containers/${this.id}/json`,
    );
    return State.Running;
  }

  async run(
    command: string,
    { env = {}, timeoutMs = 300_000 }: { env?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<Done> {
    try {
      return await this.execute(command, env, timeoutMs);
    } catch (error) {
      if (await this.isRunning()) throw error;
      return { code: -1, out: 'it ended every program in its box', timedOut: false };
    }
  }
  private async execute(
    command: string,
    env: Record<string, string>,
    timeoutMs: number,
  ): Promise<Done> {
    const started = performance.now();
    // The time limit is kept inside the box, so that nothing goes on running after it.
    const limit = ['timeout', '--kill-after=5', String(Math.ceil(timeoutMs / 1000))];
    const { Id } = await parsed<{ Id: string }>('POST', `/containers/${this.id}/exec`, {
      json: {
        AttachStdout: true,
        AttachStderr: true,
        Cmd: [...limit, 'sh', '-c', command],
        Env: Object.entries({ CI: '1', NO_COLOR: '1', ...env }).map(([k, v]) => `${k}=${v}`),
      },
    });
    const raw = await must('POST', `/exec/${Id}/start`, {
      json: { Detach: false, Tty: false },
      timeoutMs: timeoutMs + 120_000,
    });
    const { ExitCode } = await parsed<{ ExitCode: number | null }>('GET', `/exec/${Id}/json`);
    const code = ExitCode ?? -1;
    const stopped = code === 124 || code === 137;
    // A little early still counts, since the two clocks do not start together.
    const timedOut = stopped && performance.now() - started >= timeoutMs - 1000;
    return { code, out: unframe(raw), timedOut, killed: code === 137 && !timedOut };
  }

  async start(command: string, env: Record<string, string>): Promise<void> {
    const { Id } = await parsed<{ Id: string }>('POST', `/containers/${this.id}/exec`, {
      json: {
        Cmd: ['sh', '-c', `exec ${command} >/tmp/start.log 2>&1`],
        Env: Object.entries(env).map(([k, v]) => `${k}=${v}`),
        WorkingDir: '/app',
      },
    });
    await must('POST', `/exec/${Id}/start`, { json: { Detach: true, Tty: false } });
  }
  async log(): Promise<string> {
    // An app that has used up all the processes of its box leaves none for this either.
    const said = await this.run('tail -c 600 /tmp/start.log', { timeoutMs: 10_000 }).catch(
      () => undefined,
    );
    return said?.out.trim() ?? 'its output could not be read';
  }

  /** Ends everything in the box and starts it again with its files. */
  async restart(how: 'stop' | 'power-cut'): Promise<void> {
    if (how === 'stop')
      // Asked to stop first, with a moment to do so, the way a service manager would.
      await this.run(
        'for p in /proc/[0-9]*; do n=${p#/proc/}; [ "$n" = 1 ] || [ "$n" = $$ ] || [ "$n" = $PPID ] || grep -qa "^sleep" "$p/cmdline" 2>/dev/null || kill -TERM "$n" 2>/dev/null; done; sleep 1.5',
        { timeoutMs: 30_000 },
      ).catch(() => undefined);
    const { status } = await engine('POST', `/containers/${this.id}/kill`);
    // 409: it does not run, because the app ended it.
    if (status >= 300 && status !== 409)
      throw new HarnessError(`Docker answered ${status} when a box was to be stopped`);
    await must('POST', `/containers/${this.id}/wait`);
    await must('POST', `/containers/${this.id}/start`);
  }

  /** Moves a folder to another box without it touching this computer's disk. */
  async copyTo(other: Box, folder: string): Promise<void> {
    const body = await must('GET', `/containers/${this.id}/archive?path=${folder}`, {
      timeoutMs: 600_000,
    });
    await must('PUT', `/containers/${other.id}/archive?path=/`, { body, timeoutMs: 600_000 });
  }

  /**
   * Runs the evaluator's probe beside this box: the same loopback network, but its own files and
   * processes. The box can see neither the probe's files nor its input.
   */
  async probe(
    job: object,
    timeoutMs: number,
  ): Promise<{ result?: unknown; timedOut: boolean; killed: boolean; out: string }> {
    const mark = `VPPBENCH-${randomBytes(12).toString('hex')}:`;
    const id = await create(
      PROBE_IMAGE,
      {
        ...boxSettings(`container:${this.id}`),
        Binds: [`${join(BENCH, 'probes')}:/tools/probe:ro`],
      },
      ['node', '--disable-warning=ExperimentalWarning', 'main.ts', '/tmp/job.json'],
    );
    try {
      await must('PUT', `/containers/${id}/archive?path=/tmp`, {
        body: tar([['job.json', JSON.stringify({ ...job, mark })]]),
      });
      const { code, out, timedOut } = await finish(id, timeoutMs);
      const line = out.split('\n').findLast((text) => text.startsWith(mark));
      return {
        ...(line === undefined ? {} : { result: JSON.parse(line.slice(mark.length)) as unknown }),
        timedOut,
        killed: code === 137 && !timedOut,
        out,
      };
    } finally {
      await remove(id);
    }
  }

  /** What Docker says this box really is. */
  async inspect(): Promise<{ HostConfig: Record<string, unknown>; Mounts: unknown[] }> {
    return await parsed('GET', `/containers/${this.id}/json`);
  }
  async close(): Promise<void> {
    await remove(this.id);
  }
}
