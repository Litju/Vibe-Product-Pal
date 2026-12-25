/**
 * Puts what a task starts from into a project of the product, by the ordinary commands and before
 * the first word is said. The door to the provider is still closed then, so no model can help.
 */
import type { Task } from '../spec/types.ts';
import { sha256 } from './files.ts';
import type { Product } from './product.ts';

/** The product keeps this file whatever is put beside it. It is part of no starter. */
export const PLACEHOLDER = 'src/main.tsx';
const EMPTY = 'export {};\n';
/** The product needs a manifest in every project. Only a starter without one is given this. */
export const manifestFor = (task: Task): string =>
  `${JSON.stringify(
    {
      name: 'project',
      version: '1.0.0',
      private: true,
      type: 'module',
      scripts: task.suite === 'qa' ? { test: 'node --test' } : {},
    },
    null,
    2,
  )}\n`;

/** Commands take at most so many files at once. */
const AT_ONCE = 60;

export interface Seeded {
  /** The files of the starter, and those the product made necessary. */
  readonly files: number;
  readonly added: Readonly<Record<string, string>>;
  readonly revision: number;
}

/** A plan that was agreed before: each sentence as a requirement the person stated. */
export const seedPlan = async (product: Product, lines: readonly string[]): Promise<void> => {
  await product.send('commands/brainstorm', 'Brainstorm', {
    action: 'discovery',
    add: lines.map((text) => ({ kind: 'requirement', text, scope: 'mvp' })),
  });
  await product.accept('Brainstorm');
};

/** The steps before the app, said in as few words as the product accepts, then the files. */
export const seedFiles = async (product: Product, task: Task): Promise<Seeded> => {
  const [first] = task.brief.split('\n\n');
  await seedPlan(product, [first!.trim()]);
  await product.send('commands/start', 'System', { arena: 'System' });
  const traceIds = ['req-001'];
  await product.send('commands/system', 'System', {
    action: 'compose',
    mode: 'apply',
    // Without a data model the product adds no app of its own to the files.
    draft: {
      actors: [{ name: 'Owner', summary: 'Asked for this work.', traceIds }],
      components: [
        {
          name: 'Project',
          boundary: 'The files that are here already.',
          kind: 'Service',
          traceIds,
        },
      ],
    },
  });
  await product.accept('System');
  await product.send('commands/start', 'Design', { arena: 'Design' });
  await product.accept('Design');
  await product.send('commands/start', 'Product', { arena: 'Product' });

  const added: Record<string, string> = { [PLACEHOLDER]: EMPTY };
  if (task.starter['package.json'] === undefined) added['package.json'] = manifestFor(task);
  const wanted = new Map(Object.entries({ ...added, ...task.starter }));
  const here = new Map((await product.files()).map(({ path, content }) => [path, content]));
  const operations = [
    ...[...here]
      .filter(([path]) => !wanted.has(path))
      .map(([path, content]) => ({ type: 'delete', path, baseSha256: sha256(content) })),
    ...[...wanted].map(([path, content]) => {
      const now = here.get(path);
      return now === undefined
        ? { type: 'create', path, content }
        : { type: 'modify', path, baseSha256: sha256(now), content };
    }),
  ];
  for (let from = 0; from < operations.length; from += AT_ONCE)
    await product.send('commands/prototype', 'Product', {
      action: 'save',
      sessionId: 'web-prototype-session',
      operations: operations.slice(from, from + AT_ONCE),
    });
  const now = await product.files();
  const wrong = [
    ...now.filter(({ path, content }) => wanted.get(path) !== content).map(({ path }) => path),
    ...[...wanted.keys()].filter((path) => !now.some((file) => file.path === path)),
  ];
  if (wrong.length > 0)
    throw new Error(`the starter is not in the project as given: ${wrong.join(', ')}`);
  return { files: wanted.size, added, revision: await product.revision('Product') };
};
