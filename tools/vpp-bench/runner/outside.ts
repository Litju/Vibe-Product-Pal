/**
 * Trials of another agent, run by hand. The person answers the same way as in a live trial, the
 * conversation is kept, and what can be known about the trial becomes a record. What nobody
 * measured is said to be unknown.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { judge } from '../oracles/index.ts';
import type { RunnerEvidence, Task } from '../spec/types.ts';
import { checkDocker, custody, leftovers } from './box.ts';
import { readTree, sha256, stable, treeHash } from './files.ts';
import { Person } from './person.ts';
import { recordFolder, runnerVersion, saveRecord, type TrialRecord } from './record.ts';
import { requireFrozen } from './score.ts';
import { evaluatorVersion, fingerprint } from './tasks.ts';
import { checkAttempt } from './totals.ts';

interface Conversation {
  readonly task: string;
  readonly fingerprint: string;
  readonly turns: { readonly agent: string; readonly person: string; readonly answered: number }[];
}
const readConversation = (task: Task, path: string): Conversation => {
  if (!existsSync(path)) return { task: task.id, fingerprint: fingerprint(task), turns: [] };
  const kept = JSON.parse(readFileSync(path, 'utf8')) as Conversation;
  if (kept.task !== task.id || kept.fingerprint !== fingerprint(task))
    throw new Error('this conversation belongs to another task');
  return kept;
};

/** The person answers one message. The file holds all that was said, outside the agent's reach. */
export const answerAgent = (task: Task, path: string, message: string): string => {
  if (task.idea === undefined || task.idea.mode === 'look-only')
    throw new Error(`nobody answers questions in ${task.id}: its brief says all there is`);
  const talk = readConversation(task, path);
  const person = new Person(task.idea);
  // The same words get the same answers, so the person remembers what was said before.
  for (const { agent } of talk.turns) person.answer(agent);
  const reply = person.answer(message);
  talk.turns.push({ agent: message, person: reply.text, answered: reply.answered });
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, `${JSON.stringify(talk, null, 2)}\n`);
  return reply.done ? `${reply.text} That is everything.` : reply.text;
};

/** What was in the starter, and what is in the agent's project now. */
export const evidenceFor = (task: Task, project: string | undefined): RunnerEvidence => {
  if (task.idea === undefined) return {};
  if (task.idea.mode !== 'look-only') return { approvals: [] };
  if (project === undefined)
    throw new Error(
      `${task.id} asks for nothing to be changed. Name the folder the agent worked in with --project.`,
    );
  const given = Object.entries(task.starter)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, text]) => [path, Buffer.from(text)] as const);
  const { files, links } = readTree(resolve(project), ['.git']);
  // The brief itself and the answer may lie there. Neither is part of the project.
  for (const own of ['TASK.md', 'answer.md']) files.delete(own);
  const state = (all: ReadonlyMap<string, Buffer>, linked: readonly string[]): string =>
    sha256(stable([treeHash(all), linked]));
  return { stateBefore: state(new Map(given), []), stateAfter: state(files, links) };
};

export const recordOutside = async (
  task: Task,
  handedOver: string,
  about: {
    readonly run: string;
    readonly trial: number;
    readonly attempt: number;
    readonly agent: string;
    readonly version: string;
    readonly model: string;
    readonly conversation?: string;
    readonly project?: string;
    readonly folder?: string;
  },
): Promise<TrialRecord> => {
  checkAttempt(about.attempt);
  const images = await checkDocker();
  const startedAt = new Date().toISOString();
  const evidence = evidenceFor(task, about.project);
  const folder = about.folder ?? recordFolder(about.run, task.id, about.trial, about.attempt);
  if (existsSync(folder)) throw new Error(`there is a trial here already: ${folder}`);
  const given = readTree(resolve(handedOver));
  const kept = join(folder, 'handed-over');
  mkdirSync(folder, { recursive: true });
  cpSync(resolve(handedOver), kept, { recursive: true, verbatimSymlinks: true });
  const talk =
    about.conversation === undefined ? undefined : readConversation(task, about.conversation);
  if (talk !== undefined)
    writeFileSync(join(folder, 'talk.json'), `${JSON.stringify(talk, null, 2)}\n`);
  const boxes = { ...custody };
  let judged: TrialRecord['judged'] = null;
  let detail: string | undefined;
  const empty = given.files.size === 0 && given.links.length === 0;
  if (!empty)
    try {
      const { checks, security } = await judge(task, given, evidence);
      judged = { checks, security };
    } catch (error) {
      detail = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    }
  return saveRecord(folder, {
    run: about.run,
    trial: about.trial,
    attempt: about.attempt,
    provenance: 'external',
    task: {
      id: task.id,
      suite: task.suite,
      family: task.family,
      split: task.split,
      track: task.track,
      mode: task.mode,
      fingerprint: fingerprint(task),
    },
    product: { name: about.agent, version: about.version },
    model: { provider: 'unknown', name: about.model },
    versions: {
      protocol: requireFrozen(),
      evaluator: evaluatorVersion(),
      runner: runnerVersion(),
      node: process.version,
      images,
    },
    limits: { requests: 0, tokens: 0, minutes: 0 },
    startedAt,
    endedAt: new Date().toISOString(),
    use: {
      requests: 0,
      refused: 0,
      tokens: { reported: null, counted: 0 },
      wallMs: 0,
      requestOutcomes: {},
      tools: {},
    },
    person: {
      turns: talk?.turns.length ?? 0,
      presses: 0,
      questionsAnswered: talk?.turns.reduce((sum, { answered }) => sum + answered, 0) ?? 0,
    },
    interventions: [],
    stages: [],
    ending: empty ? 'nothing-handed-over' : detail === undefined ? 'handed-over' : 'harness-fault',
    ...(detail === undefined ? {} : { endingDetail: detail }),
    evidence,
    notes: [
      'Run by hand. No limit was held, and requests, tokens and time are not known: they stand as 0.',
      ...(task.idea !== undefined && task.idea.mode !== 'look-only' && talk === undefined
        ? ['No conversation was kept, so the agent may never have been told the facts.']
        : []),
    ],
    artifact: empty
      ? null
      : {
          folder: 'handed-over',
          sha256: treeHash(given.files),
          files: given.files.size,
          ...(given.links.length === 0 ? {} : { links: given.links }),
        },
    judged,
    unsupported: [],
    cleanup: {
      containersOpened: custody.opened - boxes.opened,
      containersRemoved: custody.removed - boxes.removed,
      left: await leftovers(),
    },
  });
};
