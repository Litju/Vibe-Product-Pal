import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { buildLifecycleApp, lifecycleApp } from './support/lifecycle-app';

const { files } = buildLifecycleApp(lifecycleApp('roomly')).source;
const content = (path: string): string => files.find((file) => file.path === path)!.content;

interface ErrorsModule {
  readonly databaseError: (
    error: unknown,
    method: string,
  ) => { readonly status: number; readonly code: string } | null;
  readonly retried: <T>(work: () => Promise<T>) => Promise<T>;
}

/** The generated server/errors.ts itself, with stand-ins for the packages it imports. */
const errors = (): ErrorsModule => {
  const { outputText } = ts.transpileModule(content('server/errors.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const schema: object = new Proxy(() => schema, { get: () => schema });
  const modules: Record<string, object> = {
    'hono/http-exception': { HTTPException: class {} },
    '@hono/zod-openapi': { z: schema },
    './schema.ts': { constraintFields: {}, constraintMessages: {} },
  };
  const exported = {};
  new Function('exports', 'require', outputText)(exported, (name: string) => modules[name]);
  return exported as ErrorsModule;
};
/** Drizzle keeps what the driver threw as the cause. */
const failed = (code: string) => new Error('Failed query', { cause: { code } });

describe('the generated server', () => {
  it('answers 422 for text the database cannot store, such as a NUL character', () => {
    expect(errors().databaseError(failed('22021'), 'POST')).toMatchObject({
      status: 422,
      code: 'VALIDATION_FAILED',
    });
  });

  it('refuses required text of only spaces and leaves sound text as it was sent', () => {
    expect(content('server/routes/rooms.ts')).toContain(
      'name: z.string().min(1).max(60).regex(/\\S/u, { message: "must not be blank" }),',
    );
    // What the app answers is not held to it: older rows may still be blank.
    expect(content('server/routes/rooms.ts')).toContain('name: z.string().min(1).max(60),');
  });

  it.each(['40P01', '40001'])(
    'runs a change again that the database undid with %s',
    async (code) => {
      const { retried, databaseError } = errors();
      let runs = 0;
      const work = (failures: number) => async () => {
        runs += 1;
        if (runs <= failures) throw failed(code);
        return 'done';
      };
      expect(await retried(work(2))).toBe('done');
      expect(runs).toBe(3);
      runs = 0;
      await expect(retried(work(9))).rejects.toThrow('Failed query');
      expect(runs).toBe(3);
      expect(databaseError(failed(code), 'DELETE')).toMatchObject({
        status: 409,
        code: 'CONFLICT',
      });
    },
  );

  it('runs nothing again after any other failure', async () => {
    let runs = 0;
    const work = async () => {
      runs += 1;
      throw failed('23505');
    };
    await expect(errors().retried(work)).rejects.toThrow('Failed query');
    expect(runs).toBe(1);
  });

  it('does so for changes and deletes of rows that point at each other', () => {
    for (const path of ['server/routes/rooms.ts', 'server/routes/bookings.ts']) {
      expect(content(path).match(/await retried\(\(\) => db\.transaction\(/gu)).toHaveLength(2);
      expect(content(path)).toContain('await retried(() => db.delete(');
    }
  });
});
