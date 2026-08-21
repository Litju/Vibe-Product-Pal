import { appendFileSync } from 'node:fs';
import type { NextRequest } from 'next/server';
import {
  acceptArenaSnapshot,
  advanceArena,
  successorArena,
  type Arena,
  type JsonValue,
} from '@vibeproductpal/domain';
import { isRecord, requiredString, serviceFailure } from './api-helpers';
import {
  activeProductPalTurnForSession,
  eveBindingFor,
  canonicalProjectService,
  clearPendingArchitectureProposal,
  openWebProject,
  pendingArchitectureProposalFor,
  projectAuthorityService,
  projectFingerprintFor,
  prototypeApplicationServiceForRequest,
  semanticApplicationService,
  setPendingArchitectureProposal,
  updateEveSessionBinding,
} from './services';
import { canonicalProjectFingerprint, type SandboxTask } from '@vibeproductpal/application';

const callbackError = (code: string, message: string, status = 400) =>
  Response.json({ code, message, recoverable: status >= 500 }, { status });

const asInputRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  isRecord(value) ? value : {};

/**
 * Maps the tool's brief field names onto canonical decision ids.
 *
 * Accepts every field the model supplied in one object, and also tolerates the
 * older single `{ field, value }` shape so an in-flight turn does not break.
 */
const BRAINSTORM_FIELDS: Readonly<Record<string, string>> = {
  productDirection: 'product-direction',
  problem: 'problem',
  audience: 'primary-user',
  valueProposition: 'value-proposition',
  coreUseCases: 'core-use-cases',
  constraints: 'constraints-and-boundaries',
  successCriteria: 'success-signals',
  notes: 'open-decisions',
};

const brainstormValue = (value: unknown): string | readonly string[] | null => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every((item) => typeof item === 'string'))
    return value as readonly string[];
  return null;
};

const brainstormChanges = (
  input: unknown,
): Readonly<Record<string, string | readonly string[]>> | null => {
  const record = asInputRecord(input);
  const entries =
    typeof record.field === 'string' && 'value' in record
      ? [[record.field, record.value] as const]
      : Object.entries(record);
  const mapped = entries.flatMap(([key, raw]) => {
    const field = BRAINSTORM_FIELDS[key];
    const value = brainstormValue(raw);
    return field === undefined || value === null ? [] : [[field, value] as const];
  });
  return mapped.length === 0 ? null : Object.fromEntries(mapped);
};

const ok = (
  arena: Arena,
  revision: number,
  changed: readonly { readonly id: string; readonly summary: string }[] = [],
  data?: unknown,
) => ({ ok: true as const, arena, revision, changed, ...(data === undefined ? {} : { data }) });

const failed = (value: unknown) => {
  if (isRecord(value) && value.success === false && isRecord(value.error))
    return {
      ok: false as const,
      code: typeof value.error.code === 'string' ? value.error.code : 'COMMAND_FAILED',
      message:
        typeof value.error.message === 'string' ? value.error.message : 'The command failed.',
      recoverable: false,
    };
  return {
    ok: false as const,
    code: 'COMMAND_FAILED',
    message: 'The command failed.',
    recoverable: false,
  };
};

const asMutationResult = async (promise: Promise<unknown>, arena: Arena) => {
  const result = await promise;
  if (isRecord(result) && result.success === true)
    return ok(
      arena,
      typeof result.canonicalRevision === 'number' ? result.canonicalRevision : 0,
      Array.isArray(result.changed)
        ? result.changed.filter(
            (entry): entry is { id: string; summary: string } =>
              isRecord(entry) && typeof entry.id === 'string' && typeof entry.summary === 'string',
          )
        : [],
      result.data,
    );
  return failed(result);
};

const commitCanonicalProject = async (
  prior: Awaited<ReturnType<typeof openWebProject>>,
  nextProject: typeof prior.project,
  history: readonly JsonValue[],
) =>
  canonicalProjectService.commit({
    projectId: prior.project.projectId,
    project: nextProject,
    artifacts: prior.artifacts,
    history,
    baseRevision: prior.project.revision,
    baseFingerprint: projectFingerprintFor(prior),
    expectedRevision: nextProject.revision,
  });

const inputArena = (bindingArena: Arena, input: Readonly<Record<string, unknown>>): Arena => {
  const requested = input.arena;
  return requested === 'Product' || requested === 'Prototype' ? 'Product' : bindingArena;
};

const runTool = async (
  toolName: string,
  rawInput: unknown,
  sessionId: string,
  callId: string,
  assertedPrincipalSubject: string | undefined,
  requestOidcToken?: string,
): Promise<unknown> => {
  // The authoritative principal is the one VPP recorded on the durable session
  // binding during an authenticated request. Nothing the runtime or the model
  // sends can widen it: an asserted principal is only ever cross-checked, and a
  // session with no binding fails closed.
  const binding = await eveBindingFor(sessionId);
  if (binding === undefined)
    return failed({
      success: false,
      error: { code: 'SESSION_STALE', message: 'The Eve session is not bound to a VPP project.' },
    });
  if (
    assertedPrincipalSubject !== undefined &&
    assertedPrincipalSubject !== binding.principalSubject
  )
    return failed({
      success: false,
      error: {
        code: 'CALLBACK_PRINCIPAL_MISMATCH',
        message: 'The Eve user principal is not bound to this session.',
      },
    });
  const lease = await activeProductPalTurnForSession(sessionId);
  if (
    lease === undefined ||
    lease.projectId !== binding.projectId ||
    lease.principalSubject !== binding.principalSubject ||
    lease.turnId !== binding.messageId ||
    lease.status !== 'active'
  )
    return failed({
      success: false,
      error: {
        code: 'SESSION_STALE',
        message: 'The Eve callback has no active Product Pal turn authority.',
      },
    });
  const role = await projectAuthorityService.roleFor(binding.projectId, {
    subject: binding.principalSubject,
  });
  if (role === null)
    return failed({
      success: false,
      error: { code: 'PROJECT_FORBIDDEN', message: 'The Eve user no longer has project access.' },
    });
  const readOnlyTool = new Set([
    'inspect_workspace',
    'inspect_selection',
    'prototype_inspect',
    'prototype_preview',
    'prototype_runtime',
  ]);
  if (!readOnlyTool.has(toolName) && role === 'viewer')
    return failed({
      success: false,
      error: {
        code: 'PROJECT_WRITE_FORBIDDEN',
        message: 'An editor or owner role is required for Eve mutations.',
      },
    });
  const input = asInputRecord(rawInput);
  const record = await openWebProject(binding.projectId);
  const commandId = `eve-${sessionId}-${callId}`;
  const context = {
    projectId: binding.projectId,
    commandId,
    idempotencyKey: `${binding.projectId}:${lease.turnId}:${callId}`,
    expectedWorkingRevision: binding.expectedWorkingRevision,
    workspaceFingerprint: canonicalProjectFingerprint(record),
    authority: {
      classification: 'user-directed' as const,
      sourceUserInstructionId: binding.messageId,
    },
  };
  const arena = inputArena(binding.arena, input);
  const applyMutation = async (promise: Promise<unknown>, targetArena: Arena) => {
    const result = await asMutationResult(promise, targetArena);
    if (result.ok) {
      const current = await openWebProject(binding.projectId);
      await updateEveSessionBinding(sessionId, {
        arena: targetArena,
        expectedWorkingRevision: current.project.arenas[targetArena].workingRevision,
      });
    }
    return result;
  };

  if (toolName === 'inspect_workspace') {
    const area = record.project.arenas[arena];
    return ok(arena, record.project.revision, [], {
      projectId: binding.projectId,
      activeArena: record.project.activeArena,
      canonicalRevision: record.project.revision,
      workingRevision: area.workingRevision,
      artifact: area.workingState?.payload ?? null,
    });
  }
  if (toolName === 'inspect_selection') {
    const selected = typeof input.targetId === 'string' ? input.targetId : undefined;
    const result =
      selected === undefined
        ? await semanticApplicationService.inspectWorkspace({ projectId: binding.projectId, arena })
        : await semanticApplicationService.inspectSelection({
            projectId: binding.projectId,
            arena,
            targetId: selected,
          });
    if (result.success) return ok(arena, result.canonicalRevision, [], result.data);
    return failed(result);
  }
  if (toolName === 'brainstorm_update') {
    const changes = brainstormChanges(input.changes);
    if (changes === null)
      return failed({
        success: false,
        error: { code: 'MALFORMED_TOOL', message: 'Brainstorm tool input is malformed.' },
      });
    return applyMutation(
      semanticApplicationService.updateBrainstormFields({
        ...context,
        arena: 'Brainstorm',
        changes,
      }),
      'Brainstorm',
    );
  }
  if (toolName === 'system_patch') {
    const targetId = requiredString(input, 'targetId');
    if (targetId === null || !isRecord(input.changes))
      return failed({
        success: false,
        error: { code: 'MALFORMED_TOOL', message: 'System patch input is malformed.' },
      });
    return applyMutation(
      semanticApplicationService.patchSystem({
        ...context,
        arena: 'System',
        targetId,
        changes: input.changes as never,
      }),
      'System',
    );
  }
  if (toolName === 'system_compose') {
    // Composition is a proposal. It computes the prospective architecture and
    // returns it for the user to inspect; only an explicit Apply mutates System.
    const result = await semanticApplicationService.composeSystemArchitecture({
      ...context,
      arena: 'System',
      mode: 'preview',
      draft: input as never,
    });
    if (!result.success) return failed(result);
    const prospective = result.data?.prospective ?? null;
    // Held server-side so the workspace can show it and a reload keeps it. Only
    // an explicit apply turns it into canonical System state.
    setPendingArchitectureProposal(binding.projectId, {
      draft: input as JsonValue,
      prospective,
      proposedAt: new Date().toISOString(),
    });
    return ok('System', result.canonicalRevision, [], {
      proposal: { kind: 'system-architecture', draft: input, prospective },
    });
  }
  if (toolName === 'system_apply') {
    const proposal = pendingArchitectureProposalFor(binding.projectId);
    if (proposal === undefined)
      return failed({
        success: false,
        error: {
          code: 'NO_PENDING_SYSTEM_PROPOSAL',
          message: 'There is no pending System proposal to apply.',
        },
      });
    const result = await applyMutation(
      semanticApplicationService.composeSystemArchitecture({
        ...context,
        arena: 'System',
        mode: 'apply',
        draft: proposal.draft as never,
      }),
      'System',
    );
    if (result.ok) clearPendingArchitectureProposal(binding.projectId);
    return result;
  }
  if (toolName === 'system_connect') {
    const sourceId = requiredString(input, 'sourceId');
    const targetId = requiredString(input, 'targetId');
    const relationship = requiredString(input, 'relationship');
    if (sourceId === null || targetId === null || relationship === null)
      return failed({
        success: false,
        error: { code: 'MALFORMED_TOOL', message: 'System connection input is malformed.' },
      });
    return applyMutation(
      semanticApplicationService.connectSystemNodes({
        ...context,
        arena: 'System',
        sourceId,
        targetId,
        relationship,
        ...(typeof input.label === 'string' ? { label: input.label } : {}),
      }),
      'System',
    );
  }
  if (toolName === 'system_remove') {
    const targetId = requiredString(input, 'targetId');
    if (targetId === null)
      return failed({
        success: false,
        error: { code: 'MALFORMED_TOOL', message: 'System removal input is malformed.' },
      });
    return applyMutation(
      semanticApplicationService.removeSystemElement({ ...context, arena: 'System', targetId }),
      'System',
    );
  }
  if (toolName === 'design_screen_create') {
    const name = requiredString(input, 'name');
    const route = requiredString(input, 'route');
    if (name === null || route === null)
      return {
        ok: false,
        error: { code: 'MALFORMED_TOOL', message: 'A Design screen needs a name and a route.' },
      };
    return applyMutation(
      semanticApplicationService.createDesignScreen({ ...context, arena: 'Design', name, route }),
      'Design',
    );
  }
  if (toolName === 'design_create')
    return applyMutation(
      semanticApplicationService.createDesignElement({
        ...context,
        arena: 'Design',
        kind: input.kind as never,
        ...(typeof input.parentId === 'string' ? { parentId: input.parentId } : {}),
        ...(typeof input.name === 'string' ? { name: input.name } : {}),
        ...(typeof input.text === 'string' ? { text: input.text } : {}),
        ...(isRecord(input.frame) ? { frame: input.frame as never } : {}),
        ...(isRecord(input.style) ? { style: input.style as never } : {}),
      }),
      'Design',
    );
  if (toolName === 'design_patch') {
    const targetId = requiredString(input, 'targetId');
    if (targetId === null || !isRecord(input.changes))
      return failed({
        success: false,
        error: { code: 'MALFORMED_TOOL', message: 'Design patch input is malformed.' },
      });
    return applyMutation(
      semanticApplicationService.patchDesignElement({
        ...context,
        arena: 'Design',
        targetId,
        changes: input.changes as never,
      }),
      'Design',
    );
  }
  if (toolName === 'design_remove') {
    const targetId = requiredString(input, 'targetId');
    if (targetId === null)
      return failed({
        success: false,
        error: { code: 'MALFORMED_TOOL', message: 'Design removal input is malformed.' },
      });
    return applyMutation(
      semanticApplicationService.removeDesignElement({ ...context, arena: 'Design', targetId }),
      'Design',
    );
  }
  if (toolName === 'export_configure') {
    const profile = input.profile;
    if (profile !== 'complete-project' && profile !== 'clean-source')
      return failed({
        success: false,
        error: { code: 'MALFORMED_TOOL', message: 'Export profile is malformed.' },
      });
    return applyMutation(
      semanticApplicationService.configureExport({
        ...context,
        arena: 'Export',
        materializationProfile: profile,
      }),
      'Export',
    );
  }
  if (toolName.startsWith('prototype_')) {
    const prototypeApplicationService = prototypeApplicationServiceForRequest(requestOidcToken);
    const prototypeContext = { ...context, sessionId };
    if (toolName === 'prototype_inspect') {
      const operation = typeof input.operation === 'string' ? input.operation : 'runtime';
      const request =
        operation === 'runtime'
          ? { operation: 'runtime' as const }
          : operation === 'read' && typeof input.path === 'string'
            ? { operation: 'read' as const, path: input.path }
            : operation === 'glob' && typeof input.pattern === 'string'
              ? { operation: 'glob' as const, pattern: input.pattern }
              : operation === 'grep' && typeof input.pattern === 'string'
                ? {
                    operation: 'grep' as const,
                    pattern: input.pattern,
                    ...(typeof input.path === 'string' ? { path: input.path } : {}),
                  }
                : null;
      if (request === null)
        return failed({
          success: false,
          error: { code: 'MALFORMED_TOOL', message: 'Prototype inspection input is malformed.' },
        });
      return applyMutation(
        prototypeApplicationService.inspectPrototype({ ...prototypeContext, request }),
        'Product',
      );
    }
    if (toolName === 'prototype_patch' && Array.isArray(input.files))
      return applyMutation(
        prototypeApplicationService.patchPrototypeWorkingTree({
          ...prototypeContext,
          files: input.files as never,
        }),
        'Product',
      );
    if (toolName === 'prototype_execute') {
      const taskName = input.task;
      const task: SandboxTask | null =
        taskName === 'package_script' && typeof input.name === 'string'
          ? { task: 'package_script' as const, name: input.name }
          : taskName === 'typecheck' ||
              taskName === 'lint' ||
              taskName === 'test' ||
              taskName === 'build' ||
              taskName === 'lock_dependencies' ||
              taskName === 'install_dependencies' ||
              taskName === 'verify_checksums'
            ? { task: taskName }
            : null;
      if (task !== null)
        return applyMutation(
          prototypeApplicationService.executePrototype({ ...prototypeContext, task }),
          'Product',
        );
    }
    if (
      toolName === 'prototype_preview' &&
      (input.action === 'start' || input.action === 'restart' || input.action === 'stop')
    )
      return applyMutation(
        prototypeApplicationService.previewPrototype({ ...prototypeContext, action: input.action }),
        'Product',
      );
    if (
      toolName === 'prototype_run' &&
      (input.action === 'refresh-preview' ||
        input.action === 'run-checks' ||
        input.action === 'run-tests')
    )
      return applyMutation(
        prototypeApplicationService.runPrototypeCompatibility({
          ...prototypeContext,
          action: input.action,
        }),
        'Product',
      );
    if (toolName === 'prototype_runtime')
      return applyMutation(
        prototypeApplicationService.inspectPrototypeRuntime(prototypeContext),
        'Product',
      );
    if (toolName === 'prototype_promote' && isRecord(input.promotion))
      return applyMutation(
        prototypeApplicationService.promotePrototypeDiff({
          ...prototypeContext,
          promotion: input.promotion as never,
        }),
        'Product',
      );
  }
  if (toolName === 'navigate_arena') {
    const requestedTarget = input.target;
    const targetArena =
      requestedTarget === 'Prototype'
        ? ('Product' as const)
        : requestedTarget === 'Brainstorm' ||
            requestedTarget === 'System' ||
            requestedTarget === 'Design' ||
            requestedTarget === 'Product' ||
            requestedTarget === 'Export'
          ? requestedTarget
          : null;
    if (targetArena === null)
      return failed({
        success: false,
        error: { code: 'MALFORMED_TOOL', message: 'Navigation target is malformed.' },
      });
    if (record.project.activeArena !== binding.arena)
      return failed({
        success: false,
        error: {
          code: 'STALE_ARENA_BINDING',
          message: 'The Product Pal arena binding is stale. Nothing changed.',
        },
      });
    if (targetArena === binding.arena)
      return ok(targetArena, record.project.revision, [], {
        navigated: true,
        target: requestedTarget,
        actualArena: targetArena,
        checkpointed: false,
      });
    if (successorArena(binding.arena) !== targetArena)
      return failed({
        success: false,
        error: {
          code: 'INVALID_ARENA_TRANSITION',
          message: 'Arena progression is forward by exactly one step.',
        },
      });
    const expectedWorkingRevision = binding.expectedWorkingRevision;
    if (record.project.arenas[binding.arena].workingRevision !== expectedWorkingRevision)
      return failed({
        success: false,
        error: {
          code: 'STALE_WORKING_REVISION',
          message: 'The navigation targets a stale working revision.',
        },
      });
    const now = new Date().toISOString();
    const snapshotId = `eve-${binding.arena.toLowerCase()}-${record.project.revision + 1}`;
    const accepted = acceptArenaSnapshot(
      record.project,
      binding.projectId,
      binding.arena,
      expectedWorkingRevision,
      snapshotId,
      now,
    );
    if (!accepted.ok) return failed({ success: false, error: accepted.error });
    const acceptedSnapshotId = accepted.value.snapshot.id;
    const acceptedHistory: readonly JsonValue[] = [
      ...record.history,
      {
        type: 'arena-checkpoint',
        arena: binding.arena,
        snapshotId: acceptedSnapshotId,
        at: now,
      },
    ];
    let finalProject = record.project;
    let finalRevision = record.project.revision;
    let finalHistory: readonly JsonValue[] = record.history;
    if (accepted.value.changed) {
      const firstCommit = await commitCanonicalProject(
        record,
        accepted.value.project,
        acceptedHistory,
      );
      if (!firstCommit.ok) return failed({ success: false, error: firstCommit.error });
      finalProject = firstCommit.value.record.project;
      finalRevision = firstCommit.value.canonicalRevision;
      finalHistory = acceptedHistory;
    }
    const advanced = advanceArena(
      finalProject,
      binding.projectId,
      binding.arena,
      targetArena,
      acceptedSnapshotId,
      now,
    );
    if (!advanced.ok) return failed({ success: false, error: advanced.error });
    const after = await openWebProject(binding.projectId);
    const finalAdvancedHistory: readonly JsonValue[] = [
      ...finalHistory,
      { type: 'arena-advanced', from: binding.arena, to: targetArena, at: now },
    ];
    const secondCommit = await commitCanonicalProject(
      after,
      advanced.value.project,
      finalAdvancedHistory,
    );
    if (!secondCommit.ok) return failed({ success: false, error: secondCommit.error });
    finalProject = secondCommit.value.record.project;
    finalRevision = secondCommit.value.canonicalRevision;
    if (targetArena === 'System' || targetArena === 'Design' || targetArena === 'Product') {
      const advancedRecord = secondCommit.value.record;
      const started = await asMutationResult(
        semanticApplicationService.startArena({
          ...context,
          commandId: `${commandId}-start`,
          idempotencyKey: `${context.idempotencyKey}:start`,
          expectedWorkingRevision: advancedRecord.project.arenas[targetArena].workingRevision,
          workspaceFingerprint: canonicalProjectFingerprint(advancedRecord),
          arena: targetArena,
        }),
        targetArena,
      );
      if (!started.ok) return started;
      const startedRecord = await openWebProject(binding.projectId);
      finalProject = startedRecord.project;
      finalRevision = started.revision;
    }
    await updateEveSessionBinding(sessionId, {
      arena: targetArena,
      expectedWorkingRevision: finalProject.arenas[targetArena].workingRevision,
    });
    return ok(targetArena, finalRevision, [], {
      navigated: true,
      target: requestedTarget,
      actualArena: targetArena,
      checkpointed: accepted.value.changed,
    });
  }
  return failed({
    success: false,
    error: {
      code: 'UNSUPPORTED_TOOL',
      message: `The web tool gateway does not support ${toolName}.`,
    },
  });
};

/**
 * Records which tool actually ran, when a run asks for it.
 *
 * Product Pal's tool calls arrive as a server-to-server callback, so nothing a
 * browser can observe proves a given tool was dispatched. This writes one line
 * per dispatch to the file named by VPP_TOOL_DISPATCH_LOG, and stays inert
 * unless that variable is set.
 */
const recordToolDispatch = (
  toolName: string,
  callId: string,
  eveSessionId: string,
  result: unknown,
): void => {
  const target = process.env.VPP_TOOL_DISPATCH_LOG;
  if (target === undefined || target.trim() === '') return;
  const arena = isRecord(result) && typeof result.arena === 'string' ? result.arena : 'none';
  const outcome = isRecord(result) && result.ok === false ? 'error' : 'ok';
  try {
    appendFileSync(
      target,
      new Date().toISOString() +
        ' type=tool.dispatch toolName=' +
        toolName +
        ' callId=' +
        callId +
        ' session=' +
        eveSessionId +
        ' arena=' +
        arena +
        ' outcome=' +
        outcome +
        '\n',
      'utf8',
    );
  } catch {
    /* diagnostics must never break a tool call */
  }
};

export async function executeBoundTool(request: NextRequest): Promise<Response> {
  const expectedToken = process.env.VPP_TOOL_CALLBACK_TOKEN;
  const authorization = request.headers.get('authorization');
  if (
    expectedToken === undefined ||
    expectedToken.trim().length === 0 ||
    authorization !== `Bearer ${expectedToken}`
  )
    return callbackError(
      'CALLBACK_UNAUTHORIZED',
      'The trusted Eve tool callback is not authorized.',
      401,
    );
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return callbackError('MALFORMED_CALLBACK', 'The Eve tool callback body is invalid.');
  }
  if (
    !isRecord(body) ||
    typeof body.eveSessionId !== 'string' ||
    body.eveSessionId.trim().length === 0 ||
    typeof body.callId !== 'string' ||
    body.callId.trim().length === 0 ||
    typeof body.toolName !== 'string' ||
    body.toolName.trim().length === 0 ||
    ('principalType' in body && body.principalType !== 'user') ||
    ('principalId' in body &&
      (typeof body.principalId !== 'string' || body.principalId.trim().length === 0))
  )
    return callbackError('MALFORMED_CALLBACK', 'The Eve tool callback is malformed.');
  try {
    const result = await runTool(
      body.toolName,
      body.input as JsonValue,
      body.eveSessionId,
      body.callId,
      typeof body.principalId === 'string' ? body.principalId : undefined,
      request.headers.get('x-vercel-oidc-token') ?? undefined,
    );
    recordToolDispatch(body.toolName, body.callId, body.eveSessionId, result);
    const resultCode =
      isRecord(result) && result.ok === false && typeof result.code === 'string'
        ? result.code
        : null;
    const status =
      resultCode === null
        ? 200
        : resultCode === 'CALLBACK_PRINCIPAL_MISMATCH' ||
            resultCode === 'PROJECT_FORBIDDEN' ||
            resultCode === 'PROJECT_WRITE_FORBIDDEN'
          ? 403
          : resultCode === 'SESSION_STALE' ||
              resultCode.includes('STALE') ||
              resultCode === 'CONFLICT' ||
              resultCode === 'IDEMPOTENCY_CONFLICT'
            ? 409
            : resultCode.includes('PERSISTENCE') || resultCode.includes('REPOSITORY')
              ? 503
              : resultCode.includes('MALFORMED')
                ? 400
                : 422;
    return Response.json(result, { status });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The trusted tool gateway failed.';
    return serviceFailure(message, /REPOSITORY|STORAGE/iu.test(message) ? 503 : 500);
  }
}
