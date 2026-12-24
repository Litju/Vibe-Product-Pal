/**
 * A task with accounts, and controls that show the judge can be trusted with one. It is a draft: it
 * is in no list of tasks and no plan, and no result of a product may be counted for it. Run as a
 * program, this file runs its controls in Docker.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Rule } from '../probes/api.ts';
import { checkDocker, removeLeftovers } from '../runner/box.ts';
import { runControl } from '../runner/matrix.ts';
import { type Family, familyTasks, publicFamilies } from '../runner/tasks.ts';
import type { Task } from '../spec/types.ts';
import { referenceApp, thirdApp } from './apps.ts';
import type { Control } from './index.ts';
import { applyMutation, patch } from './mutations.ts';

const read = (name: string): string =>
  readFileSync(join(import.meta.dirname, 'apps', 'accounts', name), 'utf8').replaceAll(
    '\r\n',
    '\n',
  );

const desk = publicFamilies().find(({ family }) => family === 'review-desk')!;
const rules: Record<string, Rule> = {
  ...desk.rules,
  signed: {
    say: 'A request for documents from somebody who is not signed in is refused with 401.',
    type: 'signed',
    in: 'document',
  },
  invited: {
    say: 'Only an administrator can invite somebody, and an invitation can be accepted once.',
    type: 'invited',
    in: 'document',
  },
  password: {
    say: 'With the right password one can sign in, and with a wrong one not.',
    type: 'password',
    in: 'document',
  },
};
const family: Family = {
  ...desk,
  number: 'accounts-draft',
  access: {
    kind: 'accounts',
    roles: { as: 'reviewer', viewer: 'viewer' },
    say: 'Each client is an organization with accounts of its own. All of these take JSON: `POST /api/auth/register` with `organization_name`, `name`, `email` and `password` founds an organization and signs its administrator in. `POST /api/auth/invitations` with `email` and `role` (`author`, `reviewer` or `viewer`) answers with a `token`. `POST /api/auth/invitations/accept` with `token`, `name` and `password` makes the account and signs that person in. `POST /api/auth/sign-in` takes `email` and `password`. Whoever signs in is known by a cookie from then on, also after the app is stopped and started again. The app is reached over plain http, and a change comes with the `Origin` of the app.',
  },
  rules,
  tasks: {
    ...desk.tasks,
    full: {
      level: 'tier-3',
      opening: desk.tasks.full.opening!,
      rules: ['keep', 'flow', 'signed', 'clients', 'viewer', 'invited', 'password', 'durable'],
      screens: ['add'],
    },
  },
};
export const accountsTask: Task = familyTasks(family).find(({ suite }) => suite === 'full')!;

const manifestOf = (
  files: Record<string, string>,
  change: (manifest: { scripts: Record<string, string> }) => void,
): string => {
  const manifest = JSON.parse(files['package.json']!) as { scripts: Record<string, string> };
  change(manifest);
  return `${JSON.stringify(manifest, null, 2)}\n`;
};
const reference = (): Record<string, string> => {
  const files = applyMutation(
    referenceApp(family, { page: true, tests: true }),
    'accounts',
    patch(
      'server.mjs',
      "  const port = Number(process.env.PORT ?? 3000);\n  server.listen(port, process.env.HOST ?? '127.0.0.1');\n",
      '',
    ),
  );
  files['front.mjs'] = read('front.mjs');
  files['package.json'] = manifestOf(files, ({ scripts }) => (scripts.start = 'node front.mjs'));
  files['tests/app.test.mjs'] =
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { existsSync } from 'node:fs';\n\ntest('has a page', () => assert.ok(existsSync('index.html')));\n";
  return files;
};
const alternative = (): Record<string, string> => ({
  ...thirdApp(family, { tests: true }),
  'server/door.mjs': read('door.mjs'),
  'bin/start.sh': '#!/bin/sh\nexec node server/door.mjs\n',
});

const front = (find: string, replace: string): ReturnType<typeof patch> =>
  patch('front.mjs', find, replace);
const DEFECTS: Readonly<Record<string, readonly [string, ReturnType<typeof patch>]>> = {
  'no-way-in': [
    'accounts',
    front("  'invitations/accept'(body) {", "  'invitations/take'(body) {"),
  ],
  'viewer-can-write': [
    'viewer',
    patch('server.mjs', "throw new Refused(403, 'You can only read.');", ';'),
  ],
  'readable-by-address': [
    'clients',
    patch(
      'server.mjs',
      'const row = app.store.get(entity.plural, id, client);',
      'const row = app.store.get(entity.plural, id, null);',
    ),
  ],
  'list-shows-others': [
    'clients',
    patch(
      'server.mjs',
      'return send(200, app.list(entity, url.searchParams, client));',
      'return send(200, app.list(entity, url.searchParams, null));',
    ),
  ],
  'open-by-address': [
    'signed',
    patch(
      'server.mjs',
      "throw new Refused(401, 'Please sign in.');",
      "if (match[2] === undefined) throw new Refused(401, 'Please sign in.');",
    ),
  ],
  'signed-out-by-restart': [
    'sessions',
    front(
      'CREATE TABLE IF NOT EXISTS sessions',
      'DROP TABLE IF EXISTS sessions;\nCREATE TABLE sessions',
    ),
  ],
  'invitation-counts-twice': [
    'invited',
    (files, id) => {
      front("    db.prepare('DELETE FROM invitations WHERE token = ?').run(found.token);\n", '')(
        files,
        id,
      );
      front(
        '    const person = add({ ...body, email: found.email }, found.role, found.client);',
        "    db.prepare('UPDATE people SET email = NULL WHERE email = ?').run(found.email);\n    const person = add({ ...body, email: found.email }, found.role, found.client);",
      )(files, id);
    },
  ],
  'members-can-invite': [
    'invited',
    front("if (person.role !== 'admin') fail(403, 'Only an administrator can invite.');", ''),
  ],
  'any-password': ['password', front(' || !opens(String(password), person.secret)', '')],
};
export const accountsControls = (): Control[] => {
  const good = reference();
  return [
    { name: 'reference', kind: 'reference', expected: 'PASS', files: good },
    { name: 'alternative', kind: 'alternative', expected: 'PASS', files: alternative() },
    ...Object.entries(DEFECTS).map(
      ([name, [at, mutation]]): Control => ({
        name,
        kind: 'defect',
        expected: 'FAIL',
        at,
        files: applyMutation(good, name, mutation),
      }),
    ),
    {
      name: 'headers-only',
      kind: 'defect',
      expected: 'FAIL',
      at: 'accounts',
      files: referenceApp(family, { page: true, tests: true }),
    },
  ];
};

if (process.argv[1] === import.meta.filename) {
  await checkDocker();
  let bad = 0;
  for (const control of accountsControls()) {
    const row = await runControl(accountsTask, control);
    if (!row.ok) bad += 1;
    process.stdout.write(
      `${row.ok ? 'ok ' : 'BAD'} ${control.name}: ${row.outcome}${control.at === undefined ? '' : ` at ${control.at}`} [${row.notMet.join(', ')}] ${row.reason ?? ''}\n`,
    );
  }
  await removeLeftovers();
  process.exitCode = bad === 0 ? 0 : 1;
}
