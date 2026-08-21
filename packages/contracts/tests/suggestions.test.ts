import { describe, expect, it } from 'vitest';
import { isCompletedSuggestionCandidate, isSuggestionTarget, parseSuggestionCommand } from '../src';

const operation = {
  type: 'set-working-field',
  target: { type: 'working-field', field: 'summary' },
  value: 'Improved',
} as const;
const candidate = {
  projectId: 'p1',
  arena: 'Brainstorm',
  expectedWorkingRevision: 0,
  sourceAgentProposalId: 'proposal-1',
  kind: 'artifact-change',
  target: { type: 'arena' },
  title: 'Improve summary',
  summary: 'A concise summary.',
  rationale: 'The working state needs clarity.',
  evidence: [{ type: 'working-state', referenceId: 'revision-0', summary: 'Current state.' }],
  proposedOperations: [operation],
  expiresOnRevisionChange: true,
} as const;
const base = { commandId: 'command-1', idempotencyKey: 'key-1' } as const;

describe('S05 fail-closed suggestion contracts', () => {
  it.each([
    { type: 'arena' },
    { type: 'decision', decisionId: 'decision-1' },
    { type: 'artifact', artifactId: 'artifact-1' },
    { type: 'element', artifactId: 'artifact-1', elementId: 'element-1' },
    { type: 'transition', from: 'Brainstorm', to: 'System' },
  ])('accepts generic target %#', (target) => {
    expect(isSuggestionTarget(target)).toBe(true);
  });

  it('accepts a complete candidate without accepting canonical state claims', () => {
    expect(isCompletedSuggestionCandidate(candidate)).toBe(true);
    expect(isCompletedSuggestionCandidate({ ...candidate, state: 'confirmed' })).toBe(false);
    expect(isCompletedSuggestionCandidate({ ...candidate, state: 'applied' })).toBe(false);
    expect(isCompletedSuggestionCandidate({ ...candidate, availableActions: ['confirm'] })).toBe(
      false,
    );
  });

  it('parses complete and partial staging while keeping partial payload opaque', () => {
    expect(
      parseSuggestionCommand({
        ...base,
        type: 'stage-agent-suggestion',
        completion: 'complete',
        candidate,
      }),
    ).toMatchObject({ ok: true });
    expect(
      parseSuggestionCommand({
        ...base,
        type: 'stage-agent-suggestion',
        completion: 'partial',
        candidate: { fragment: '{"title":' },
      }),
    ).toMatchObject({ ok: true });
  });

  it.each([
    'preview-suggestion',
    'confirm-suggestion',
    'dismiss-suggestion',
    'reconcile-suggestion',
    'cancel-suggestion',
  ])('parses %s', (type) => {
    expect(
      parseSuggestionCommand({
        ...base,
        type,
        projectId: 'p1',
        arena: 'Brainstorm',
        suggestionId: 'suggestion-1',
        expectedWorkingRevision: 0,
      }),
    ).toMatchObject({ ok: true });
  });

  it('parses edit, reject, and supersede commands', () => {
    const existing = {
      ...base,
      projectId: 'p1',
      arena: 'Brainstorm',
      suggestionId: 'suggestion-1',
      expectedWorkingRevision: 0,
    };
    expect(
      parseSuggestionCommand({
        ...existing,
        type: 'edit-suggestion',
        proposedOperations: [operation],
      }),
    ).toMatchObject({ ok: true });
    expect(
      parseSuggestionCommand({
        ...existing,
        type: 'reject-suggestion',
        reason: 'Wrong direction.',
      }),
    ).toMatchObject({ ok: true });
    expect(
      parseSuggestionCommand({
        ...existing,
        type: 'supersede-suggestion',
        replacementSuggestionId: 'suggestion-2',
      }),
    ).toMatchObject({ ok: true });
  });

  it('rejects malformed targets, operations, unknown fields, and unknown commands', () => {
    expect(isSuggestionTarget({ type: 'decision', decisionId: '' })).toBe(false);
    expect(isSuggestionTarget({ type: 'unknown' })).toBe(false);
    expect(
      parseSuggestionCommand({
        ...base,
        type: 'stage-agent-suggestion',
        completion: 'complete',
        candidate: { ...candidate, proposedOperations: [{ type: 'delete-project' }] },
      }),
    ).toMatchObject({ ok: false, error: { code: 'MALFORMED_SUGGESTION' } });
    expect(
      parseSuggestionCommand({
        ...base,
        type: 'stage-agent-suggestion',
        completion: 'complete',
        candidate,
        rendererAuthorized: true,
      }),
    ).toMatchObject({ ok: false, error: { code: 'MALFORMED_SUGGESTION' } });
    expect(parseSuggestionCommand({ ...base, type: 'apply-suggestion' })).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_SUGGESTION' },
    });
  });
});
