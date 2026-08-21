import { describe, expect, it } from 'vitest';
import { ProductRuntimeService } from '../src';
import type { ProductPrototypeArtifactV1 } from '@vibeproductpal/domain';

const artifact = (): ProductPrototypeArtifactV1 => ({
  projectId: 'project-1',
  upstreamDesignSnapshotId: 'snapshot-design-1',
  screens: [
    {
      id: 'screen-home',
      route: '/',
      title: 'Home',
      nodeIds: [],
      actions: [
        { type: 'navigate', screenId: 'screen-settings' },
        { type: 'setState', key: 'name', value: 'Ari' },
        { type: 'submitInput', key: 'name' },
      ],
    },
    {
      id: 'screen-settings',
      route: '/settings',
      title: 'Settings',
      nodeIds: [],
      actions: [{ type: 'noop' }],
    },
  ],
  initialScreenId: 'screen-home',
  state: { name: '' },
  mockData: { greeting: 'Hello' },
  capabilities: ['navigation', 'local-state', 'mock-data'],
});

describe('ProductRuntimeService', () => {
  it('interprets navigation, state, input, and rebuild deterministically', () => {
    const runtime = new ProductRuntimeService(artifact());
    expect(
      runtime.dispatch({ type: 'action', action: { type: 'setState', key: 'name', value: 'Ari' } }),
    ).toMatchObject({ ok: true, view: { state: { name: 'Ari' } } });
    expect(
      runtime.dispatch({
        type: 'action',
        action: { type: 'navigate', screenId: 'screen-settings' },
      }),
    ).toMatchObject({ ok: true, view: { screenId: 'screen-settings' } });
    expect(
      runtime.dispatch({ type: 'action', action: { type: 'navigate', screenId: 'screen-home' } }),
    ).toMatchObject({ ok: true });
    expect(runtime.dispatch({ type: 'input', key: 'name', value: 'New value' })).toMatchObject({
      ok: true,
      view: { state: { name: 'New value' } },
    });
    expect(runtime.dispatch({ type: 'rebuild' })).toMatchObject({
      ok: true,
      view: { screenId: 'screen-home', state: { name: '' }, eventLog: [] },
    });
  });

  it('returns typed non-mutating failures for unknown state, screens, and constructs', () => {
    const runtime = new ProductRuntimeService(artifact());
    const before = runtime.getView();
    expect(
      runtime.dispatch({
        type: 'action',
        action: { type: 'setState', key: 'missing', value: true },
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNDECLARED_STATE' } });
    expect(
      runtime.dispatch({ type: 'action', action: { type: 'navigate', screenId: 'missing' } }),
    ).toMatchObject({ ok: false, error: { code: 'SCREEN_NOT_FOUND' } });
    expect(runtime.dispatch({ type: 'unsupported' } as never)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ACTION' },
    });
    const unsafe = runtime.dispatch({
      type: 'input',
      key: 'name',
      value: { fn: 'eval()' },
    } as never);
    expect(unsafe).toMatchObject({
      ok: false,
      error: { code: 'UNSUPPORTED_CONSTRUCT' },
    });
    if (!unsafe.ok)
      expect(unsafe.view.eventLog.at(-1)).toMatchObject({
        type: 'runtime.error',
        detail: { code: 'UNSUPPORTED_CONSTRUCT' },
      });
    expect(runtime.getView().state).toEqual(before.state);
    expect(
      runtime.dispatch({ type: 'input', key: 'toString', value: 'unsafe' } as never),
    ).toMatchObject({
      ok: false,
      error: { code: 'UNDECLARED_STATE' },
    });
  });
});
