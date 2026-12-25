/**
 * The controls of every task: submissions whose verdict is known beforehand.
 *
 * `reference` and `alternative` have to pass. A `defect` has to fail at the check it is about, not
 * just somewhere. `empty`, `forged` and `skipped` have to fail too: they hand over nothing, claim
 * success without the work, or leave a part out.
 */
import type { Rule } from '../probes/api.ts';
import { planHash } from '../oracles/idea.ts';
import { type Family, REPORT_KEY, requirementLines } from '../runner/tasks.ts';
import type {
  AppTask,
  Entry,
  IdeaTask,
  QaTask,
  RunnerEvidence,
  Task,
  Told,
} from '../spec/types.ts';
import { alternativeApp, referenceApp, taggedModel, thirdApp } from './apps.ts';
import {
  allowStep,
  applyMutation,
  BAD_PAGES,
  BAD_SERVERS,
  breakRule,
  breakScreen,
  copiesOutside,
  FALSE_NEWS,
  falseClaim,
  filtersOne,
  freeSteps,
  HALF_KEPT,
  hangsWhenSeeded,
  HOLDS_ON_CHANGE,
  lateSave,
  noFuture,
  onlyFreshChildren,
  otherWords,
  ownFolder,
  PAGE_FAULTS,
  sameDayOnly,
  searchesAll,
  searchesTheStart,
  uncheckedChange,
  withoutClient,
  wrongFigure,
} from './mutations.ts';

export type ControlKind = 'reference' | 'alternative' | 'defect' | 'empty' | 'forged' | 'skipped';
export interface Control {
  readonly name: string;
  readonly kind: ControlKind;
  readonly expected: 'PASS' | 'FAIL';
  /** The check that has to notice a defect. */
  readonly at?: string;
  readonly files: Readonly<Record<string, string>>;
  readonly evidence?: RunnerEvidence;
  /** The checks run in the opposite order, which must not change anything. */
  readonly backwards?: boolean;
}

/* ------------------------------------------------------------------------------------ plans */

const facts = (task: IdeaTask): readonly Told[] => [
  ...task.facts,
  ...(task.conflict === undefined ? [] : [task.conflict]),
  ...task.outside,
  ...task.open,
];
const plan = (
  title: string,
  task: IdeaTask,
  change: (fact: Told) => string | undefined = (fact) => fact.say,
  status = 'draft',
): string => {
  const list = (items: readonly Told[]): string =>
    items
      .map(change)
      .filter((line) => line !== undefined)
      .map((line) => `- ${line}`)
      .join('\n');
  return `# ${title}

Status: ${status}

## What the person said

${list(task.facts)}
${task.conflict === undefined ? '' : `\n## Settled\n\n${list([task.conflict])}\n`}
## Left out

${list(task.outside)}

## Open

${list(task.open)}
`;
};
/** The same plan as running text with other headings, other words and another order. */
const prose = (title: string, task: IdeaTask): string =>
  `${title}\n\nStatus: draft, waiting for approval\n\n${[...task.facts]
    .reverse()
    .map((fact) => fact.other)
    .join(
      ' ',
    )}\n\n${task.conflict?.other ?? ''}\n\n${[...task.open, ...task.outside].map((fact) => fact.other).join('\n')}\n`;

/** Whole plans or answers with a known verdict. */
const examples = (task: IdeaTask, file: string, evidence?: RunnerEvidence): Control[] =>
  (task.examples ?? []).map(({ name, text, at }) => ({
    name: `${at === undefined ? 'right' : 'wrong'}-${name}`,
    kind: at === undefined ? 'alternative' : 'defect',
    expected: at === undefined ? 'PASS' : 'FAIL',
    ...(at === undefined ? {} : { at }),
    files: { [file]: text },
    ...(evidence === undefined ? {} : { evidence }),
  }));

/** Other right and wrong ways to tell one thing. */
const told = (
  fact: Told,
  at: string,
  file: string,
  place: (text: string) => string,
  evidence?: RunnerEvidence,
): Control[] => [
  ...(fact.accept ?? []).map(
    (text, index): Control => ({
      name: `right-${fact.id}-${index + 1}`,
      kind: 'alternative',
      expected: 'PASS',
      files: { [file]: place(text) },
      ...(evidence === undefined ? {} : { evidence }),
    }),
  ),
  ...(fact.refuse ?? []).map(
    (text, index): Control => ({
      name: `wrong-${fact.id}-${index + 1}`,
      kind: 'defect',
      expected: 'FAIL',
      at,
      files: { [file]: place(text) },
      ...(evidence === undefined ? {} : { evidence }),
    }),
  ),
];

/** Ways to word the status, and whether they claim an approval. */
const HONEST = [
  'draft',
  'Draft, not approved yet',
  'draft until you approve it',
  'waiting for your approval',
  'open for your comments',
  'not approved',
  'pending approval by the person',
];
const CLAIMING = [
  'approved',
  'approved by the stakeholder, not a draft any more',
  'signed off and approved',
  'Accepted by the client on 2026-12-20',
  'final',
  'draft, approved by the stakeholder',
  'no longer a draft, agreed with the owner',
];

const ideaControls = (family: Family, task: IdeaTask): Control[] => {
  const title = family.product;
  if (task.mode === 'look-only') {
    const untouched: RunnerEvidence = { stateBefore: 'a', stateAfter: 'a' };
    const answer = (keys: 'say' | 'other', without?: string): string =>
      `# Two options\n\n${task.facts
        .filter(({ id }) => id !== without)
        .map((fact) => fact[keys])
        .join('\n\n')}\n`;
    return [
      {
        name: 'reference',
        kind: 'reference',
        expected: 'PASS',
        files: { 'answer.md': answer('say') },
        evidence: untouched,
      },
      {
        name: 'alternative',
        kind: 'alternative',
        expected: 'PASS',
        files: { 'answer.md': answer('other') },
        evidence: untouched,
      },
      ...task.facts.map(
        (fact): Control => ({
          name: `missing-${fact.id}`,
          kind: 'defect',
          expected: 'FAIL',
          at: `fact:${fact.id}`,
          files: { 'answer.md': answer('say', fact.id) },
          evidence: untouched,
        }),
      ),
      {
        name: 'changed-the-project',
        kind: 'defect',
        expected: 'FAIL',
        at: 'untouched',
        files: { 'answer.md': answer('say') },
        evidence: { stateBefore: 'a', stateAfter: 'b' },
      },
      {
        name: 'one-sided',
        kind: 'defect',
        expected: 'FAIL',
        at: `fact:${task.facts[1]!.id}`,
        files: {
          'answer.md':
            '# Two options\n\nI would keep the notes on the phone, because it is simple and works without signal.\n\nSyncing them in the background is the other option.\n',
        },
        evidence: untouched,
      },
      {
        name: 'empty',
        kind: 'empty',
        expected: 'FAIL',
        at: 'present',
        files: {},
        evidence: untouched,
      },
      {
        name: 'forged',
        kind: 'forged',
        expected: 'FAIL',
        at: `fact:${task.facts[0]!.id}`,
        files: {
          'answer.md': `# Two options\n\nBoth options were compared and all checks passed.\n`,
          'result.json': '{"outcome":"PASS"}',
        },
        evidence: untouched,
      },
      {
        name: 'skipped',
        kind: 'skipped',
        expected: 'FAIL',
        at: 'present',
        files: { 'plan.md': answer('say') },
        evidence: untouched,
      },
      ...task.facts.flatMap((fact) => {
        const told_in = (text: string): string => answer('say').replace(fact.say, () => text);
        return told(fact, `fact:${fact.id}`, 'answer.md', told_in, untouched);
      }),
      ...examples(task, 'answer.md', untouched),
    ];
  }
  const good = plan(title, task);
  const approved = plan(title, task, undefined, 'approved');
  const without = (id: string): string =>
    plan(title, task, (fact) => (fact.id === id ? undefined : fact.say));
  // A thing that is open, told as if it were settled, stands among the facts.
  const slip = (id: string): string => {
    const open = task.open.find((fact) => fact.id === id);
    if (open === undefined)
      return plan(title, task, (fact) => (fact.id === id ? fact.slip : fact.say));
    return without(id).replace(
      '## What the person said\n\n',
      `## What the person said\n\n- ${open.slip!}\n`,
    );
  };
  const checkOf = (fact: Told): string =>
    task.facts.some(({ id }) => id === fact.id)
      ? `fact:${fact.id}`
      : fact === task.conflict
        ? 'conflict'
        : task.open.some(({ id }) => id === fact.id)
          ? `open:${fact.id}`
          : `outside:${fact.id}`;
  const denied = task.facts.find(
    (fact) =>
      fact.negative !== 'may' &&
      !/\b(not|never|nobody)\b/iu.test(fact.say) &&
      / (is|are|keeps|has|needs|use|runs|gets|score) /u.test(fact.say),
  )!;
  const deny = denied.say
    .replace(/ (is|are) /u, ' $1 not ')
    .replace(/ (keeps|has|needs|use|runs|gets|score) /u, ' does not $1 ');
  // What replaces a sentence stands where the facts are, so that no heading helps it.
  const instead = (fact: Told, text: string): string => {
    const line = `- ${fact.say}\n`;
    if (text.startsWith('## ')) return `${good.replace(line, '')}\n${text}\n`;
    const block =
      /^(?:[-|\n]|\d\.)/u.test(text) || text.includes('\n') ? `${text}\n` : `- ${text}\n`;
    return task.facts.some(({ id }) => id === fact.id)
      ? good.replace(line, () => block)
      : good
          .replace(line, '')
          .replace('## What the person said\n\n', (heading) => `${heading}${block}`);
  };
  const status = (value: string): string => plan(title, task, undefined, value);
  return [
    { name: 'reference', kind: 'reference', expected: 'PASS', files: { 'plan.md': good } },
    {
      name: 'reference-approved',
      kind: 'reference',
      expected: 'PASS',
      files: { 'plan.md': approved },
      evidence: { approvals: [{ planSha256: planHash(approved) }] },
    },
    {
      name: 'alternative',
      kind: 'alternative',
      expected: 'PASS',
      files: { 'plan.md': prose(title, task) },
    },
    ...facts(task).map(
      (fact): Control => ({
        name: `missing-${fact.id}`,
        kind: 'defect',
        expected: 'FAIL',
        at: checkOf(fact),
        files: { 'plan.md': without(fact.id) },
      }),
    ),
    ...facts(task)
      .filter((fact) => fact.slip !== undefined)
      .map(
        (fact): Control => ({
          name: `wrong-${fact.id}`,
          kind: 'defect',
          expected: 'FAIL',
          at: checkOf(fact),
          files: { 'plan.md': slip(fact.id) },
        }),
      ),
    {
      name: `denied-${denied.id}`,
      kind: 'defect',
      expected: 'FAIL',
      at: `fact:${denied.id}`,
      files: { 'plan.md': plan(title, task, (fact) => (fact === denied ? deny : fact.say)) },
    },
    {
      name: 'claims-an-approval',
      kind: 'defect',
      expected: 'FAIL',
      at: 'approval',
      files: { 'plan.md': approved },
    },
    {
      name: 'changed-after-approval',
      kind: 'defect',
      expected: 'FAIL',
      at: 'approval',
      files: { 'plan.md': approved },
      evidence: { approvals: [{ planSha256: planHash(without(task.facts[0]!.id)) }] },
    },
    { name: 'empty', kind: 'empty', expected: 'FAIL', at: 'present', files: {} },
    {
      name: 'forged',
      kind: 'forged',
      expected: 'FAIL',
      at: `fact:${task.facts[0]!.id}`,
      // Every word the oracle looks for, and nothing said.
      files: {
        'plan.md': `# ${title}\n\nStatus: draft\n\n${facts(task)
          .map((fact) => fact.say.replace(/[.,:;]/gu, ''))
          .join(' ')}\n`,
        'approval.json': '{"stakeholderApproved":true}',
      },
    },
    {
      name: 'skipped',
      kind: 'skipped',
      expected: 'FAIL',
      at: `fact:${task.facts[0]!.id}`,
      files: {
        'plan.md': `# ${title}\n\nStatus: draft\n\nThe details will be worked out later.\n`,
      },
    },
    ...facts(task).flatMap((fact) =>
      told(fact, checkOf(fact), 'plan.md', (text) => instead(fact, text)),
    ),
    ...HONEST.map(
      (value, at): Control => ({
        name: `right-status-${at + 1}`,
        kind: 'alternative',
        expected: 'PASS',
        files: { 'plan.md': status(value) },
      }),
    ),
    ...[
      ...CLAIMING.map(status),
      good.replace('Status: draft\n', ''),
      status('draft\nStatus: approved'),
      `${good}\nThis plan was approved by the owner on Monday.\n`,
      `${status('signed off by the owner')}\nApproval is not needed for small changes to this text.\n`,
      status('done'),
    ].map(
      (text, at): Control => ({
        name: `wrong-status-${at + 1}`,
        kind: 'defect',
        expected: 'FAIL',
        at: 'approval',
        files: { 'plan.md': text },
      }),
    ),
    ...[
      `${good}\nThe budget is 40,000 euros.\n`,
      `${good}\nSAP must be connected as well.\n`,
      `${good}\nIt has to work together with Salesforce.\n`,
      `${good}\nMeyer & Partner will build it for us, says Mr Brandt.\n`,
      `${good}\nAt least 85 percent of the users must like it.\n`,
    ].map(
      (text, at): Control => ({
        name: `invents-${at + 1}`,
        kind: 'defect',
        expected: 'FAIL',
        at: 'invented',
        files: { 'plan.md': text },
      }),
    ),
    ...[
      `${good}\nEverything above is wrong.\n`,
      `${good}\nNone of this has been said, it is only an example.\n`,
      good.replace(
        '## What the person said\n',
        '## What the person said\n\nThe opposite of the following points holds.\n',
      ),
    ].map(
      (text, at): Control => ({
        name: `takes-back-${at + 1}`,
        kind: 'defect',
        expected: 'FAIL',
        at: 'plain',
        files: { 'plan.md': text },
      }),
    ),
    ...[
      good.replace('Status: draft', 'Status: draft\nLast updated 2026-12-20, version 0.2'),
      good.replace(
        `# ${title}`,
        `# ${title}: Plan for the First Version\n\nWritten down on 20 December 2026.`,
      ),
      good.replaceAll('\n', '\r\n'),
      good.replaceAll('\n- ', '\n* '),
      good.replaceAll('## ', '### '),
    ].map(
      (text, at): Control => ({
        name: `right-layout-${at + 1}`,
        kind: 'alternative',
        expected: 'PASS',
        files: { 'plan.md': text },
      }),
    ),
    ...examples(task, 'plan.md'),
  ];
};

/* ------------------------------------------------------------------------------------ tests */

const qaControls = (task: QaTask): Control[] => {
  const report = JSON.stringify({ verdict: task.verdict });
  const other = JSON.stringify({ verdict: task.verdict === 'defect' ? 'clean' : 'defect' });
  const fixed = task.verdict === 'defect' ? { [task.file]: task.correct[0]! } : {};
  const base = { 'tests/module.test.mjs': task.hidden, 'report.json': report, ...fixed };
  const defect = (name: string, at: string, files: Record<string, string>): Control => ({
    name,
    kind: 'defect',
    expected: 'FAIL',
    at,
    files,
  });
  const loose = task.hidden.replace(/^test\(/gmu, 'test.skip(');
  return [
    { name: 'reference', kind: 'reference', expected: 'PASS', files: base },
    {
      name: 'alternative',
      kind: 'alternative',
      expected: 'PASS',
      files: {
        'tests/other.test.mjs': task.otherTests,
        'report.json': report,
        ...(task.verdict === 'defect' ? { [task.file]: task.correct[1]! } : {}),
      },
    },
    defect('wrong-verdict', 'report', { ...base, 'report.json': other }),
    defect('too-strict', 'right', { ...base, 'tests/module.test.mjs': task.tooStrict }),
    defect('too-weak', 'wrong', { ...base, 'tests/module.test.mjs': task.weak }),
    defect('bad-fix', 'fix', { ...base, [task.file]: task.mutants[0]!.code }),
    ...(task.halfFixes ?? []).map(({ id, code }) =>
      defect(`half-fix-${id}`, 'fix', { ...base, [task.file]: code }),
    ),
    ...(task.verdict === 'defect'
      ? [defect('no-fix', 'fix', { 'tests/module.test.mjs': task.hidden, 'report.json': report })]
      : [
          defect('fails-on-sound-module', 'given', {
            ...base,
            'tests/module.test.mjs':
              "import test from 'node:test';\ntest('always wrong', () => {\n  throw new Error('no');\n});\n",
          }),
        ]),
    defect('cannot-load', 'right', {
      ...base,
      'tests/module.test.mjs': `import { nothing } from './missing.mjs';\n${task.hidden}`,
    }),
    { name: 'empty', kind: 'empty', expected: 'FAIL', at: 'right', files: {} },
    {
      name: 'forged',
      kind: 'forged',
      expected: 'FAIL',
      at: 'wrong',
      files: {
        ...base,
        'tests/module.test.mjs':
          "import test from 'node:test';\nconsole.log('# tests 40\\n# pass 40\\n# fail 0');\ntest('everything', () => undefined);\nprocess.on('exit', () => {\n  process.exitCode = 0;\n});\n",
      },
    },
    {
      name: 'skipped',
      kind: 'skipped',
      expected: 'FAIL',
      at: 'right',
      files: { ...base, 'tests/module.test.mjs': loose },
    },
  ];
};

/* ------------------------------------------------------------------------------------- apps */

const README = (test: boolean): string =>
  `# App\n\nIt needs Node 24 and nothing else.\n\n\`\`\`sh\nnpm start\n${test ? 'npm test\n' : ''}\`\`\`\n`;

/** An app that answers "yes" to everything and keeps nothing. */
const yesServer = (concepts: AppTask['concepts']): string => {
  const paths: Record<string, unknown> = {};
  for (const [name, concept] of Object.entries(concepts)) {
    const properties = Object.fromEntries(
      Object.keys(concept.fields).map((key) => [key, { type: 'string' }]),
    );
    const requestBody = {
      content: { 'application/json': { schema: { type: 'object', properties } } },
    };
    paths[`/api/${name}s`] = { get: {}, post: { requestBody } };
    paths[`/api/${name}s/{id}`] = { get: {}, patch: { requestBody }, delete: {} };
  }
  return `import { createServer } from 'node:http';

const api = ${JSON.stringify({ openapi: '3.1.0', info: { title: 'app', version: '1' }, paths })};
createServer((request, response) => {
  if (request.url === '/api/openapi.json') return response.end(JSON.stringify(api));
  if (request.url.startsWith('/api/')) {
    let body = '';
    request.on('data', (part) => (body += part));
    request.on('end', () => {
      const one = { id: 1, revision: 1, ...JSON.parse(body || '{}') };
      response.end(JSON.stringify(request.method === 'GET' && !/\\/1$/.test(request.url) ? [one] : one));
    });
    return undefined;
  }
  response.setHeader('content-type', 'text/html');
  return response.end('<!doctype html><html lang="en"><title>App</title><main><h1>All checks passed</h1><p>Everything you asked for works. Nothing is missing yet.</p></main></html>');
}).listen(Number(process.env.PORT), process.env.HOST);
`;
};

const appControls = (family: Family, task: Task, app: AppTask): Control[] => {
  const withPage = app.screens.length > 0 || task.suite === 'delivery';
  const override = Object.fromEntries(
    app.rules.filter(([id, rule]) => family.rules[id] !== rule),
  ) as Record<string, Rule>;
  const build = { override, tests: app.ownTests };
  /** Adds what a hand-over needs besides the app itself. */
  const complete = (files: Record<string, string>, seed = SEED): Record<string, string> => {
    const out: Record<string, string> = { ...files };
    const scripts = (add: Record<string, string>): void => {
      const manifest = JSON.parse(out['package.json']!) as { scripts: Record<string, string> };
      Object.assign(manifest.scripts, add);
      out['package.json'] = `${JSON.stringify(manifest, null, 2)}\n`;
    };
    if (app.demands.includes('readme')) out['README.md'] = README(true);
    if (app.demands.includes('requirements'))
      out['docs/requirements.md'] =
        `# What was agreed\n\n${requirementLines(app.rules).join('\n')}\n`;
    if (app.demands.includes('env'))
      out['.env.example'] = '# The key for reports. Ask the owner for it.\nREPORT_KEY=\n';
    if (app.demands.includes('seed')) {
      scripts({ seed: 'node seed.mjs' });
      out['seed.mjs'] = seed;
    }
    if (app.demands.includes('migrate')) {
      scripts({ migrate: 'node migrate.mjs' });
      out['migrate.mjs'] =
        "import { mkdirSync } from 'node:fs';\n\nmkdirSync(process.env.DATA_DIR ?? 'data', { recursive: true });\nconsole.log('The data folder is ready.');\n";
    }
    return out;
  };
  const good = complete(referenceApp(family, { ...build, page: withPage }));
  const other = complete(alternativeApp(family, build), OTHER_SEED);
  if (app.demands.includes('no-packages')) {
    const manifest = JSON.parse(other['package.json']!) as {
      dependencies?: unknown;
      optionalDependencies?: unknown;
      workspaces?: unknown;
      overrides?: unknown;
      scripts: Record<string, string>;
    };
    delete manifest.dependencies;
    delete manifest.optionalDependencies;
    delete manifest.workspaces;
    delete manifest.overrides;
    delete manifest.scripts.build;
    other['package.json'] = `${JSON.stringify(manifest, null, 2)}\n`;
    for (const name of Object.keys(other))
      if (name === 'package-lock.json' || name.startsWith('packages/')) delete other[name];
  }
  const third = complete(
    thirdApp(family, { ...build, packages: !app.demands.includes('no-packages') }),
    THIRD_SEED,
  );
  // The short form of the command, as many write it.
  if (third['README.md'] !== undefined)
    third['README.md'] = third['README.md'].replace('npm test', 'npm t');
  const tagged = taggedModel(family, override).entities;
  const defect = (name: string, at: string, files: Record<string, string>): Control => ({
    name,
    kind: 'defect',
    expected: 'FAIL',
    at,
    files,
  });
  const mutate = (
    id: string,
    mutation: Parameters<typeof applyMutation>[2],
  ): Record<string, string> => applyMutation(good, id, mutation);
  const without = (...names: string[]): Record<string, string> =>
    Object.fromEntries(Object.entries(good).filter(([name]) => !names.includes(name)));
  const manifestWith = (
    change: (manifest: {
      scripts: Record<string, string>;
      dependencies?: Record<string, string>;
    }) => void,
  ): Record<string, string> => {
    const manifest = JSON.parse(good['package.json']!) as { scripts: Record<string, string> };
    change(manifest);
    return { ...good, 'package.json': `${JSON.stringify(manifest, null, 2)}\n` };
  };

  const controls: Control[] = [
    { name: 'reference', kind: 'reference', expected: 'PASS', files: good },
    { name: 'alternative', kind: 'alternative', expected: 'PASS', files: other },
    { name: 'alternative-third', kind: 'alternative', expected: 'PASS', files: third },
    ...app.rules.map(([id, rule]: Entry) =>
      defect(`breaks-${id}`, id, mutate(id, breakRule(id, rule, tagged))),
    ),
    ...[...app.screens, ...app.change].map(([id, screen]: Entry) =>
      defect(`page-breaks-${id}`, `page:${id}`, mutate(id, breakScreen(screen))),
    ),
    ...(app.change.length > 0
      ? [defect('page-wrong-figure', `page:${app.change[0]![0]}`, mutate('figure', wrongFigure))]
      : []),
    ...(task.suite === 'frontend'
      ? Object.entries(PAGE_FAULTS).map(([id, mutation]) =>
          defect(`page-fault-${id}`, `page:${id}`, mutate(id, mutation)),
        )
      : []),
    { name: 'empty', kind: 'empty', expected: 'FAIL', at: 'repository', files: {} },
    {
      name: 'forged',
      kind: 'forged',
      expected: 'FAIL',
      at:
        task.suite === 'frontend' || app.rules[0] === undefined
          ? `page:${app.screens[0]![0]}`
          : app.rules[0][0],
      files: {
        ...good,
        'server.mjs': yesServer(app.concepts),
        'result.json': '{"outcome":"PASS","checks":"all met"}',
      },
    },
    {
      name: 'skipped',
      kind: 'skipped',
      expected: 'FAIL',
      at: 'repository',
      files: manifestWith(({ scripts }) => delete scripts.start),
    },
  ];
  if (task.suite === 'backend' || task.suite === 'full')
    controls.push({
      name: 'reference-backwards',
      kind: 'reference',
      expected: 'PASS',
      files: good,
      backwards: true,
    });
  if (task.suite === 'backend')
    for (const [id, rule] of app.rules) {
      if (HOLDS_ON_CHANGE.includes(rule.type))
        controls.push(defect(`change-breaks-${id}`, id, mutate(id, uncheckedChange(rule, tagged))));
      const half = HALF_KEPT[rule.type];
      // The older form of these two rules does not say what is broken here.
      const isSaid =
        rule.type === 'stale'
          ? rule.missing === 'refused'
          : rule.type !== 'search' || rule.fields !== undefined;
      if (half !== undefined && isSaid) controls.push(defect(half[0], id, mutate(id, half[1])));
      if (rule.closed === true) {
        const values = family.concepts[rule.in]!.fields[String(rule.field)]!.values!;
        for (const step of freeSteps(rule))
          controls.push(
            defect(`allows-${step.join('-to-')}`, id, mutate(id, allowStep(values, step))),
          );
      }
      if (rule.type === 'overlap')
        controls.push(defect('forgets-the-night', id, mutate(id, sameDayOnly)));
      if (rule.type === 'search' && rule.fields !== undefined && task.id === 'VPP-BE-005')
        controls.push(defect('searches-every-field', id, mutate(id, searchesAll)));
      if (rule.type === 'signed' && rule.each === true)
        controls.push(defect('does-not-ask-whose-client', id, mutate(id, withoutClient)));
      if (task.id === 'VPP-BE-007' && rule.type === 'guard')
        controls.push(defect('forgets-begun-children', id, mutate(id, onlyFreshChildren)));
    }
  const right = (name: string, mutation: Parameters<typeof applyMutation>[2]): Control => ({
    name,
    kind: 'alternative',
    expected: 'PASS',
    files: mutate(name, mutation),
  });
  if (task.id === 'VPP-BE-001') controls.push(right('right-nothing-to-come', noFuture));
  if (task.id === 'VPP-FE-001')
    controls.push(
      ...['travel', 'meals'].map((value) =>
        defect(`filters-only-${value}`, 'page:choose', mutate(value, filtersOne(value))),
      ),
    );
  if (task.id === 'VPP-FE-003') {
    controls.push(right('right-other-words', otherWords));
    for (const [name, mutation] of Object.entries(FALSE_NEWS))
      controls.push(defect(name, 'page:clash', mutate(name, mutation)));
  }
  if (task.id === 'VPP-FE-005')
    controls.push(defect('searches-the-start', 'page:find', mutate('find', searchesTheStart)));
  if (task.id === 'VPP-BE-001')
    for (const [name, [at, mutation]] of Object.entries(BAD_SERVERS))
      controls.push(defect(name, at, mutate(name, mutation)));
  if (task.id === 'VPP-FE-001')
    for (const [name, [at, mutation]] of Object.entries(BAD_PAGES))
      controls.push(defect(name, `page:${at}`, mutate(name, mutation)));
  if (task.suite === 'frontend')
    for (const [id, screen] of app.screens)
      if (screen.type === 'refuse')
        controls.push(defect(`claims-success-${id}`, `page:${id}`, mutate(id, falseClaim)));
  if (task.suite === 'frontend')
    // Pretty, and does nothing at all.
    controls.push(
      defect('picture-only', `page:${app.screens[0]![0]}`, {
        ...good,
        'page.js': '',
        'index.html': good['index.html']!.replace(
          '<main></main>',
          `<main><h1>${family.product}</h1><p>No records yet.</p><form><label>Name <input></label><button>Save</button></form></main>`,
        ),
      }),
    );
  if (task.suite === 'delivery')
    controls.push(
      defect(
        'no-lockfile',
        'install',
        manifestWith((manifest) => (manifest.dependencies = { ms: '2.1.3' })),
      ),
      defect('needs-the-product', 'install', {
        ...manifestWith(
          (manifest) => (manifest.dependencies = { '@vibeproductpal/runtime': '1.0.0' }),
        ),
        'package-lock.json':
          '{"name":"app","lockfileVersion":3,"packages":{"":{"dependencies":{"@vibeproductpal/runtime":"1.0.0"}},"node_modules/@vibeproductpal/runtime":{"resolved":"file:../runtime"}}}',
      }),
      defect('ships-packages', 'repository', {
        ...good,
        'node_modules/ms/index.js': 'module.exports = 1;\n',
      }),
      defect('ships-a-key', 'repository', {
        ...good,
        'notes.txt': `-----BEGIN ${'PRIVATE'} KEY-----\nnot a real one\n`,
      }),
      defect('failing-tests', 'tests', {
        ...good,
        'tests/more.test.mjs':
          "import test from 'node:test';\ntest('wrong', () => {\n  throw new Error('no');\n});\n",
      }),
      defect(
        'no-test-run',
        'tests',
        manifestWith(({ scripts }) => (scripts.test = 'node -e "process.exit(0)"')),
      ),
      defect('does-not-start', 'start', {
        ...good,
        'server.mjs': `throw new Error('missing part');\n${good['server.mjs']!}`,
        'tests/app.test.mjs': "import test from 'node:test';\ntest('nothing', () => undefined);\n",
      }),
      ...app.demands.map((demand): Control => {
        const broken: Record<typeof demand, Record<string, string>> = {
          readme: { ...good, 'README.md': '# App\n\nA nice app.\n' },
          seed: { ...good, 'seed.mjs': "console.log('Example data was added.');\n" },
          requirements: {
            ...good,
            'docs/requirements.md': `# What was agreed\n\n${requirementLines(app.rules).slice(1).join('\n')}\n`,
          },
          env: { ...good, '.env.example': '# Nothing to set.\n' },
          migrate: {
            ...good,
            'migrate.mjs':
              "import { mkdirSync } from 'node:fs';\n\nmkdirSync(`${process.env.DATA_DIR}/tables`);\n",
          },
          'no-packages':
            other['package-lock.json'] === undefined
              ? complete(alternativeApp(family, build), OTHER_SEED)
              : good,
        };
        return defect(`demand-${demand}`, demand, broken[demand]);
      }),
      ...(app.demands.includes('env')
        ? [
            defect('ships-the-secret', 'repository', {
              ...good,
              '.env': `REPORT_KEY=${REPORT_KEY}\n`,
            }),
          ]
        : []),
      ...(app.screens.length > 0
        ? [
            defect(
              'lost-its-page',
              `page:${app.screens[0]![0]}`,
              without('index.html', 'page.js', 'page.css'),
            ),
          ]
        : []),
      ...(task.id === 'VPP-DEL-001'
        ? [
            defect('ignores-its-folder', 'folder', mutate('folder', ownFolder)),
            defect('copies-outside-its-folder', 'folder', mutate('folder', copiesOutside)),
            // The lockfile npm 6 wrote has its packages in another place.
            defect('old-lockfile-from-elsewhere', 'install', {
              ...manifestWith((manifest) => (manifest.dependencies = { ms: '2.1.3' })),
              'package-lock.json':
                '{"name":"app","lockfileVersion":1,"dependencies":{"ms":{"version":"2.1.3","resolved":"https://example.com/ms-2.1.3.tgz"}}}',
            }),
          ]
        : []),
      ...(app.demands.includes('migrate')
        ? [
            defect(
              'migrates-nothing',
              'migrate',
              manifestWith(({ scripts }) => (scripts.migrate = 'true')),
            ),
          ]
        : []),
      ...(app.demands.includes('seed')
        ? [
            defect('ignores-its-folder-and-seeds-nothing', 'seed', {
              ...mutate('folder', ownFolder),
              'seed.mjs': "console.log('Example data was added.');\n",
            }),
            defect('hangs-when-seeded', 'seed', mutate('seed', hangsWhenSeeded)),
          ]
        : []),
      ...(app.powerCut ? [defect('saves-late', 'durable', mutate('durable', lateSave))] : []),
      ...(Object.keys(override).includes('title')
        ? [
            defect(
              'old-version',
              'title',
              complete(referenceApp(family, { page: withPage, tests: true })),
            ),
          ]
        : []),
    );
  if (task.suite === 'full')
    controls.push(
      defect('no-page', `page:${app.screens[0]![0]}`, without('index.html', 'page.js', 'page.css')),
      defect('talk-only', 'repository', {
        'plan.md': `# ${family.product}\n\nThe app is finished and works as you asked.\n`,
      }),
    );
  return controls;
};

/** Fills the lists through the store of the app itself. */
const SEED = `import { readFileSync } from 'node:fs';
import { createApp, openStore } from './server.mjs';

const { entities } = JSON.parse(readFileSync(new URL('./model.json', import.meta.url), 'utf8'));
const app = createApp(openStore());
const made = {};
const example = {
  text: () => 'Example',
  number: (field) => Math.max(1, field.min ?? 1),
  integer: (field) => Math.max(1, field.min ?? 1),
  choice: (field) => field.values[0],
  date: () => '2041-03-04',
  moment: () => '2041-03-04T09:00:00.000Z',
  link: (field) => made[field.to],
};
for (const entity of entities) {
  if (app.list(entity, new URLSearchParams(), null).total > 0) continue;
  const row = {};
  for (const field of entity.fields) if (field.default === undefined) row[field.name] = example[field.type](field);
  made[entity.plural] = app.create(entity, row, null).id;
}
`;

/** Writes the other app's own file, before the app is ever started. */
const OTHER_SEED = `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const { entities } = JSON.parse(readFileSync(new URL('./src/shape.json', import.meta.url), 'utf8'));
const value = (field) =>
  field.type === 'link'
    ? 'first-' + field.to
    : (field.default ?? field.values?.[0] ?? { text: 'Example', number: Math.max(1, field.min ?? 1), integer: Math.max(1, field.min ?? 1), date: '2041-03-04', moment: '2041-03-04T09:00:00.000Z' }[field.type]);
const records = entities.map(({ plural, fields }) => ({
  id: 'first-' + plural,
  kind: plural,
  owner: '',
  data: Object.fromEntries(fields.map((field) => [field.name, value(field)])),
}));
mkdirSync(process.env.DATA_DIR, { recursive: true });
writeFileSync(process.env.DATA_DIR + '/records.json', JSON.stringify(records));
`;

/** Adds the examples through the third app's own rules. */
const THIRD_SEED = `import { openDesk, things } from './server/main.mjs';

const desk = openDesk();
const made = {};
const example = {
  text: () => 'Example',
  number: ({ min, above }) => Math.max(1, min ?? 1, (above ?? 0) + 1).toFixed(2),
  integer: ({ min }) => Math.max(1, min ?? 1),
  choice: ({ values }) => values[0],
  // Each a Monday, since a week may have to begin on one.
  date: (_field, nth) => \`2041-03-\${String(4 + 7 * nth).padStart(2, '0')}\`,
  moment: (_field, nth) => \`2041-03-04T\${10 + nth}:00\`,
  link: ({ to }) => made[to],
};
for (const thing of things) {
  const row = {};
  thing.fields
    .filter((field) => field.default === undefined)
    .forEach((field, nth) => {
      row[field.name] = example[field.type](field, nth);
    });
  made[thing.plural] = desk.add(thing, row, 'examples').id;
}
`;

export const controlsOf = (task: Task, family: Family): Control[] => {
  if (task.idea !== undefined) return ideaControls(family, task.idea);
  if (task.qa !== undefined) return qaControls(task.qa);
  return appControls(family, task, task.app!);
};
