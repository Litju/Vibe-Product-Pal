import type { DesignSceneArtifactV1 } from '../design-scene';
import type {
  GeneratedFile,
  ImplementationSpecV1,
  ImplementationTrace,
} from '../implementation-spec';
import type { ProductSourceBundleV1, ProductSourceFileV1 } from '../product-prototype';
import { workspaceLanguageFor } from '../workspace-tree';
import { collectDesignGaps, generateClientFiles } from './client';
import { generateServerFiles } from './server';
import { generateTestFiles } from './tests';

export interface FullstackBuild {
  /** The spec with every gap known at build time, which is what the docs state. */
  readonly spec: ImplementationSpecV1;
  readonly source: ProductSourceBundleV1;
}

const stringRecord = (value: unknown): Readonly<Record<string, string>> =>
  value !== null && typeof value === 'object'
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
    : {};

const generatedFiles = (
  spec: ImplementationSpecV1,
  design: DesignSceneArtifactV1,
): readonly GeneratedFile[] => {
  const client = generateClientFiles(spec, design);
  const byPath = new Map<string, string>();
  for (const file of [
    ...generateServerFiles(spec),
    ...client,
    ...generateTestFiles(spec, client),
  ]) {
    if (byPath.has(file.path)) throw new Error(`Two generators claim ${file.path}.`);
    byPath.set(file.path, file.content);
  }
  return [...byPath]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, content]) => ({ path, content }));
};

/** Screens are named by the client generator, so their traces follow the file that carries the node. */
const screenTraces = (
  spec: ImplementationSpecV1,
  design: DesignSceneArtifactV1,
  client: readonly GeneratedFile[],
): readonly ImplementationTrace[] =>
  spec.traces.map((trace) => {
    if (trace.sourceKind !== 'screen') return trace;
    const screen = design.screens.find(({ id }) => id === trace.sourceId);
    const marker = `data-node="${screen?.rootNodeId ?? ''}"`;
    return {
      ...trace,
      paths: client
        .filter((file) => file.path.startsWith('src/screens/') && file.content.includes(marker))
        .map(({ path }) => path),
    };
  });

/** Joins the server, client and test generators into one Product source tree. */
export const buildFullstackSource = (
  derived: ImplementationSpecV1,
  design: DesignSceneArtifactV1,
): FullstackBuild => {
  const known = new Set(derived.gaps.map(({ id }) => id));
  const withGaps: ImplementationSpecV1 = {
    ...derived,
    gaps: [
      ...derived.gaps,
      ...collectDesignGaps(derived, design).filter(({ id }) => !known.has(id)),
    ],
  };
  const spec: ImplementationSpecV1 = {
    ...withGaps,
    traces: screenTraces(withGaps, design, generateClientFiles(withGaps, design)),
  };
  const files = generatedFiles(spec, design);
  const manifest = JSON.parse(
    files.find(({ path }) => path === 'package.json')?.content ?? '{}',
  ) as Record<string, unknown>;
  return {
    spec,
    source: {
      packageName: String(manifest.name),
      entrypoint: 'server/index.ts',
      revision: 1,
      files: files.map(({ path, content }): ProductSourceFileV1 => {
        const language = workspaceLanguageFor(path);
        if (!language.ok) throw new Error(language.error.message);
        return { path, language: language.value, content, origin: 'materialized' };
      }),
      scripts: stringRecord(manifest.scripts),
      dependencies: stringRecord(manifest.dependencies),
      devDependencies: stringRecord(manifest.devDependencies),
    },
  };
};

export type ReconciliationOutcome = 'updated' | 'added' | 'removed' | 'kept-edited' | 'conflict';

export interface ReconciliationEntry {
  readonly path: string;
  readonly outcome: ReconciliationOutcome;
}

export interface Reconciliation {
  readonly files: readonly ProductSourceFileV1[];
  readonly entries: readonly ReconciliationEntry[];
  /** Files changed both by a person and by the new architecture. The person's version is kept. */
  readonly conflicts: readonly string[];
}

/**
 * Rebuilds a source tree after an approved architecture or design changed.
 *
 * `base` is what the generator produced last time, so an edit is detected by
 * comparing bytes rather than trusting a flag. Edited work always survives: when
 * both sides changed a file the edited version stays and the path is reported.
 */
export const reconcileGeneratedSource = (input: {
  readonly current: readonly ProductSourceFileV1[];
  readonly base: readonly ProductSourceFileV1[];
  readonly next: readonly ProductSourceFileV1[];
}): Reconciliation => {
  const index = (files: readonly ProductSourceFileV1[]) =>
    new Map(files.map((file) => [file.path, file]));
  const current = index(input.current);
  const base = index(input.base);
  const next = index(input.next);
  const files: ProductSourceFileV1[] = [];
  const entries: ReconciliationEntry[] = [];
  const paths = [...new Set([...current.keys(), ...base.keys(), ...next.keys()])].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  for (const path of paths) {
    const mine = current.get(path);
    const before = base.get(path);
    const after = next.get(path);
    const generatorChanged = before?.content !== after?.content;
    if (mine === undefined) {
      if (after === undefined) continue;
      if (before === undefined) {
        files.push(after);
        entries.push({ path, outcome: 'added' });
      } else {
        // A person deleted this file. Bring it back only by their decision.
        entries.push({ path, outcome: generatorChanged ? 'conflict' : 'kept-edited' });
      }
      continue;
    }
    if (before !== undefined && mine.content === before.content) {
      if (after === undefined) {
        entries.push({ path, outcome: 'removed' });
        continue;
      }
      files.push(after);
      if (generatorChanged) entries.push({ path, outcome: 'updated' });
      continue;
    }
    files.push(mine);
    if (after !== undefined && mine.content === after.content) continue;
    entries.push({ path, outcome: generatorChanged ? 'conflict' : 'kept-edited' });
  }
  return {
    files,
    entries,
    conflicts: entries.filter(({ outcome }) => outcome === 'conflict').map(({ path }) => path),
  };
};
