import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The SDK, reduced to what is used. No request is made. */
const sdk = vi.hoisted(() => {
  class APIError extends Error {
    public constructor(
      public readonly response: { readonly status: number },
      public readonly json?: unknown,
    ) {
      super('refused');
    }
  }
  class StreamError extends Error {
    public constructor(public readonly code: string) {
      super(code);
    }
  }
  return { APIError, StreamError, Sandbox: { create: vi.fn(), get: vi.fn(), list: vi.fn() } };
});
vi.mock('@vercel/sandbox', () => sdk);
import { createVercelSandboxFactory, RemoteSandboxGoneError } from '../src';

const sandbox = (name: string, status = 'running') => {
  const session = {
    status,
    cwd: '/vercel/sandbox',
    runCommand: vi.fn(async () => ({ exitCode: 0, output: async () => 'done' })),
    stop: vi.fn(async () => undefined),
  };
  // Using the sandbox itself, and not its session, would start one that has ended.
  const resumes = vi.fn(() => Promise.reject(new Error('This would have started it again.')));
  return {
    name,
    status,
    session,
    tags: { owner: 'vpp' },
    currentSession: () => session,
    runCommand: resumes,
    writeFiles: resumes,
    update: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  };
};
const pauses: number[] = [];
const create = async (made: ReturnType<typeof sandbox>) => {
  sdk.Sandbox.create.mockResolvedValue(made);
  return createVercelSandboxFactory(undefined, async (ms) => void pauses.push(ms)).create({
    name: made.name,
    timeoutMs: 1_000,
    ports: [],
    vcpus: 1,
    networkPolicy: 'deny-all',
    tags: {},
  });
};
const command = { cmd: 'node', args: ['-v'], cwd: '/', timeoutMs: 5_000 };
beforeEach(() => {
  vi.clearAllMocks();
  pauses.length = 0;
});

describe('the Vercel Sandbox factory', () => {
  it('never starts a sandbox that has ended', async () => {
    const made = sandbox('one');
    const machine = await create(made);
    expect((await machine.run(command)).exitCode).toBe(0);
    for (const ended of [
      new sdk.APIError({ status: 410 }),
      new sdk.APIError({ status: 404 }),
      new sdk.APIError({ status: 422 }, { error: { code: 'sandbox_stopping' } }),
    ]) {
      made.session.runCommand.mockRejectedValueOnce(ended);
      await expect(machine.run(command)).rejects.toBeInstanceOf(RemoteSandboxGoneError);
    }
    made.session.runCommand.mockRejectedValueOnce(new sdk.APIError({ status: 500 }));
    await expect(machine.run(command)).rejects.toThrow('refused');

    sdk.Sandbox.get.mockResolvedValue(sandbox('one', 'stopped'));
    expect(await machine.alive()).toBe(false);
    sdk.Sandbox.get.mockRejectedValue(new sdk.APIError({ status: 404 }));
    expect(await machine.alive()).toBe(false);
    sdk.Sandbox.get.mockRejectedValue(new sdk.APIError({ status: 503 }));
    await expect(machine.alive()).rejects.toThrow('refused');
    for (const [input] of sdk.Sandbox.get.mock.calls)
      expect(input).toMatchObject({ resume: false });

    made.session.stop.mockRejectedValueOnce(new sdk.APIError({ status: 410 }));
    await expect(machine.stop()).resolves.toBeUndefined();
    expect(made.runCommand).not.toHaveBeenCalled();
  });

  it('says that addresses are gone only when the service says so', async () => {
    const made = sandbox('one');
    const machine = await create(made);
    const routed = (...ports: readonly number[]) => ({
      ...sandbox('one'),
      routes: ports.map((port) => ({ port })),
      domain: (port: number) => `https://p${port}.vercel.run`,
    });
    sdk.Sandbox.get.mockResolvedValue(routed());
    await machine.setPorts([]);
    expect(made.update).toHaveBeenCalledWith({ ports: [] });
    expect((await machine.routes()).size).toBe(0);
    sdk.Sandbox.get.mockResolvedValue(routed(3000));
    expect([...(await machine.routes())]).toEqual([[3000, 'https://p3000.vercel.run']]);
    await expect(machine.setPorts([])).rejects.toThrow(/did not change/u);
    await expect(machine.setPorts([4173])).rejects.toThrow(/did not change/u);
  });

  it('gives the service a few seconds to show a change of addresses', async () => {
    const machine = await create(sandbox('one'));
    const showing = (...ports: readonly number[]) => ({
      ...sandbox('one'),
      routes: ports.map((port) => ({ port })),
      domain: (port: number) => `https://p${port}.vercel.run`,
    });
    sdk.Sandbox.get
      .mockResolvedValueOnce(showing(3000, 4173))
      .mockResolvedValueOnce(showing(3000))
      .mockResolvedValue(showing());
    await expect(machine.setPorts([])).resolves.toBeUndefined();
    expect(pauses).toHaveLength(2);
    // It is not waited for without end.
    pauses.length = 0;
    sdk.Sandbox.get.mockResolvedValue(showing(3000));
    await expect(machine.setPorts([])).rejects.toThrow(/did not change/u);
    const waited = pauses.reduce((sum, ms) => sum + ms, 0);
    expect(waited).toBeGreaterThanOrEqual(3_000);
    expect(waited).toBeLessThanOrEqual(6_000);
  });

  it('reads no more of a file than it is allowed to', async () => {
    const made = sandbox('one');
    let sent = 0;
    const readFile = vi.fn(async () =>
      Readable.from(
        (function* () {
          for (; sent < 1_000; sent += 1) yield Buffer.alloc(1_000, 'x');
        })(),
      ),
    );
    Object.assign(made.session, { readFile });
    const machine = await create(made);
    await expect(machine.readFile('/report', 10_000)).rejects.toThrow(/too large/u);
    expect(sent).toBeLessThan(100);
    readFile.mockImplementation(async () => Readable.from([Buffer.from('né'), Buffer.from('w')]));
    expect(await machine.readFile('/report', 10_000)).toBe('néw');
    readFile.mockResolvedValue(null as never);
    expect(await machine.readFile('/report')).toBeNull();
  });

  it('finds running sandboxes on every page of the list, and only those', async () => {
    sdk.Sandbox.list.mockResolvedValue(
      (async function* () {
        for (let index = 0; index < 60; index += 1)
          yield { name: `old-${index}`, status: 'stopped' };
        yield { name: 'live', status: 'running' };
        yield { name: 'new', status: 'pending' };
        yield { name: 'ended-just-now', status: 'running' };
      })(),
    );
    sdk.Sandbox.get.mockImplementation(async ({ name }: { readonly name: string }) =>
      name === 'ended-just-now'
        ? Promise.reject(new sdk.APIError({ status: 404 }))
        : sandbox(name, name === 'new' ? 'pending' : 'running'),
    );
    const found = await createVercelSandboxFactory().running('vpp-');
    expect(found.map(({ id, pending }) => [id, pending])).toEqual([
      ['live', false],
      ['new', true],
    ]);
    expect(sdk.Sandbox.get).toHaveBeenCalledTimes(3);
  });
});
