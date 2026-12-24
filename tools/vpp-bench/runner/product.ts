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
