import { readFileSync } from 'node:fs';
import {
  buildFullstackSource,
  composeSystemArchitecture,
  createDesignSceneArtifact,
  createSystemPayloadFromBrainstorm,
  dataModelFromSystemPayload,
  deriveImplementationSpec,
  type GeneratedFile,
  type ImplementationSpecV1,
  type SystemArchitectureDraft,
} from '@vibeproductpal/domain';

interface LifecycleApp {
  readonly id: string;
  readonly brief: readonly (readonly [string, string])[];
  readonly architecture: SystemArchitectureDraft;
}

/** The plan and the files of an application of scripts/lifecycle, optionally with a changed architecture. */
export const generatedApp = (
  name: string,
  change: (app: LifecycleApp) => LifecycleApp = (same) => same,
): { readonly spec: ImplementationSpecV1; readonly files: readonly GeneratedFile[] } => {
  const app = change(
    JSON.parse(
      readFileSync(new URL(`../../../scripts/lifecycle/${name}.json`, import.meta.url), 'utf8'),
    ) as LifecycleApp,
  );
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
  if (!system.ok) throw new Error(system.error.message);
  const composed = composeSystemArchitecture(system.value, app.architecture, app.id);
  if (!composed.ok) throw new Error(composed.error.message);
  const dataModel = dataModelFromSystemPayload(composed.value)!;
  const design = createDesignSceneArtifact(app.id, 's-1', { productName: app.id, dataModel });
  const { spec, source } = buildFullstackSource(
    deriveImplementationSpec({
      projectId: app.id,
      brainstormSnapshotId: 'b-1',
      systemSnapshotId: 's-1',
      designSnapshotId: 'd-1',
      system: composed.value,
      design,
    }),
    design,
  );
  return { spec, files: source.files };
};
