import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  NormalizedRuntimeEvent,
  ProductPalConversationTurnV1,
  RuntimeTurnInput,
} from '@vibeproductpal/contracts';
import type { ProductPalRuntimePort, RuntimeEventListener } from '@vibeproductpal/application';
import type { ProductPalRecordTurnRequest } from '@vibeproductpal/contracts';
import type { JsonValue } from '@vibeproductpal/domain';
import type { PresentationArena } from '../../src/product/components/JourneyRail';
import { ProductPalRail } from '../../src/product/components/ProductPalRail';
import type { ProductPalRuntimeHarness } from '../../src/product/product-pal-runtime';
import type { ArenaSessions, SessionOutcome } from '../../src/product/studio/arena-sessions';

const PROJECT_ID = 'project-product-pal-synchronization';
const SESSION_ID = 'session-product-pal-synchronization';

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

const runtimeHarness = () => {
  const listeners = new Set<RuntimeEventListener>();
  const startTurn = vi.fn(async (input: RuntimeTurnInput) => ({
    idempotencyKey: input.idempotencyKey,
    projectId: input.projectId,
    sessionId: input.sessionId,
    arena: input.arena,
    expectedWorkingRevision: input.expectedWorkingRevision,
    turnId: 'runtime-turn-1',
    requestId: input.requestId,
    messageId: input.messageId,
  }));
  const persistTurn = vi.fn(async (_request: ProductPalRecordTurnRequest) => true);
  const runtime: ProductPalRuntimePort = {
    getStatus: async (projectId) => ({ projectId, state: 'available' }),
    openOrResumeSession: async (input) => ({
      ...input,
      sessionId: SESSION_ID,
      resumed: false,
    }),
    startTurn,
    cancelTurn: async () => undefined,
    subscribe: (_input, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    closeProjectSession: async () => undefined,
  };
  const harness: ProductPalRuntimeHarness = {
    runtime,
    driveTurn: vi.fn(),
    persistTurn,
    dispose: vi.fn(),
  };
  return {
    harness,
    persistTurn,
    startTurn,
    emit: (event: NormalizedRuntimeEvent) => listeners.forEach((listener) => listener(event)),
  };
};

const ok = (): SessionOutcome => ({ ok: true });

/**
 * Arena sessions that accept every command.
 *
 * These suites are about Product Pal's turn synchronization, not about arena
 * authority, so the sessions here accept what they are given. They are declared
 * as the canonical ArenaSessions contract, which is what keeps this double
 * honest: if Product Pal ever needs something the real sessions do not offer,
 * this stops compiling.
 */
const acceptingSessions = (): ArenaSessions => {
  const base = {
    subscribe: () => () => undefined,
    getProject: () => ({}) as never,
    initialize: () => undefined,
    refreshFromAuthority: () => undefined,
    ensureArenaEditable: () => true,
    acceptSnapshot: ok,
    recordInstruction: () => undefined,
    explain: () => undefined,
    applyManual: ok,
    applyUserDirected: ok,
    apply: ok,
  } as const;
  const snapshot = {
    project: {} as never,
    lastOutcome: 'Ready.',
    lastError: null,
  } as const;
  return {
    brainstorm: {
      ...base,
      arena: 'Brainstorm',
      getSnapshot: () => ({
        ...snapshot,
        payload: { decisions: [], directions: [], unresolvedItems: [], contradictions: [] },
        acceptedSnapshot: null,
        pendingConfirmation: null,
      }),
      applyBrainstorm: ok,
      applyDiscovery: ok,
      continueToSystem: () => true,
    },
    system: {
      ...base,
      arena: 'System',
      getSnapshot: () => ({ ...snapshot, payload: null, suggestions: [], acceptedSnapshot: null }),
      reopenBrainstorm: ok,
      keepParts: ok,
      continueToDesign: () => true,
    },
    design: {
      ...base,
      arena: 'Design',
      getSnapshot: () => ({ ...snapshot, artifact: null, acceptedSnapshot: null }),
      continueToProduct: () => true,
    },
    product: {
      ...base,
      arena: 'Product',
      getSnapshot: () => ({
        ...snapshot,
        artifact: null,
        runtime: null,
        acceptedSnapshot: null,
        diagnostics: [],
        verification: 'not-checked',
        canAccept: true,
        accepting: false,
        sourceDrafts: new Map(),
        sourceSaveError: null,
        checkProfile: 'types',
        checkSteps: [],
        appPreview: { status: 'idle', url: null, error: null, outOfDate: false },
        regeneration: null,
      }),
      continueToExport: () => true,
      stageSourceEdit: () => undefined,
      flushSourceEdits: async () => true,
      runChecks: ok,
      startAppPreview: ok,
      setUpComputer: ok,
      checkAppPreview: async () => undefined,
      findRunningApp: async () => undefined,
      regenerateProduct: async () => ok(),
      promoteSourceChange: async () => ok(),
      applyUserDirectedSourceSet: async () => ok(),
      applyUserDirectedSourceChange: async () => ok(),
    },
    exportSession: {
      ...base,
      arena: 'Export',
      getSnapshot: () => ({ ...snapshot, package: null }),
      prepare: ok,
      materialize: async () => true,
    },
  };
};

const renderRail = (
  harness: ProductPalRuntimeHarness,
  beforeStartTurn: (arena: PresentationArena) => Promise<number | null>,
  initialConversation?: readonly ProductPalConversationTurnV1[],
  options: {
    readonly serverAuthoritative?: boolean;
    readonly refreshFromCanonicalAuthority?: (
      arena: PresentationArena,
      payload: unknown,
    ) => Promise<boolean>;
    readonly onNavigateCommand?: (target: PresentationArena) => Promise<boolean> | boolean;
    readonly arena?: PresentationArena;
    readonly sessions?: ArenaSessions;
  } = {},
) => {
  const sessions = options.sessions ?? acceptingSessions();
  return render(
    <ProductPalRail
      projectId={PROJECT_ID}
      projectName="Synchronization project"
      arena={options.arena ?? 'Brainstorm'}
      harness={harness}
      brainstorm={sessions.brainstorm}
      system={sessions.system}
      design={sessions.design}
      product={sessions.product}
      exportSession={sessions.exportSession}
      collapsed={false}
      onOpenDrawer={() => undefined}
      drawerOpen={false}
      onCloseDrawer={() => undefined}
      {...(initialConversation === undefined ? {} : { initialConversation })}
      beforeStartTurn={beforeStartTurn}
      onCheckpointCommand={() => false}
      {...(options.serverAuthoritative === undefined
        ? {}
        : { serverAuthoritative: options.serverAuthoritative })}
      {...(options.refreshFromCanonicalAuthority === undefined
        ? {}
        : { refreshFromCanonicalAuthority: options.refreshFromCanonicalAuthority })}
      {...(options.onNavigateCommand === undefined
        ? {}
        : { onNavigateCommand: options.onNavigateCommand })}
    />,
  );
};

const send = async (prompt: string): Promise<void> => {
  await screen.findByText('Product Pal: Available');
  fireEvent.change(screen.getByLabelText('Message Product Pal'), { target: { value: prompt } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await act(async () => undefined);
};

afterEach(() => cleanup());

describe('Product Pal canonical synchronization', () => {
  it('blocks native start until canonical flush resolves, adopts its exact revision, and fails closed on rejection', async () => {
    const acceptedFlush = deferred<number | null>();
    const acceptedRuntime = runtimeHarness();
    const accepted = renderRail(acceptedRuntime.harness, () => acceptedFlush.promise);

    await send('Start only after the visible state is canonical.');
    expect(acceptedRuntime.startTurn).not.toHaveBeenCalled();

    await act(async () => acceptedFlush.resolve(41));
    await waitFor(() =>
      expect(acceptedRuntime.startTurn).toHaveBeenCalledWith(
        expect.objectContaining({ expectedWorkingRevision: 41 }),
      ),
    );

    accepted.unmount();

    const rejectedFlush = deferred<number | null>();
    const rejectedRuntime = runtimeHarness();
    renderRail(rejectedRuntime.harness, () => rejectedFlush.promise);

    await send('Do not start against stale canonical state.');
    expect(rejectedRuntime.startTurn).not.toHaveBeenCalled();

    await act(async () => rejectedFlush.resolve(null));
    await waitFor(() =>
      expect(rejectedRuntime.persistTurn).toHaveBeenCalledWith(
        expect.objectContaining({ actor: 'product-pal', status: 'failed' }),
      ),
    );
    expect(rejectedRuntime.startTurn).not.toHaveBeenCalled();
    expect(
      rejectedRuntime.persistTurn.mock.calls.some(
        ([request]) => request.actor === 'product-pal' && request.status === 'completed',
      ),
    ).toBe(false);
  });

  it('waits for tool-action commit acknowledgement and persists rejection only as failed', async () => {
    const actionCommit = deferred<number | null>();
    const runtime = runtimeHarness();
    const beforeStartTurn = vi
      .fn<(arena: PresentationArena) => Promise<number | null>>()
      .mockResolvedValueOnce(1)
      .mockImplementationOnce(() => actionCommit.promise);
    renderRail(runtime.harness, beforeStartTurn);

    await send('Change the primary user to product engineers.');
    await waitFor(() => expect(runtime.startTurn).toHaveBeenCalledTimes(1));
    const started = runtime.startTurn.mock.calls[0]![0];

    act(() => {
      runtime.emit({
        type: 'tool.requested',
        eventId: 'event-tool-1',
        sequence: 1,
        projectId: PROJECT_ID,
        sessionId: SESSION_ID,
        turnId: 'runtime-turn-1',
        requestId: started.requestId,
        arena: 'Brainstorm',
        request: {
          toolCallId: 'tool-call-1',
          projectId: PROJECT_ID,
          arena: 'Brainstorm',
          expectedWorkingRevision: started.expectedWorkingRevision,
          toolName: 'apply-working-operation',
          payload: {
            type: 'set-working-field',
            target: { type: 'working-field', field: 'primary-user' },
            value: 'Product engineers',
          },
          authority: {
            classification: 'user-directed',
            sourceUserInstructionId: started.messageId,
          },
        },
      });
      runtime.emit({
        type: 'text.delta',
        eventId: 'event-text-1',
        sequence: 2,
        projectId: PROJECT_ID,
        sessionId: SESSION_ID,
        turnId: 'runtime-turn-1',
        requestId: started.requestId,
        arena: 'Brainstorm',
        delta: 'I applied the requested workspace change.',
      });
      runtime.emit({
        type: 'turn.completed',
        eventId: 'event-completed-1',
        sequence: 3,
        projectId: PROJECT_ID,
        sessionId: SESSION_ID,
        turnId: 'runtime-turn-1',
        requestId: started.requestId,
        arena: 'Brainstorm',
      });
    });

    await waitFor(() => expect(beforeStartTurn).toHaveBeenCalledTimes(2));
    expect(
      runtime.persistTurn.mock.calls.filter(([request]) => request.actor === 'product-pal'),
    ).toHaveLength(0);
    expect(document.querySelector('.message-assistant.message-complete')).toBeNull();

    await act(async () => actionCommit.resolve(null));
    await waitFor(() =>
      expect(runtime.persistTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          actor: 'product-pal',
          replyToTurnId: started.messageId,
          status: 'failed',
        }),
      ),
    );
    expect(
      runtime.persistTurn.mock.calls.some(
        ([request]) => request.actor === 'product-pal' && request.status === 'completed',
      ),
    ).toBe(false);
    expect(document.querySelector('.message-assistant.message-failed')).not.toBeNull();
    expect(document.querySelector('.message-assistant.message-complete')).toBeNull();
  });

  it('shows a latest-message affordance after the user scrolls away from a long conversation', async () => {
    const runtime = runtimeHarness();
    const longConversation = [
      {
        schemaVersion: 1 as const,
        turnId: 'turn-long-1',
        sequence: 0,
        projectId: PROJECT_ID,
        productPalIdentityId: 'product-pal-project-product-pal-synchronization',
        arena: 'brainstorm' as const,
        actor: 'product-pal' as const,
        content: 'A long response that must remain available to read and scroll through.'.repeat(
          20,
        ),
        createdAt: '2026-08-12T00:00:00.000Z',
        status: 'completed' as const,
        artifactRefs: [] as const,
        proposalIds: [] as const,
      },
    ];
    renderRail(runtime.harness, async () => 0, longConversation);

    const conversation = await screen.findByLabelText('Product Pal conversation');
    Object.defineProperties(conversation, {
      clientHeight: { configurable: true, value: 160 },
      scrollHeight: { configurable: true, value: 1_600 },
      scrollTop: { configurable: true, writable: true, value: 80 },
    });
    fireEvent.scroll(conversation);

    expect(await screen.findByRole('button', { name: 'Jump to latest message' })).not.toBeNull();
  });

  it('fails closed when a server-authoritative action reports a gateway failure', async () => {
    const runtime = runtimeHarness();
    {
      renderRail(runtime.harness, async () => 1, undefined, {
        serverAuthoritative: true,
        refreshFromCanonicalAuthority: async () => true,
      });

      await send('Change the primary user through the trusted gateway.');
      await waitFor(() => expect(runtime.startTurn).toHaveBeenCalledTimes(1));
      const started = runtime.startTurn.mock.calls[0]![0];
      act(() => {
        runtime.emit({
          type: 'tool.requested',
          eventId: 'event-server-failed',
          sequence: 1,
          projectId: PROJECT_ID,
          sessionId: SESSION_ID,
          turnId: 'runtime-turn-1',
          requestId: started.requestId,
          arena: 'Brainstorm',
          request: {
            toolCallId: 'tool-server-failed',
            projectId: PROJECT_ID,
            arena: 'Brainstorm',
            expectedWorkingRevision: started.expectedWorkingRevision,
            toolName: 'server-canonical-mutation',
            payload: {
              kind: 'eve-action-result',
              toolName: 'brainstorm_update',
              status: 'failed',
              output: {
                ok: false,
                code: 'GATEWAY_FAILED',
                message: 'The trusted VPP tool gateway rejected the action (401).',
              },
            },
            authority: {
              classification: 'user-directed',
              sourceUserInstructionId: started.messageId,
            },
          },
        });
        runtime.emit({
          type: 'turn.completed',
          eventId: 'event-server-completed',
          sequence: 2,
          projectId: PROJECT_ID,
          sessionId: SESSION_ID,
          turnId: 'runtime-turn-1',
          requestId: started.requestId,
          arena: 'Brainstorm',
        });
      });

      await waitFor(() =>
        expect(runtime.persistTurn).toHaveBeenCalledWith(
          expect.objectContaining({ actor: 'product-pal', status: 'failed' }),
        ),
      );
      expect(
        runtime.persistTurn.mock.calls.some(
          ([request]) => request.actor === 'product-pal' && request.status === 'completed',
        ),
      ).toBe(false);
    }
  });

  it('completes a server-authoritative web action without a desktop acknowledgement bridge', async () => {
    const runtime = runtimeHarness();
    {
      const refresh = vi.fn(async () => true);
      renderRail(runtime.harness, async () => 1, undefined, {
        serverAuthoritative: true,
        refreshFromCanonicalAuthority: refresh,
      });

      await send('Change the primary user through the trusted gateway.');
      await waitFor(() => expect(runtime.startTurn).toHaveBeenCalledTimes(1));
      const started = runtime.startTurn.mock.calls[0]![0];
      act(() => {
        runtime.emit({
          type: 'tool.requested',
          eventId: 'event-web-canonical',
          sequence: 1,
          projectId: PROJECT_ID,
          sessionId: SESSION_ID,
          turnId: 'runtime-turn-1',
          requestId: started.requestId,
          arena: 'Brainstorm',
          request: {
            toolCallId: 'tool-web-canonical',
            projectId: PROJECT_ID,
            arena: 'Brainstorm',
            expectedWorkingRevision: started.expectedWorkingRevision,
            toolName: 'server-canonical-mutation',
            payload: {
              kind: 'eve-action-result',
              toolName: 'brainstorm_update',
              status: 'completed',
              output: { ok: true, arena: 'Brainstorm', revision: 2, changed: [] },
            },
            authority: {
              classification: 'user-directed',
              sourceUserInstructionId: started.messageId,
            },
          },
        });
        runtime.emit({
          type: 'text.delta',
          eventId: 'event-web-canonical-text',
          sequence: 2,
          projectId: PROJECT_ID,
          sessionId: SESSION_ID,
          turnId: 'runtime-turn-1',
          requestId: started.requestId,
          arena: 'Brainstorm',
          delta: 'The primary user is saved.',
        });
        runtime.emit({
          type: 'turn.completed',
          eventId: 'event-web-canonical-completed',
          sequence: 3,
          projectId: PROJECT_ID,
          sessionId: SESSION_ID,
          turnId: 'runtime-turn-1',
          requestId: started.requestId,
          arena: 'Brainstorm',
        });
      });

      await waitFor(() =>
        expect(runtime.persistTurn).toHaveBeenCalledWith(
          expect.objectContaining({ actor: 'product-pal', status: 'completed' }),
        ),
      );
      expect(screen.getByText('The primary user is saved.')).not.toBeNull();
      expect(document.querySelector('.message-assistant.message-complete')).not.toBeNull();
      expect(document.querySelector('.message-assistant.message-failed')).toBeNull();
    }
  });

  it('recovers from a stale approval and refreshes the actual mutated arena', async () => {
    const runtime = runtimeHarness();
    {
      const refresh = vi.fn(async () => true);
      renderRail(runtime.harness, async () => 1, undefined, {
        serverAuthoritative: true,
        refreshFromCanonicalAuthority: refresh,
      });

      await send('Apply the reviewed System proposal.');
      await waitFor(() => expect(runtime.startTurn).toHaveBeenCalledTimes(1));
      const started = runtime.startTurn.mock.calls[0]![0];
      act(() => {
        runtime.emit({
          type: 'tool.requested',
          eventId: 'event-stale-approval',
          sequence: 1,
          projectId: PROJECT_ID,
          sessionId: SESSION_ID,
          turnId: 'runtime-turn-1',
          requestId: started.requestId,
          arena: 'Brainstorm',
          request: {
            toolCallId: 'tool-stale-approval',
            projectId: PROJECT_ID,
            arena: 'Brainstorm',
            expectedWorkingRevision: started.expectedWorkingRevision,
            toolName: 'server-canonical-mutation',
            payload: {
              kind: 'eve-action-result',
              toolName: 'system_apply',
              status: 'failed',
              output: { ok: false, code: 'STALE_SYSTEM_PROPOSAL', recoverable: false },
            },
            authority: {
              classification: 'user-directed',
              sourceUserInstructionId: started.messageId,
            },
          },
        });
        runtime.emit({
          type: 'tool.requested',
          eventId: 'event-canonical',
          sequence: 2,
          projectId: PROJECT_ID,
          sessionId: SESSION_ID,
          turnId: 'runtime-turn-1',
          requestId: started.requestId,
          arena: 'Brainstorm',
          request: {
            toolCallId: 'tool-canonical',
            projectId: PROJECT_ID,
            arena: 'Brainstorm',
            expectedWorkingRevision: started.expectedWorkingRevision,
            toolName: 'server-canonical-mutation',
            payload: {
              kind: 'eve-action-result',
              toolName: 'system_apply',
              status: 'completed',
              output: { ok: true, arena: 'System', revision: 2, changed: [] },
            },
            authority: {
              classification: 'user-directed',
              sourceUserInstructionId: started.messageId,
            },
          },
        });
        runtime.emit({
          type: 'turn.completed',
          eventId: 'event-completed-after-housekeeping',
          sequence: 3,
          projectId: PROJECT_ID,
          sessionId: SESSION_ID,
          turnId: 'runtime-turn-1',
          requestId: started.requestId,
          arena: 'Brainstorm',
        });
      });

      await waitFor(() =>
        expect(runtime.persistTurn).toHaveBeenCalledWith(
          expect.objectContaining({
            actor: 'product-pal',
            status: 'completed',
            turnId: `pal-${started.messageId}`,
          }),
        ),
      );
      expect(refresh.mock.calls).toEqual([
        ['System', { ok: true, arena: 'System', revision: 2, changed: [] }],
        ['System', { ok: true, arena: 'System', revision: 2, changed: [] }],
      ]);
    }
  });

  it('does not poison a turn when Eve recovers from a failed read-only inspection', async () => {
    const runtime = runtimeHarness();
    {
      const refresh = vi.fn(async () => true);
      renderRail(runtime.harness, async () => 1, undefined, {
        serverAuthoritative: true,
        refreshFromCanonicalAuthority: refresh,
      });

      await send('Summarize the current product direction without changing the workspace.');
      await waitFor(() => expect(runtime.startTurn).toHaveBeenCalledTimes(1));
      const started = runtime.startTurn.mock.calls[0]![0];
      act(() => {
        runtime.emit({
          type: 'tool.requested',
          eventId: 'event-read-only-failed',
          sequence: 1,
          projectId: PROJECT_ID,
          sessionId: SESSION_ID,
          turnId: 'runtime-turn-1',
          requestId: started.requestId,
          arena: 'Brainstorm',
          request: {
            toolCallId: 'tool-read-only-failed',
            projectId: PROJECT_ID,
            arena: 'Brainstorm',
            expectedWorkingRevision: started.expectedWorkingRevision,
            toolName: 'server-canonical-mutation',
            payload: {
              kind: 'eve-action-result',
              toolName: 'inspect_workspace',
              status: 'failed',
              output: {
                ok: false,
                code: 'TARGET_NOT_FOUND',
                message: 'The selected target does not exist.',
              },
            },
            authority: {
              classification: 'user-directed',
              sourceUserInstructionId: started.messageId,
            },
          },
        });
        runtime.emit({
          type: 'tool.requested',
          eventId: 'event-read-only-recovered',
          sequence: 2,
          projectId: PROJECT_ID,
          sessionId: SESSION_ID,
          turnId: 'runtime-turn-1',
          requestId: started.requestId,
          arena: 'Brainstorm',
          request: {
            toolCallId: 'tool-read-only-recovered',
            projectId: PROJECT_ID,
            arena: 'Brainstorm',
            expectedWorkingRevision: started.expectedWorkingRevision,
            toolName: 'server-canonical-mutation',
            payload: {
              kind: 'eve-action-result',
              toolName: 'inspect_workspace',
              status: 'completed',
              output: { ok: true, arena: 'Brainstorm', revision: 6, changed: [] },
            },
            authority: {
              classification: 'user-directed',
              sourceUserInstructionId: started.messageId,
            },
          },
        });
        runtime.emit({
          type: 'turn.completed',
          eventId: 'event-read-only-recovery-completed',
          sequence: 3,
          projectId: PROJECT_ID,
          sessionId: SESSION_ID,
          turnId: 'runtime-turn-1',
          requestId: started.requestId,
          arena: 'Brainstorm',
        });
      });

      await waitFor(() =>
        expect(runtime.persistTurn).toHaveBeenCalledWith(
          expect.objectContaining({ actor: 'product-pal', status: 'completed' }),
        ),
      );
      expect(refresh).not.toHaveBeenCalled();
    }
  });
});

/** The canonical Prototype the prepared change is measured against. */
const currentPrototype = () =>
  ({
    source: {
      packageName: 'vpp-prototype',
      entrypoint: 'src/main.tsx',
      revision: 1,
      scripts: {},
      dependencies: {},
      devDependencies: {},
      files: [
        {
          path: 'src/App.tsx',
          content: 'export default Old',
          language: 'tsx',
          origin: 'materialized',
        },
      ],
    },
  }) as unknown as ReturnType<ArenaSessions['product']['getSnapshot']>['artifact'];

describe('a change Product Pal prepared', () => {
  const patchResult = (path: string, content: string) => ({
    kind: 'eve-action-result',
    toolName: 'prototype_patch',
    status: 'completed',
    output: {
      ok: true,
      revision: 4,
      data: {
        promotion: {
          projectId: PROJECT_ID,
          sandboxSessionId: 'sandbox-1',
          baseCanonicalRevision: 3,
          baseWorkingRevision: 1,
          baseWorkspaceFingerprint: 'fingerprint',
          diff: { files: [{ path, content, baseSha256: 'a', currentSha256: 'b' }] },
        },
      },
    },
  });

  const emitPatch = async (
    runtime: ReturnType<typeof runtimeHarness>,
    payload: ReturnType<typeof patchResult>,
  ) => {
    await send('Rename the heading in the app.');
    await waitFor(() => expect(runtime.startTurn).toHaveBeenCalledTimes(1));
    const started = runtime.startTurn.mock.calls[0]![0];
    act(() => {
      runtime.emit({
        type: 'tool.requested',
        eventId: 'event-prepared',
        sequence: 1,
        projectId: PROJECT_ID,
        sessionId: SESSION_ID,
        turnId: 'runtime-turn-1',
        requestId: started.requestId,
        arena: 'Product',
        request: {
          toolCallId: 'tool-prepared',
          projectId: PROJECT_ID,
          arena: 'Product',
          expectedWorkingRevision: started.expectedWorkingRevision,
          toolName: 'server-canonical-mutation',
          payload: payload as unknown as JsonValue,
          authority: {
            classification: 'user-directed',
            sourceUserInstructionId: started.messageId,
          },
        },
      });
    });
  };

  it('is offered for a decision rather than applied on the person behalf', async () => {
    const runtime = runtimeHarness();
    const promote = vi.fn(async () => ({ ok: true }));
    const sessions = acceptingSessions();
    renderRail(runtime.harness, async () => 1, undefined, {
      arena: 'Product',
      serverAuthoritative: true,
      refreshFromCanonicalAuthority: async () => true,
      sessions: {
        ...sessions,
        product: {
          ...sessions.product,
          promoteSourceChange: promote,
          getSnapshot: () => ({
            ...sessions.product.getSnapshot(),
            artifact: currentPrototype(),
          }),
        },
      },
    });

    await emitPatch(runtime, patchResult('src/App.tsx', 'export default New'));

    // The change is shown, with what it would replace, and nothing is applied
    // until the person says so.
    expect(await screen.findByLabelText('Review change')).toBeTruthy();
    expect(screen.getByLabelText('Change preview')).toBeTruthy();
    expect(screen.getByLabelText('Before change').textContent).toBe('export default Old');
    expect(screen.getByLabelText('After change').textContent).toBe('export default New');
    expect(promote).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Apply change' }));
    await waitFor(() => expect(promote).toHaveBeenCalledTimes(1));
    // The promotion is handed back exactly as the server prepared it.
    expect(promote.mock.calls.at(0)?.at(0)).toMatchObject({ sandboxSessionId: 'sandbox-1' });
  });

  it('leaves a change alone when the person is not ready to decide', async () => {
    const runtime = runtimeHarness();
    const promote = vi.fn(async () => ({ ok: true }));
    const sessions = acceptingSessions();
    renderRail(runtime.harness, async () => 1, undefined, {
      arena: 'Product',
      serverAuthoritative: true,
      refreshFromCanonicalAuthority: async () => true,
      sessions: {
        ...sessions,
        product: {
          ...sessions.product,
          promoteSourceChange: promote,
          getSnapshot: () => ({
            ...sessions.product.getSnapshot(),
            artifact: currentPrototype(),
          }),
        },
      },
    });

    await emitPatch(runtime, patchResult('src/App.tsx', 'export default New'));
    await screen.findByLabelText('Review change');

    await userEvent.click(screen.getByRole('button', { name: 'Keep reviewing' }));
    await waitFor(() => expect(screen.queryByLabelText('Review change')).toBeNull());
    expect(promote).not.toHaveBeenCalled();
  });
});
