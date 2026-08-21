import { describe, expect, it } from 'vitest';
import { parseProductPrototypeArtifact } from '../src';

const product = () => ({
  projectId: 'project-1',
  upstreamDesignSnapshotId: 'snapshot-design-1',
  screens: [
    {
      id: 'screen-home',
      route: '/',
      title: 'Home',
      nodeIds: ['node-root'],
      actions: [{ type: 'navigate' as const, screenId: 'screen-settings' }],
    },
    {
      id: 'screen-settings',
      route: '/settings',
      title: 'Settings',
      nodeIds: [],
      actions: [{ type: 'setState' as const, key: 'name', value: 'Ari' }],
    },
  ],
  initialScreenId: 'screen-home',
  state: { name: '' },
  mockData: { greeting: 'Hello' },
  capabilities: ['navigation', 'local-state'],
});

describe('product-prototype.v1 contract', () => {
  it('accepts forward navigation and declared state actions', () => {
    expect(parseProductPrototypeArtifact(product())).toMatchObject({
      ok: true,
      value: { initialScreenId: 'screen-home' },
    });
  });

  it('rejects undeclared state, unknown action fields, and nested executable source', () => {
    expect(
      parseProductPrototypeArtifact({
        ...product(),
        screens: [
          { ...product().screens[0], actions: [{ type: 'setState', key: 'missing', value: true }] },
          product().screens[1],
        ],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
    expect(
      parseProductPrototypeArtifact({
        ...product(),
        screens: [
          { ...product().screens[0], actions: [{ type: 'noop', source: 'eval()' }] },
          product().screens[1],
        ],
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNKNOWN_FIELD' } });
    expect(
      parseProductPrototypeArtifact({
        ...product(),
        state: { nested: { script: 'fetch("https://example.com")' } },
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
  });

  it('rejects unknown artifact fields and dangling navigation', () => {
    expect(parseProductPrototypeArtifact({ ...product(), debug: true })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_FIELD' },
    });
    expect(
      parseProductPrototypeArtifact({
        ...product(),
        screens: [
          { ...product().screens[0], actions: [{ type: 'navigate', screenId: 'missing' }] },
          product().screens[1],
        ],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
  });
});
