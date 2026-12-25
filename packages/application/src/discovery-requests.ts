import {
  BRIEF_LINE_IDS,
  DISCOVERY_KINDS,
  activeDiscoveryItems,
  discoveryAuthorityOf,
  discoveryDefaultsFor,
  discoveryFieldsFor,
  planReadiness,
  readPlanDiscovery,
  type DiscoveryAuthority,
  type DiscoveryChange,
  type DiscoveryContent,
  type DiscoveryItem,
  type DiscoveryKind,
  type DiscoveryStamp,
  type ProductDiscovery,
} from '@vibeproductpal/domain';
import {
  asksTo,
  doesNotKnow,
  normalizedText,
  replaces,
  settles,
  stands,
  wordsBehind,
  wordsSince,
  type FoundQuote,
  type PersonWords,
  type Weakening,
} from './person-words';
import { questionFor } from './said';

/** The names Product Pal uses for the eight brief lines. */
export const BRIEF_FIELD_IDS: Readonly<Record<string, (typeof BRIEF_LINE_IDS)[number]>> = {
  productDirection: 'product-direction',
  problem: 'problem',
  audience: 'primary-user',
  valueProposition: 'value-proposition',
  coreUseCases: 'core-use-cases',
  constraints: 'constraints-and-boundaries',
  successCriteria: 'success-signals',
  notes: 'open-decisions',
};

/** Content as a caller sends it. Fields that do not belong to the kind are left out. */
type RequestedContent = Partial<DiscoveryContent>;

export interface DiscoveryAddition extends RequestedContent {
  readonly kind: DiscoveryKind;
  readonly text: string;
  readonly key?: string;
  /** Requirements only: how to tell that it works. Each becomes its own criterion. */
  readonly criteria?: readonly string[];
  /** The person's exact words behind this. */
  readonly said?: string;
  readonly why?: string;
  /** True when nobody knows and this only stands in until they do. */
  readonly assumed?: boolean;
}

export interface DiscoveryRevision extends RequestedContent {
  /** An item id. `confirm` also takes a brief line. */
  readonly id: string;
  readonly action: 'revise' | 'remove' | 'confirm' | 'resolve';
  readonly criteria?: readonly string[];
  readonly said?: string;
  readonly why?: string;
}

export interface DiscoveryRequest {
  readonly add?: readonly DiscoveryAddition[];
  readonly change?: readonly DiscoveryRevision[];
}

export interface DiscoveryRequestContext {
  /** `person` edits in the workspace and needs no proof. Product Pal does. */
  readonly actor: 'person' | 'product-pal';
  readonly person: PersonWords;
  readonly at: string;
  readonly revision: number;
  readonly instructionReference?: string;
}

export type PlannedDiscovery =
  | {
      readonly ok: true;
      readonly changes: readonly DiscoveryChange[];
      /** Brief lines the person confirmed, with the stamp that says so. */
      readonly confirmedLines: readonly { readonly id: string; readonly stamp: DiscoveryStamp }[];
      readonly notes: readonly string[];
    }
  | { readonly ok: false; readonly message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const textList = (value: unknown): readonly string[] =>
  (Array.isArray(value) ? value : value === undefined ? [] : [value]).filter(
    (entry): entry is string => typeof entry === 'string' && entry.trim() !== '',
  );
const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

/** Reads a request from outside. Wrong shapes come back as one sentence the caller can act on. */
export const parseDiscoveryRequest = (
  value: unknown,
):
  | { readonly ok: true; readonly value: DiscoveryRequest }
  | { readonly ok: false; readonly message: string } => {
  const add = isRecord(value) ? (value.add ?? []) : null;
  const change = isRecord(value) ? (value.change ?? []) : null;
  if (!Array.isArray(add) || !Array.isArray(change) || add.length + change.length === 0)
    return { ok: false, message: 'Send at least one item to add or change.' };
  if (add.length + change.length > 60)
    return { ok: false, message: 'Send at most 60 items at once.' };
  for (const [index, entry] of add.entries())
    if (
      !isRecord(entry) ||
      textOf(entry.text) === undefined ||
      !(DISCOVERY_KINDS as readonly unknown[]).includes(entry.kind)
    )
      return {
        ok: false,
        message: `Item ${index + 1} needs a "text" and a "kind": ${DISCOVERY_KINDS.join(', ')}.`,
      };
  for (const [index, entry] of change.entries())
    if (
      !isRecord(entry) ||
      textOf(entry.id) === undefined ||
      !['revise', 'remove', 'confirm', 'resolve'].includes(String(entry.action))
    )
      return {
        ok: false,
        message: `Change ${index + 1} needs an "id" and an "action": revise, remove, confirm or resolve.`,
      };
  return { ok: true, value: { add, change } as unknown as DiscoveryRequest };
};

const fieldsFrom = (
  kind: DiscoveryKind,
  request: RequestedContent,
): { readonly content: RequestedContent; readonly ignored: readonly string[] } => {
  const known = [
    'detail',
    'role',
    'strength',
    'tradeoff',
    'feasibility',
    'status',
    'reason',
    'type',
    'priority',
    'scope',
  ] as const;
  const allowed = discoveryFieldsFor(kind);
  const sent = known.filter((key) => request[key] !== undefined);
  return {
    content: Object.fromEntries(
      sent.filter((key) => allowed.includes(key)).map((key) => [key, request[key]]),
    ),
    ignored: sent.filter((key) => !allowed.includes(key)),
  };
};

/** What a request does to an item besides its words, when that makes less of it. */
const weakeningsIn = (
  request: RequestedContent,
  before: Partial<DiscoveryContent>,
): readonly { readonly field: 'scope' | 'priority'; readonly how: Weakening }[] => {
  const { scope, priority } = request;
  const rank = ['could', 'should', 'must'];
  return [
    ...(scope === undefined || scope === 'mvp' || scope === before.scope
      ? []
      : [{ field: 'scope' as const, how: scope === 'out' ? ('remove' as const) : scope }]),
    ...(priority !== undefined && rank.indexOf(priority) < rank.indexOf(before.priority ?? '')
      ? [{ field: 'priority' as const, how: 'lower' as const }]
      : []),
  ];
};

/**
 * What says something about the product itself. A sentence kept as evidence, a question or a detail
 * may be a remark about another sentence, such as "nobody liked it".
 */
const TAKES_UP: ReadonlySet<DiscoveryKind> = new Set([
  'requirement',
  'person',
  'need',
  'criterion',
]);
/** The texts of the plan that can take up a sentence, so that a sentence of the person can be found in it. */
export const planTexts = (payload: unknown): readonly string[] => {
  const read = readPlanDiscovery(payload);
  const lines =
    isRecord(payload) && Array.isArray(payload.decisions) ? payload.decisions.filter(isRecord) : [];
  return [
    ...lines.flatMap(({ value }) => (typeof value === 'string' ? [value] : [])),
    ...(read.ok ? activeDiscoveryItems(read.value) : []).flatMap(({ kind, content }) =>
      TAKES_UP.has(kind) ? [content.text] : [],
    ),
  ];
};

/**
 * Turns a request into domain changes, deciding who stands behind each one.
 *
 * Every problem in the request is reported together, because each failed call costs the model
 * a whole turn, and each message says what to do next.
 */
export const planDiscoveryChanges = (
  payload: unknown,
  request: DiscoveryRequest,
  context: DiscoveryRequestContext,
): PlannedDiscovery => {
  const read = readPlanDiscovery(payload);
  if (!read.ok) return { ok: false, message: read.error.message };
  const active = activeDiscoveryItems(read.value);
  const byId = new Map((read.value?.items ?? []).map((item) => [item.id, item]));
  const lineIds: readonly string[] = BRIEF_LINE_IDS;
  const problems: string[] = [];
  const notes: string[] = [];
  const changes: DiscoveryChange[] = [];
  const confirmedLines: { id: string; stamp: DiscoveryStamp }[] = [];
  const byPerson = context.actor === 'person';
  const person: PersonWords = {
    ...context.person,
    beside: [
      ...planTexts(payload),
      ...(request.add ?? []).flatMap(({ kind, text, criteria }) => [
        ...(TAKES_UP.has(kind) ? [text] : []),
        ...textList(criteria),
      ]),
      ...(request.change ?? []).flatMap(({ id, text, criteria }) => [
        ...(TAKES_UP.has(byId.get(id)?.kind ?? 'question') ? textList(text) : []),
        ...textList(criteria),
      ]),
    ],
  };

  const stamp = (
    authority: DiscoveryAuthority,
    why: string | undefined,
    found?: FoundQuote | null,
  ): DiscoveryStamp => {
    const reference = found?.messageId ?? context.instructionReference;
    return {
      authority,
      why: (why ?? '').trim().slice(0, 500),
      at: context.at,
      revision: context.revision,
      ...(found == null ? {} : { quote: found.quote.slice(0, 500) }),
      ...(reference === undefined ? {} : { instructionReference: reference }),
    };
  };

  const additions = request.add ?? [];
  const existing = (kind: DiscoveryKind, text: string): DiscoveryItem | undefined =>
    active.find(
      (item) => item.kind === kind && normalizedText(item.content.text) === normalizedText(text),
    );
  // An item sent again is the same item, so links to it lead to the one on record.
  const keyFor = (index: number): string =>
    existing(additions[index]!.kind, additions[index]!.text)?.id ?? `@${index}`;
  const linkTo = (name: string): string | undefined => {
    const wanted = normalizedText(name);
    const batch = additions.findIndex(
      ({ key, text }) => key === name || (wanted !== '' && normalizedText(text) === wanted),
    );
    return byId.has(name) || lineIds.includes(name)
      ? name
      : batch >= 0
        ? keyFor(batch)
        : (BRIEF_FIELD_IDS[name] ??
          active.find((item) => normalizedText(item.content.text) === wanted)?.id);
  };
  const links = (names: readonly string[], owner: string): readonly string[] =>
    names.flatMap((name) => {
      const id = linkTo(name);
      if (id === undefined)
        problems.push(
          `"${name}" in the links of "${owner}" is not in the plan. Use an id from the plan, or the key or text of an item in this call.`,
        );
      return id === undefined ? [] : [id];
    });
  const textOfLink = (id: string): string => byId.get(id)?.content.text ?? '';
  const behind = (text: string, said: string | undefined): FoundQuote | null =>
    byPerson ? null : wordsBehind(person, text, said);
  const criteriaFor = (
    requirement: string,
    criteria: readonly string[],
    request: Pick<DiscoveryAddition, 'said' | 'why'>,
  ) => {
    for (const text of criteria) {
      const known = existing('criterion', text);
      if (known?.content.links?.includes(requirement) === true) continue;
      const found = behind(text, request.said);
      changes.push({
        type: 'add',
        kind: 'criterion',
        content: { text, links: [requirement] },
        stamp: stamp(byPerson || found !== null ? 'user' : 'product-pal', request.why, found),
      });
    }
  };

  for (const [index, entry] of additions.entries()) {
    const text = entry.text.trim();
    const said = textOf(entry.said);
    const why = textOf(entry.why);
    const { content, ignored } = fieldsFrom(entry.kind, entry);
    if (ignored.length > 0)
      notes.push(`"${text}": left out ${ignored.join(', ')}, which a ${entry.kind} does not have.`);
    const weakened = byPerson ? [] : weakeningsIn(content, discoveryDefaultsFor(entry.kind));
    // A yes to "leave this out" is a yes to an item that is out, and to no other.
    const found =
      weakened.length === 1
        ? (wordsBehind(person, text, said, weakened[0]!.how) ?? behind(text, said))
        : behind(text, said);
    // Out of the plan, later or optional is another thing than what they said. It is kept so, as a
    // proposal: storing it in the first version as theirs would turn "not needed" round.
    const less = weakened.find(({ how }) => found !== null && !asksTo(person, found, text, how));
    const authority: DiscoveryAuthority =
      entry.kind === 'assumption' || (entry.assumed === true && found === null)
        ? 'assumption'
        : byPerson || (found !== null && less === undefined)
          ? 'user'
          : 'product-pal';
    if (less !== undefined)
      notes.push(
        `"${text}" is kept as your proposal, because the person did not say its ${less.field}. To make it theirs, ask: ${questionFor(less.how, [text])}`,
      );
    // Their words stand behind the text. A detail that the model adds has to be in them too.
    const added =
      found !== null &&
      authority === 'user' &&
      content.detail !== undefined &&
      behind(content.detail, said) === null
        ? ['detail']
        : [];
    if (added.length > 0)
      notes.push(
        `"${text}": left out ${added.join(', ')}, because the person did not say that. Ask them, then revise it.`,
      );
    const known = existing(entry.kind, text);
    const linked = links(textList(entry.links), text);
    if (known !== undefined) {
      const confirms = authority === 'user' && discoveryAuthorityOf(known) !== 'user';
      if (confirms)
        changes.push({ type: 'confirm', id: known.id, stamp: stamp('user', why, found) });
      notes.push(
        `"${text}" is already ${known.id}${confirms ? ', now confirmed' : ''}. To change it, revise ${known.id}.`,
      );
    } else {
      if (said !== undefined && found === null && !byPerson)
        notes.push(
          `"${text}" is kept as your proposal: "${said}" does not make it theirs. That takes this exact text as a whole sentence of their latest message, with every other sentence of it in the plan too. A proposal is fine. To make it theirs, ask: ${questionFor(weakened[0]?.how ?? 'keep', [text])}`,
        );
      const reason =
        discoveryFieldsFor(entry.kind).includes('reason') && content.reason === undefined
          ? why
          : undefined;
      changes.push({
        type: 'add',
        kind: entry.kind,
        key: `@${index}`,
        content: {
          ...Object.fromEntries(Object.entries(content).filter(([key]) => !added.includes(key))),
          ...(reason === undefined ? {} : { reason }),
          text,
          ...(linked.length === 0 ? {} : { links: linked }),
        },
        stamp: stamp(authority, why, authority === 'user' ? found : null),
      });
    }
    const criteria = textList(entry.criteria);
    if (criteria.length > 0 && entry.kind !== 'requirement')
      problems.push(`Only a requirement has criteria, not the ${entry.kind} "${text}".`);
    else criteriaFor(known?.id ?? `@${index}`, criteria, entry);
  }

  for (const entry of request.change ?? []) {
    // The plan's messages name a line in plain words, so "primary user" is an id too.
    const id = BRIEF_FIELD_IDS[entry.id] ?? entry.id.trim().toLowerCase().replace(/\s+/gu, '-');
    const said = textOf(entry.said);
    const why = textOf(entry.why);
    if (lineIds.includes(id)) {
      const line = isRecord(payload)
        ? (Array.isArray(payload.decisions) ? payload.decisions : [])
            .filter(isRecord)
            .find((candidate) => candidate.id === id)
        : undefined;
      const value = textOf(line?.value);
      const found = wordsSince(person, undefined, said);
      if (entry.action !== 'confirm')
        problems.push(`"${entry.id}" is a brief line. Change its words with brainstorm_update.`);
      else if (value === undefined)
        problems.push(`"${entry.id}" is not written yet, so there is nothing to confirm.`);
      else if (!byPerson && (found === null || !stands(person, found, value)))
        problems.push(
          `To confirm "${entry.id}", ask exactly this, as your only question: ${questionFor('keep', [value])} When they say yes, put that answer in "said".`,
        );
      else confirmedLines.push({ id, stamp: stamp('user', why, found) });
      continue;
    }
    const item = byId.get(id);
    if (item === undefined) {
      problems.push(
        `There is no item "${entry.id}". The plan has: ${active.map((known) => known.id).join(', ') || 'none yet'}.`,
      );
      continue;
    }
    const owned = discoveryAuthorityOf(item) === 'user';
    const latest = item.confirmation ?? item.stamp;
    const found = byPerson ? null : wordsSince(person, latest.instructionReference, said);
    const text = textOf(entry.text);
    const weaker: readonly Weakening[] =
      entry.action === 'remove'
        ? ['remove']
        : weakeningsIn(entry, item.content).map(({ how }) => how);
    // New wording is theirs only when they agreed to put it in the place of the old one.
    const proven =
      byPerson ||
      (found !== null &&
        (text === undefined ||
          replaces(person, item.content.text, text) ||
          // Nothing of theirs is lost when their own words take the place of a proposal.
          (!owned && stands(person, found, text))) &&
        // Less of what they asked for takes words that ask for less, not only words about it.
        weaker.every((how) => asksTo(person, found, item.content.text, how)) &&
        (entry.detail === undefined || stands(person, found, entry.detail)) &&
        // The stamp covers the whole item. For a proposal, its text has to be theirs as well, and
        // saying it again says nothing about the other fields of what is theirs already.
        (owned
          ? text !== undefined || weaker.length > 0 || entry.detail !== undefined
          : stands(person, found, text ?? item.content.text) ||
            // The question about leaving it out or putting it off showed its whole text.
            (text === undefined && entry.detail === undefined && weaker.length === 1)));
    if (entry.action === 'confirm') {
      const away = weakeningsIn(item.content, discoveryDefaultsFor(item.kind)).find(
        ({ field }) => field === 'scope',
      );
      // The person cannot have agreed, in the same message, to something written after it.
      const early = !byPerson && latest.instructionReference === person.current?.id && !owned;
      if (
        !byPerson &&
        (found === null ||
          early ||
          // What the plan leaves out or puts off is agreed to as that, not as a part of it.
          (away === undefined
            ? !stands(person, found, item.content.text) &&
              !(
                item.content.priority === 'could' &&
                asksTo(person, found, item.content.text, 'lower')
              )
            : !asksTo(person, found, item.content.text, away.how)))
      )
        problems.push(
          early
            ? `The person has not seen ${id} yet. Show it to them and confirm it after they answer.`
            : `To confirm ${id}, ask exactly this, as your only question: ${questionFor(away?.how ?? 'keep', [item.content.text])} Several items of one sort can stand in one list below that question. When they say yes, put that answer in "said".`,
        );
      else changes.push({ type: 'confirm', id, stamp: stamp('user', why, found) });
      continue;
    }
    if (entry.action === 'resolve') {
      const resolution = textOf(entry.resolution) ?? text;
      if (!discoveryFieldsFor(item.kind).includes('resolution'))
        problems.push(
          `${id} is a ${item.kind}. Only a question, a contradiction or an assumption can be resolved.`,
        );
      else if (resolution === undefined)
        problems.push(`Say in "resolution" how ${id} was settled.`);
      else if (
        !byPerson &&
        (found === null ||
          doesNotKnow(found.quote) ||
          doesNotKnow(resolution) ||
          !settles(
            person,
            found,
            {
              question: item.content.text,
              ...(item.kind === 'contradiction'
                ? { sides: (item.content.links ?? []).map(textOfLink) }
                : {}),
            },
            resolution,
          ))
      )
        problems.push(
          said !== undefined && doesNotKnow(said)
            ? `The person does not know the answer to ${id}. Leave it open and add an assumption that links ${id}.`
            : `Only the person can settle ${id}, and in "resolution" stands what they said. Write a whole sentence of theirs, or ask exactly this, as your only question: ${questionFor('settle', [item.content.text, resolution])} Then put their answer in "said".`,
        );
      else
        changes.push({
          type: 'revise',
          id,
          content: { resolution },
          stamp: stamp('user', why, found),
        });
      continue;
    }
    // Criteria are items of their own, so they can be proposed for what the person said.
    const onlyCriteria =
      entry.action === 'revise' &&
      textList(entry.criteria).length > 0 &&
      [text, entry.detail, entry.links].every((value) => value === undefined) &&
      Object.keys(fieldsFrom(item.kind, entry).content).length === 0;
    if (owned && !proven && !onlyCriteria) {
      const asks: readonly string[] = [
        ...(text === undefined ? [] : [questionFor('change', [item.content.text, text])]),
        ...weaker.map((how) => questionFor(how, [item.content.text])),
        ...(entry.detail === undefined ? [] : [questionFor('keep', [entry.detail])]),
      ];
      problems.push(
        asks.length === 0
          ? `The person said ${id}: "${item.content.text}". Leave its other fields as they are. The person can set them in the plan.`
          : `The person said ${id}: "${item.content.text}". Only they can change it. They can do so in the plan themselves, or you ask exactly this, as your only question: ${asks[0]} When they say yes, put that answer in "said"${asks.length > 1 ? ', and send only that change. Ask about the others one at a time after it' : ''}.`,
      );
      continue;
    }
    const by = stamp(
      proven ? 'user' : item.stamp.authority === 'assumption' ? 'assumption' : 'product-pal',
      why ?? found?.quote,
      proven ? found : null,
    );
    if (entry.action === 'remove') {
      changes.push({ type: 'retire', id, stamp: by });
      continue;
    }
    const { content, ignored } = fieldsFrom(item.kind, entry);
    if (ignored.length > 0)
      notes.push(`${id}: left out ${ignored.join(', ')}, which a ${item.kind} does not have.`);
    const next: RequestedContent = {
      ...content,
      ...(text === undefined ? {} : { text }),
      ...(entry.links === undefined ? {} : { links: links(textList(entry.links), id) }),
    };
    const criteria = textList(entry.criteria);
    if (criteria.length > 0 && item.kind !== 'requirement')
      problems.push(`Only a requirement has criteria, not ${id}.`);
    else if (Object.keys(next).length === 0 && criteria.length === 0)
      problems.push(`Say what changes in ${id}, for example a new "text", "scope" or "priority".`);
    else {
      if (Object.keys(next).length > 0)
        changes.push({ type: 'revise', id, content: next, stamp: by });
      criteriaFor(id, criteria, entry);
    }
  }
  return problems.length > 0
    ? { ok: false, message: `Nothing was saved. ${problems.join(' ')}` }
    : { ok: true, changes, confirmedLines, notes };
};

const STANDING: Readonly<Record<DiscoveryAuthority, string>> = {
  user: 'the person said so',
  'product-pal': 'your proposal, not confirmed',
  assumption: 'assumed, nobody knows',
};

/** The readiness findings in the few words a model needs. */
export const readinessForAgent = (payload: unknown) => {
  const { ready, findings } = planReadiness(payload);
  const say = (severity: 'blocker' | 'warning', limit: number) =>
    findings
      .filter((finding) => finding.severity === severity)
      .slice(0, limit)
      .map(({ message }) => message);
  return { ready, mustSettle: say('blocker', 20), weak: say('warning', 12) };
};

/**
 * What Product Pal reads of a plan: every item once, in its current words, with who stands
 * behind it and what it used to say. The full record stays in the project.
 */
export const planForAgent = (payload: unknown): unknown => {
  const read = readPlanDiscovery(payload);
  if (!isRecord(payload) || !read.ok || read.value === undefined) return payload;
  const describe = (discovery: ProductDiscovery) =>
    discovery.items.map((item) =>
      item.retired === undefined
        ? {
            id: item.id,
            kind: item.kind,
            version: item.version,
            ...item.content,
            standing: STANDING[discoveryAuthorityOf(item)],
            ...(item.history.length === 0
              ? {}
              : { before: item.history.map(({ content }) => content.text) }),
          }
        : { id: item.id, kind: item.kind, text: item.content.text, removed: item.retired.why },
    );
  return { ...payload, discovery: describe(read.value) };
};

export { STANDING as DISCOVERY_STANDING };
