import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildFullstackSource,
  composeSystemArchitecture,
  createDesignSceneArtifact,
  createSystemPayloadFromBrainstorm,
  dataModelFromSystemPayload,
  deriveImplementationSpec,
  type SystemArchitectureDraft,
} from '@vibeproductpal/domain';
import {
  observeScreens,
  signUpAccount,
  workspaceFingerprintFor,
  type SandboxHandle,
} from '@vibeproductpal/application';
import {
  AppBrowser,
  ContainerExecutionSandboxPort,
  DockerCliRuntime,
  InstalledChromeHost,
} from '../src';

/**
 * The browser half of the check of the requirements, on real generated apps in containers: every
 * screen, every link and every form of the plan. It needs Docker and an installed Chrome or Edge.
 */
const runtime = new DockerCliRuntime();

/** An application of scripts/lifecycle, through the same pure steps as in the product. */
const build = (name: string) => {
  const app = JSON.parse(
    readFileSync(new URL(`../../../scripts/lifecycle/${name}.json`, import.meta.url), 'utf8'),
  ) as { id: string; brief: [string, string][]; architecture: SystemArchitectureDraft };
  const system = createSystemPayloadFromBrainstorm(app.id, {
    id: 'b-1',
    projectId: app.id,
    arena: 'Brainstorm',
    version: 1,
    sourceWorkingRevision: 1,
    acceptedAt: '2026-08-17T00:00:00.000Z',
    origin: 'user-manual',
    dependencySnapshotIds: [],
    payload: {
      decisions: app.brief.map(([id, value]) => ({
        id,
        label: id,
        value,
        status: 'Confirmed',
        lineage: [],
      })),
      directions: [],
      unresolvedItems: [],
      contradictions: [],
    },
  });
  if (!system.ok) throw new Error(system.error.message);
  const composed = composeSystemArchitecture(system.value, app.architecture, app.id);
  if (!composed.ok) throw new Error(composed.error.message);
  const design = createDesignSceneArtifact(app.id, 's-1', {
    productName: app.id,
    dataModel: dataModelFromSystemPayload(composed.value)!,
  });
  const plan = deriveImplementationSpec({
    projectId: app.id,
    brainstormSnapshotId: 'b-1',
    systemSnapshotId: 's-1',
    designSnapshotId: 'd-1',
    system: composed.value,
    design,
  });
  return buildFullstackSource(plan, design);
};

describe.skipIf(process.env.VPP_CONTAINER_TESTS !== '1')(
  'the screens and forms of a generated app',
  { timeout: 900_000 },
  () => {
    const port = new ContainerExecutionSandboxPort(runtime);
    const browser = new AppBrowser(new InstalledChromeHost());
    const opened: SandboxHandle[] = [];
    beforeAll(
      async () => void (await ContainerExecutionSandboxPort.prepareImage(runtime)),
      900_000,
    );
    afterAll(async () => {
      for (const sandbox of opened) await port.destroy(sandbox);
    }, 120_000);

    const observe = async (
      name: string,
      change: (path: string, content: string) => string = (_path, content) => content,
    ) => {
      const { spec, source } = build(name);
      const files = source.files.map(({ path, content }) => ({
        path,
        content: change(path, content),
      }));
      const binding = {
        canonicalRevision: 1,
        workspaceFingerprint: workspaceFingerprintFor(files),
      };
      const projectId = `screens-${name}-${randomUUID().slice(0, 8)}`;
      const sandbox = await port.ensurePrototypeSession({ projectId, sessionId: randomUUID() });
      opened.push(sandbox);
      await port.syncCanonicalWorkspace({ sandbox, projectId, ...binding, files });
      const target = await port.openAcceptance({ sandbox, ...binding });
      try {
        const seen = await observeScreens({
          spec,
          url: target.url,
          browser,
          ...(spec.dataModel.access === undefined
            ? {}
            : { account: await signUpAccount(target.url, 'screens') }),
        });
        return seen.filter(({ status }) => status !== 'proved');
      } finally {
        await target.close();
      }
    };

    it.each(['roomly', 'moveplan', 'claimwell', 'lendwell'])('proves all of %s', async (name) => {
      expect(await observe(name)).toEqual([]);
    });

    it('sees a form that loses what was typed', async () => {
      let changed = 0;
      const seen = await observe('roomly', (path, content) => {
        const next =
          path === 'src/entities/rooms.tsx'
            ? content.replace('await api.rooms.create(input);', 'void input;')
            : content;
        if (next !== content) changed += 1;
        return next;
      });
      expect(changed).toBe(1);
      expect(seen.map(({ predicateId, status }) => `${predicateId} ${status}`)).toEqual([
        'ui-form-submit:room.create failed',
      ]);
    });

    it('sees a form that ends in a date and loses or changes what was typed', async () => {
      const save = 'await api.assignments.create(input);';
      const planted = (instead: string) => (path: string, content: string) =>
        path === 'src/entities/assignments.tsx' ? content.replace(save, instead) : content;
      const [lost, changed] = await Promise.all([
        observe('moveplan', planted('void input;')),
        observe('moveplan', planted('await api.assignments.create({ ...input, sets: 1 });')),
      ]);
      expect(lost).toMatchObject([
        {
          predicateId: 'ui-form-submit:assignment.create',
          status: 'failed',
          detail: expect.stringContaining('"Save" on /assignments sent nothing'),
        },
      ]);
      expect(changed).toMatchObject([
        {
          predicateId: 'ui-form-submit:assignment.create',
          status: 'failed',
          detail: expect.stringContaining('did not save what was entered in Sets'),
        },
      ]);
    });
  },
);
