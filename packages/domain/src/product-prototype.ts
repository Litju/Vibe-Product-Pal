import { isJsonValue, type JsonValue } from './model';
import type { DesignSceneArtifactV1 } from './design-scene';
import { isImplementationSpec, type ImplementationSpecV1 } from './implementation-spec';
import { buildFullstackSource } from './fullstack/build';

export interface ProductSourceFileV1 {
  readonly path: string;
  readonly language:
    | 'typescript'
    | 'tsx'
    | 'css'
    | 'html'
    | 'json'
    | 'markdown'
    | 'sql'
    | 'yaml'
    | 'text';
  readonly content: string;
  readonly origin: 'materialized' | 'manual' | 'product-pal-approved';
}
export interface ProductSourceBundleV1 {
  readonly packageName: string;
  readonly entrypoint: string;
  readonly revision: number;
  readonly files: readonly ProductSourceFileV1[];
  readonly scripts: Readonly<Record<string, string>>;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
}

export type ProductActionV1 =
  | { readonly type: 'navigate'; readonly screenId: string }
  | { readonly type: 'setState'; readonly key: string; readonly value: JsonValue }
  | { readonly type: 'submitInput'; readonly key: string }
  | { readonly type: 'noop' };
export interface ProductPrototypeScreenV1 {
  readonly id: string;
  readonly route: string;
  readonly title: string;
  readonly nodeIds: readonly string[];
  readonly actions: readonly ProductActionV1[];
}
export interface ProductPrototypeArtifactV1 {
  readonly projectId: string;
  readonly upstreamDesignSnapshotId: string;
  readonly screens: readonly ProductPrototypeScreenV1[];
  readonly initialScreenId: string;
  readonly state: Readonly<Record<string, JsonValue>>;
  readonly mockData: Readonly<Record<string, JsonValue>>;
  readonly capabilities: readonly string[];
  readonly source?: ProductSourceBundleV1;
  /** The contract the source was generated from; absent on frontend-only V1 products. */
  readonly implementation?: ImplementationSpecV1;
}
export interface ProductPrototypeError {
  readonly code:
    | 'PROJECT_MISMATCH'
    | 'INVALID_VALUE'
    | 'DUPLICATE_ID'
    | 'DANGLING_REFERENCE'
    | 'UNDECLARED_STATE'
    | 'UNSUPPORTED_CONSTRUCT';
  readonly path: string;
  readonly message: string;
}
export type ProductPrototypeResult =
  | { readonly ok: true; readonly value: ProductPrototypeArtifactV1 }
  | { readonly ok: false; readonly error: ProductPrototypeError };
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const text = (value: unknown): value is string => typeof value === 'string';
const key = (value: unknown): value is string =>
  text(value) &&
  value.trim() !== '' &&
  !value.includes('..') &&
  !value.includes('(') &&
  !value.includes(')') &&
  !['__proto__', 'constructor', 'prototype'].includes(value);
const sourcePath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 180 &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  !/^[A-Za-z]:/u.test(value) &&
  !/[\u0000-\u001f\u007f]/u.test(value) &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const exactKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.getOwnPropertySymbols(value).length === 0 &&
  Object.keys(value).every((name) => allowed.includes(name));
const fail = (
  code: ProductPrototypeError['code'],
  path: string,
  message: string,
): ProductPrototypeResult => ({ ok: false, error: { code, path, message } });
export const containsExecutableSource = (value: unknown, seen = new WeakSet<object>()): boolean => {
  if (typeof value === 'string')
    return /\b(eval|new\s+Function|process|require|import\s*\(|fetch\s*\(|shell|filesystem|fs\.)\b/i.test(
      value,
    );
  if (value === null || typeof value !== 'object' || seen.has(value)) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return true;
  seen.add(value);
  return Array.isArray(value)
    ? value.some((item) => containsExecutableSource(item, seen))
    : Object.values(value).some((item) => containsExecutableSource(item, seen));
};
const validAction = (value: unknown): value is ProductActionV1 => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const action = value as Record<string, unknown>;
  if (action.type === 'noop') return exactKeys(action, ['type']);
  if (action.type === 'navigate')
    return exactKeys(action, ['type', 'screenId']) && id(action.screenId);
  if (action.type === 'setState')
    return (
      exactKeys(action, ['type', 'key', 'value']) &&
      key(action.key) &&
      isJsonValue(action.value) &&
      !containsExecutableSource(action.value)
    );
  if (action.type === 'submitInput') return exactKeys(action, ['type', 'key']) && key(action.key);
  return false;
};
const validSource = (value: unknown): value is ProductSourceBundleV1 => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as Partial<ProductSourceBundleV1>;
  if (
    !text(source.packageName) ||
    !sourcePath(source.entrypoint) ||
    !Number.isSafeInteger(source.revision) ||
    (source.revision ?? 0) < 1 ||
    !Array.isArray(source.files)
  )
    return false;
  const paths = new Set<string>();
  for (const file of source.files) {
    if (
      file === null ||
      typeof file !== 'object' ||
      !sourcePath(file.path) ||
      paths.has(file.path) ||
      !['typescript', 'tsx', 'css', 'html', 'json', 'markdown', 'sql', 'yaml', 'text'].includes(
        file.language,
      ) ||
      !text(file.content) ||
      !['materialized', 'manual', 'product-pal-approved'].includes(file.origin)
    )
      return false;
    paths.add(file.path);
  }
  const stringRecord = (candidate: unknown): candidate is Readonly<Record<string, string>> =>
    candidate !== null &&
    typeof candidate === 'object' &&
    !Array.isArray(candidate) &&
    Object.values(candidate).every(text);
  return (
    paths.has(source.entrypoint) &&
    stringRecord(source.scripts) &&
    stringRecord(source.dependencies) &&
    stringRecord(source.devDependencies)
  );
};
export const createProductPrototypeArtifact = (
  projectId: string,
  upstreamDesignSnapshotId: string,
  design?: DesignSceneArtifactV1,
): ProductPrototypeArtifactV1 =>
  Object.freeze({
    projectId,
    upstreamDesignSnapshotId,
    screens: Object.freeze(
      (
        design?.screens ?? [
          { id: 'screen-home', name: 'Home', route: '/', rootNodeId: 'node-home-root' },
        ]
      ).map((screen) => ({
        id: screen.id,
        route: screen.route,
        title: screen.name,
        nodeIds: design?.nodes
          .filter((node) => node.screenId === screen.id)
          .map((node) => node.id) ?? [screen.rootNodeId],
        actions: design?.nodes
          .filter((node) => node.screenId === screen.id && node.action !== undefined)
          .map((node) =>
            node.action?.type === 'navigate'
              ? ({ type: 'navigate', screenId: node.action.targetScreenId } as const)
              : ({ type: 'noop' } as const),
          ) ?? [{ type: 'noop' as const }],
      })),
    ),
    initialScreenId: design?.screens[0]?.id ?? 'screen-home',
    state: Object.freeze({}),
    mockData: Object.freeze({}),
    capabilities: Object.freeze([
      'navigation',
      'local-state',
      'source-editing',
      'live-preview',
      'standalone-export',
    ]),
    source: createProductSourceBundle(projectId, design),
  } as ProductPrototypeArtifactV1);
export const createProductPrototypeFromDesign = createProductPrototypeArtifact;

/** A Product whose source is the full-stack repository its accepted upstream describes. */
export const createFullstackProductArtifact = (
  spec: ImplementationSpecV1,
  design: DesignSceneArtifactV1,
): ProductPrototypeArtifactV1 => {
  const built = buildFullstackSource(spec, design);
  const shell = createProductPrototypeArtifact(
    spec.projectId,
    spec.upstream.designSnapshotId,
    design,
  );
  return Object.freeze({
    ...shell,
    capabilities: Object.freeze([...shell.capabilities, 'http-api', 'database', 'migrations']),
    source: built.source,
    implementation: built.spec,
  });
};

export const createProductSourceBundle = (
  projectId: string,
  design?: DesignSceneArtifactV1,
): ProductSourceBundleV1 => {
  const productModel = {
    screens: design?.screens ?? [
      { id: 'screen-home', name: 'Home', route: '/', rootNodeId: 'node-home-root' },
    ],
    nodes: design?.nodes ?? [
      {
        id: 'node-home-root',
        screenId: 'screen-home',
        parentId: null,
        order: 0,
        kind: 'Screen',
        x: 0,
        y: 0,
        width: 1024,
        height: 768,
        backgroundColor: '#0d0f11',
      },
    ],
  };
  const packageJson =
    JSON.stringify(
      {
        name: `vpp-export-${projectId
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, '-')
          .slice(0, 36)}`,
        private: true,
        version: '1.0.0',
        type: 'module',
        packageManager: 'pnpm@9.15.4',
        engines: { node: '>=24' },
        scripts: {
          dev: 'vite',
          // The product offers "run checks" on this prototype, so the prototype
          // has to define the check it is offering. Without it the sandbox has
          // no script to run and the action can only ever fail.
          typecheck: 'tsc --noEmit',
          build: 'tsc --noEmit && vite build',
          test: 'vitest run',
          preview: 'vite preview --host 127.0.0.1',
        },
        dependencies: { react: '19.2.0', 'react-dom': '19.2.0' },
        devDependencies: {
          '@types/react': '19.2.2',
          '@types/react-dom': '19.2.2',
          '@vitejs/plugin-react': '5.1.1',
          typescript: '5.9.3',
          vite: '7.2.2',
          vitest: '4.0.14',
        },
      },
      null,
      2,
    ) + '\n';
  const productTs = `export interface ProductScreen { id: string; name: string; route: string; rootNodeId: string }\nexport interface ProductNode { id: string; screenId: string; parentId: string | null; order: number; kind: string; x: number; y: number; width: number; height: number; label?: string; text?: string; color?: string; backgroundColor?: string; fontSize?: number; fontWeight?: number; textAlign?: 'left' | 'center' | 'right'; borderRadius?: number; opacity?: number; layout?: 'free' | 'row' | 'column'; gap?: number; padding?: number; componentKey?: string; locked?: boolean; visible?: boolean; action?: { type: string; targetScreenId?: string; key?: string; value?: unknown } }\nexport interface ProductModel { screens: ProductScreen[]; nodes: ProductNode[] }\nexport const product = ${JSON.stringify(productModel, null, 2)} as unknown as ProductModel;\n`;
  const appTsx = `import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { product, type ProductNode } from './product';

const ordered = (nodes: ProductNode[]) => [...nodes].sort((a, b) => a.order - b.order);

export default function App() {
  const [screenId, setScreenId] = useState(product.screens[0]?.id ?? '');
  const screen = product.screens.find((item) => item.id === screenId) ?? product.screens[0];
  const visible = product.nodes.filter((node) => node.screenId === screen?.id && node.visible !== false);
  const root = visible.find((node) => node.id === screen?.rootNodeId);
  const children = useMemo(() => {
    const grouped = new Map<string, ProductNode[]>();
    for (const node of visible) {
      if (node.parentId === null) continue;
      grouped.set(node.parentId, [...(grouped.get(node.parentId) ?? []), node]);
    }
    return grouped;
  }, [visible]);

  const renderNode = (node: ProductNode, parentLayout: ProductNode['layout']): ReactNode => {
    const inFlow = parentLayout === 'row' || parentLayout === 'column';
    const style: CSSProperties = {
      position: inFlow ? 'relative' : 'absolute',
      left: inFlow ? undefined : node.x,
      top: inFlow ? undefined : node.y,
      width: node.width,
      height: node.height,
      color: node.color,
      background: node.backgroundColor,
      fontSize: node.fontSize,
      fontWeight: node.fontWeight,
      textAlign: node.textAlign,
      borderRadius: node.borderRadius,
      opacity: node.opacity,
      padding: node.padding,
      gap: node.gap,
      display: node.layout === 'row' || node.layout === 'column' ? 'flex' : undefined,
      flexDirection: node.layout === 'row' ? 'row' : node.layout === 'column' ? 'column' : undefined,
    };
    const descendants = ordered(children.get(node.id) ?? []).map((child) =>
      renderNode(child, node.layout),
    );
    if (node.kind === 'Button')
      return <button key={node.id} className="product-node" style={style} onClick={() => {
        if (node.action?.type === 'navigate' && node.action.targetScreenId)
          setScreenId(node.action.targetScreenId);
      }}>{node.text ?? node.kind}{descendants}</button>;
    return <div key={node.id} className={'product-node product-node--' + node.kind.toLowerCase()} style={style}>
      {node.text ?? (node.kind === 'Image' ? 'Image' : '')}{descendants}
    </div>;
  };

  return <main className="app-shell" style={{ background: root?.backgroundColor }}>
    {ordered(children.get(root?.id ?? '') ?? []).map((node) => renderNode(node, root?.layout))}
  </main>;
}
`;
  const files: ProductSourceFileV1[] = [
    { path: 'package.json', language: 'json', content: packageJson, origin: 'materialized' },
    {
      path: 'index.html',
      language: 'html',
      content:
        '<!doctype html>\n<html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width,initial-scale=1.0" /><title>VPP Product</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n',
      origin: 'materialized',
    },
    {
      path: 'tsconfig.json',
      language: 'json',
      content:
        JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              useDefineForClassFields: true,
              lib: ['ES2022', 'DOM', 'DOM.Iterable'],
              allowJs: false,
              skipLibCheck: true,
              esModuleInterop: true,
              allowSyntheticDefaultImports: true,
              strict: true,
              forceConsistentCasingInFileNames: true,
              module: 'ESNext',
              moduleResolution: 'Bundler',
              resolveJsonModule: true,
              isolatedModules: true,
              noEmit: true,
              jsx: 'react-jsx',
            },
            include: ['src'],
          },
          null,
          2,
        ) + '\n',
      origin: 'materialized',
    },
    {
      path: 'vite.config.ts',
      language: 'typescript',
      content:
        "import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nexport default defineConfig({ plugins: [react()] });\n",
      origin: 'materialized',
    },
    {
      path: 'src/main.tsx',
      language: 'tsx',
      content:
        "import { StrictMode } from 'react';\nimport { createRoot } from 'react-dom/client';\nimport App from './App';\nimport './styles.css';\ncreateRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);\n",
      origin: 'materialized',
    },
    { path: 'src/App.tsx', language: 'tsx', content: appTsx, origin: 'materialized' },
    { path: 'src/product.ts', language: 'typescript', content: productTs, origin: 'materialized' },
    {
      path: 'src/styles.css',
      language: 'css',
      content:
        ':root{font-family:Inter,system-ui,sans-serif;color:#e7e9ea;background:#0d0f11}*{box-sizing:border-box}body{margin:0;min-width:320px;min-height:100vh}.app-shell{position:relative;width:1024px;height:768px;min-height:100vh;overflow:hidden}.product-node{position:absolute;overflow:hidden;border:0;padding:0;text-align:left}.product-node--button{cursor:pointer}\n',
      origin: 'materialized',
    },
    {
      path: 'tests/product.test.ts',
      language: 'typescript',
      content:
        "import { describe, expect, it } from 'vitest';\nimport { product } from '../src/product';\ndescribe('materialized product', () => { it('has a resolvable initial screen', () => { expect(product.screens.length).toBeGreaterThan(0); expect(product.nodes.some((node) => node.id === product.screens[0]?.rootNodeId)).toBe(true); }); });\n",
      origin: 'materialized',
    },
    {
      path: '.gitignore',
      language: 'markdown',
      content: 'node_modules/\ndist/\n*.tsbuildinfo\n',
      origin: 'materialized',
    },
    {
      path: 'README.md',
      language: 'markdown',
      content:
        '# Exported VibeProductPal application\n\nThis is a standalone React + TypeScript application. It does not require VibeProductPal.\n\n```sh\npnpm install\npnpm test\npnpm build\npnpm dev\n```\n',
      origin: 'materialized',
    },
  ];
  return {
    packageName: JSON.parse(packageJson).name as string,
    entrypoint: 'src/main.tsx',
    revision: 1,
    files,
    scripts: {
      dev: 'vite',
      typecheck: 'tsc --noEmit',
      build: 'tsc --noEmit && vite build',
      test: 'vitest run',
      preview: 'vite preview --host 127.0.0.1',
    },
    dependencies: { react: '^19.2.0', 'react-dom': '^19.2.0' },
    devDependencies: {
      '@types/react': '^19.2.0',
      '@types/react-dom': '^19.2.0',
      '@vitejs/plugin-react': '^5.1.0',
      typescript: '^5.9.0',
      vite: '^7.2.0',
      vitest: '^4.0.0',
    },
  };
};
export const validateProductPrototype = (
  value: unknown,
  expectedProjectId?: string,
): ProductPrototypeResult => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return fail('INVALID_VALUE', '$', 'Product prototype must be a plain object.');
  const product = value as Partial<ProductPrototypeArtifactV1>;
  if (
    !id(product.projectId) ||
    !id(product.upstreamDesignSnapshotId) ||
    !Array.isArray(product.screens) ||
    !id(product.initialScreenId) ||
    product.state === null ||
    typeof product.state !== 'object' ||
    Array.isArray(product.state) ||
    !isJsonValue(product.state) ||
    product.mockData === null ||
    typeof product.mockData !== 'object' ||
    Array.isArray(product.mockData) ||
    !isJsonValue(product.mockData) ||
    !Array.isArray(product.capabilities) ||
    !product.capabilities.every(text) ||
    (product.source !== undefined && !validSource(product.source)) ||
    (product.implementation !== undefined &&
      (!isImplementationSpec(product.implementation) ||
        product.implementation.projectId !== product.projectId))
  )
    return fail('INVALID_VALUE', '$', 'Product prototype identity and collections are invalid.');
  if (expectedProjectId !== undefined && product.projectId !== expectedProjectId)
    return fail('PROJECT_MISMATCH', 'projectId', 'The prototype belongs to another project.');
  if (containsExecutableSource(product.state))
    return fail('UNSUPPORTED_CONSTRUCT', 'state', 'Only finite JSON data values are allowed.');
  if (containsExecutableSource(product.mockData))
    return fail('UNSUPPORTED_CONSTRUCT', 'mockData', 'Only finite JSON data values are allowed.');
  for (const [name, values] of [
    ['state', product.state],
    ['mockData', product.mockData],
  ] as const)
    for (const [path, item] of Object.entries(values)) {
      if (!key(path))
        return fail(
          'UNSUPPORTED_CONSTRUCT',
          `${name}.${path}`,
          'Only bounded data paths are allowed.',
        );
      if (!isJsonValue(item) || containsExecutableSource(item))
        return fail(
          'UNSUPPORTED_CONSTRUCT',
          `${name}.${path}`,
          'Only finite JSON data values are allowed.',
        );
    }
  const screens = new Set<string>();
  for (const [index, screen] of product.screens.entries()) {
    if (
      !id(screen?.id) ||
      !text(screen.route) ||
      !text(screen.title) ||
      !Array.isArray(screen.nodeIds) ||
      !screen.nodeIds.every(id) ||
      !Array.isArray(screen.actions) ||
      !screen.actions.every(validAction)
    )
      return fail('INVALID_VALUE', `screens[${index}]`, 'Product screen is invalid.');
    if (screens.has(screen.id))
      return fail('DUPLICATE_ID', `screens[${index}].id`, 'Screen IDs must be unique.');
    screens.add(screen.id);
  }
  for (const [index, screen] of product.screens.entries()) {
    for (const [actionIndex, action] of screen.actions.entries()) {
      if (action.type === 'navigate' && (!id(action.screenId) || !screens.has(action.screenId)))
        return fail(
          'DANGLING_REFERENCE',
          `screens[${index}].actions[${actionIndex}]`,
          'Navigation target does not resolve.',
        );
      if (
        action.type === 'setState' &&
        (!key(action.key) || !Object.prototype.hasOwnProperty.call(product.state, action.key))
      )
        return fail(
          'UNDECLARED_STATE',
          `screens[${index}].actions[${actionIndex}]`,
          'Action addresses undeclared state.',
        );
      if (
        action.type === 'submitInput' &&
        (!key(action.key) || !Object.prototype.hasOwnProperty.call(product.state, action.key))
      )
        return fail(
          'UNDECLARED_STATE',
          `screens[${index}].actions[${actionIndex}]`,
          'Input addresses undeclared state.',
        );
      if (!['navigate', 'setState', 'submitInput', 'noop'].includes(action.type))
        return fail(
          'UNSUPPORTED_CONSTRUCT',
          `screens[${index}].actions[${actionIndex}]`,
          'Action type is not allowlisted.',
        );
    }
  }
  if (!screens.has(product.initialScreenId))
    return fail('DANGLING_REFERENCE', 'initialScreenId', 'Initial screen does not resolve.');
  return { ok: true, value: product as ProductPrototypeArtifactV1 };
};
export const productPrototypeArtifactAsJson = (value: ProductPrototypeArtifactV1): JsonValue =>
  value as unknown as JsonValue;
