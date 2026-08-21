import { describe, expect, it } from 'vitest';
import { createProductPrototypeArtifact, validateProductPrototype } from '../src';

const product = () => ({
  projectId: 'project-1',
  upstreamDesignSnapshotId: 'snapshot-design-1',
  screens: [
    {
      id: 'screen-home',
      route: '/',
      title: 'Home',
      nodeIds: [],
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
  capabilities: ['navigation'],
});

describe('product-prototype.v1 domain', () => {
  it('creates a deterministic bounded seed and accepts forward references', () => {
    expect(createProductPrototypeArtifact('project-1', 'snapshot-design-1')).toEqual(
      createProductPrototypeArtifact('project-1', 'snapshot-design-1'),
    );
    expect(validateProductPrototype(product(), 'project-1')).toMatchObject({
      ok: true,
      value: { initialScreenId: 'screen-home' },
    });
  });

  it('rejects undeclared state and nested executable constructs', () => {
    expect(
      validateProductPrototype(
        {
          ...product(),
          screens: [
            {
              ...product().screens[0],
              actions: [{ type: 'setState', key: 'missing', value: true }],
            },
            product().screens[1],
          ],
        },
        'project-1',
      ),
    ).toMatchObject({ ok: false, error: { code: 'UNDECLARED_STATE' } });
    expect(
      validateProductPrototype(
        { ...product(), mockData: { response: { script: 'eval("bad")' } } },
        'project-1',
      ),
    ).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED_CONSTRUCT' } });
  });
});

describe('the checks a prototype offers', () => {
  it('defines every package script the product runs against it', () => {
    // "Run checks" asks the sandbox for `typecheck`, and the sandbox refuses a
    // script the prototype does not define. A prototype generated without one
    // could never pass a check the product offers on every one of them.
    const bundle = createProductPrototypeArtifact('project-1', 'snapshot-design-1').source;
    // A prototype without a source bundle has no checks to offer at all.
    expect(bundle).toBeDefined();
    if (bundle === undefined) return;
    for (const script of ['typecheck', 'test', 'build', 'dev', 'preview'])
      expect(Object.keys(bundle.scripts)).toContain(script);
    expect(bundle.scripts.typecheck).toBe('tsc --noEmit');

    const manifest = JSON.parse(
      bundle.files.find((file) => file.path === 'package.json')?.content ?? '{}',
    ) as { readonly scripts?: Readonly<Record<string, string>> };
    // The manifest the sandbox actually reads has to agree with the bundle.
    expect(manifest.scripts).toMatchObject(bundle.scripts);
  });
});
