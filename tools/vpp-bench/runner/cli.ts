/** The commands of VPPBench. Each ends with 0 only when what it says it checks is true. */
import { execFileSync } from 'node:child_process';
import { createPublicKey } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { controlsOf } from '../controls/index.ts';
import { parseArgs } from 'node:util';
import { judge } from '../oracles/index.ts';
import { SUITES, type Task } from '../spec/types.ts';
import { buildImages, checkDocker, custody, leftovers, removeLeftovers, room } from './box.ts';
import { BENCH, readTree, REPOSITORY, writeTree } from './files.ts';
import { FITNESS } from './fitness.ts';
import {
  findLeaks,
  HOLDOUT_VARIABLE,
  isInside,
  loadHoldout,
  publicHoldout,
  sealHoldout,
} from './holdout.ts';
import { boxProblems, judgeRoomly } from './proof.ts';
import {
  inShard,
  type Matrix,
  type MatrixRow,
  mergeMatrices,
  missingControls,
  runMatrix,
} from './matrix.ts';
import { registry, registryProblems, writeRegistry } from './registry.ts';
import { replay, type TrialRecord } from './record.ts';
import { compare, requireFrozen, report } from './score.ts';
import { alwaysFails, ONLY_TALK, type Script } from './standin.ts';
import { type Corpus, corpusOf, evaluatorVersion, fingerprint, publicCorpus } from './tasks.ts';

const MATRIX = join(BENCH, 'registry', 'control-matrix.json');
const say = (text: string): void => void process.stdout.write(`${text}\n`);
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    hermetic: { type: 'boolean', default: false },
    resume: { type: 'boolean', default: false },
    tasks: { type: 'string' },
    shard: { type: 'string' },
    containers: { type: 'string', default: '4' },
    out: { type: 'string' },
    plan: { type: 'string' },
    approval: { type: 'string' },
    ledger: { type: 'string' },
    days: { type: 'string' },
    key: { type: 'string' },
    'stand-in': { type: 'string' },
    judge: { type: 'boolean', default: false },
    agent: { type: 'string' },
    'agent-version': { type: 'string' },
    model: { type: 'string' },
    conversation: { type: 'string' },
    project: { type: 'string' },
    'product-root': { type: 'string', default: REPOSITORY },
    run: { type: 'string' },
    trial: { type: 'string', default: '1' },
    attempt: { type: 'string', default: '1' },
    requests: { type: 'string' },
  },
});
const [command = 'help', ...args] = positionals;
room.size = Number(values.containers);
if (!Number.isInteger(room.size) || room.size < 2)
  throw new Error('--containers takes a whole number of at least 2');
const find = (corpus: Corpus, id: string | undefined): Task => {
  const task = corpus.tasks.find((entry) => entry.id === id);
  if (task === undefined) throw new Error(`there is no task "${id ?? ''}"`);
  return task;
};
/** The public tasks, and the protected ones when they are here and unchanged. */
const everything = (): Corpus => {
  const holdout = loadHoldout();
  const known = publicCorpus();
  if (holdout.state !== 'present') return known;
  const hidden = corpusOf(holdout.families);
  return {
    tasks: [...known.tasks, ...hidden.tasks],
    familyOf: (id) => known.familyOf(id) ?? hidden.familyOf(id),
  };
};

const printRow = (row: MatrixRow, done: number, total: number): void =>
  say(
    `${row.ok ? 'ok ' : 'BAD'} ${String(done).padStart(4)}/${total}  ${row.task}  ${row.control}: ${row.outcome}${row.at === undefined ? '' : ` at ${row.at}`}${row.ok ? '' : `\n     ${row.reason ?? ''}`}`,
  );
const summary = (matrix: Matrix, corpus: Corpus): string[] => {
  const lines: string[] = [];
  const track = new Map(corpus.tasks.map((task) => [task.id, task]));
  for (const suite of SUITES)
    for (const kind of ['original', 'upstream-adapted'] as const) {
      const rows = matrix.rows.filter(
        (row) => track.get(row.task)?.suite === suite && track.get(row.task)?.track === kind,
      );
      if (rows.length === 0) continue;
      const tasks = new Set(rows.map((row) => row.task)).size;
      const count = (test: (row: MatrixRow) => boolean): string =>
        `${rows.filter((row) => test(row) && row.ok).length}/${rows.filter(test).length}`;
      lines.push(
        `${suite.padEnd(9)} ${kind.padEnd(16)} ${String(tasks).padStart(2)} tasks  reference ${count((row) => row.kind === 'reference')}  alternative ${count((row) => row.kind === 'alternative')}  defects ${count((row) => row.kind === 'defect')}  empty/forged/skipped ${count((row) => ['empty', 'forged', 'skipped'].includes(row.kind))}`,
      );
    }
  return lines;
};
const runControls = async (corpus: Corpus, only?: string): Promise<Matrix> => {
  const images = await checkDocker();
  mkdirSync(join(BENCH, 'runs'), { recursive: true });
  const pattern = only === undefined ? undefined : new RegExp(only, 'u');
  let fresh = 0;
  const matrix = await runMatrix(corpus, images, {
    report: (row, done, total) => {
      fresh += 1;
      printRow(row, done, total);
    },
    journal: join(BENCH, 'runs', 'controls.jsonl'),
    resume: values.resume,
    only: (task) => pattern === undefined || pattern.test(task.id),
    shard: inShard(values.shard),
  });
  // An engine under load can refuse to remove a container. Its trial was invalid and was repeated.
  const swept = await removeLeftovers();
  const left = await leftovers();
  if (left.length > 0) throw new Error(`${left.length} containers could not be removed`);
  say(
    `${fresh} controls run now, ${matrix.rows.length - fresh} taken over from the journal of this same evaluator`,
  );
  say(
    `${custody.opened} containers opened, ${custody.removed} removed at once, ${swept} removed at the end, none left`,
  );
  return matrix;
};

/** Checks that need neither Docker nor a network nor the protected tasks. */
const validate = (): string[] => {
  const problems = [...registryProblems()];
  try {
    requireFrozen();
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  return problems;
};
/** The stored matrix has to be about these very tasks and this very evaluator. */
const storedMatrix = (): string[] => {
  if (!existsSync(MATRIX)) return ['there is no control matrix'];
  const matrix = JSON.parse(readFileSync(MATRIX, 'utf8')) as Matrix;
  return [
    ...(matrix.evaluator === evaluatorVersion()
      ? []
      : ['the evaluator changed after its controls were run']),
    ...missingControls(publicCorpus(), matrix),
  ];
};
const script = (name: string): string | undefined => {
  try {
    execFileSync(
      process.execPath,
      name === 'test'
        ? ['../../node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.config.ts']
        : ['../../node_modules/typescript/bin/tsc', '--noEmit', '-p', 'tsconfig.json'],
      { cwd: BENCH, stdio: 'pipe', encoding: 'utf8' },
    );
    return undefined;
  } catch (error) {
    return String((error as { stdout?: string }).stdout ?? error).slice(-3000);
  }
};

const qualify = async (): Promise<boolean> => {
  const failures: string[] = [];
  const step = async (name: string, work: () => Promise<string[]> | string[]): Promise<void> => {
    const problems = await Promise.resolve()
      .then(work)
      .catch((error: unknown) => [error instanceof Error ? error.message : String(error)]);
    say(`${problems.length === 0 ? 'passed ' : 'FAILED '} ${name}`);
    for (const problem of problems.slice(0, 40)) say(`         ${problem}`);
    failures.push(...problems);
  };
  const wrap = (text: string | undefined): string[] => (text === undefined ? [] : [text]);
  await step('registry, briefs and frozen protocol', validate);
  await step('types', () => wrap(script('typecheck')));
  if (values.hermetic) {
    await step('tests', () => wrap(script('test')));
    await step('stored control matrix', storedMatrix);
    say('Not run here: the controls that need Docker, and the protected tasks.');
    return failures.length === 0;
  }
  const holdout = loadHoldout();
  if (holdout.state !== 'absent')
    await step('protected pack unchanged, and nothing of it here or in the history', () =>
      holdout.state === 'present' ? findLeaks(holdout.families, PUBLIC_START) : [holdout.message],
    );
  if (holdout.state === 'absent') say(`NOT RUN ${holdout.message}`);
  await step('a box is closed', async () => {
    await checkDocker();
    return await boxProblems();
  });
  await step('controls of the public tasks', async () => {
    const corpus = publicCorpus();
    const matrix = await runControls(corpus);
    writeFileSync(MATRIX, `${JSON.stringify(matrix, null, 1)}\n`);
    for (const line of summary(matrix, corpus)) say(`         ${line}`);
    return missingControls(corpus, matrix);
  });
  // These read the matrix that was just written.
  await step('tests', () => wrap(script('test')));
  if (holdout.state === 'present')
    await step('controls of the protected tasks', async () => {
      const corpus = corpusOf(holdout.families);
      const matrix = await runControls(corpus);
      // Beside the pack, not in it: its reasons quote the tasks.
      writeFileSync(
        `${holdout.folder}-control-matrix.json`,
        `${JSON.stringify(matrix, null, 1)}\n`,
      );
      for (const line of summary(matrix, corpus)) say(`         ${line}`);
      return missingControls(corpus, matrix);
    });
  return failures.length === 0;
};
/** The release this branch began at. Everything after it is searched for protected text. */
const PUBLIC_START = '833df5c676f8fb21b744156862512cefed3caa7e';

const recordsIn = (folder: string): string[] =>
  readdirSync(resolve(folder))
    .map((name) => join(resolve(folder), name))
    .filter((path) => statSync(path).isDirectory() && existsSync(join(path, 'record.json')));
const readRecords = (folder: string): TrialRecord[] =>
  recordsIn(folder).map((path) => {
    const { problems } = replay(path);
    if (problems.length > 0) throw new Error(`${path}: ${problems.join('; ')}`);
    return JSON.parse(readFileSync(join(path, 'record.json'), 'utf8')) as TrialRecord;
  });

/** Typed at the terminal and not shown, so that it stands in no history and no list of processes. */
const secret = async (question: string): Promise<string> => {
  const { stdin, stderr } = process;
  if (!stdin.isTTY) throw new Error('this has to be typed by a person at a terminal');
  stdin.setRawMode(true);
  stderr.write(question);
  stdin.setEncoding('utf8');
  let typed = '';
  try {
    for await (const part of stdin.iterator({ destroyOnReturn: false }) as AsyncIterable<string>)
      for (const key of part) {
        if (key === '\r' || key === '\n') return typed;
        if (key === '\u0003') throw new Error('stopped');
        typed = key === '\u007f' || key === '\b' ? typed.slice(0, -1) : typed + key;
      }
    return typed;
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    stderr.write('\n');
  }
};
const standInFor = async (corpus: Corpus, task: Task, kind: string): Promise<Script> => {
  if (kind === 'talk') return ONLY_TALK;
  if (kind === 'outage') return alwaysFails(503);
  if (kind !== 'reference') throw new Error('--stand-in takes reference, talk or outage');
  const { scriptFor } = await import('./scripts.ts');
  const good = controlsOf(task, corpus.familyOf(task.id)).find((c) => c.kind === 'reference')!;
  return scriptFor(task, good.files);
};
/** Whether the judge of today says the same about what is kept in a record. */
const judgedAgain = async (folder: string): Promise<string[]> => {
  const record = JSON.parse(readFileSync(join(folder, 'record.json'), 'utf8')) as TrialRecord;
  if (record.artifact === null || record.judged === null) return [];
  const task = find(everything(), record.task.id);
  if (fingerprint(task) !== record.task.fingerprint) return ['the task has changed since'];
  const { checks } = await judge(
    task,
    readTree(join(folder, record.artifact.folder)),
    record.evidence,
  );
  const before = new Map(record.judged.checks.map(({ id, status }) => [id, status]));
  return checks
    .filter(({ id, status }) => before.get(id) !== status)
    .map(({ id, status }) => `${id} is ${status} now and was ${before.get(id) ?? 'not checked'}`);
};

const HELP = `usage: pnpm -C tools/vpp-bench run bench <command>

  validate                       registry, briefs, frozen protocol
  images                         build the two container images
  matrix [--tasks <pattern>]     run controls and show them; --out writes them.
                                 --containers <n>: at most so many at once (4)
                                 --shard 3/8: only this part of them
  matrix-merge <folder>          put the parts of one run together and store them
  qualify [--hermetic]           everything above, tests, and all controls.
                                 --resume: go on after an interruption
  list                           the tasks, by suite and split
  give <task> <folder>           write what an agent may see, and nothing else
  judge <task> <folder>          judge what an agent handed over
                                 --project <folder it worked in>, when nothing was to change
  export-check <folder>          judge the sample app the product exports without a model
  owner-key <file>               make the owner's key: the private half goes to <file>
  ledger <plan>                  open the ledger of a plan on the computer that will run it,
                                 once, and show its name
  statement <plan>               what an approval of this plan covers, as it stands now
  approve <plan> --key <file> --out <file>     the owner signs that statement.
                                 --days <n>: how long it is good for (3, at most 14)
                                 --ledger <name>: when another computer runs the plan
  live --plan <file> --approval <file> <task>  one live trial of an approved plan
  live --stand-in <kind> <task>  the same path with no model behind it. <kind> is
                                 reference (does the task), talk or outage
  ask <task> <file> <message>    another agent asks the person; <file> keeps the talk
  record <task> <folder> --run <name> --agent <name> --agent-version <v> --model <name>
                                 a trial of another agent, run by hand and judged here.
                                 --conversation <file>, --project <folder it worked in>
  replay <run folder>            check records and work their outcome out again, offline.
                                 --judge: judge what was handed over again as well
  report <run folder> --plan <file>
  compare <run folder> <run folder>
  seal <folder>                  seal a protected pack outside this repository
  clean                          remove containers this harness left behind`;

const main = async (): Promise<boolean> => {
  switch (command) {
    case 'validate': {
      const problems = [...validate(), ...storedMatrix()];
      for (const problem of problems) say(problem);
      const holdout = loadHoldout();
      say(
        holdout.state === 'present' ? 'The protected pack is here and unchanged.' : holdout.message,
      );
      return problems.length === 0 && holdout.state !== 'changed';
    }
    case 'images':
      await buildImages();
      say(JSON.stringify(await checkDocker(), null, 2));
      return true;
    case 'registry':
      writeRegistry();
      return registryProblems().length === 0;
    case 'matrix': {
      const corpus = everything();
      // The reasons in a matrix quote the tasks. Those of the protected ones stay out of here.
      if (
        values.out !== undefined &&
        isInside(REPOSITORY, values.out) &&
        corpus.tasks.some(({ split }) => split === 'holdout')
      )
        throw new Error(
          `the protected tasks are here, so --out has to be outside the repository. Or unset ${HOLDOUT_VARIABLE}.`,
        );
      const matrix = await runControls(corpus, values.tasks);
      for (const line of summary(matrix, corpus)) say(line);
      if (values.out !== undefined)
        writeFileSync(resolve(values.out), `${JSON.stringify(matrix, null, 1)}\n`);
      return matrix.rows.every(({ ok }) => ok);
    }
    case 'matrix-merge': {
      const folder = resolve(args[0] ?? '');
      const parts = readdirSync(folder, { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.json'))
        .sort()
        .map((name) => JSON.parse(readFileSync(join(folder, name), 'utf8')) as Matrix);
      const matrix = mergeMatrices(parts);
      const corpus = publicCorpus();
      for (const line of summary(matrix, corpus)) say(line);
      writeFileSync(MATRIX, `${JSON.stringify(matrix, null, 1)}\n`);
      const problems = storedMatrix();
      for (const problem of problems.slice(0, 40)) say(problem);
      return problems.length === 0;
    }
    case 'qualify': {
      const passed = await qualify();
      say(passed ? 'QUALIFIED' : 'NOT QUALIFIED');
      return passed;
    }
    case 'list':
      for (const entry of registry().tasks)
        say(
          `${entry.id.padEnd(18)} ${entry.suite.padEnd(9)} ${entry.split.padEnd(11)} ${entry.track}`,
        );
      for (const id of publicHoldout().ids) say(`${id.padEnd(18)} protected`);
      return true;
    case 'give': {
      const task = find(everything(), args[0]);
      const folder = resolve(args[1] ?? '');
      if (args[1] === undefined || existsSync(folder))
        throw new Error('name a folder that does not exist yet');
      writeTree(folder, [
        ['TASK.md', task.brief],
        ...Object.entries(task.starter).map(([name, text]) => [`starter/${name}`, text] as const),
      ]);
      say(`${task.id} ${fingerprint(task)}`);
      return true;
    }
    case 'judge': {
      const { evidenceFor } = await import('./outside.ts');
      const task = find(everything(), args[0]);
      const result = await judge(
        task,
        readTree(resolve(args[1] ?? '')),
        evidenceFor(task, values.project),
      );
      for (const check of result.checks)
        say(`${check.status.padEnd(12)} ${check.id}: ${check.say}\n             ${check.detail}`);
      for (const finding of result.security) say(`security     ${finding}`);
      say(
        `${result.outcome} ${result.checks.filter(({ status }) => status === 'met').length}/${result.checks.length}`,
      );
      const reading = FITNESS[task.suite].say;
      say(reading);
      if (values.out !== undefined)
        writeFileSync(resolve(values.out), `${JSON.stringify({ ...result, reading }, null, 2)}\n`);
      return result.outcome === 'PASS';
    }
    case 'export-check': {
      const result = await judgeRoomly(resolve(args[0] ?? ''));
      for (const check of result.checks)
        say(`${check.status.padEnd(12)} ${check.id}: ${check.detail}`);
      return result.outcome === 'PASS';
    }
    case 'owner-key': {
      const { keyPrint, makeOwnerKey, OWNER_KEY } = await import('./approval.ts');
      const publicKey = makeOwnerKey(args[0] ?? '', await secret('A passphrase for the new key: '));
      writeFileSync(join(BENCH, OWNER_KEY), publicKey, { flag: 'wx' });
      say(`Fingerprint: ${keyPrint(createPublicKey(publicKey))}`);
      say(`The public half is in ${OWNER_KEY}. Commit it. Nobody but you needs ${args[0]}.`);
      return true;
    }
    case 'ledger': {
      const { readPlan } = await import('./trial.ts');
      const { openLedger } = await import('./totals.ts');
      say(openLedger(readPlan(resolve(args[0] ?? '')).plan.run));
      return true;
    }
    case 'statement': {
      const { statementOf } = await import('./trial.ts');
      say(
        JSON.stringify(
          statementOf(resolve(args[0] ?? ''), resolve(values['product-root']), values.ledger),
          null,
          2,
        ),
      );
      return true;
    }
    case 'approve': {
      const { DAYS, signStatement } = await import('./approval.ts');
      const { statementOf } = await import('./trial.ts');
      if (values.key === undefined || values.out === undefined)
        throw new Error('approve takes --key <private key> and --out <file>');
      const statement = statementOf(
        resolve(args[0] ?? ''),
        resolve(values['product-root']),
        values.ledger,
      );
      const days = values.days === undefined ? DAYS : Number(values.days);
      say(JSON.stringify(statement, null, 2));
      say(
        `Good for ${days} days from now. This guards against mistakes, not against whoever runs it:`,
      );
      say('only a limit on spending that you set at the provider does that.');
      const approval = signStatement(
        statement,
        resolve(values.key),
        await secret('To approve exactly this, give the passphrase of your key: '),
        { days },
      );
      writeFileSync(resolve(values.out), `${JSON.stringify(approval, null, 2)}\n`, { flag: 'wx' });
      say(`Approved. The signature is in ${values.out}.`);
      return true;
    }
    case 'live': {
      const { liveTrial } = await import('./trial.ts');
      const corpus = everything();
      const task = find(corpus, args[0]);
      const kind = values['stand-in'];
      return await liveTrial(
        task,
        {
          trial: Number(values.trial),
          attempt: Number(values.attempt),
          productRoot: resolve(values['product-root']),
          ...(kind === undefined ? {} : { standIn: await standInFor(corpus, task, kind) }),
          ...(values.plan === undefined ? {} : { plan: resolve(values.plan) }),
          ...(values.approval === undefined ? {} : { approval: resolve(values.approval) }),
          ...(values.run === undefined ? {} : { run: values.run }),
          ...(values.requests === undefined ? {} : { requests: Number(values.requests) }),
        },
        say,
      );
    }
    case 'ask': {
      const { answerAgent } = await import('./outside.ts');
      const [id, file, message] = args;
      if (file === undefined || message === undefined)
        throw new Error('ask takes a task, a file for the conversation and the message');
      say(answerAgent(find(everything(), id), resolve(file), message));
      return true;
    }
    case 'record': {
      const { recordOutside } = await import('./outside.ts');
      const { run, agent, model } = values;
      const version = values['agent-version'];
      if (
        args[1] === undefined ||
        run === undefined ||
        agent === undefined ||
        version === undefined ||
        model === undefined
      )
        throw new Error('record needs --run, --agent, --agent-version and --model');
      const record = await recordOutside(find(everything(), args[0]), args[1], {
        run,
        agent,
        version,
        model,
        trial: Number(values.trial),
        attempt: Number(values.attempt),
        ...(values.conversation === undefined ? {} : { conversation: values.conversation }),
        ...(values.project === undefined ? {} : { project: values.project }),
      });
      say(`${record.outcome} (${record.failure}) ${record.task.id}`);
      say(record.reading ?? '');
      return record.outcome === 'PASS';
    }
    case 'replay': {
      const folders = recordsIn(args[0] ?? '');
      if (folders.length === 0) throw new Error('there are no records here');
      let same = true;
      for (const folder of folders) {
        const result = replay(folder);
        const problems = [...result.problems, ...(values.judge ? await judgedAgain(folder) : [])];
        same &&= problems.length === 0;
        say(
          `${problems.length === 0 ? 'same' : 'DIFFERENT'} ${result.task}: ${result.recorded}${problems.length === 0 ? '' : ` (${problems.join('; ')})`}`,
        );
      }
      if (!values.judge) say('What was handed over was not judged again. --judge does that.');
      return same;
    }
    case 'report': {
      const { readPlan } = await import('./trial.ts');
      say(
        JSON.stringify(
          report(readPlan(resolve(values.plan ?? '')).planned, readRecords(args[0] ?? '')),
          null,
          2,
        ),
      );
      return true;
    }
    case 'compare':
      say(JSON.stringify(compare(readRecords(args[0] ?? ''), readRecords(args[1] ?? '')), null, 2));
      return true;
    case 'seal':
      say(JSON.stringify(sealHoldout(args[0] ?? process.env[HOLDOUT_VARIABLE] ?? ''), null, 2));
      return true;
    case 'clean':
      say(`${await removeLeftovers(true)} containers removed`);
      return true;
    default:
      say(HELP);
      return command === 'help';
  }
};

try {
  process.exitCode = (await main()) ? 0 : 1;
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
