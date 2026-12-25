// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import {
  createDesignSceneArtifact,
  createFullstackProductArtifact,
  createSystemPayloadFromBrainstorm,
  deriveImplementationSpec,
  sha256Text,
  type JsonValue,
  type SystemDataModel,
} from '@vibeproductpal/domain';
import { DockerCliRuntime } from '@vibeproductpal/infrastructure';
import {
  bindEveSession,
  canonicalProjectService,
  openWebProject,
  projectFingerprintFor,
  prototypeApplicationServiceForRequest,
  resetEveBindings,
  resetWebDevelopmentState,
} from '../src/server/services';
import { executeBoundTool } from '../src/server/eve-tools';

/**
 * The whole visual loop with nothing faked but the model: a generated full-stack app with two
 * planted defects runs in real Docker, a real browser finds them, the source is repaired
 * through the ordinary patch and promote tools, and the same visit then shows them gone.
 *
 * Needs VPP_CONTAINER_TESTS=1, Docker, and an installed Chrome or Edge. VPP_VISUAL_EVIDENCE
 * names a folder to keep the pictures and reports in.
 */
const projectId = 'visual-loop';
const sessionId = 'eve-visual-loop';
const evidence = process.env.VPP_VISUAL_EVIDENCE;

const TOO_WIDE = '\n.screen { min-width: 900px; }\n';
const REFRESH = `  useEffect(() => onDataChanged("shelves", () => setReloadKey((value) => value + 1)), []);\n`;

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
  ],
};

const brokenApp = () => {
  const decision = (id: string, value: string) => ({
    id,
    label: id,
    value,
    status: 'Confirmed' as const,
    lineage: [],
  });
  const system = createSystemPayloadFromBrainstorm(projectId, {
    id: 'b-1',
    projectId,
    arena: 'Brainstorm',
    version: 1,
    sourceWorkingRevision: 1,
    acceptedAt: '2026-12-23T00:00:00.000Z',
    origin: 'user-manual',
    dependencySnapshotIds: [],
    payload: {
      decisions: [
        decision('product-direction', 'Toolshed lends tools.'),
        decision('core-use-cases', 'Keep track of shelves.'),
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
  const files = artifact.source!.files.map((file) => {
    if (file.path === 'src/styles.css') return { ...file, content: file.content + TOO_WIDE };
    if (file.path !== 'src/entities/shelves.tsx') return file;
    if (!file.content.includes(REFRESH)) throw new Error('The planted defect no longer fits.');
    return { ...file, content: file.content.replace(REFRESH, '') };
  });
  return { ...artifact, source: { ...artifact.source!, files } };
};

interface Seen {
  readonly available: boolean;
  readonly source: string;
  readonly steps: readonly { readonly ok: boolean; readonly detail: string }[];
  readonly untrustedPage: {
    readonly outline: string;
    readonly horizontalOverflow: { readonly overflowing: boolean; readonly pageWidth: number };
  };
  readonly image: { readonly base64: string; readonly mediaType: string };
}

let calls = 0;
const tool = async <T = Record<string, unknown>>(name: string, input: unknown): Promise<T> => {
  calls += 1;
  const response = await executeBoundTool(
    new NextRequest('http://localhost/api/eve/tools', {
      method: 'POST',
      headers: { authorization: 'Bearer callback-test-token' },
      body: JSON.stringify({
        eveSessionId: sessionId,
        callId: `call-${calls}`,
        toolName: name,
        input,
      }),
    }),
  );
  const body = (await response.json()) as { ok: boolean; message?: string; data: T };
  if (!body.ok) throw new Error(`${name}: ${body.message}`);
  return body.data;
};

/** One flow, always the same: open Shelf on a phone, add one, and look at the list. */
const tryIt = async (name: string, shelf: string): Promise<Seen> => {
  const seen = await tool<Seen>('prototype_browser', {
    action: 'act',
    path: '/shelves',
    viewport: 360,
    steps: [
      { action: 'fill', label: 'Name (required)', value: shelf },
      { action: 'click', role: 'button', name: 'Save' },
    ],
  });
  if (evidence !== undefined) {
    mkdirSync(evidence, { recursive: true });
    const { image, ...report } = seen;
    const kind = image.mediaType === 'image/png' ? 'png' : 'jpg';
    writeFileSync(join(evidence, `${name}.${kind}`), Buffer.from(image.base64, 'base64'));
    writeFileSync(join(evidence, `${name}.json`), `${JSON.stringify(report, null, 2)}\n`);
  }
  expect(seen.available).toBe(true);
  expect(seen.steps.map(({ ok, detail }) => [ok, detail.split('.')[0]])).toEqual([
    [true, 'Done'],
    [true, 'Done'],
  ]);
  return seen;
};
const inTheList = (seen: Seen, shelf: string) =>
  seen.untrustedPage.outline.includes(`button "Edit ${shelf}"`);

describe.runIf(process.env.VPP_CONTAINER_TESTS === '1')('the visual loop', () => {
  beforeAll(async () => {
    Reflect.set(process.env, 'NODE_ENV', 'test');
    process.env.VPP_TOOL_CALLBACK_TOKEN = 'callback-test-token';
    resetWebDevelopmentState();
    resetEveBindings();
    const service = prototypeApplicationServiceForRequest();
    const prepared = await service.prepareExecution();
    if (!prepared.success) throw new Error(prepared.error.message);
    const opened = await openWebProject(projectId);
    const revision = opened.project.revision + 1;
    const saved = await canonicalProjectService.commit({
      projectId,
      baseRevision: opened.project.revision,
      baseFingerprint: projectFingerprintFor(opened),
      expectedRevision: revision,
      artifacts: opened.artifacts,
      history: opened.history,
      project: {
        ...opened.project,
        revision,
        activeArena: 'Product',
        arenas: {
          ...opened.project.arenas,
          Product: {
            ...opened.project.arenas.Product,
            workingRevision: 1,
            workingState: {
              revision: 1,
              origin: 'user-manual',
              updatedAt: opened.project.updatedAt,
              payload: brokenApp() as unknown as JsonValue,
            },
          },
        },
      },
    });
    if (!saved.ok) throw new Error(saved.error.message);
    await bindEveSession(sessionId, {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Product',
      expectedWorkingRevision: 1,
      messageId: 'visual-loop-message',
      boundAt: new Date().toISOString(),
    });
  }, 900_000);
  afterAll(async () => {
    // The sandbox lives as long as the server does, and this server is the test process.
    const docker = new DockerCliRuntime();
    const own = ['--filter', `label=com.vibeproductpal.ownerpid=${process.pid}`];
    const names = async (list: readonly string[]) =>
      (await docker.invoke(list)).stdout.split(/\s+/u).filter(Boolean);
    for (const name of await names(['ps', '-aq', ...own])) await docker.invoke(['rm', '-f', name]);
    for (const name of await names(['network', 'ls', '-q', ...own]))
      await docker.invoke(['network', 'rm', name]);
    for (const name of await names(['volume', 'ls', '-q', ...own]))
      await docker.invoke(['volume', 'rm', '-f', name]);
  }, 120_000);

  it('finds two planted defects, and sees them gone after an ordinary repair', async () => {
    await tool('prototype_preview', { action: 'start' });
    const before = await tryIt('1-before', 'Drills');
    expect(before.source).toMatch(/saved source/u);
    expect(before.untrustedPage.horizontalOverflow.overflowing).toBe(true);
    expect(before.untrustedPage.outline).toContain('Shelf saved.');
    expect(inTheList(before, 'Drills')).toBe(false);

    const paths = ['src/styles.css', 'src/entities/shelves.tsx'];
    const [styles, shelves] = (await tool('prototype_inspect', {
      operation: 'read',
      paths,
    })) as unknown as { path: string; content: string }[];
    const anchor = '  useEffect(() => {\n    if (confirmId !== null)';
    expect(shelves!.content).toContain(anchor);
    const { promotion } = await tool('prototype_patch', {
      operations: [
        {
          type: 'modify',
          path: styles!.path,
          baseSha256: sha256Text(styles!.content),
          content: styles!.content.replace(TOO_WIDE, ''),
        },
        {
          type: 'modify',
          path: shelves!.path,
          baseSha256: sha256Text(shelves!.content),
          content: shelves!.content.replace(anchor, REFRESH + anchor),
        },
      ],
    });

    // The app still runs the old source, and the report says which one it is looking at.
    await tool('prototype_preview', { action: 'restart' });
    const prepared = await tryIt('2-prepared-change', 'Saws');
    expect(prepared.source).toMatch(/other source than what is saved/u);
    expect(prepared.untrustedPage.horizontalOverflow.overflowing).toBe(false);
    expect(inTheList(prepared, 'Saws')).toBe(true);

    await tool('prototype_promote', { promotion });
    await tool('prototype_preview', { action: 'start' });
    const after = await tryIt('3-saved', 'Clamps');
    expect(after.source).toMatch(/saved source/u);
    expect(after.untrustedPage.horizontalOverflow.overflowing).toBe(false);
    expect(inTheList(after, 'Clamps')).toBe(true);

    expect(await tool('prototype_preview', { action: 'stop' })).toMatchObject({ stopped: 1 });
    expect(await tool('prototype_browser', { action: 'observe' })).toMatchObject({
      available: false,
      reason: expect.stringMatching(/No app is running/u),
    });
  }, 900_000);
});
