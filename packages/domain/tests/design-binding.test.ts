import { describe, expect, it } from 'vitest';
import {
  applyDesignSceneMutation,
  createDesignSceneArtifact,
  dataModelFromSystemPayload,
  designBindingProblem,
  designBindingShapeProblem,
  validateDesignScene,
  type DesignSceneNodeV1,
  type SystemDataModel,
} from '../src';

const model: SystemDataModel = {
  entities: [
    {
      name: 'room_booking',
      plural: 'room_bookings',
      label: 'Room booking',
      description: 'A reservation.',
      operations: ['list', 'read', 'create', 'update', 'delete'],
      brainstormRefs: [],
      invariants: [],
      fields: [
        { name: 'title', label: 'Title', type: 'text', required: true, maxLength: 80 },
        {
          name: 'status',
          label: 'Status',
          type: 'enum',
          required: true,
          values: ['open', 'closed'],
        },
      ],
    },
    {
      name: 'room',
      plural: 'rooms',
      label: 'Room',
      description: 'A room.',
      operations: ['list', 'read', 'create', 'update', 'delete'],
      brainstormRefs: [],
      invariants: [],
      fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
    },
  ],
};

const node = (
  id: string,
  kind: DesignSceneNodeV1['kind'],
  parentId: string | null,
  binding?: DesignSceneNodeV1['binding'],
): DesignSceneNodeV1 => ({
  id,
  screenId: 'screen-home',
  parentId,
  order: 0,
  kind,
  x: 0,
  y: 0,
  width: 100,
  height: 40,
  ...(binding === undefined ? {} : { binding }),
});

describe('design node bindings', () => {
  it('accepts well-formed bindings and rejects malformed ones', () => {
    expect(
      designBindingShapeProblem({ kind: 'collection', entity: 'room_booking' }),
    ).toBeUndefined();
    expect(
      designBindingShapeProblem({ kind: 'metric', entity: 'room', op: 'count' }),
    ).toBeUndefined();
    expect(designBindingShapeProblem({ kind: 'metric', entity: 'room', op: 'sum' })).toMatch(
      /need a field/,
    );
    expect(designBindingShapeProblem({ kind: 'collection', entity: 'Room Booking' })).toMatch(
      /snake_case/,
    );
    expect(designBindingShapeProblem({ kind: 'form', entity: 'room', mode: 'upsert' })).toMatch(
      /create or edit/,
    );
    expect(designBindingShapeProblem({ kind: 'collection', entity: 'room', extra: true })).toMatch(
      /does not allow/,
    );
    expect(designBindingShapeProblem({ kind: 'chart', entity: 'room' })).toMatch(/not supported/);
  });

  it('checks each kind against its node kind and a field against a suitable ancestor', () => {
    const nodes = [
      node('root', 'Screen', null),
      node('list', 'Container', 'root', { kind: 'collection', entity: 'room' }),
      node('column', 'Text', 'list', { kind: 'field', field: 'name' }),
      node('form', 'Card', 'root', { kind: 'form', entity: 'room', mode: 'create' }),
      node('input', 'Input', 'form', { kind: 'field', field: 'name' }),
    ];
    expect(designBindingProblem(nodes)).toBeUndefined();

    const orphanInput = [
      node('root', 'Screen', null),
      node('input', 'Input', 'root', { kind: 'field', field: 'name' }),
    ];
    expect(designBindingProblem(orphanInput)?.message).toMatch(/form ancestor/);

    const textOutsideList = [
      node('root', 'Screen', null),
      node('text', 'Text', 'root', { kind: 'field', field: 'name' }),
    ];
    expect(designBindingProblem(textOutsideList)?.message).toMatch(/collection or detail/);

    const buttonCollection = [
      node('root', 'Screen', null),
      node('button', 'Button', 'root', { kind: 'collection', entity: 'room' }),
    ];
    expect(designBindingProblem(buttonCollection)?.message).toMatch(
      /cannot be applied to a Button/,
    );
  });

  it('is rejected by the scene validator with the node path', () => {
    const scene = createDesignSceneArtifact('project-1', 'snapshot-1');
    const broken = applyDesignSceneMutation(scene, {
      type: 'add-node',
      node: node('node-bad', 'Button', 'node-home-root', {
        kind: 'form',
        entity: 'room',
        mode: 'create',
      }),
    });
    expect(broken).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
  });

  it('keeps a V1 scene without bindings byte-for-byte the same shape', () => {
    const scene = createDesignSceneArtifact('project-1', 'snapshot-1');
    expect(scene.nodes.map((item) => item.id)).toEqual([
      'node-home-root',
      'node-navigation',
      'node-brand',
      'node-nav-label',
      'node-content',
      'node-eyebrow',
      'node-heading',
      'node-summary',
      'node-primary-action',
      'node-status-card',
      'node-status-title',
      'node-status-copy',
    ]);
    expect(scene.nodes.some((item) => 'binding' in item)).toBe(false);
  });
});

describe('bound design scaffold', () => {
  it('builds one screen per entity with a bound collection, a bound create form and navigation', () => {
    const scene = createDesignSceneArtifact('project-1', 'snapshot-1', {
      productName: 'Room desk',
      headline: 'Book the right room',
      dataModel: model,
    });
    const valid = validateDesignScene(scene, 'project-1');
    expect(valid.ok).toBe(true);
    expect(scene.screens.map((screen) => screen.route)).toEqual(
      ['/', '/room_bookings', '/rooms'].map((route) => route.replace('_', '-')),
    );
    const bookingList = scene.nodes.find(
      (item) => item.binding?.kind === 'collection' && item.binding.entity === 'room_booking',
    );
    expect(bookingList).toBeDefined();
    const bookingForm = scene.nodes.find(
      (item) => item.binding?.kind === 'form' && item.binding.entity === 'room_booking',
    );
    expect(bookingForm?.binding).toEqual({ kind: 'form', entity: 'room_booking', mode: 'create' });
    const submit = scene.nodes.find(
      (item) => item.parentId === bookingForm?.id && item.kind === 'Button',
    );
    expect(submit?.action).toEqual({ type: 'submitInput', key: 'room_booking' });
    const navigations = scene.nodes.filter((item) => item.action?.type === 'navigate');
    expect(navigations.length).toBeGreaterThanOrEqual(scene.screens.length);
    const metrics = scene.nodes.filter((item) => item.binding?.kind === 'metric');
    expect(metrics.map((item) => item.binding)).toEqual([
      { kind: 'metric', entity: 'room_booking', op: 'count' },
      { kind: 'metric', entity: 'room', op: 'count' },
    ]);
    expect(scene.nodes.find((item) => item.id === 'overview-heading')?.text).toBe(
      'Book the right room',
    );
  });

  it('uses the same starting design when the data model is empty', () => {
    const plain = createDesignSceneArtifact('project-1', 'snapshot-1', { productName: 'X' });
    const empty = createDesignSceneArtifact('project-1', 'snapshot-1', {
      productName: 'X',
      dataModel: { entities: [] },
    });
    expect(empty).toEqual(plain);
  });

  it('reads a data model off a System payload and ignores anything malformed', () => {
    expect(dataModelFromSystemPayload({ dataModel: model })).toEqual(model);
    expect(
      dataModelFromSystemPayload({ dataModel: { entities: [{ name: 'x' }] } }),
    ).toBeUndefined();
    expect(dataModelFromSystemPayload({})).toBeUndefined();
    expect(dataModelFromSystemPayload(null)).toBeUndefined();
  });
});
