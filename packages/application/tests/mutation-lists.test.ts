import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  composeSystemArchitecture,
  createDesignSceneArtifact,
  createFullstackProductArtifact,
  createSystemPayloadFromBrainstorm,
  dataModelFromSystemPayload,
  deriveImplementationSpec,
  type SystemArchitectureDraft,
} from '@vibeproductpal/domain';

const read = (path: string) =>
  JSON.parse(readFileSync(new URL(`../../../scripts/${path}`, import.meta.url), 'utf8')) as unknown;

/** The files the generator writes for an application of scripts/lifecycle, and its plan. */
const generated = (name: string) => {
  const app = read(`lifecycle/${name}.json`) as {
    id: string;
    brief: [string, string][];
    architecture: SystemArchitectureDraft;
  };
  const system = createSystemPayloadFromBrainstorm(app.id, {
    id: 'b-1',
    projectId: app.id,
    arena: 'Brainstorm',
    version: 1,
    sourceWorkingRevision: 1,
    acceptedAt: '2026-12-24T00:00:00.000Z',
    origin: 'user-manual',
    dependencySnapshotIds: [],
    payload: {
      decisions: app.brief.map(([id, value]) => ({
        id,
        value,
        label: id,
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
    productName: app.brief[0]![1],
    dataModel: dataModelFromSystemPayload(composed.value)!,
  });
  const spec = deriveImplementationSpec({
    projectId: app.id,
    brainstormSnapshotId: 'b-1',
    systemSnapshotId: 's-1',
    designSnapshotId: 'd-1',
    system: composed.value,
    design,
  });
  return { spec, files: createFullstackProductArtifact(spec, design).source!.files };
};

interface Edit {
  readonly file: string;
  readonly from: string;
}
interface Mutation extends Edit {
  readonly name: string;
  readonly breaks: string;
  readonly edits?: readonly Edit[];
}

describe('the planted defects', () => {
  it.each([
    ['roomly-generated', 'roomly'],
    ['lendwell-rules', 'lendwell'],
    ['moveplan-generated', 'moveplan'],
    ['claimwell-auth', 'claimwell'],
  ])('of %s each apply once, and say what they break', (list, app) => {
    const mutations = read(`qualify/mutations/${list}.json`) as Mutation[];
    const { spec, files } = generated(app);
    const problems = mutations.flatMap(({ name, breaks, edits, ...only }) => [
      ...(edits ?? [only]).flatMap(({ file, from }) => {
        const content = files.find(({ path }) => path === file)?.content ?? '';
        const found = content.split(from).length - 1;
        return found === 1 ? [] : [`${name}: found ${found} times in ${file}`];
      }),
      // A predicate of the plan, or the receipt of a step.
      ...(spec.predicates.some(({ id }) => id === breaks) ||
      /^(api|pg|browser|limits):/u.test(breaks) ||
      ['source-unchanged', 'auth-source'].includes(breaks)
        ? []
        : [`${name}: the plan has no ${breaks}`]),
    ]);
    expect(problems).toEqual([]);
    expect(new Set(mutations.map(({ name }) => name)).size).toBe(mutations.length);
  });
});
