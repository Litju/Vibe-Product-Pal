import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The product over its ordinary HTTP commands, the ones its own pages use. */
export interface Host {
  readonly origin: string;
  readonly headers: Record<string, string>;
  readonly toolDispatchLog?: string;
  stop(): Promise<void>;
}
export interface Arena {
  readonly currentAcceptedSnapshotId?: string;
  readonly workingRevision?: number;
  readonly workingState?: { readonly payload?: Record<string, unknown> };
}
export interface Project {
  readonly activeArena: string;
  readonly arenas: Readonly<Record<string, Arena>>;
}
export interface SourceFile {
  readonly path: string;
  readonly content: string;
}

export class Product {
  readonly host: Host;
  readonly projectId: string;

  private constructor(host: Host, projectId: string) {
    this.host = host;
    this.projectId = projectId;
  }

  /** What the button for a new project does. */
  static async create(host: Host): Promise<Product> {
    const body = await ask(host, '/api/projects', {});
    return new Product(host, (body.project as { projectId: string }).projectId);
  }

  private at(path: string): string {
    return `/api/projects/${encodeURIComponent(this.projectId)}${path}`;
  }
  async project(): Promise<Project> {
    return (await ask(this.host, this.at(''))).project as Project;
  }
  async revision(arena: string): Promise<number> {
    return (await ask(this.host, this.at(`/workspace/${arena}`))).workingRevision as number;
  }
  async files(): Promise<SourceFile[]> {
    const { artifact } = (await ask(this.host, this.at('/workspace/Product'))) as {
      artifact: { source: { files: SourceFile[] } };
    };
    return artifact.source.files;
  }
  /** One command on the newest state of an arena. */
  async send(path: string, arena: string, body: object): Promise<Record<string, unknown>> {
    const expectedWorkingRevision = await this.revision(arena);
    return await ask(this.host, this.at(`/${path}`), { ...body, expectedWorkingRevision });
  }
  async accept(arena: string): Promise<void> {
    await this.send('checkpoints', arena, { arena, advance: true, reason: 'accept' });
  }
  /** Ends the app the product may still be running for this project. */
  async stopApp(): Promise<void> {
    await this.send('commands/prototype', 'Product', { action: 'preview', previewAction: 'stop' });
  }
}

const ask = async (host: Host, path: string, body?: object): Promise<Record<string, unknown>> => {
  const response = await fetch(`${host.origin}${path}`, {
    headers: host.headers,
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  });
  const reply = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || reply.success === false)
    throw new Error(
      `the product answered ${path} with ${response.status}: ${JSON.stringify(reply.error ?? reply).slice(0, 400)}`,
    );
  return reply;
};

/** Starts the product of one checkout, with its runtime built from that very checkout. */
export const startProduct = async (
  root: string,
  dataRoot: string,
  settings: { model: string; baseUrl: string; standIn: boolean },
): Promise<Host> => {
  // The script below builds the pages, but takes the runtime as it lies there.
  execFileSync('pnpm', ['-C', join(root, 'apps', 'product-pal-agent'), 'run', 'build'], {
    stdio: 'pipe',
    shell: process.platform === 'win32',
  });
  const { startWebHost } = (await import(
    pathToFileURL(join(root, 'scripts', 'twin-parity.mjs')).href
  )) as {
    startWebHost(folder: string, token: string, options: object): Promise<Host>;
  };
  const wanted: Record<string, string> = {
    VPP_EVE_PROVIDER: 'opencode-go',
    VPP_EVE_BASE_URL: settings.baseUrl,
    VPP_EVE_MODEL: settings.model,
    // A key that is set wins over one in a file, so no real one is near a trial with the stand-in.
    ...(settings.standIn ? { OPENCODE_API_KEY: 'stand-in' } : {}),
  };
  const before = Object.keys(wanted).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, wanted);
  try {
    return await startWebHost(dataRoot, randomBytes(32).toString('hex'), { realProvider: true });
  } finally {
    for (const [name, value] of before)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  }
};

/** Whether the product itself is still there. When it is, a wait that failed is its own doing. */
export const isUp = async (host: Host): Promise<boolean> => {
  for (const path of ['/', '/eve/v1/health']) {
    const reply = await fetch(`${host.origin}${path}`, {
      headers: host.headers,
      signal: AbortSignal.timeout(15_000),
    }).catch(() => undefined);
    await reply?.body?.cancel().catch(() => undefined);
    if (reply === undefined || reply.status >= 500) return false;
  }
  return true;
};
