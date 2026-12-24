import { lifecycleApp, type LifecycleApp } from './lifecycle-app';

const all = ['list', 'read', 'create', 'update', 'delete'];
const traceIds = ['core-use-cases'];

/**
 * Every rule that groups rows, over fields that may be left empty, and ranges without an
 * `ordered` rule, one of them with whole numbers and its end declared first.
 */
export const optionalScopeApp = (): LifecycleApp => {
  const base = lifecycleApp('lendwell');
  return {
    ...base,
    id: 'optional-scope',
    architecture: {
      ...base.architecture,
      dataModel: {
        entities: [
          ...base.architecture.dataModel!.entities,
          {
            name: 'visit',
            plural: 'visits',
            label: 'Visit',
            description: 'A stay at a place.',
            operations: all,
            traceIds,
            fields: [
              { name: 'place', label: 'Place', type: 'text', required: false, maxLength: 40 },
              { name: 'starts_on', label: 'Starts on', type: 'date', required: true },
              { name: 'ends_on', label: 'Ends on', type: 'date', required: true },
            ],
            invariants: [
              {
                kind: 'no-overlap',
                id: 'free',
                start: 'starts_on',
                end: 'ends_on',
                scope: ['place'],
                message: 'The place is taken.',
              },
            ],
          },
          {
            name: 'desk_pass',
            plural: 'desk_passes',
            label: 'Desk pass',
            description: 'One pass.',
            operations: all,
            traceIds,
            fields: [
              {
                name: 'member_id',
                label: 'Member',
                type: 'reference',
                required: false,
                references: 'member',
                onDelete: 'cascade',
              },
              { name: 'zone', label: 'Zone', type: 'text', required: false },
              { name: 'remark', label: 'Remark', type: 'text', required: false },
              { name: 'grade', label: 'Grade', type: 'integer', required: true, min: 1, max: 3 },
            ],
            invariants: [
              {
                kind: 'unique-together',
                id: 'once',
                fields: ['member_id', 'zone', 'grade'],
                message: 'This pass exists already.',
              },
            ],
          },
          {
            name: 'shelf',
            plural: 'shelves',
            label: 'Shelf',
            description: 'Numbers kept for one use.',
            operations: all,
            traceIds,
            fields: [
              { name: 'last_no', label: 'Last number', type: 'integer', required: true, max: 900 },
              { name: 'first_no', label: 'First number', type: 'integer', required: true, min: 0 },
            ],
            invariants: [
              {
                kind: 'no-overlap',
                id: 'apart',
                start: 'first_no',
                end: 'last_no',
                scope: [],
                message: 'These numbers are in use.',
              },
            ],
          },
        ],
      } as NonNullable<LifecycleApp['architecture']['dataModel']>,
    },
  };
};
