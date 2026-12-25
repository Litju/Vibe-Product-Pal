import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  ARENAS,
  createDesignSceneArtifact,
  parseSystemPayload,
  systemPayloadAsJson,
  type JsonValue,
} from '@vibeproductpal/domain';
import { POST as reopenCheckpoint } from '../app/api/projects/[projectId]/checkpoints/route';
import {
  bindEveSession,
  canonicalProjectService,
  projectFingerprintFor,
  semanticApplicationService,
  finishProductPalTurn,
  productPalMemory,
  eveBindingFor,
  projectAuthorityService,
  openWebProject,
  prototypeApplicationServiceForRequest,
  resetWebDevelopmentState,
  resetEveBindings,
} from '../src/server/services';
import { executeBoundTool } from '../src/server/eve-tools';
import type { PendingArchitectureProposal } from '@vibeproductpal/application';
import { applyArchitectureProposal, approvalMissing } from '../src/server/system-proposals';

const completeBrief = {
  productDirection: 'Product planning workspace',
  audience: 'Product teams',
  problem: 'Plans fragment across tools',
  valueProposition: 'One authoritative brief',
  coreUseCases: ['Review the plan', 'Approve the brief'],
  constraints: 'Use existing infrastructure',
  successCriteria: 'The brief reaches Structure intact',
  notes: 'No open decisions',
};

/** The browser saves what the person wrote before a turn starts, so their words are on record. */
const personWrites = async (
  projectId: string,
  turnId: string,
  content = `- ${Object.values(completeBrief).flat().join('\n- ')}`,
) => {
  const saved = await canonicalProjectService.updateProductPal(
    projectId,
    (current) =>
      productPalMemory.appendTurn(current, {
        turnId,
        projectId,
        arena: 'brainstorm',
        actor: 'user',
        content,
        status: 'completed',
      }).persistence,
  );
  if (!saved.ok) throw new Error(saved.error.message);
};

const palSays = async (projectId: string, turnId: string, content: string) => {
  const saved = await canonicalProjectService.updateProductPal(
    projectId,
    (current) =>
      productPalMemory.appendTurn(current, {
        turnId,
        projectId,
        arena: 'brainstorm',
        actor: 'product-pal',
        content,
        status: 'completed',
      }).persistence,
  );
  if (!saved.ok) throw new Error(saved.error.message);
};

const originalEnvironment = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnvironment };
  resetEveBindings();
});

const binding = (principalSubject: string) => ({
  projectId: 'project-1',
  principalSubject,
  arena: 'Brainstorm' as const,
  expectedWorkingRevision: 1,
  messageId: 'message-1',
  boundAt: '2026-08-12T00:00:00.000Z',
});

describe('Eve user-principal authority', () => {
  it('persists and reads a binding through the asynchronous authority seam', async () => {
    const expected = binding('user-1');
    await bindEveSession('eve-session-1', expected);

    await expect(eveBindingFor('eve-session-1')).resolves.toEqual(expected);
  });

  it('pins a browser-bound Eve session to one Better Auth subject', async () => {
    await bindEveSession('eve-session-1', binding('user-1'));
    await expect(bindEveSession('eve-session-1', binding('user-2'))).rejects.toThrow(
      'EVE_SESSION_PRINCIPAL_CONFLICT',
    );
  });

  it('rejects a callback whose stamped user principal differs from the binding', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'test');
    process.env.VPP_TOOL_CALLBACK_TOKEN = 'callback-test-token';
    await bindEveSession('eve-session-1', binding('user-1'));
    const request = new NextRequest('http://localhost/api/eve/tools', {
      method: 'POST',
      headers: {
        authorization: 'Bearer callback-test-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        eveSessionId: 'eve-session-1',
        callId: 'call-1',
        toolName: 'inspect_workspace',
        principalType: 'user',
        principalId: 'user-2',
        input: {},
      }),
    });

    const response = await executeBoundTool(request);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: 'CALLBACK_PRINCIPAL_MISMATCH' });
  });

  it('rejects an empty callback token instead of treating it as configured', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'test');
    process.env.VPP_TOOL_CALLBACK_TOKEN = '';
    const request = new NextRequest('http://localhost/api/eve/tools', {
      method: 'POST',
      headers: { authorization: 'Bearer ' },
    });

    const response = await executeBoundTool(request);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ code: 'CALLBACK_UNAUTHORIZED' });
  });

  it('reuses one Prototype service for a Vercel request OIDC token', () => {
    const first = prototypeApplicationServiceForRequest('request-oidc-token');

    expect(first).not.toBe(prototypeApplicationServiceForRequest());
    expect(prototypeApplicationServiceForRequest('request-oidc-token')).toBe(first);
  });

  it('dispatches the flat prototype_execute task payload from Eve', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'test');
    process.env.VPP_TOOL_CALLBACK_TOKEN = 'callback-test-token';
    resetWebDevelopmentState();
    const projectId = 'project-prototype-execute-test';
    const sessionId = 'eve-prototype-execute-session';
    const opened = await openWebProject(projectId);
    const advanced = await canonicalProjectService.commit({
      projectId,
      project: { ...opened.project, activeArena: 'Product', revision: opened.project.revision + 1 },
      artifacts: opened.artifacts,
      history: opened.history,
      baseRevision: opened.project.revision,
      baseFingerprint: projectFingerprintFor(opened),
      expectedRevision: opened.project.revision + 1,
    });
    if (!advanced.ok) throw new Error(advanced.error.message);
    const record = advanced.value.record;
    const executePrototype = vi
      .spyOn(prototypeApplicationServiceForRequest(), 'executePrototype')
      .mockResolvedValue({
        success: true,
        canonicalRevision: record.project.revision,
        workingRevision: record.project.arenas.Product.workingRevision,
        workspaceFingerprint: 'prototype-execute-fingerprint',
        data: {
          ok: true,
          task: 'test',
          canonicalRevision: record.project.revision,
          workspaceFingerprint: 'prototype-execute-fingerprint',
          exitCode: 0,
          output: 'tests passed',
          timedOut: false,
        },
      });
    await bindEveSession(sessionId, {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Product',
      expectedWorkingRevision: record.project.arenas.Product.workingRevision,
      messageId: 'prototype-execute-message',
      boundAt: '2026-08-12T00:00:00.000Z',
    });

    const response = await executeBoundTool(
      new NextRequest('http://localhost/api/eve/tools', {
        method: 'POST',
        headers: {
          authorization: 'Bearer callback-test-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          eveSessionId: sessionId,
          callId: 'prototype-execute-call',
          toolName: 'prototype_execute',
          principalType: 'user',
          principalId: 'gate3-local',
          input: { task: 'test' },
        }),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, data: { exitCode: 0 } });
    expect(executePrototype).toHaveBeenCalledWith(
      expect.objectContaining({ task: { task: 'test' } }),
    );

    const service = prototypeApplicationServiceForRequest();
    const check = vi.spyOn(service, 'checkPrototype').mockResolvedValue({
      success: false,
      error: { code: 'INVALID_OPERATION', message: 'stand-in' },
    });
    const inspect = vi.spyOn(service, 'inspectPrototype').mockResolvedValue({
      success: false,
      error: { code: 'INVALID_OPERATION', message: 'stand-in' },
    });
    const call = (callId: string, toolName: string, input: unknown) =>
      executeBoundTool(
        new NextRequest('http://localhost/api/eve/tools', {
          method: 'POST',
          headers: {
            authorization: 'Bearer callback-test-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ eveSessionId: sessionId, callId, toolName, input }),
        }),
      );
    await call('checks-call', 'prototype_execute', { task: 'checks' });
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ projectId, sessionId }));
    expect(executePrototype).toHaveBeenCalledTimes(1);
    await call('read-call', 'prototype_inspect', { operation: 'read', paths: ['a.ts', 'b.ts'] });
    expect(inspect).toHaveBeenCalledWith(
      expect.objectContaining({ request: { operation: 'read_many', paths: ['a.ts', 'b.ts'] } }),
    );
    check.mockRestore();
    inspect.mockRestore();
    executePrototype.mockRestore();
  });

  it('returns forbidden for a viewer Eve mutation', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'test');
    process.env.VPP_TOOL_CALLBACK_TOKEN = 'callback-test-token';
    await bindEveSession('eve-session-1', binding('user-1'));
    const roleFor = vi.spyOn(projectAuthorityService, 'roleFor').mockResolvedValue('viewer');
    const request = new NextRequest('http://localhost/api/eve/tools', {
      method: 'POST',
      headers: {
        authorization: 'Bearer callback-test-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        eveSessionId: 'eve-session-1',
        callId: 'call-1',
        toolName: 'brainstorm_update',
        principalType: 'user',
        principalId: 'user-1',
        input: { changes: { field: 'notes', value: 'viewer must not write' } },
      }),
    });

    const response = await executeBoundTool(request);
    roleFor.mockRestore();
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: 'PROJECT_WRITE_FORBIDDEN' });
  });

  it('checkpoints and advances the active arena for an authorized navigation tool', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'test');
    process.env.VPP_TOOL_CALLBACK_TOKEN = 'callback-test-token';
    resetWebDevelopmentState();
    const projectId = 'project-navigation-test';
    const sessionId = 'eve-navigation-session';
    await openWebProject(projectId);
    await bindEveSession(sessionId, {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      messageId: 'navigation-message',
      boundAt: '2026-08-12T00:00:00.000Z',
    });

    const navigate = (callId: string) =>
      executeBoundTool(
        new NextRequest('http://localhost/api/eve/tools', {
          method: 'POST',
          headers: {
            authorization: 'Bearer callback-test-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            eveSessionId: sessionId,
            callId,
            toolName: 'navigate_arena',
            principalType: 'user',
            principalId: 'gate3-local',
            input: { target: 'System' },
          }),
        }),
      );

    const incomplete = await navigate('call-incomplete-navigation');
    expect(incomplete.status).toBe(409);
    expect(await incomplete.json()).toMatchObject({ code: 'INCOMPLETE_PRODUCT_BRIEF' });
    expect((await openWebProject(projectId)).project.activeArena).toBe('Brainstorm');

    await personWrites(projectId, 'navigation-message');
    const mutation = await executeBoundTool(
      new NextRequest('http://localhost/api/eve/tools', {
        method: 'POST',
        headers: {
          authorization: 'Bearer callback-test-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          eveSessionId: sessionId,
          callId: 'call-brainstorm',
          toolName: 'brainstorm_update',
          principalType: 'user',
          principalId: 'gate3-local',
          input: { changes: completeBrief },
        }),
      }),
    );
    expect(mutation.status).toBe(200);
    const mutationPayload = await mutation.json();
    expect(mutationPayload).toMatchObject({ ok: true });

    const start = vi.spyOn(semanticApplicationService, 'prepareArenaStart').mockReturnValueOnce({
      ok: false,
      error: { code: 'INVALID_OPERATION', message: 'Cannot initialize the next arena' },
    });
    try {
      expect((await navigate('call-failed-initialization')).status).toBe(422);
      const unchanged = await openWebProject(projectId);
      expect(unchanged.project.activeArena).toBe('Brainstorm');
      expect(unchanged.project.arenas.Brainstorm.acceptedSnapshots).toHaveLength(0);
    } finally {
      start.mockRestore();
    }

    const response = await navigate('call-navigation');
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      arena: 'System',
      data: { navigated: true, target: 'System' },
    });
    await expect(openWebProject(projectId)).resolves.toMatchObject({
      project: { activeArena: 'System' },
    });
    await expect(eveBindingFor(sessionId)).resolves.toMatchObject({
      arena: 'System',
    });
    const advanced = await openWebProject(projectId);
    expect(advanced.project.revision).toBe(mutationPayload.revision + 1);
    expect(advanced.project.arenas.System.workingState).not.toBeNull();

    await finishProductPalTurn(projectId, 'navigation-message', 'completed');
    await bindEveSession(sessionId, {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Brainstorm',
      expectedWorkingRevision: advanced.project.arenas.Brainstorm.workingRevision,
      messageId: 'view-older-step',
      boundAt: '2026-08-12T00:00:01.000Z',
    });
    const viewOnly = await navigate('view-current-system');
    expect(viewOnly.status).toBe(200);
    expect(await viewOnly.json()).toMatchObject({
      data: { actualArena: 'System', checkpointed: false },
    });
    expect((await openWebProject(projectId)).project.revision).toBe(advanced.project.revision);
    const reopened = await reopenCheckpoint(
      new NextRequest(`http://localhost/api/projects/${projectId}/checkpoints`, {
        method: 'POST',
        headers: { 'x-vpp-dev-identity': 'gate3-local', 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'reopen',
          arena: 'System',
          targetArena: 'Brainstorm',
          expectedWorkingRevision: advanced.project.arenas.System.workingRevision,
        }),
      }),
      { params: Promise.resolve({ projectId }) },
    );
    expect(reopened.status).toBe(200);
    expect((await openWebProject(projectId)).project.activeArena).toBe('Brainstorm');
    expect((await navigate('advance-after-reopen')).status).toBe(200);
    const restored = (await openWebProject(projectId)).project;
    expect(restored.activeArena).toBe('System');
    expect(restored.arenas.System.workingState).toEqual(
      advanced.project.arenas.System.workingState,
    );
  });

  it('reopens a legacy project, restores an editable brief, and advances in one agent turn', async () => {
    process.env.VPP_TOOL_CALLBACK_TOKEN = 'callback-test-token';
    resetWebDevelopmentState();
    const projectId = 'legacy-reopen-project';
    const sessionId = 'legacy-reopen-session';
    const opened = await openWebProject(projectId);
    const now = '2026-08-12T00:00:00.000Z';
    const preserved = {
      revision: 1,
      updatedAt: now,
      payload: { existing: 'Structure work' },
      origin: 'user-manual',
    } as const;
    const legacy = await canonicalProjectService.commit({
      projectId,
      project: {
        ...opened.project,
        activeArena: 'System',
        revision: opened.project.revision + 1,
        arenas: {
          ...opened.project.arenas,
          Brainstorm: { ...opened.project.arenas.Brainstorm, workingState: null },
          System: { ...opened.project.arenas.System, workingRevision: 1, workingState: preserved },
        },
      },
      artifacts: opened.artifacts,
      history: opened.history,
      baseRevision: opened.project.revision,
      baseFingerprint: projectFingerprintFor(opened),
      expectedRevision: opened.project.revision + 1,
    });
    if (!legacy.ok) throw new Error(legacy.error.message);
    await bindEveSession(sessionId, {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Brainstorm',
      expectedWorkingRevision: legacy.value.record.project.arenas.Brainstorm.workingRevision,
      messageId: 'reopen-and-save',
      boundAt: now,
    });
    const tool = (toolName: string, callId: string, input: unknown) =>
      executeBoundTool(
        new NextRequest('http://localhost/api/eve/tools', {
          method: 'POST',
          headers: {
            authorization: 'Bearer callback-test-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ eveSessionId: sessionId, callId, toolName, input }),
        }),
      );
    const revision = legacy.value.canonicalRevision;

    const view = await tool('navigate_arena', 'view', { target: 'Brainstorm' });
    expect(view.status).toBe(200);
    expect((await openWebProject(projectId)).project.activeArena).toBe('System');
    const stale = await tool('reopen_brainstorm', 'stale', {
      expectedCanonicalRevision: revision - 1,
    });
    expect(stale.status).toBe(409);
    const role = vi.spyOn(projectAuthorityService, 'roleFor').mockResolvedValueOnce('viewer');
    try {
      expect(
        (await tool('reopen_brainstorm', 'viewer', { expectedCanonicalRevision: revision })).status,
      ).toBe(403);
    } finally {
      role.mockRestore();
    }
    const reopened = await tool('reopen_brainstorm', 'reopen', {
      expectedCanonicalRevision: revision,
    });
    expect(reopened.status).toBe(200);
    expect(await reopened.json()).toMatchObject({ data: { actualArena: 'Brainstorm' } });
    const editable = (await openWebProject(projectId)).project;
    expect(editable.activeArena).toBe('Brainstorm');
    expect(editable.arenas.Brainstorm.workingState?.payload).toMatchObject({
      decisions: expect.arrayContaining([
        expect.objectContaining({ id: 'product-direction', value: '' }),
      ]),
    });
    expect(editable.arenas.System.workingState).toEqual(preserved);
    await personWrites(projectId, 'reopen-and-save');
    expect((await tool('brainstorm_update', 'save', { changes: completeBrief })).status).toBe(200);
    expect((await tool('navigate_arena', 'advance', { target: 'System' })).status).toBe(200);
    const repaired = (await openWebProject(projectId)).project;
    expect(repaired.activeArena).toBe('System');
    expect(repaired.arenas.Brainstorm.acceptedSnapshots).toHaveLength(1);
    expect(repaired.arenas.System.workingState).toEqual(preserved);
    expect(repaired.arenas.System.downstreamStatus).toBe('requires-review');
  });

  it('applies a Design style change from a Design turn while Export is active', async () => {
    process.env.VPP_TOOL_CALLBACK_TOKEN = 'callback-test-token';
    resetWebDevelopmentState();
    const projectId = 'project-design-from-export';
    const sessionId = 'eve-design-from-export';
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
        activeArena: 'Export',
        arenas: {
          ...opened.project.arenas,
          Design: {
            ...opened.project.arenas.Design,
            workingRevision: 1,
            workingState: {
              revision: 1,
              origin: 'user-manual',
              updatedAt: opened.project.updatedAt,
              payload: createDesignSceneArtifact(
                projectId,
                'snapshot-system',
              ) as unknown as JsonValue,
            },
          },
        },
      },
    });
    if (!saved.ok) throw new Error(saved.error.message);
    await bindEveSession(sessionId, {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Design',
      expectedWorkingRevision: 1,
      messageId: 'restyle-design',
      boundAt: opened.project.updatedAt,
    });
    const patch = async (callId: string, targetId: string) =>
      executeBoundTool(
        new NextRequest('http://localhost/api/eve/tools', {
          method: 'POST',
          headers: { authorization: 'Bearer callback-test-token' },
          body: JSON.stringify({
            eveSessionId: sessionId,
            callId,
            toolName: 'design_patch',
            input: { targetId, changes: { style: { backgroundColor: '#141027' } } },
          }),
        }),
      );
    await expect((await patch('missing', 'unknown-node')).json()).resolves.toMatchObject({
      ok: false,
      code: 'TARGET_NOT_FOUND',
    });
    expect((await openWebProject(projectId)).project.activeArena).toBe('Export');
    await expect((await patch('restyle', 'node-home-root')).json()).resolves.toMatchObject({
      ok: true,
      arena: 'Design',
      revision: revision + 1,
    });
    expect((await openWebProject(projectId)).project).toMatchObject({
      activeArena: 'Design',
      revision: revision + 1,
      arenas: {
        Design: {
          workingRevision: 2,
          workingState: {
            payload: {
              nodes: expect.arrayContaining([
                expect.objectContaining({ id: 'node-home-root', backgroundColor: '#141027' }),
              ]),
            },
          },
        },
      },
    });
  });

  it('inspects every arena and applies the exact System proposal while Design is active', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'test');
    process.env.VPP_TOOL_CALLBACK_TOKEN = 'callback-test-token';
    resetWebDevelopmentState();
    const projectId = 'project-system-approval-test';
    const sessionId = 'eve-system-approval-session';
    const record = await openWebProject(projectId);
    const draft = {
      components: [
        {
          name: 'Product workspace',
          boundary: 'Owns the interactive product experience.',
          kind: 'Client',
          traceIds: ['problem'],
        },
      ],
    } as const;
    await bindEveSession(sessionId, {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Brainstorm',
      expectedWorkingRevision: record.project.arenas.Brainstorm.workingRevision,
      messageId: 'system-approval-message',
      boundAt: '2026-08-12T00:00:00.000Z',
    });
    await personWrites(projectId, 'system-approval-message');
    const brief = await executeBoundTool(
      new NextRequest('http://localhost/api/eve/tools', {
        method: 'POST',
        headers: {
          authorization: 'Bearer callback-test-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          eveSessionId: sessionId,
          callId: 'system-brief-call',
          toolName: 'brainstorm_update',
          principalType: 'user',
          principalId: 'gate3-local',
          input: { changes: completeBrief },
        }),
      }),
    );
    expect(brief.status).toBe(200);
    const navigation = await executeBoundTool(
      new NextRequest('http://localhost/api/eve/tools', {
        method: 'POST',
        headers: {
          authorization: 'Bearer callback-test-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          eveSessionId: sessionId,
          callId: 'system-navigation-call',
          toolName: 'navigate_arena',
          principalType: 'user',
          principalId: 'gate3-local',
          input: { target: 'System' },
        }),
      }),
    );
    expect(navigation.status).toBe(200);
    const advanced = await openWebProject(projectId);
    const system = advanced.project.arenas.System;
    const parsed = parseSystemPayload(system.workingState?.payload, projectId);
    if (!parsed.ok || system.workingState === null)
      throw new Error('Expected an initialized System canvas.');
    const outdated = systemPayloadAsJson({
      ...parsed.value,
      brainstormAuthority: {
        ...parsed.value.brainstormAuthority,
        snapshotId: 'old-empty-checkpoint',
        acceptedDecisions: [],
      },
    });
    const legacy = await canonicalProjectService.commit({
      projectId,
      project: {
        ...advanced.project,
        activeArena: 'Design',
        revision: advanced.project.revision + 1,
        arenas: {
          ...advanced.project.arenas,
          System: { ...system, workingState: { ...system.workingState, payload: outdated } },
        },
      },
      artifacts: advanced.artifacts,
      history: advanced.history,
      baseRevision: advanced.project.revision,
      baseFingerprint: projectFingerprintFor(advanced),
      expectedRevision: advanced.project.revision + 1,
    });
    if (!legacy.ok) throw new Error(legacy.error.message);
    for (const arena of ARENAS) {
      const inspection = await executeBoundTool(
        new NextRequest('http://localhost/api/eve/tools', {
          method: 'POST',
          headers: { authorization: 'Bearer callback-test-token' },
          body: JSON.stringify({
            eveSessionId: sessionId,
            callId: `inspect-${arena}`,
            toolName: 'inspect_workspace',
            input: { arena },
          }),
        }),
      );
      expect(await inspection.json()).toMatchObject({
        ok: true,
        arena,
        data: { viewedArena: arena, activeArena: 'Design' },
      });
    }
    expect(await openWebProject(projectId)).toEqual(legacy.value.record);
    const inspection = await executeBoundTool(
      new NextRequest('http://localhost/api/eve/tools', {
        method: 'POST',
        headers: {
          authorization: 'Bearer callback-test-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          eveSessionId: sessionId,
          callId: 'inspect-stale',
          toolName: 'inspect_workspace',
          input: {},
        }),
      }),
    );
    expect(await inspection.json()).toMatchObject({
      data: {
        artifact: {
          brainstormAuthority: {
            snapshotId: parsed.value.brainstormAuthority.snapshotId,
            acceptedDecisions: expect.arrayContaining([expect.objectContaining({ id: 'problem' })]),
          },
        },
      },
    });
    const proposal = await executeBoundTool(
      new NextRequest('http://localhost/api/eve/tools', {
        method: 'POST',
        headers: {
          authorization: 'Bearer callback-test-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          eveSessionId: sessionId,
          callId: 'system-compose-call',
          toolName: 'system_compose',
          principalType: 'user',
          principalId: 'gate3-local',
          input: draft,
        }),
      }),
    );

    const withProposal = await openWebProject(projectId);
    expect(withProposal.project).toEqual(legacy.value.record.project);

    expect(withProposal.pendingArchitectureProposal).toMatchObject({
      draft,
      principalSubject: 'gate3-local',
    });
    const proposed = withProposal.pendingArchitectureProposal!;
    const stale = await applyArchitectureProposal(
      {
        ...withProposal,
        project: { ...withProposal.project, revision: withProposal.project.revision + 1 },
      },
      proposed,
      { classification: 'user-directed', sourceUserInstructionId: 'confirm-fixture' },
    );
    expect(stale).toMatchObject({ success: false, error: { code: 'STALE_SYSTEM_PROPOSAL' } });
    const proposalBody = await proposal.json();
    expect({ status: proposal.status, body: proposalBody }).toMatchObject({
      status: 200,
      body: { ok: true, arena: 'System' },
    });

    const approve = (proposalId: string) =>
      executeBoundTool(
        new NextRequest('http://localhost/api/eve/tools', {
          method: 'POST',
          headers: {
            authorization: 'Bearer callback-test-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            eveSessionId: sessionId,
            callId: 'system-apply-call',
            toolName: 'system_apply',
            principalType: 'user',
            principalId: 'gate3-local',
            input: { proposalId },
          }),
        }),
      );

    const rejected = await approve('older-proposal-id');
    expect(await rejected.json()).toMatchObject({ ok: false, code: 'STALE_SYSTEM_PROPOSAL' });
    expect(await openWebProject(projectId)).toEqual(withProposal);
    // Nobody has seen it yet, so the message it was made for cannot approve it.
    expect(await (await approve(proposed.id)).json()).toMatchObject({
      ok: false,
      code: 'APPROVAL_NEEDED',
    });
    expect(await openWebProject(projectId)).toEqual(withProposal);
    await finishProductPalTurn(projectId, 'system-approval-message', 'completed', 'gate3-local');
    await personWrites(projectId, 'approval-message', 'Yes, apply it');
    await bindEveSession(sessionId, {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Design',
      expectedWorkingRevision: withProposal.project.arenas.Design.workingRevision,
      messageId: 'approval-message',
      boundAt: '2026-08-12T00:01:00.000Z',
    });
    const response = await approve(proposed.id);
    const responseBody = await response.json();
    expect({ status: response.status, body: responseBody }).toMatchObject({
      status: 200,
      body: { ok: true, arena: 'System' },
    });
    const committed = await openWebProject(projectId);
    const duplicate = await approve(proposed.id);
    expect(await duplicate.json()).toMatchObject({ ok: false, code: 'STALE_SYSTEM_PROPOSAL' });
    expect(await openWebProject(projectId)).toEqual(committed);
    await expect(openWebProject(projectId)).resolves.toMatchObject({
      project: {
        activeArena: 'System',
        revision: withProposal.project.revision + 1,
        arenas: {
          System: {
            workingState: {
              payload: {
                brainstormAuthority: {
                  snapshotId: parsed.value.brainstormAuthority.snapshotId,
                  acceptedDecisions: expect.arrayContaining([
                    expect.objectContaining({ id: 'problem' }),
                  ]),
                },
                components: [expect.objectContaining({ name: 'Product workspace' })],
              },
            },
          },
        },
      },
    });
  });
});

describe('approving who may do what', () => {
  it('takes a later message that approves it', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'test');
    resetWebDevelopmentState();
    const projectId = 'project-access-approval';
    await openWebProject(projectId);
    await personWrites(projectId, 'm1', 'Members and admins, please');
    await personWrites(projectId, 'm2', 'What colour is it?');
    await personWrites(projectId, 'm3', 'Yes, apply it');
    const record = await openWebProject(projectId);
    const proposal = (draft: object) =>
      ({ id: 'p', draft, instructionId: 'm1' }) as unknown as PendingArchitectureProposal;
    const access = { roles: [{ name: 'member' }], entities: [] };
    const rules = proposal({ components: [], dataModel: { entities: [], access } });
    const plain = proposal({ components: [] });
    expect(approvalMissing(record, rules, 'm1')).toContain('has not seen');
    expect(approvalMissing(record, rules, 'm2')).toContain('who may do what');
    // The yes answers nothing here. After the question about applying it, it does.
    expect(approvalMissing(record, rules, 'm3')).toContain('Shall I apply this structure?');
    await palSays(projectId, 'p1', 'Members see their own loans. Shall I apply this structure?');
    await personWrites(projectId, 'm4', 'Yes, apply it');
    expect(approvalMissing(await openWebProject(projectId), rules, 'm4')).toBeNull();
    expect(approvalMissing(record, plain, 'm1')).toContain('has not seen');
    expect(approvalMissing(record, plain, 'm2')).toBeNull();
  });
});
