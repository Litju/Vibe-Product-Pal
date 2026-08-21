import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * No dead controls.
 *
 * A control that renders and does nothing is worse than an absent one: it tells
 * the person the product can do something it cannot. These assertions are what
 * stops the shapes that produced them from coming back -- a session method that
 * exists only to refuse, a workspace state nothing can ever populate, and an
 * announcement that promises a review no surface offers.
 */
const here = import.meta.dirname;
const read = (relativePath: string): string => readFileSync(resolve(here, relativePath), 'utf8');

const productSources = (): ReadonlyArray<readonly [string, string]> => {
  const walk = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) return walk(path);
      return entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [path] : [];
    });
  return [
    ...walk(resolve(here, '../../src/product')),
    ...walk(resolve(here, '../../src/client')),
  ].map((file) => [file, withoutComments(readFileSync(file, 'utf8'))] as const);
};

/**
 * The code, without the prose about it.
 *
 * These assertions are about what the product says to a person, so a comment
 * explaining why a phrase was removed must not read as the phrase returning.
 */
const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1');

describe('no dead controls', () => {
  it('has no session method that exists only to refuse', () => {
    // Each of these was reachable from a rendered button that could never do
    // anything: the method's whole body was a refusal.
    const sessions = read('../../src/client/web-sessions.ts');
    for (const refusal of [
      'Suggestions are not available here yet',
      'Explanations are not available here yet',
      'Proposed app-file changes are not available here yet',
      'App file suggestions are available in the desktop app',
    ])
      expect(sessions).not.toContain(refusal);
  });

  it('keeps no workspace state that nothing can populate', () => {
    // `suggestions` and `sourceProposal` were hard-coded empty in the one
    // implementation of the contract, so every surface reading them was dead.
    const contract = read('../../src/product/studio/arena-sessions.ts');
    expect(contract).not.toMatch(/readonly suggestions:/u);
    expect(contract).not.toMatch(/readonly sourceProposal:/u);
    for (const staging of [
      'stageAgentSuggestion',
      'stageSourceProposal',
      'confirmSourceProposal',
      'rejectSourceProposal',
      'confirmSuggestionWithArtifactPatch',
    ])
      expect(contract).not.toContain(staging);
  });

  it('never announces a review the product does not offer', () => {
    // An agent-initiated change with nowhere to be reviewed now says nothing
    // changed, which is the truth, instead of claiming something is pending.
    for (const [file, source] of productSources())
      for (const promise of ['ready to review', 'suggestion is ready', 'A source change is ready'])
        expect(`${file}: ${source}`).not.toContain(promise);
  });

  it('leaves every arena a host-independent story about what it can do', () => {
    // "available in the desktop app" was untrue the moment both hosts started
    // running the same application against the same authority.
    for (const [file, source] of productSources())
      expect(`${file}: ${source}`).not.toMatch(/available in the desktop app/u);
  });
});
