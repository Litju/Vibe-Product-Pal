import { beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { workspaceFingerprintFor } from '@vibeproductpal/application';
import { GET as getProject } from '../app/api/projects/[projectId]/route';
import { GET as getWorkspace } from '../app/api/projects/[projectId]/workspace/[arena]/route';
import { POST as postBrainstorm } from '../app/api/projects/[projectId]/commands/brainstorm/route';
import { POST as postSystem } from '../app/api/projects/[projectId]/commands/system/route';
import { POST as postDesign } from '../app/api/projects/[projectId]/commands/design/route';
import { POST as postExport } from '../app/api/projects/[projectId]/commands/export/route';
import { POST as postPrototype } from '../app/api/projects/[projectId]/commands/prototype/route';
import { POST as postCheckpoint } from '../app/api/projects/[projectId]/checkpoints/route';
import { POST as postStart } from '../app/api/projects/[projectId]/commands/start/route';
import { openWebProject, resetWebDevelopmentState } from '../src/server/services';

const projectId = 'route-test-project';
const headers = { 'x-vpp-dev-identity': 'gate3-local' };

const requestFor = (url: string, body?: Readonly<Record<string, unknown>>): NextRequest =>
  new NextRequest(`http://localhost${url}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const projectParams = () => ({ params: Promise.resolve({ projectId }) });

/** Downstream arenas only exist once the person explicitly starts them. */
const startArena = async (arena: 'System' | 'Design' | 'Product') =>
  postStart(requestFor(`/api/projects/${projectId}/commands/start`, { arena }), projectParams());
const workspaceParams = (arena: string) => ({ params: Promise.resolve({ projectId, arena }) });

describe('typed web API routes', () => {
  beforeEach(() => resetWebDevelopmentState());

  it('serves project and workspace queries with the development identity', async () => {
    const projectResponse = await getProject(
      requestFor(`/api/projects/${projectId}`),
      projectParams(),
    );
    const workspaceResponse = await getWorkspace(
      requestFor(`/api/projects/${projectId}/workspace/Brainstorm`),
      workspaceParams('Brainstorm'),
    );
    expect(projectResponse.status).toBe(200);
    expect((await projectResponse.json()).success).toBe(true);
    expect(workspaceResponse.status).toBe(200);
    expect((await workspaceResponse.json()).arena).toBe('Brainstorm');
  });

  it('accepts Brainstorm, System, Design, and Export commands through separate routes', async () => {
    const workspace = await getWorkspace(
      requestFor(`/api/projects/${projectId}/workspace/Brainstorm`),
      workspaceParams('Brainstorm'),
    );
    const workspaceBody = await workspace.json();
    expect(workspaceBody.workingRevision).toBeGreaterThanOrEqual(0);
    expect(typeof workspaceBody.workspaceFingerprint).toBe('string');
    for (const field of [
      'product-direction',
      'primary-user',
      'problem',
      'value-proposition',
      'core-use-cases',
      'constraints-and-boundaries',
      'success-signals',
      'open-decisions',
    ]) {
      const brainstorm = await postBrainstorm(
        requestFor(`/api/projects/${projectId}/commands/brainstorm`, {
          field,
          value: `${field} route-level command proof.`,
        }),
        projectParams(),
      );
      expect(brainstorm.status).toBe(200);
    }
    const brainstormCheckpoint = await postCheckpoint(
      requestFor(`/api/projects/${projectId}/checkpoints`, {
        arena: 'Brainstorm',
        advance: true,
        expectedWorkingRevision: (await openWebProject(projectId)).project.arenas.Brainstorm
          .workingRevision,
      }),
      projectParams(),
    );
    expect(brainstormCheckpoint.status).toBe(200);

    expect((await startArena('System')).status).toBe(200);
    const initializedSystem = await getWorkspace(
      requestFor(`/api/projects/${projectId}/workspace/System`),
      workspaceParams('System'),
    );
    expect(initializedSystem.status).toBe(200);
    expect((await initializedSystem.json()).artifact).toEqual(
      expect.objectContaining({
        brainstormAuthority: expect.objectContaining({
          acceptedDecisions: expect.arrayContaining([
            expect.objectContaining({ id: 'problem', status: 'Confirmed' }),
          ]),
        }),
      }),
    );

    const createdPart = await postSystem(
      requestFor(`/api/projects/${projectId}/commands/system`, {
        action: 'create',
        element: {
          id: 'component-manual-client',
          name: 'Manual client',
          kind: 'Client',
          boundary: 'Owns the interactive experience.',
          technology: 'React',
          x: 160,
          y: 220,
        },
      }),
      projectParams(),
    );
    expect(createdPart.status).toBe(200);
    const systemAfterCreate = await getWorkspace(
      requestFor(`/api/projects/${projectId}/workspace/System`),
      workspaceParams('System'),
    );
    expect((await systemAfterCreate.json()).artifact).toEqual(
      expect.objectContaining({
        components: expect.arrayContaining([
          expect.objectContaining({
            id: 'component-manual-client',
            kind: 'Client',
            x: 160,
            y: 220,
          }),
        ]),
      }),
    );

    // System starts with Brainstorm authority; architecture is still composed
    // through the governed route before there is anything to patch.
    const composed = await postSystem(
      requestFor(`/api/projects/${projectId}/commands/system`, {
        action: 'compose',
        mode: 'apply',
        draft: {
          actors: [{ name: 'Operator', summary: 'Runs the service.', traceIds: ['problem'] }],
          capabilities: [
            {
              name: 'Record keeping',
              outcome: 'Records stay accurate.',
              components: ['Records service'],
              traceIds: ['problem'],
            },
          ],
          components: [
            {
              name: 'Records service',
              boundary: 'Owns records.',
              kind: 'Service',
              capabilities: ['Record keeping'],
              traceIds: ['problem'],
            },
            { name: 'Records store', boundary: 'Persists records.', kind: 'Database' },
          ],
          responsibilities: [
            {
              name: 'Record ownership',
              description: 'Owns record accuracy.',
              owner: 'Operator',
              capabilities: ['Record keeping'],
              traceIds: ['problem'],
            },
          ],
          relationships: [
            {
              name: 'Operator owns the service',
              relationshipType: 'ownership',
              from: { kind: 'actor', name: 'Operator' },
              to: { kind: 'component', name: 'Records service' },
              description: 'Accountability.',
            },
          ],
          flows: [
            {
              name: 'Record lookup',
              flowType: 'information',
              steps: [
                {
                  from: { kind: 'component', name: 'Records service' },
                  to: { kind: 'component', name: 'Records store' },
                  description: 'Query records.',
                },
              ],
            },
          ],
          rules: [
            {
              name: 'Single writer',
              condition: 'A record changes',
              effect: 'Only the service writes it.',
              appliesTo: [{ kind: 'component', name: 'Records store' }],
            },
          ],
          stateModels: [
            {
              name: 'Record lifecycle',
              subject: { kind: 'component', name: 'Records store' },
              states: [
                { name: 'Active', description: 'In use.' },
                { name: 'Archived', description: 'Retained.' },
              ],
              initialState: 'Active',
              transitions: [
                {
                  from: 'Active',
                  to: 'Archived',
                  trigger: 'Operator archives it',
                  rules: ['Single writer'],
                },
              ],
            },
          ],
          constraints: [
            {
              name: 'Retention',
              description: 'Records are retained.',
              appliesTo: [{ kind: 'component', name: 'Records store' }],
            },
          ],
          failureModes: [
            {
              name: 'Store unavailable',
              description: 'Records cannot be read.',
              affectedComponents: ['Records store'],
              mitigations: ['Read-only cache'],
              detection: 'Health check failure',
            },
          ],
        },
      }),
      projectParams(),
    );
    expect(composed.status).toBe(200);

    const system = await postSystem(
      requestFor(`/api/projects/${projectId}/commands/system`, {
        action: 'patch',
        targetId: 'component-001',
        changes: { name: 'Route-level system proof.', x: 320, y: 280 },
      }),
      projectParams(),
    );
    expect(system.status).toBe(200);
    const systemAfterMove = await getWorkspace(
      requestFor(`/api/projects/${projectId}/workspace/System`),
      workspaceParams('System'),
    );
    expect((await systemAfterMove.json()).artifact).toEqual(
      expect.objectContaining({
        components: expect.arrayContaining([
          expect.objectContaining({ id: 'component-001', x: 320, y: 280 }),
        ]),
      }),
    );
    const systemCheckpoint = await postCheckpoint(
      requestFor(`/api/projects/${projectId}/checkpoints`, {
        arena: 'System',
        advance: true,
        expectedWorkingRevision: (await openWebProject(projectId)).project.arenas.System
          .workingRevision,
      }),
      projectParams(),
    );
    expect(systemCheckpoint.status).toBe(200);

    expect((await startArena('Design')).status).toBe(200);
    const screen = await postDesign(
      requestFor(`/api/projects/${projectId}/commands/design`, {
        action: 'create-screen',
        name: 'Settings',
        route: '/settings',
      }),
      projectParams(),
    );
    expect(screen.status).toBe(200);
    const screenBody = await screen.json();
    const screenId = screenBody.changed?.[0]?.id;
    expect(typeof screenId).toBe('string');
    const button = await postDesign(
      requestFor(`/api/projects/${projectId}/commands/design`, {
        action: 'create',
        kind: 'button',
        name: 'Save',
        text: 'Save changes',
        frame: { x: 80, y: 120, width: 180, height: 44 },
        style: { backgroundColor: '#171717', borderRadius: 8 },
      }),
      projectParams(),
    );
    expect(button.status).toBe(200);
    const buttonBody = await button.json();
    const buttonId = buttonBody.changed?.[0]?.id;
    expect(typeof buttonId).toBe('string');
    const buttonInteraction = await postDesign(
      requestFor(`/api/projects/${projectId}/commands/design`, {
        action: 'patch',
        targetId: buttonId,
        changes: {
          backgroundColor: '#202020',
          action: { type: 'navigate', targetScreenId: screenId },
        },
      }),
      projectParams(),
    );
    expect(buttonInteraction.status).toBe(200);
    const design = await postDesign(
      requestFor(`/api/projects/${projectId}/commands/design`, {
        action: 'patch',
        targetId: 'node-home-root',
        changes: { name: 'Route-level design proof.' },
      }),
      projectParams(),
    );
    expect(design.status).toBe(200);
    const designCheckpoint = await postCheckpoint(
      requestFor(`/api/projects/${projectId}/checkpoints`, {
        arena: 'Design',
        advance: true,
        expectedWorkingRevision: (await openWebProject(projectId)).project.arenas.Design
          .workingRevision,
      }),
      projectParams(),
    );
    expect(designCheckpoint.status).toBe(200);
    expect((await startArena('Product')).status).toBe(200);
    const productWorkspace = await getWorkspace(
      requestFor(`/api/projects/${projectId}/workspace/Product`),
      workspaceParams('Product'),
    );
    const productBody = await productWorkspace.json();
    expect(productBody.sourceFingerprint).toBe(
      workspaceFingerprintFor(productBody.artifact.source.files),
    );
    expect(productBody.sourceFingerprint).not.toBe(productBody.workspaceFingerprint);
    const productCheckpoint = await postCheckpoint(
      requestFor(`/api/projects/${projectId}/checkpoints`, {
        arena: 'Product',
        advance: true,
        expectedWorkingRevision: (await openWebProject(projectId)).project.arenas.Product
          .workingRevision,
      }),
      projectParams(),
    );
    if (productCheckpoint.status !== 200)
      throw new Error(JSON.stringify(await productCheckpoint.json()));

    const exportResponse = await postExport(
      requestFor(`/api/projects/${projectId}/commands/export`, {
        materializationProfile: 'complete-project',
      }),
      projectParams(),
    );
    expect(exportResponse.status).toBe(200);
  });

  it('does not create downstream state just because someone looked at it', async () => {
    const before = await getWorkspace(
      requestFor(`/api/projects/${projectId}/workspace/System`),
      workspaceParams('System'),
    );
    const beforeBody = await before.json();
    expect(beforeBody.artifact).toBeNull();
    const after = await getWorkspace(
      requestFor(`/api/projects/${projectId}/workspace/System`),
      workspaceParams('System'),
    );
    const afterBody = await after.json();
    expect(afterBody.artifact).toBeNull();
    expect(afterBody.canonicalRevision).toBe(beforeBody.canonicalRevision);
    expect(afterBody.workspaceFingerprint).toBe(beforeBody.workspaceFingerprint);
  });

  it('rejects checkpoints without the reviewed working revision and leaves canonical state intact', async () => {
    const before = await openWebProject(projectId);
    const response = await postCheckpoint(
      requestFor(`/api/projects/${projectId}/checkpoints`, { arena: 'Brainstorm', advance: true }),
      projectParams(),
    );
    expect(response.status).toBe(400);
    expect(await openWebProject(projectId)).toEqual(before);
  });

  it('refuses to start a downstream arena before its predecessor is accepted', async () => {
    const emptyAdvance = await postCheckpoint(
      requestFor(`/api/projects/${projectId}/checkpoints`, {
        arena: 'Brainstorm',
        advance: true,
        expectedWorkingRevision: (await openWebProject(projectId)).project.arenas.Brainstorm
          .workingRevision,
      }),
      projectParams(),
    );
    expect(emptyAdvance.status).toBe(409);
    expect((await emptyAdvance.json()).error.code).toBe('INCOMPLETE_PRODUCT_BRIEF');

    const premature = await startArena('Design');
    expect(premature.status).toBeGreaterThanOrEqual(400);
    const design = await getWorkspace(
      requestFor(`/api/projects/${projectId}/workspace/Design`),
      workspaceParams('Design'),
    );
    expect((await design.json()).artifact).toBeNull();
  });

  it('stops a running app from any step and at any revision, for a member only', async () => {
    const stop = { action: 'preview', previewAction: 'stop', expectedWorkingRevision: 9_999 };
    const path = `/api/projects/${projectId}/commands/prototype`;
    // The project is still in Brainstorm, where every other preview action is refused.
    for (const attempt of [1, 2]) {
      const response = await postPrototype(requestFor(path, stop), projectParams());
      expect([attempt, response.status]).toEqual([attempt, 200]);
      expect(await response.json()).toEqual({
        success: true,
        data: { status: 'stopped', stopped: 0 },
      });
    }
    const status = await postPrototype(
      requestFor(path, { action: 'preview', previewAction: 'status' }),
      projectParams(),
    );
    expect(await status.json()).toEqual({ success: true, data: { status: 'stopped' } });
    const stranger = await postPrototype(
      new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(stop) }),
      projectParams(),
    );
    expect(stranger.status).toBe(401);
  });

  it('saves nothing for a page that does not say which revision it changed', async () => {
    for (const body of [
      { action: 'save', files: [{ path: 'src/App.tsx', patch: 'x' }] },
      { action: 'promote', promotion: {} },
    ]) {
      const response = await postPrototype(
        requestFor(`/api/projects/${projectId}/commands/prototype`, body),
        projectParams(),
      );
      expect(response.status).toBe(400);
      expect(JSON.stringify(await response.json())).toMatch(/expectedWorkingRevision/u);
    }
  });

  it('keeps Prototype operations behind the fail-closed sandbox boundary', async () => {
    const response = await postPrototype(
      requestFor(`/api/projects/${projectId}/commands/prototype`, {
        action: 'inspect',
        operation: 'runtime',
      }),
      projectParams(),
    );
    expect(response.ok).toBe(false);
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});
