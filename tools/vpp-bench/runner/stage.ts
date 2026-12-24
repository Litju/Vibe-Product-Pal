/**
 * One running product for many trials with the stand-in, because starting one builds its pages.
 * Each trial still gets a new project and a gateway of its own. A live trial never uses this: it
 * starts its own product on an empty folder.
 *
 *   node runner/stage.ts <file>    keeps one open and writes where it is, for repeated test runs
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPOSITORY } from './files.ts';
import { type Host, isUp, startProduct } from './product.ts';

export const STAND_IN_MODEL = 'stand-in-model';
export interface Stage {
  readonly host: Host;
  /** Where the product's requests go from now on. Only this computer is allowed. */
  point(url: string): Promise<void>;
  stop(): Promise<void>;
}
interface Known {
  readonly origin: string;
  readonly headers: Record<string, string>;
  readonly toolDispatchLog?: string;
  readonly door: string;
}

const pointTo =
  (door: string) =>
  async (url: string): Promise<void> => {
    const reply = await fetch(`${door}/point`, { method: 'PUT', body: url });
    if (!reply.ok) throw new Error(`the stage refused ${url}`);
  };
/** Uses a stage that another process keeps open. */
export const joinStage = async (known: Known): Promise<Stage> => {
  const host: Host = { ...known, stop: async () => undefined };
  if (!(await isUp(host))) throw new Error('the stage named in VPPBENCH_STAGE is not running');
  return { host, point: pointTo(known.door), stop: async () => undefined };
};

export const startStage = async (root = REPOSITORY): Promise<Stage & { known: Known }> => {
  let target: URL | undefined;
  const door = createServer((incoming, outgoing) => {
    if (incoming.method === 'PUT' && incoming.url === '/point') {
      const parts: Buffer[] = [];
      incoming.on('data', (part: Buffer) => parts.push(part));
      incoming.on('end', () => {
        const next = new URL(Buffer.concat(parts).toString('utf8'));
        if (next.hostname === '127.0.0.1') target = next;
        outgoing.writeHead(next.hostname === '127.0.0.1' ? 204 : 403).end();
      });
      return;
    }
    if (target === undefined) {
      outgoing.writeHead(503).end();
      return;
    }
    const passed = request(
      {
        host: '127.0.0.1',
        port: target.port,
        method: incoming.method,
        path: `${target.pathname.replace(/\/$/u, '')}${incoming.url}`,
        headers: incoming.headers,
      },
      (reply) => {
        outgoing.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(outgoing);
      },
    );
    passed.on('error', () => outgoing.destroy());
    outgoing.on('close', () => passed.destroy());
    incoming.pipe(passed);
  });
  await new Promise<void>((done) => door.listen(0, '127.0.0.1', done));
  const at = `http://127.0.0.1:${(door.address() as AddressInfo).port}`;
  const dataRoot = mkdtempSync(join(tmpdir(), 'vppbench-stage-'));
  const close = async (): Promise<void> => {
    door.closeAllConnections();
    await new Promise((done) => door.close(done));
    rmSync(dataRoot, { recursive: true, force: true });
  };
  try {
    const host = await startProduct(root, dataRoot, {
      model: STAND_IN_MODEL,
      baseUrl: at,
      standIn: true,
    });
    return {
      host: { ...host, stop: async () => undefined },
      known: {
        origin: host.origin,
        headers: host.headers,
        ...(host.toolDispatchLog === undefined ? {} : { toolDispatchLog: host.toolDispatchLog }),
        door: at,
      },
      point: pointTo(at),
      stop: async () => {
        await host.stop();
        await close();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const stage = await startStage();
  writeFileSync(resolve(process.argv[2]!), JSON.stringify(stage.known));
  process.stdout.write('the stage is open\n');
  const end = (): void => void stage.stop().then(() => process.exit(0));
  process.once('SIGINT', end);
  process.once('SIGTERM', end);
}
