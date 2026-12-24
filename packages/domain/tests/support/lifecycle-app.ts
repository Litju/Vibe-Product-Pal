import { readFileSync } from 'node:fs';
import {
  buildFullstackSource,
  composeSystemArchitecture,
  createDesignSceneArtifact,
  createSystemPayloadFromBrainstorm,
  dataModelFromSystemPayload,
  deriveImplementationSpec,
  type AcceptedSnapshot,
  type FullstackBuild,
  type ImplementationSpecV1,
  type SystemArchitectureDraft,
} from '../../src';

/** The part of scripts/lifecycle/<name>.json that decides what is generated. */
export interface LifecycleApp {
  readonly id: string;
  readonly brief: readonly (readonly [string, string])[];
  readonly architecture: SystemArchitectureDraft;
}

export const lifecycleApp = (name: string): LifecycleApp =>
  JSON.parse(
    readFileSync(new URL(`../../../../scripts/lifecycle/${name}.json`, import.meta.url), 'utf8'),
  ) as LifecycleApp;

const accepted = (app: LifecycleApp): AcceptedSnapshot => ({
  id: `snap-brainstorm-${app.id}`,
  projectId: app.id,
  arena: 'Brainstorm',
  version: 1,
  sourceWorkingRevision: 1,
  acceptedAt: '2026-08-17T00:00:00.000Z',
  origin: 'user-manual',
  dependencySnapshotIds: [],
  payload: {
    decisions: app.brief.map(([id, value]) => ({
      id,
      label: id,
      value,
      status: 'Confirmed',
      lineage: [],
    })),
    directions: [],
    unresolvedItems: [],
    contradictions: [],
  },
});

/** Takes an app definition through the same pure steps as the product, without a server. */
export const buildLifecycleApp = (
  app: LifecycleApp,
): FullstackBuild & { readonly derived: ImplementationSpecV1 } => {
  const system = createSystemPayloadFromBrainstorm(app.id, accepted(app));
  if (!system.ok) throw new Error(system.error.message);
  const composed = composeSystemArchitecture(system.value, app.architecture, app.id);
  if (!composed.ok) throw new Error(composed.error.message);
  const model = dataModelFromSystemPayload(composed.value);
  const design = createDesignSceneArtifact(app.id, `snap-system-${app.id}`, {
    productName: app.brief[0]?.[1] ?? app.id,
    ...(model === undefined ? {} : { dataModel: model }),
  });
  const derived = deriveImplementationSpec({
    projectId: app.id,
    brainstormSnapshotId: `snap-brainstorm-${app.id}`,
    systemSnapshotId: `snap-system-${app.id}`,
    designSnapshotId: `snap-design-${app.id}`,
    system: composed.value,
    design,
  });
  return { derived, ...buildFullstackSource(derived, design) };
};
