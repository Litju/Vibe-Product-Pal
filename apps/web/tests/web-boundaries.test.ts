import { beforeEach, describe, expect, it } from 'vitest';
import { canonicalProjectFingerprint } from '@vibeproductpal/application';
import {
  createWebProject,
  openWebProject,
  resetWebDevelopmentState,
  semanticApplicationService,
} from '../src/server/services';
import { BrowserVisualContextAdapter } from '../src/client/browser-visual-context';

describe('Gate 3 web authority boundary', () => {
  beforeEach(() => {
    resetWebDevelopmentState();
  });

  it('seeds all five arenas and exposes a stable canonical fingerprint', async () => {
    const record = await openWebProject('test-project');

    expect(record.project.activeArena).toBe('Brainstorm');
    expect(Object.keys(record.project.arenas)).toEqual([
      'Brainstorm',
      'System',
      'Design',
      'Product',
      'Export',
    ]);
    expect(canonicalProjectFingerprint(record)).toBe(
      canonicalProjectFingerprint(await openWebProject('test-project')),
    );
  });

  it('routes an explicit Brainstorm mutation through the shared application service and rejects stale work', async () => {
    const before = await openWebProject('mutation-project');
    const context = {
      projectId: before.project.projectId,
      commandId: 'web-test-brainstorm-1',
      idempotencyKey: 'web-test-brainstorm-1',
      expectedWorkingRevision: before.project.arenas.Brainstorm.workingRevision,
      workspaceFingerprint: canonicalProjectFingerprint(before),
      authority: {
        classification: 'user-directed' as const,
        sourceUserInstructionId: 'web-test-message',
      },
    };
    const applied = await semanticApplicationService.updateBrainstorm({
      ...context,
      arena: 'Brainstorm',
      field: 'problem',
      value: 'Keep product formation decisions connected to their source.',
    });

    expect(applied.success).toBe(true);
    const after = await openWebProject('mutation-project');
    expect(after.project.arenas.Brainstorm.workingRevision).toBe(
      before.project.arenas.Brainstorm.workingRevision + 1,
    );
    expect(
      (
        after.project.arenas.Brainstorm.workingState?.payload as {
          decisions: readonly { id: string; value: string }[];
        }
      ).decisions.find((decision) => decision.id === 'problem')?.value,
    ).toContain('Keep product formation');

    const stale = await semanticApplicationService.updateBrainstorm({
      ...context,
      commandId: 'web-test-brainstorm-stale',
      idempotencyKey: 'web-test-brainstorm-stale',
      arena: 'Brainstorm',
      field: 'problem',
      value: 'This must fail closed.',
    });
    expect(stale.success).toBe(false);
    if (!stale.success)
      expect(['STALE_WORKING_REVISION', 'FINGERPRINT_MISMATCH']).toContain(stale.error.code);
  });

  it('bootstraps a newly created project with an editable Brainstorm authority state', async () => {
    const created = await createWebProject('fresh-project', 'fresh-owner');
    const brainstorm = created.project.arenas.Brainstorm;
    expect(brainstorm.workingRevision).toBe(1);
    expect(brainstorm.workingState?.payload).toMatchObject({
      decisions: expect.arrayContaining([expect.objectContaining({ id: 'primary-user' })]),
    });

    const result = await semanticApplicationService.updateBrainstorm({
      projectId: created.project.projectId,
      commandId: 'fresh-project-brainstorm-1',
      idempotencyKey: 'fresh-project-brainstorm-1',
      expectedWorkingRevision: brainstorm.workingRevision,
      workspaceFingerprint: canonicalProjectFingerprint(created),
      authority: {
        classification: 'user-directed',
        sourceUserInstructionId: 'fresh-project-message',
      },
      arena: 'Brainstorm',
      field: 'primary-user',
      value: 'People managing their own health data.',
    });

    expect(result.success).toBe(true);
  });

  it('does not create visual authority for the text-only Brainstorm arena', async () => {
    const adapter = new BrowserVisualContextAdapter({
      read: async () => {
        throw new Error('The resolver must not be called for Brainstorm.');
      },
    });
    const result = await adapter.capture({
      projectId: 'visual-project',
      arena: 'Brainstorm',
      canonicalRevision: 1,
      workingRevision: 1,
      workspaceFingerprint: 'sha256:test',
    });
    expect(result.context).toBeUndefined();
  });
});
