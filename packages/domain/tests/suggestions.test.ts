import { describe, expect, it } from 'vitest';
import {
  createProductPalSuggestion,
  createProject,
  editArenaWorking,
  suggestionTargetExists,
  transitionProductPalSuggestion,
  type ProductProject,
  type SuggestionTarget,
} from '../src';

const now = '2026-08-03T00:00:00.000Z';
const operation = {
  type: 'set-working-field' as const,
  target: { type: 'working-field' as const, field: 'summary' },
  value: 'Improved',
};

const targetedProject = (): ProductProject => {
  const base = createProject('p1', now);
  const edited = editArenaWorking(
    base,
    'p1',
    'Brainstorm',
    {
      decisions: [{ id: 'decision-1', title: 'Direction' }],
      artifacts: [{ id: 'artifact-1', elements: [{ id: 'element-1', label: 'Actor' }] }],
    },
    0,
    'user-manual',
    now,
  );
  if (!edited.ok) throw new Error(edited.error.message);
  return edited.value.project;
};

const suggestion = () =>
  createProductPalSuggestion(
    {
      id: 'suggestion-1',
      sourceAgentProposalId: 'proposal-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      kind: 'artifact-change',
      target: { type: 'decision', decisionId: 'decision-1' },
      title: 'Clarify direction',
      summary: 'Set a concise summary.',
      rationale: 'The current direction needs a visible summary.',
      evidence: [
        { type: 'working-state', referenceId: 'revision-1', summary: 'Current working state.' },
      ],
      proposedOperations: [operation],
      expiresOnRevisionChange: true,
    },
    now,
  );

describe('S05 canonical suggestion domain', () => {
  it('resolves every generic target type from canonical project authority', () => {
    const project = targetedProject();
    const targets: readonly SuggestionTarget[] = [
      { type: 'arena' },
      { type: 'decision', decisionId: 'decision-1' },
      { type: 'artifact', artifactId: 'artifact-1' },
      { type: 'element', artifactId: 'artifact-1', elementId: 'element-1' },
      { type: 'transition', from: 'Brainstorm', to: 'System' },
    ];
    for (const target of targets)
      expect(suggestionTargetExists(project, 'Brainstorm', target)).toBe(true);
  });

  it('rejects unknown, removed, and invalid transition targets', () => {
    const project = targetedProject();
    expect(
      suggestionTargetExists(project, 'Brainstorm', {
        type: 'decision',
        decisionId: 'missing',
      }),
    ).toBe(false);
    expect(
      suggestionTargetExists(project, 'Brainstorm', {
        type: 'element',
        artifactId: 'artifact-1',
        elementId: 'missing',
      }),
    ).toBe(false);
    expect(
      suggestionTargetExists(project, 'Brainstorm', {
        type: 'transition',
        from: 'Brainstorm',
        to: 'Design',
      }),
    ).toBe(false);
  });

  it('creates immutable detected-to-proposed history and application-derived actions', () => {
    const created = suggestion();
    expect(created).toMatchObject({
      state: 'proposed',
      stateHistory: [{ state: 'detected' }, { state: 'proposed' }],
      availableActions: ['preview', 'edit', 'reject', 'dismiss', 'cancel'],
      timestamps: { createdAt: now, updatedAt: now },
    });
    expect(Object.isFrozen(created)).toBe(true);
    expect(Object.isFrozen(created.proposedOperations[0])).toBe(true);
  });

  it('supports the required main lifecycle without skipping canonical states', () => {
    const previewed = transitionProductPalSuggestion(suggestion(), 'previewed', now, {
      preview: {
        target: { type: 'decision', decisionId: 'decision-1' },
        fromRevision: 1,
        toRevision: 2,
        consequenceSummary: 'Preview',
        generatedAt: now,
      },
    });
    if (!previewed.ok) throw new Error(previewed.error.message);
    const confirmed = transitionProductPalSuggestion(previewed.value, 'confirmed', now);
    if (!confirmed.ok) throw new Error(confirmed.error.message);
    const applied = transitionProductPalSuggestion(confirmed.value, 'applied', now);
    expect(applied).toMatchObject({
      ok: true,
      value: {
        state: 'applied',
        stateHistory: [
          { state: 'detected' },
          { state: 'proposed' },
          { state: 'previewed' },
          { state: 'confirmed' },
          { state: 'applied' },
        ],
        availableActions: [],
      },
    });
  });

  it.each(['rejected', 'dismissed', 'superseded', 'expired', 'conflicted', 'canceled'] as const)(
    'records terminal state %s and rejects later transitions',
    (state) => {
      const terminal = transitionProductPalSuggestion(suggestion(), state, now, {
        reason: `Terminal ${state}`,
      });
      if (!terminal.ok) throw new Error(terminal.error.message);
      expect(terminal.value.state).toBe(state);
      expect(terminal.value.timestamps.terminalAt).toBe(now);
      expect(transitionProductPalSuggestion(terminal.value, 'confirmed', now)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_SUGGESTION_TRANSITION' },
      });
    },
  );

  it('editing replaces only proposed operations and clears the prior preview', () => {
    const previewed = transitionProductPalSuggestion(suggestion(), 'previewed', now, {
      preview: {
        target: { type: 'decision', decisionId: 'decision-1' },
        fromRevision: 1,
        toRevision: 2,
        consequenceSummary: 'Old preview',
        generatedAt: now,
      },
    });
    if (!previewed.ok) throw new Error(previewed.error.message);
    const edited = transitionProductPalSuggestion(previewed.value, 'edited', now, {
      proposedOperations: [{ ...operation, value: 'Edited' }],
    });
    expect(edited).toMatchObject({
      ok: true,
      value: { state: 'edited', proposedOperations: [{ value: 'Edited' }] },
    });
    if (edited.ok) {
      expect(edited.value.preview).toBeUndefined();
      expect(edited.value.target).toEqual(previewed.value.target);
    }
  });
});
