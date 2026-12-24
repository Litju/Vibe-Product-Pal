import { describe, expect, it } from 'vitest';
import type { SystemDataModel } from '@vibeproductpal/domain';
import {
  appPreviewUrl,
  checkPlanFor,
  accessRows,
  dataModelRows,
  describeField,
  isFullStackProduct,
  notBuiltLines,
  planStatusFor,
  verificationHeadline,
  FULLSTACK_PROFILE,
} from '../../src/product/studio/app-status';

const model = {
  entities: [
    {
      name: 'room',
      plural: 'rooms',
      label: 'Room',
      description: 'A bookable room.',
      operations: ['list', 'read', 'create', 'update', 'delete'],
      brainstormRefs: [],
      invariants: [],
      fields: [{ name: 'name', label: 'Name', type: 'text', required: true, maxLength: 60 }],
    },
    {
      name: 'booking',
      plural: 'bookings',
      label: 'Booking',
      description: '',
      operations: ['list', 'read', 'create', 'update', 'delete'],
      brainstormRefs: [],
      fields: [
        { name: 'room_id', label: 'Room', type: 'reference', required: true, references: 'room' },
        { name: 'seats', label: 'Seats', type: 'integer', required: true, min: 1, max: 10 },
        {
          name: 'status',
          label: 'Status',
          type: 'enum',
          required: true,
          values: ['open', 'closed'],
          defaultValue: 'open',
        },
      ],
      invariants: [
        {
          kind: 'transitions',
          id: 'flow',
          field: 'status',
          initial: 'open',
          allowed: [{ from: 'open', to: 'closed' }],
          message: 'Bookings close once and stay closed.',
        },
        {
          kind: 'ordered',
          id: 'order',
          left: 'seats',
          right: 'seats',
          message: 'Order matters.',
        },
      ],
    },
  ],
} as unknown as SystemDataModel;

describe('app profile detection', () => {
  it('reads the full-stack profile from the spec, or from package.json when the spec has none', () => {
    expect(isFullStackProduct({ implementation: { profile: FULLSTACK_PROFILE } } as never)).toBe(
      true,
    );
    const manifest = {
      path: 'package.json',
      content: JSON.stringify({ vpp: { profile: FULLSTACK_PROFILE } }),
    };
    expect(isFullStackProduct({ source: { files: [manifest] } } as never)).toBe(true);
  });

  it('treats a V1 product, an unreadable manifest, and no artifact as not full-stack', () => {
    expect(isFullStackProduct({ implementation: undefined, source: { files: [] } } as never)).toBe(
      false,
    );
    expect(
      isFullStackProduct({ source: { files: [{ path: 'package.json', content: '{' }] } } as never),
    ).toBe(false);
    expect(isFullStackProduct(null)).toBe(false);
  });
});

describe('preview address', () => {
  it('accepts the loopback address the sandbox binds and any https address', () => {
    expect(appPreviewUrl('http://127.0.0.1:4321')).toBe('http://127.0.0.1:4321/');
    expect(appPreviewUrl('https://app.example.com/')).toBe('https://app.example.com/');
  });

  it('refuses every other address, so no other origin is ever framed', () => {
    for (const value of [
      'http://10.0.0.5:4321',
      'http://localhost:4321',
      'http://127.0.0.1',
      'http://user:pass@127.0.0.1:4321',
      'https://user@app.example.com',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'not a url',
      42,
      undefined,
    ])
      expect(appPreviewUrl(value)).toBeNull();
  });
});

describe('plan status', () => {
  const implementation = {
    upstream: {
      brainstormSnapshotId: 'b',
      systemSnapshotId: 'system-1',
      designSnapshotId: 'design-1',
    },
  } as never;

  it('is behind when the accepted System or Design moved on, and names which', () => {
    const project = {
      arenas: {
        System: { currentAcceptedSnapshotId: 'system-2' },
        Design: { currentAcceptedSnapshotId: 'design-1' },
      },
    } as never;
    expect(planStatusFor(implementation, project)).toEqual({ behind: true, arenas: ['System'] });
  });

  it('is current when both snapshots match, and never behind a V1 product', () => {
    const project = {
      arenas: {
        System: { currentAcceptedSnapshotId: 'system-1' },
        Design: { currentAcceptedSnapshotId: 'design-1' },
      },
    } as never;
    expect(planStatusFor(implementation, project)).toEqual({ behind: false, arenas: [] });
    expect(planStatusFor(undefined, project)).toEqual({ behind: false, arenas: [] });
  });
});

describe('checks', () => {
  it('runs install, typecheck, test and build for a full-stack app, locking only without a lockfile', () => {
    expect(checkPlanFor('app', ['package.json']).steps.map((step) => step.task)).toEqual([
      'lock_dependencies',
      'install_dependencies',
      'typecheck',
      'test',
      'build',
      'requirements',
    ]);
    expect(
      checkPlanFor('app', ['package.json', 'pnpm-lock.yaml']).steps.map((step) => step.task),
    ).toEqual(['install_dependencies', 'typecheck', 'test', 'build', 'requirements']);
  });

  it('keeps the V1 steps and says only that types were checked', () => {
    const plan = checkPlanFor('v1', ['package.json']);
    expect(plan.checkProfile).toBe('types');
    expect(plan.steps.map((step) => step.label)).toEqual([
      'Dependencies locked',
      'Dependencies installed',
      'Types checked',
    ]);
    expect(verificationHeadline('passed', plan.checkProfile, 0)).toBe('Types checked');
  });

  it('says all checks passed only for a full-stack app, and names failures by count', () => {
    expect(verificationHeadline('passed', 'app', 0)).toBe(
      'Checks passed · requirements not verified',
    );
    const some = { total: 14, passed: 12, unproven: ['a', 'b'], basis: 'evaluator' as const };
    // What the app's own tests say is a claim, however good it looks.
    expect(
      verificationHeadline('passed', 'app', 0, { ...some, passed: 14, basis: 'app-claim' }),
    ).toBe('Checks passed · requirements not verified');
    expect(verificationHeadline('passed', 'app', 0, { ...some, passed: 14 })).toBe(
      'All checks passed',
    );
    expect(verificationHeadline('passed', 'app', 0, some)).toBe(
      'Checks passed · 12 of 14 requirements verified',
    );
    expect(verificationHeadline('passed', 'app', 0, null, true)).toBe(
      'Checks passed for the earlier plan',
    );
    expect(verificationHeadline('failed', 'app', 1)).toBe('1 problem');
    expect(verificationHeadline('failed', 'app', 3)).toBe('3 problems');
    expect(verificationHeadline('failed', 'app', 0)).toBe('Checks failed');
    expect(verificationHeadline('stale', 'app', 0)).toBe('Checks stale');
  });
});

describe('data model in plain words', () => {
  it('describes a field by its type, its requirement and its limits', () => {
    expect(describeField(model.entities[0]!.fields[0]!, model)).toBe(
      'Name: text, required, up to 60 characters.',
    );
    expect(describeField(model.entities[1]!.fields[1]!, model)).toBe(
      'Seats: whole number, required, from 1 to 10.',
    );
    expect(describeField(model.entities[1]!.fields[0]!, model)).toBe(
      'Room: an item from Room, required.',
    );
    expect(describeField(model.entities[1]!.fields[2]!, model)).toBe(
      'Status: one of open, closed, required, starts as open.',
    );
  });

  it('gives every rule in words, followed by the message its author wrote', () => {
    const rows = dataModelRows(model);
    expect(rows[1]!.rules[0]!).toBe(
      'Status moves only along these steps: open → closed. A new one starts as open. Rule message: "Bookings close once and stay closed."',
    );
    expect(rows[1]!.rules[1]!).toMatch(
      /^Seats must come before Seats\. Rule message: "Order matters\."$/,
    );
    expect(rows[0]!.description).toBe('A bookable room.');
  });

  it('says who may do what, in the words of the roles', () => {
    expect(accessRows(model)).toEqual([]);
    const [room] = model.entities;
    const rows = accessRows({
      entities: [{ ...room!, operations: ['list', 'update'] }],
      access: {
        roles: [
          { name: 'admin', label: 'Administrator' },
          { name: 'member', label: 'Member' },
        ],
        entities: [
          {
            entity: room!.name,
            allow: { list: ['admin', 'member'], update: ['admin', 'member'] },
            ownRows: { roles: ['member'], operations: ['update'] },
            guards: [
              { id: 'g', field: 'state', values: ['closed'], roles: ['admin'], message: 'No.' },
            ],
          },
        ],
        brainstormRefs: [],
      },
    });
    expect(rows).toEqual([
      {
        entity: room!.label,
        rules: [
          'May see the list: Administrator, Member.',
          'May change: Administrator, Member.',
          'Member: only what they added themselves (update).',
          'Only Administrator may set state to closed, or change a row that has it.',
        ],
      },
    ]);
  });

  it('lists gaps as the reasons they were recorded with', () => {
    expect(notBuiltLines([{ reason: 'Authentication is not generated.' }])).toEqual([
      'Authentication is not generated.',
    ]);
    expect(notBuiltLines(undefined)).toEqual([]);
  });
});
