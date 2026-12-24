import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDesignSceneArtifact,
  createFullstackProductArtifact,
  createSystemPayloadFromBrainstorm,
  deriveImplementationSpec,
  type SystemDataModel,
} from '@vibeproductpal/domain';
import {
  observeRequirements,
  sha256FileContent,
  workspaceFingerprintFor,
  type SandboxHandle,
} from '@vibeproductpal/application';
import {
  ContainerExecutionSandboxPort,
  createVercelSandboxFactory,
  DockerCliRuntime,
  RemoteProductionSandboxBackend,
} from '../src';

/**
 * A repository Product Pal generates, run by the same sandbox the product uses:
 * locked install, its own checks, then a live server and database with no network.
 *
 * The same proof runs on both hosts. VPP_CONTAINER_TESTS=1 uses this computer's Docker.
 * VPP_VERCEL_SANDBOX_TESTS=1 uses a real Vercel Sandbox and needs VERCEL_OIDC_TOKEN, which
 * `vercel env pull` writes for a linked checkout; it is billed to that project.
 */
const runtime = new DockerCliRuntime();
const hosts = [
  {
    name: 'the container sandbox',
    enabled: process.env.VPP_CONTAINER_TESTS === '1',
    port: new ContainerExecutionSandboxPort(runtime),
    prepare: async () => void (await ContainerExecutionSandboxPort.prepareImage(runtime)),
  },
  {
    name: 'a Vercel Sandbox',
    enabled: process.env.VPP_VERCEL_SANDBOX_TESTS === '1',
    port: new RemoteProductionSandboxBackend(createVercelSandboxFactory()),
    prepare: async () => undefined,
  },
];

const model: SystemDataModel = {
  entities: [
    {
      name: 'shelf',
      plural: 'shelves',
      label: 'Shelf',
      description: 'Where tools are kept.',
      fields: [
        { name: 'name', label: 'Name', type: 'text', required: true, unique: true, maxLength: 40 },
      ],
      operations: ['list', 'read', 'create', 'update', 'delete'],
      invariants: [],
      brainstormRefs: ['core-use-cases'],
    },
    {
      name: 'loan',
      plural: 'loans',
      label: 'Loan',
      description: 'A tool someone borrowed.',
      fields: [
        {
          name: 'shelf_id',
          label: 'Shelf',
          type: 'reference',
          required: true,
          references: 'shelf',
          onDelete: 'restrict',
        },
        { name: 'borrower', label: 'Borrower', type: 'text', required: true, maxLength: 60 },
        { name: 'from_day', label: 'From', type: 'date', required: true },
        { name: 'until_day', label: 'Until', type: 'date', required: true },
      ],
      operations: ['list', 'read', 'create', 'update', 'delete'],
      invariants: [
        {
          kind: 'ordered',
          id: 'span',
          left: 'from_day',
          right: 'until_day',
          message: 'Return comes after pickup.',
        },
        {
          kind: 'no-overlap',
          id: 'free',
          start: 'from_day',
          end: 'until_day',
          scope: ['shelf_id'],
          message: 'Already lent then.',
        },
      ],
      brainstormRefs: ['core-use-cases'],
    },
  ],
};

const repository = () => {
  const projectId = 'container-fullstack';
  const system = createSystemPayloadFromBrainstorm(projectId, {
    id: 'b-1',
    projectId,
    arena: 'Brainstorm',
    version: 1,
    sourceWorkingRevision: 1,
    acceptedAt: '2026-12-21T00:00:00.000Z',
    origin: 'user-manual',
    dependencySnapshotIds: [],
    payload: {
      decisions: [
        {
          id: 'product-direction',
          label: 'Direction',
          value: 'Toolshed lends tools.',
          status: 'Confirmed',
          lineage: [],
        },
        {
          id: 'core-use-cases',
          label: 'Use cases',
          value: 'Lend and return tools.',
          status: 'Confirmed',
          lineage: [],
        },
      ],
      directions: [],
      unresolvedItems: [],
      contradictions: [],
    },
  });
  if (!system.ok) throw new Error(system.error.message);
  const design = createDesignSceneArtifact(projectId, 's-1', {
    productName: 'Toolshed',
    dataModel: model,
  });
  const artifact = createFullstackProductArtifact(
    deriveImplementationSpec({
      projectId,
      brainstormSnapshotId: 'b-1',
      systemSnapshotId: 's-1',
      designSnapshotId: 'd-1',
      system: { ...system.value, dataModel: model },
      design,
    }),
    design,
  );
  return {
    files: artifact.source!.files.map(({ path, content }) => ({ path, content })),
    spec: artifact.implementation!,
  };
};

for (const { name, enabled, port, prepare } of hosts)
  describe.skipIf(!enabled)(`a generated full-stack app in ${name}`, { timeout: 900_000 }, () => {
    const opened: SandboxHandle[] = [];
    beforeAll(prepare, 900_000);
    afterAll(async () => {
      for (const sandbox of opened) await port.destroy(sandbox);
    }, 120_000);

    /** The generated app in a sandbox of its own. */
    const open = async () => {
      const { files, spec } = repository();
      const binding = {
        canonicalRevision: 1,
        workspaceFingerprint: workspaceFingerprintFor(files),
      };
      const sandbox = await port.ensurePrototypeSession({
        projectId: 'container-fullstack',
        sessionId: randomUUID(),
      });
      opened.push(sandbox);
      await port.syncCanonicalWorkspace({
        sandbox,
        projectId: 'container-fullstack',
        ...binding,
        files,
      });
      return { files, spec, binding, sandbox };
    };

    it('installs, passes its own checks, serves real data and keeps it across a restart', async () => {
      const { binding, sandbox } = await open();
      for (const task of ['install_dependencies', 'typecheck', 'test', 'build'] as const) {
        const from = Date.now();
        const result = await port.executeTask({ sandbox, ...binding, task: { task } });
        process.stdout.write(`${name}: ${task} ${Date.now() - from} ms
`);
        expect(result.ok, `${task}\n${result.output.slice(-2500)}`).toBe(true);
        // Exit 0 once meant that the test workers had been killed and nothing had run.
        if (task === 'test') expect(result.output).toMatch(/Tests\s+\d+ passed/u);
      }
      // Running the checks must not look like a source change waiting for approval.
      expect((await port.extractWorkingTreeDiff({ sandbox, ...binding })).files).toEqual([]);

      const started = await port.preview({ sandbox, ...binding, action: 'start' });
      const call = async (method: string, path: string, body?: unknown) => {
        const response = await fetch(`${started.url}${path}`, {
          method,
          headers: { 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const parsed = response.status === 204 ? {} : await response.json();
        return { status: response.status, body: parsed as Record<string, unknown> };
      };
      const shelf = await call('POST', '/api/shelves', { name: 'Drills' });
      expect(shelf.status).toBe(201);
      const loan = {
        shelf_id: shelf.body.id,
        borrower: 'Sam',
        from_day: '2027-01-04',
        until_day: '2027-01-08',
      };
      expect((await call('POST', '/api/loans', loan)).status).toBe(201);
      expect((await call('POST', '/api/loans', { ...loan, borrower: 'Ari' })).status).toBe(409);
      expect((await call('DELETE', `/api/shelves/${shelf.body.id}`)).status).toBe(409);
      const page = await fetch(`${started.url}/`);
      expect(page.headers.get('content-type')).toContain('text/html');

      const restarted = await port.preview({ sandbox, ...binding, action: 'restart' });
      const after = (await (await fetch(`${restarted.url}/api/loans`)).json()) as {
        total: number;
        items: unknown[];
      };
      expect(after.total).toBe(1);
      expect(after.items).toEqual([expect.objectContaining({ borrower: 'Sam' })]);
    });

    it('observes a copy of its own, next to the app a person has open, and sees a defect', async () => {
      const { files, spec, binding, sandbox } = await open();
      const running = await port.preview({ sandbox, ...binding, action: 'start' });
      const shelves = async (init?: RequestInit) => fetch(`${running.url}/api/shelves`, init);
      const kept = await shelves({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Mine' }),
      });
      expect(kept.status).toBe(201);
      const observe = async () => {
        const target = await port.openAcceptance({ sandbox, ...binding });
        try {
          expect(target.url).not.toBe(running.url);
          return await observeRequirements({ spec, target });
        } finally {
          await target.close();
        }
      };
      const sound = await observe();
      expect(sound.complete).toBe(true);
      expect(sound.observations.filter(({ status }) => status === 'failed')).toEqual([]);
      expect(
        sound.observations
          .filter(({ status }) => status === 'not-observed')
          .every(({ predicateId }) => predicateId.startsWith('ui-')),
      ).toBe(true);
      expect(((await (await shelves()).json()) as { total: number }).total).toBe(1);

      // A defect that compiles is seen in the behaviour, on the prepared source.
      const path = 'server/routes/loans.ts';
      const source = files.find((file) => file.path === path)!.content;
      const anchor = 'if (clash !== undefined) throw';
      expect(source.split(anchor)).toHaveLength(2);
      await port.editWorkingTree({
        sandbox,
        ...binding,
        edits: [
          {
            path,
            expectedSha256: sha256FileContent(source),
            content: source.replace(anchor, 'if (clash !== undefined && clash.id < 0) throw'),
          },
        ],
      });
      const defective = await observe();
      expect(
        defective.observations
          .filter(({ status }) => status === 'failed')
          .map(({ predicateId }) => predicateId),
      ).toEqual(['invariant:loan.free']);
    });
  });
