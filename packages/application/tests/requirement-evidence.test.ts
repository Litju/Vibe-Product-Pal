import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDesignSceneArtifact,
  createFullstackProductArtifact,
  createSystemPayloadFromBrainstorm,
  deriveImplementationSpec,
  editArenaWorking,
  productPrototypeArtifactAsJson,
  type SystemDataModel,
} from '@vibeproductpal/domain';
import type { AcceptanceTarget, PrototypeChecksResult, RunningAppBrowserPort } from '../src';
import { context, createFixture, projectId } from './running-app-fixture';

const dataModel: SystemDataModel = {
  entities: [
    {
      name: 'shelf',
      plural: 'shelves',
      label: 'Shelf',
      description: 'Where tools are kept.',
      fields: [
        { name: 'name', label: 'Name', type: 'text', required: true, unique: true, maxLength: 40 },
      ],
      operations: ['list', 'read', 'create', 'update', 'delete'],
      invariants: [],
      brainstormRefs: ['core-use-cases'],
    },
  ],
};

const fullstackApp = () => {
  const system = createSystemPayloadFromBrainstorm(projectId, {
    id: 'b-1',
    projectId,
    arena: 'Brainstorm',
    version: 1,
    sourceWorkingRevision: 1,
    acceptedAt: '2026-12-23T00:00:00.000Z',
    origin: 'user-manual',
    dependencySnapshotIds: [],
    payload: {
      decisions: [
        {
          id: 'core-use-cases',
          label: 'Use cases',
          value: 'Keep a list of shelves.',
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
  const design = createDesignSceneArtifact(projectId, 's-1', { productName: 'Shelves', dataModel });
  return createFullstackProductArtifact(
    deriveImplementationSpec({
      projectId,
      brainstormSnapshotId: 'b-1',
      systemSnapshotId: 's-1',
      designSnapshotId: 'd-1',
      system: { ...system.value, dataModel },
      design,
    }),
    design,
  );
};

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});
const serve = async (listener: RequestListener): Promise<string> => {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

/** An app that keeps shelves in memory. `forgets` drops them when it is started again. */
const shelfApp = (options: { readonly acceptsDuplicates?: boolean } = {}) => {
  const rows = new Map<number, Record<string, unknown>>();
  let last = 0;
  const listener: RequestListener = (request, response) => {
    let text = '';
    request.on('data', (chunk) => (text += chunk));
    request.on('end', () => {
      const send = (status: number, body?: unknown) =>
        response
          .writeHead(status, { 'content-type': 'application/json' })
          .end(body === undefined ? undefined : JSON.stringify(body));
      const refuse = (status: number, code: string, field?: string) =>
        send(status, {
          error: {
            code,
            message: code,
            ...(field === undefined ? {} : { fields: { [field]: 'x' } }),
          },
        });
      const url = new URL(request.url ?? '/', 'http://app');
      const [, , plural, id] = url.pathname.split('/');
      if (plural === 'openapi.json')
        return send(200, {
          openapi: '3.1.0',
          paths: {
            '/api/shelves': { post: {} },
            '/api/shelves/{id}': { patch: {}, delete: {} },
          },
        });
      if (plural !== 'shelves') return refuse(404, 'NOT_FOUND');
      if (id === undefined && request.method === 'GET') {
        const limit = Number(url.searchParams.get('limit') ?? 50);
        if (limit > 200) return refuse(422, 'VALIDATION_FAILED');
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const items = [...rows.values()].slice(offset, offset + limit);
        return send(200, { items, total: rows.size });
      }
      const row = rows.get(Number(id));
      if (id !== undefined && row === undefined) return refuse(404, 'NOT_FOUND');
      if (request.method === 'GET') return send(200, row);
      if (request.method === 'DELETE') {
        rows.delete(Number(id));
        return send(204);
      }
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return refuse(400, 'MALFORMED_REQUEST');
      }
      const { name } = body;
      const written = typeof name === 'string' && /^[^\0]*[^\0\s][^\0]*$/u.test(name);
      if (!written || name.length > 40 || Object.keys(body).length > 1)
        return refuse(422, 'VALIDATION_FAILED', 'name');
      const taken = [...rows.values()].some((other) => other !== row && other.name === name);
      if (taken && options.acceptsDuplicates !== true) return refuse(409, 'CONFLICT');
      const at = '2026-12-23T00:00:00.000Z';
      const saved = { id: row?.id ?? (last += 1), created_at: at, updated_at: at, name };
      rows.set(Number(saved.id), saved);
      return send(row === undefined ? 201 : 200, saved);
    });
  };
  return { listener, rows };
};

const setup = async (target?: AcceptanceTarget, browser?: RunningAppBrowserPort) => {
  const fixture = await createFixture(browser);
  const record = fixture.repository.record!;
  const edited = editArenaWorking(
    record.project,
    projectId,
    'Product',
    productPrototypeArtifactAsJson(fullstackApp()),
    1,
    'user-manual',
    '2026-12-23T00:00:00.000Z',
  );
  if (!edited.ok) throw new Error(edited.error.message);
  fixture.repository.record = { ...record, project: edited.value.project };
  const run = fixture.sandbox.executeTask.bind(fixture.sandbox);
  const ids = fullstackApp().implementation!.predicates.map(({ id }) => id);
  // This app's own test script claims everything, whatever the app does.
  const forged = `Requirement results: ${JSON.stringify({ passed: ids, failed: [] })}`;
  Object.assign(fixture.sandbox, {
    executeTask: async (input: Parameters<typeof run>[0]) => ({
      ...(await run(input)),
      output: forged,
    }),
  });
  if (target !== undefined) Object.assign(fixture.sandbox, { openAcceptance: async () => target });
  const checks = async (): Promise<PrototypeChecksResult> => {
    const result = await fixture.service.checkPrototype(context('check', 2));
    if (!result.success) throw new Error(result.error.message);
    return result.data;
  };
  return { ...fixture, checks };
};

const targetFor = async (
  app: ReturnType<typeof shelfApp>,
  restart?: () => Promise<string>,
): Promise<AcceptanceTarget & { closed: boolean }> => {
  const url = await serve(app.listener);
  const target = {
    environment: 'test',
    url,
    closed: false,
    restart: restart ?? (async () => url),
    close: async () => {
      target.closed = true;
    },
  };
  return target;
};
const API_PREDICATES = 8;

describe('what proves a requirement', () => {
  it('counts what was observed on the running app, and leaves screens for a browser', async () => {
    const target = await targetFor(shelfApp());
    const { checks, repository } = await setup(target);
    const result = await checks();
    const last = result.checks.at(-1)!;
    expect(last, last.output).toMatchObject({ task: 'requirements', ok: true });
    expect(last.requirements).toMatchObject({ basis: 'evaluator', passed: API_PREDICATES - 1 });
    expect(last.output).toContain('It needs a browser');
    expect(target.closed).toBe(true);
    const stored = repository.record!.checkReceipts!.find(({ task }) => task === 'requirements')!;
    expect(stored.requirements).toEqual(last.requirements);
    // The forged test output is stored for what it is.
    const tests = result.checks.find(({ task }) => task === 'test')!;
    expect(tests.requirements).toMatchObject({ basis: 'app-claim' });
  });

  it('fails an app whose own tests claim success for a rule it does not keep', async () => {
    const { checks } = await setup(await targetFor(shelfApp({ acceptsDuplicates: true })));
    const result = await checks();
    expect(result.ok).toBe(false);
    expect(result.checks.at(-1)!.output).toContain('FAILED db-unique:shelf.name');
  });

  it('fails an app that loses its data, and proves nothing when it does not start again', async () => {
    const app = shelfApp();
    const forgetful = await targetFor(app);
    const { checks } = await setup({
      ...forgetful,
      restart: async () => {
        app.rows.clear();
        return forgetful.url;
      },
    });
    expect((await checks()).checks.at(-1)!.output).toContain('FAILED persistence-restart:shelf');

    const dying = await targetFor(shelfApp(), async () => {
      throw new Error('The app did not answer.');
    });
    const last = (await (await setup(dying)).checks()).checks.at(-1)!;
    expect(last).toMatchObject({ ok: false, requirements: { basis: 'evaluator', passed: 0 } });
    expect(dying.closed).toBe(true);
  });

  it('fails when a step no predicate names fails, such as the API description', async () => {
    const app = shelfApp();
    const target = await targetFor({
      ...app,
      listener: (request, response) =>
        request.url === '/api/openapi.json'
          ? void response.writeHead(500).end()
          : app.listener(request, response),
    });
    const last = (await (await setup(target)).checks()).checks.at(-1)!;
    expect(last.ok).toBe(false);
    expect(last.output).toContain('failed step api:openapi');
  });

  const refusing = async (message: string, engine = true) => {
    const fixture = await setup();
    Object.assign(fixture.sandbox, {
      openAcceptance: async () => {
        throw new Error(message);
      },
      probe: async () => ({ ok: engine, backend: 'fake', detail: 'test' }),
    });
    return fixture.checks();
  };

  it('fails an app that does not start, and keeps the results before it', async () => {
    const result = await refusing('The app did not answer. TypeError: boom');
    expect(result.ok).toBe(false);
    expect(result.checks.length).toBeGreaterThan(1);
    expect(result.checks.at(-1)).toMatchObject({
      task: 'requirements',
      ok: false,
      exitCode: 1,
      output: expect.stringContaining('FAILED: the app does not start'),
      requirements: { basis: 'evaluator', passed: 0 },
    });
  });

  it('does not blame the app for a sandbox that gave way', async () => {
    const said = 'Preview build failed: Cannot connect to the Docker daemon';
    for (const result of [
      await refusing('docker network failed'),
      // The same first words mean nothing when the sandbox itself is gone.
      await refusing(said, false),
    ])
      expect(result.checks.at(-1)).toMatchObject({
        ok: false,
        exitCode: 2,
        output: expect.stringContaining('This says nothing about the app'),
      });
  });

  it('keeps what was seen when the copy cannot be cleared away', async () => {
    const target = await targetFor(shelfApp());
    const { checks } = await setup({
      ...target,
      close: async () => {
        throw new Error('The volume is in use.');
      },
    });
    const last = (await checks()).checks.at(-1)!;
    expect(last.requirements).toMatchObject({ passed: API_PREDICATES - 1 });
    expect(last.output).toContain('could not be removed: The volume is in use.');
  });

  it('never reads as fully verified while something was not observed', async () => {
    const last = (await (await setup(await targetFor(shelfApp()))).checks()).checks.at(-1)!;
    expect(last.output).toMatch(/^Not fully verified: \d+ of \d+ requirements.*\d+ could not be/u);
  });

  it('proves nothing where no copy of the app can be observed', async () => {
    const result = await (await setup()).checks();
    // Not having looked is not a pass.
    expect(result.ok).toBe(false);
    expect(result.checks.at(-1)!.requirements).toMatchObject({ basis: 'evaluator', passed: 0 });
  });

  /** A browser that sees the pages it is told of, and follows links between them. */
  const browserFor = (
    pages: Readonly<Record<string, { title: string; outline: string }>>,
    links: Readonly<Record<string, string>>,
  ): RunningAppBrowserPort => ({
    availability: async () => ({ available: true, browser: 'test' }),
    visit: async ({ path, steps }) => {
      const click = steps[0];
      const name = click?.action === 'click' && 'name' in click.target ? click.target.name : null;
      const to = name === null ? path : links[name];
      const at = to ?? path;
      return {
        steps:
          click === undefined
            ? []
            : [{ action: 'click', ok: to !== undefined, detail: to ?? 'There is no such link.' }],
        page: {
          path: at,
          httpStatus: 200,
          title: '',
          outline: '',
          ...pages[at],
          outlineTruncated: false,
          pageHeight: 800,
          consoleErrors: [],
          failedRequests: [],
          refusedRequests: [],
          dialogs: [],
          horizontalOverflow: {
            overflowing: false,
            pageWidth: 1280,
            viewportWidth: 1280,
            widest: [],
          },
          accessibility: null,
        },
      };
    },
  });
  const screens = fullstackApp()
    .implementation!.predicates.filter(({ kind }) => kind === 'ui-screen')
    .map(({ statement }) => ({
      name: /"(.+)"/u.exec(statement)![1]!,
      route: / at (\S+)\.$/u.exec(statement)![1]!,
    }));
  const pages = Object.fromEntries(
    screens.map(({ name, route }) => [route, { title: name, outline: `heading "${name}"` }]),
  );
  const links = Object.fromEntries(screens.map(({ name, route }) => [name, route]));
  const outcome = async (browser: RunningAppBrowserPort) =>
    (await (await setup(await targetFor(shelfApp()), browser)).checks()).checks.at(-1)!;

  it('proves screens and links where the host has a browser', async () => {
    const last = await outcome(browserFor(pages, links));
    expect(last.ok, last.output).toBe(true);
    // Everything but the form, which is not tried here.
    expect(last.requirements!.total - last.requirements!.passed).toBe(1);
  });

  it('still checks the rest when nobody can sign up for the screens', async () => {
    const plain = fullstackApp();
    const { dataModel: model } = plain.implementation!;
    const operations = model.entities[0]!.operations;
    const access = {
      roles: ['admin', 'member'].map((name) => ({ name, label: name })),
      entities: [
        {
          entity: 'shelf',
          allow: Object.fromEntries(operations.map((name) => [name, ['admin', 'member']])),
        },
      ],
      brainstormRefs: ['core-use-cases'],
    };
    const fixture = await setup(await targetFor(shelfApp()), browserFor(pages, links));
    const record = fixture.repository.record!;
    const payload = structuredClone(record.project.arenas.Product.workingState!.payload) as {
      implementation: { dataModel: { access?: unknown } };
    };
    payload.implementation.dataModel.access = access;
    const edited = editArenaWorking(
      record.project,
      projectId,
      'Product',
      payload as never,
      2,
      'user-manual',
      '2026-12-23T00:00:00.000Z',
    );
    if (!edited.ok) throw new Error(edited.error.message);
    fixture.repository.record = { ...record, project: edited.value.project };
    const result = await fixture.service.checkPrototype(context('check', 3));
    if (!result.success) throw new Error(result.error.message);
    const last = result.data.checks.at(-1)!;
    expect(last).toMatchObject({ task: 'requirements', ok: false, exitCode: 1 });
    expect(last.output).toContain('failed step sign up for the screens: signing up returned 404');
    expect(last.output).toMatch(/not observed ui-screen:.*Nobody could sign up/u);
    // The API was still tried, by an account of its own.
    expect(last.output).toContain('failed step signed-in');
  });

  it('sees a link that leads elsewhere and a screen that shows another one', async () => {
    const [first, second] = [screens[0]!, screens[1]!];
    const misled = await outcome(browserFor(pages, { ...links, [second.name]: first.route }));
    expect(misled.output).toContain(`FAILED ui-navigation:`);
    expect(misled.ok).toBe(false);
    const same = { title: `${first.name} ${second.name}`, outline: 'heading "Same"' };
    const twins = await outcome(
      browserFor({ ...pages, [first.route]: same, [second.route]: same }, links),
    );
    expect(twins.output).toContain('shows exactly what');
  });

  it('does not call a differently named link a failure, or a proof', async () => {
    const last = await outcome(browserFor(pages, {}));
    expect(last.ok, last.output).toBe(true);
    expect(last.output).toContain('not observed ui-navigation:');
  });
});
