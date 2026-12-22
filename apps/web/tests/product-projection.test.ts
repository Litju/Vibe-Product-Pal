import { describe, expect, it } from 'vitest';
import {
  createDesignSceneArtifact,
  createFullstackProductArtifact,
  createProductPrototypeArtifact,
  createSystemPayloadFromBrainstorm,
  deriveImplementationSpec,
  type JsonValue,
  type SystemDataModel,
} from '@vibeproductpal/domain';
import { productProjectionForAgent } from '../src/server/product-projection';

const model: SystemDataModel = {
  entities: [
    {
      name: 'plant',
      plural: 'plants',
      label: 'Plant',
      description: 'A plant.',
      fields: [{ name: 'title', label: 'Title', type: 'text', required: true }],
      operations: ['list', 'read', 'create', 'update', 'delete'],
      invariants: [],
      brainstormRefs: [],
    },
  ],
};

const fullstack = () => {
  const system = createSystemPayloadFromBrainstorm('project-1', {
    id: 'b-1',
    projectId: 'project-1',
    arena: 'Brainstorm',
    version: 1,
    sourceWorkingRevision: 1,
    acceptedAt: '2026-12-21T00:00:00.000Z',
    origin: 'user-manual',
    dependencySnapshotIds: [],
    payload: {
      decisions: [
        {
          id: 'product-direction',
          label: 'Direction',
          value: 'Track plants.',
          status: 'Confirmed',
          lineage: [],
        },
      ],
      directions: [],
      unresolvedItems: [],
      contradictions: [],
    },
  });
  if (!system.ok) throw new Error(system.error.message);
  const design = createDesignSceneArtifact('project-1', 's-1', { dataModel: model });
  return createFullstackProductArtifact(
    deriveImplementationSpec({
      projectId: 'project-1',
      brainstormSnapshotId: 'b-1',
      systemSnapshotId: 's-1',
      designSnapshotId: 'd-1',
      system: { ...system.value, dataModel: model },
      design,
    }),
    design,
  );
};

describe('what the agent sees of a Product', () => {
  it('lists a full-stack repository without sending its bytes', () => {
    const artifact = fullstack();
    const projection = JSON.stringify(productProjectionForAgent(artifact as unknown as JsonValue));
    expect(projection.length).toBeLessThan(24_000);
    expect(projection).toContain('server/routes/plants.ts');
    expect(projection).toContain('"gaps"');
    expect(projection).not.toContain('lockfileVersion');
  });

  it('leaves a frontend-only Product exactly as it was', () => {
    const artifact = createProductPrototypeArtifact('project-1', 'd-1') as unknown as JsonValue;
    expect(productProjectionForAgent(artifact)).toBe(artifact);
  });
});
