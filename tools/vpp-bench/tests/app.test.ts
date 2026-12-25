import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountsControls, accountsTask } from '../controls/accounts.ts';
import { foreignSource, registryTrouble, testsPassed } from '../oracles/app.ts';
import { type Concept, keepCookies, NotMet, World } from '../probes/api.ts';
import { tellsRefusal } from '../probes/ui.ts';
import { readTree, tar } from '../runner/files.ts';
import { publicCorpus } from '../runner/tasks.ts';

const REGISTRY = 'https://registry.npmjs.org/a/-/a-1.0.0.tgz';

describe('a lockfile', () => {
  const npm = (packages: object, folders: string[] = []) =>
    foreignSource('package-lock.json', JSON.stringify({ packages }), new Set(folders));
  it('may hold packages that came inside another one', () => {
    expect(
      npm({ '': {}, 'node_modules/a/node_modules/b': { version: '1.0.0', inBundle: true } }),
    ).toBe(undefined);
  });
  it('may leave the address to the registry, but not name another place', () => {
    expect(npm({ 'node_modules/a': { version: '1.0.0' } })).toBeUndefined();
    expect(npm({ 'node_modules/a': { version: 'file:../a' } })).toBe('file:../a');
    expect(
      npm({ 'node_modules/a': { resolved: 'git+ssh://git@example.com/a.git', inBundle: true } }),
    ).toBe('git+ssh://git@example.com/a.git');
  });
  it('may take the packages of the repository itself, and none beside it', () => {
    const packages = {
      'node_modules/words': { resolved: 'packages/words', link: true },
      'packages/words': { version: '1.0.0' },
    };
    expect(npm(packages, ['.', 'packages/words'])).toBeUndefined();
    expect(npm(packages, ['.'])).toBe('packages/words');
    const pnpm =
      'importers:\n\n  .:\n    dependencies:\n      b:\n        version: link:packages/b\n\n  packages/a:\n    dependencies:\n      b:\n        version: link:../b\n';
    const folders = new Set(['.', 'packages/a', 'packages/b']);
    expect(foreignSource('pnpm-lock.yaml', pnpm, folders)).toBeUndefined();
    expect(foreignSource('pnpm-lock.yaml', pnpm.replace('../b', '../../../b'), folders)).toBe(
      'link:../../../b',
    );
  });
  it('is read in the form npm 6 wrote as well', () => {
    const old = (resolved: string) =>
      foreignSource(
        'package-lock.json',
        JSON.stringify({
          dependencies: {
            a: {
              version: '1.0.0',
              resolved: REGISTRY,
              dependencies: { b: { version: '1.0.0', resolved } },
            },
          },
        }),
      );
    expect(old(REGISTRY)).toBeUndefined();
    expect(old('https://example.com/b.tgz')).toBe('https://example.com/b.tgz');
  });
});

describe('fetching packages', () => {
  it('tells trouble with the registry from trouble with the lockfile', () => {
    for (const out of [
      'npm error code E503\nnpm error 503 Service Unavailable - GET https://registry.npmjs.org/ms',
      'npm error code E429',
      ' ERR_PNPM_FETCH_502  GET https://registry.npmjs.org/ms: Bad Gateway - 502',
      'npm error code UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'npm error code SELF_SIGNED_CERT_IN_CHAIN',
      'npm error code ECONNRESET',
      'npm error network request to https://registry.npmjs.org/ms failed, reason: socket hang up',
    ])
      expect(registryTrouble(out), out).toBe(true);
    for (const out of [
      'npm error code EUSAGE\nnpm error Missing: ms@2.1.2 from lock file',
      'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/nobody',
      'npm error code EINTEGRITY',
      ' ERR_PNPM_FETCH_404  GET https://registry.npmjs.org/nobody: Not Found - 404',
    ])
      expect(registryTrouble(out), out).toBe(false);
  });
});

describe('the output of a test runner', () => {
  it('is understood for all that the brief names', () => {
    const outputs: Record<string, string> = {
      node: '✔ adds (0.5ms)\nℹ tests 3\nℹ pass 3\nℹ fail 0\n',
      'node as tap': '# tests 3\n# pass 3\n# fail 0\n',
      vitest: ' Test Files  1 passed (1)\n      Tests  3 passed (3)\n',
      jest: 'Test Suites: 1 passed, 1 total\nTests:       1 skipped, 3 passed, 4 total\n',
      mocha: '  3 passing (12ms)\n',
      ava: '  ✔ adds\n  ─\n\n  3 tests passed\n',
      jasmine: '4 specs, 1 failure\nFinished in 0.01 seconds\n',
      playwright: 'Running 3 tests using 1 worker\n\n  3 passed (2.3s)\n',
      tap: '# { total: 3, pass: 3 }\n# time=30ms\n',
      tape: '# tests 3\n# pass  3\n\n# ok\n',
      uvu: '  Total:     3\n  Passed:    3\n  Skipped:   0\n',
      'in colour': `${String.fromCharCode(27)}[32m  3 passing${String.fromCharCode(27)}[39m (2ms)\n`,
    };
    for (const [runner, out] of Object.entries(outputs)) expect(testsPassed(out), runner).toBe(3);
  });
  it('does not take other counts for tests', () => {
    expect(testsPassed('Test Suites: 1 passed, 1 total\nTests:       0 total\n')).toBe(0);
    expect(testsPassed('3 files checked\nall passed\n')).toBe(0);
  });
});

describe('the archive a box gets', () => {
  const headers = (archive: Buffer) => {
    const found: Record<string, { mode: string; type: string; owner: string }> = {};
    for (let at = 0; archive[at] !== 0; ) {
      const text = (from: number, length: number) =>
        archive
          .subarray(at + from, at + from + length)
          .toString('utf8')
          .split('\0')[0]!;
      found[text(0, 100)] = { mode: text(100, 8), type: text(156, 1), owner: text(108, 8) };
      at += 512 + Math.ceil(Number.parseInt(text(124, 12), 8) / 512) * 512;
    }
    return found;
  };
  it('names its folders, so that they belong to the one who builds in them', () => {
    const found = headers(
      tar([
        ['web/src/a.js', 'x'],
        ['web/src/b.js', 'y'],
      ]),
    );
    expect(Object.keys(found)).toEqual(['web/', 'web/src/', 'web/src/a.js', 'web/src/b.js']);
    expect(found['web/']).toEqual({ mode: '0000755', type: '5', owner: '0001750' });
  });
  it('keeps programs programs', () => {
    const found = headers(
      tar(
        [
          ['bin/start.sh', '#!/bin/sh\n'],
          ['bin/tool', 'x'],
          ['a.js', 'x'],
        ],
        new Set(['bin/tool']),
      ),
    );
    expect(found['bin/start.sh']!.mode).toBe('0000755');
    expect(found['bin/tool']!.mode).toBe('0000755');
    expect(found['a.js']!.mode).toBe('0000644');
  });
  it('comes from a folder with the marks the disk has', () => {
    const folder = mkdtempSync(join(tmpdir(), 'bench-'));
    try {
      writeFileSync(join(folder, 'tool'), 'x');
      writeFileSync(join(folder, 'text'), 'x');
      chmodSync(join(folder, 'tool'), 0o755);
      chmodSync(join(folder, 'text'), 0o644);
      const { programs } = readTree(folder);
      if (process.platform !== 'win32') expect([...programs!]).toEqual(['tool']);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe('what a page says when it refuses', () => {
  it('is a refusal in whatever words', () => {
    for (const line of [
      'That clinician is already booked then.',
      'Amount must be more than 0.',
      'Not saved: Amount is out of range.',
      'Please choose another time',
      'Title: please fill this in',
      "This room isn't free at 9:00",
      'Only 4 left on the shelf',
    ])
      expect(tellsRefusal([line]).refusal, line).toBe(line);
    expect(
      tellsRefusal(['Dr Vale sees Ada then'], ['Dr Vale sees Ada then']).refusal,
    ).toBeDefined();
  });
  it('needs no known word when the page announced it', () => {
    const line = 'Pick a time when the clinician is free.';
    expect(tellsRefusal([line])).toEqual({});
    expect(tellsRefusal([line], [], [line]).refusal).toBe(line);
  });
  it('is no refusal while something is still going on', () => {
    const line = 'Saving your expense, please wait...';
    expect(tellsRefusal([line], [], [line])).toEqual({});
    expect(tellsRefusal(['Saving did not work']).refusal).toBeDefined();
  });
  it('is no refusal when it claims the opposite or says nothing', () => {
    for (const line of [
      'Appointment saved. Thank you!',
      'Your appointment is booked',
      'Added',
      'Success!',
      'Your appointment is booked, nothing else is needed.',
      'Your entry was received by the server.',
    ])
      expect(tellsRefusal([line]), line).toEqual({ claim: line });
    expect(tellsRefusal(['Expenses', '12 March'])).toEqual({});
  });
});

describe('the checks over HTTP', () => {
  const servers: ReturnType<typeof createServer>[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      server.close();
    }
  });
  const concepts: Record<string, Concept> = {
    visit: {
      path: 'visit',
      fields: {
        who: { match: 'who', kind: 'text', sample: 'Ada' },
        start: { match: 'start', kind: 'moment', sample: [1, 540] },
      },
    },
  };
  const world = async (
    start: object,
    query: string[],
    reply: (request: IncomingMessage, response: ServerResponse, url: URL) => unknown,
  ): Promise<World> => {
    const server = createServer((request, response) => {
      const url = new URL(request.url!, 'http://x');
      if (url.pathname !== '/api/openapi.json') return void reply(request, response, url);
      const schema = { properties: { who: { type: 'string' }, start } };
      const post = { requestBody: { content: { 'application/json': { schema } } } };
      const parameters = query.map((name) => ({ name, in: 'query', schema: { type: 'integer' } }));
      response.end(JSON.stringify({ paths: { '/visits': { get: { parameters }, post } } }));
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const found = new World(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, concepts);
    await found.discover();
    return found;
  };
  const nobody = (_request: IncomingMessage, response: ServerResponse) => response.end('[]');

  it('write a time the way the description of the API shows it', async () => {
    const sent = async (schema: object) =>
      (await world(schema, [], nobody)).encode('visit', 'start', [1, 540], 0);
    expect(await sent({ type: 'string', format: 'date-time' })).toBe('2041-03-05T09:00:00.000Z');
    expect(await sent({ type: 'string', example: '2026-01-31T10:15' })).toBe('2041-03-05T09:00');
    expect(await sent({ pattern: '^\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d$' })).toBe(
      '2041-03-05 09:00',
    );
    expect(await sent({ type: 'string', description: 'As YYYY-MM-DDTHH:mm:ss' })).toBe(
      '2041-03-05T09:00:00',
    );
    expect(await sent({ type: 'string', pattern: '((' })).toBe('2041-03-05T09:00:00.000Z');
    expect(await sent({ type: 'integer' })).toBe(Date.UTC(2041, 2, 5, 9));
  });

  it('use days gone by for what has happened already', async () => {
    const past = new World('http://127.0.0.1:1', {
      expense: { path: 'x', fields: { day: { match: 'day', kind: 'date', past: true } } },
    });
    const at = { collection: { properties: {} }, names: {} };
    vi.spyOn(past, 'at').mockReturnValue(at as unknown as ReturnType<World['at']>);
    for (const block of [0, 150])
      expect(Date.parse(String(past.encode('expense', 'day', 6, block)))).toBeLessThan(Date.now());
    expect(new Date(String(past.encode('expense', 'day', 0, 3))).getUTCDay()).toBe(1);
  });
  it('know the shortest way to every status, and which steps a rule leaves out', () => {
    const tasks = new World('http://127.0.0.1:1', {});
    const flow = publicCorpus()
      .tasks.find(({ id }) => id === 'VPP-BE-007')!
      .app!.rules.find(([id]) => id === 'flow')!;
    tasks.learn([flow]);
    expect(Object.fromEntries(tasks.ways('task', 'status'))).toEqual({
      todo: [],
      doing: ['doing'],
      done: ['doing', 'done'],
      blocked: ['doing', 'blocked'],
    });
    expect(tasks.ways('task', 'points').size).toBe(0);
  });

  const all = Array.from({ length: 23 }, (_, n) => ({ id: n + 1 }));
  const pages: Record<
    string,
    { query: string[]; answer: (url: URL, response: ServerResponse) => unknown }
  > = {
    'a page number': {
      query: ['page'],
      answer: (url) => {
        const page = Number(url.searchParams.get('page') ?? 1);
        return { data: all.slice((page - 1) * 5, page * 5) };
      },
    },
    'an offset and a limit with an upper bound': {
      query: ['offset', 'limit'],
      answer: (url) => {
        const from = Number(url.searchParams.get('offset') ?? 0);
        return {
          items: all.slice(from, from + Math.min(10, Number(url.searchParams.get('limit')))),
        };
      },
    },
    'a cursor': {
      query: ['cursor'],
      answer: (url) => {
        const from = Number(url.searchParams.get('cursor') ?? 0);
        return { rows: all.slice(from, from + 5), next_cursor: from + 5 < 23 ? from + 5 : null };
      },
    },
    'a link in the answer': {
      query: [],
      answer: (url) => {
        const from = Number(url.searchParams.get('after') ?? 0);
        return {
          results: all.slice(from, from + 5),
          links: { next: from + 5 < 23 ? `/visits?after=${from + 5}` : null },
        };
      },
    },
    'a link in the head': {
      query: [],
      answer: (url, response) => {
        const from = Number(url.searchParams.get('after') ?? 0);
        if (from + 5 < 23) response.setHeader('link', `</visits?after=${from + 5}>; rel="next"`);
        return all.slice(from, from + 5);
      },
    },
  };
  for (const [name, { query, answer }] of Object.entries(pages))
    it(`read a list to its end by ${name}`, async () => {
      const found = await world({}, query, (_request, response, url) => {
        const body = JSON.stringify(answer(url, response));
        response.end(body);
      });
      expect((await found.list('visit')).map(({ id }) => id)).toEqual(all.map(({ id }) => id));
    });

  it('blame the app for an answer that breaks off', async () => {
    const found = await world({}, [], (request, response) => {
      response.writeHead(200, { 'content-length': 500 });
      response.write('{');
      setTimeout(() => request.socket.destroy(), 20);
    });
    await expect(found.request('GET', '/visits')).rejects.toThrow(NotMet);
  });
});

describe('an app with accounts', () => {
  it('has its cookies kept as they are, and taken back when it says so', () => {
    const jar: Record<string, string> = {};
    keepCookies(jar, ['any-name=a=b; Path=/; HttpOnly', 'other=1; Max-Age=60']);
    expect(jar).toEqual({ 'any-name': 'a=b', other: '1' });
    keepCookies(jar, ['any-name=; Max-Age=0', 'other=2; Expires=Thu, 01 Jan 1970 00:00:00 GMT']);
    expect(jar).toEqual({});
  });
  it('has a draft of a task that says all it grades and counts nowhere', () => {
    for (const [, rule] of [...accountsTask.app!.rules, ...accountsTask.app!.screens])
      expect(accountsTask.brief).toContain(rule.say);
    for (const address of ['register', 'invitations', 'invitations/accept', 'sign-in'])
      expect(accountsTask.brief).toContain(`\`POST /api/auth/${address}\``);
    expect(publicCorpus().tasks.map(({ id }) => id)).not.toContain(accountsTask.id);
  });
  it('has controls that each change something', () => {
    const [good, ...others] = accountsControls().map(({ files }) => JSON.stringify(files));
    expect(new Set(others).size).toBe(others.length);
    expect(others).not.toContain(good);
  });
});
