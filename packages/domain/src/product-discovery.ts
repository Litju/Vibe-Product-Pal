/**
 * What the person and Product Pal found out about the product, beyond the eight brief lines.
 *
 * It lives inside the one Brainstorm artifact as an optional `discovery` field, so a project
 * saved before it existed still parses and there is no second authority. Every item has one
 * shape: an id that never changes meaning, a version that grows with each change, the words of
 * every earlier version, and a stamp saying who stands behind it. Nothing is ever deleted:
 * a removed item stays as a recorded retirement, so its id can never be given to anything else.
 */
export const DISCOVERY_KINDS = [
  'person',
  'evidence',
  'need',
  'concept',
  'requirement',
  'criterion',
  'assumption',
  'question',
  'decision',
  'contradiction',
] as const;
export type DiscoveryKind = (typeof DISCOVERY_KINDS)[number];

/** Who stands behind an item: the person said it, Product Pal proposed it, or nobody knows yet. */
export const DISCOVERY_AUTHORITIES = ['user', 'product-pal', 'assumption'] as const;
export type DiscoveryAuthority = (typeof DISCOVERY_AUTHORITIES)[number];

export const REQUIREMENT_TYPES = ['functional', 'nonfunctional'] as const;
export const REQUIREMENT_PRIORITIES = ['must', 'should', 'could'] as const;
export const REQUIREMENT_SCOPES = ['mvp', 'later', 'out'] as const;
export type RequirementType = (typeof REQUIREMENT_TYPES)[number];
export type RequirementPriority = (typeof REQUIREMENT_PRIORITIES)[number];
export type RequirementScope = (typeof REQUIREMENT_SCOPES)[number];

export interface DiscoveryStamp {
  readonly authority: DiscoveryAuthority;
  readonly why: string;
  readonly at: string;
  /** The Brainstorm working revision this change made. */
  readonly revision: number;
  /** The person's own words, when they are the authority and spoke to Product Pal. */
  readonly quote?: string;
  readonly instructionReference?: string;
}

/** Which fields a kind may carry is in `KIND_RULES`. */
export interface DiscoveryContent {
  readonly text: string;
  readonly detail?: string;
  readonly role?: 'user' | 'stakeholder';
  readonly strength?: 'observed' | 'reported' | 'guess';
  readonly tradeoff?: string;
  readonly feasibility?: 'easy' | 'moderate' | 'hard';
  readonly status?: 'open' | 'chosen' | 'rejected';
  readonly reason?: string;
  readonly type?: RequirementType;
  readonly priority?: RequirementPriority;
  readonly scope?: RequirementScope;
  /** A question's answer, how a contradiction was settled, or what an assumption turned out to be. */
  readonly resolution?: string;
  /** Other items, or brief lines, this one is about. The meaning depends on the kind. */
  readonly links?: readonly string[];
}

export interface DiscoveryVersion {
  readonly version: number;
  readonly content: DiscoveryContent;
  readonly stamp: DiscoveryStamp;
  /** The person agreed to words somebody else wrote. */
  readonly confirmation?: DiscoveryStamp;
}

export interface DiscoveryItem extends DiscoveryVersion {
  readonly id: string;
  readonly kind: DiscoveryKind;
  /** Earlier versions, oldest first. */
  readonly history: readonly DiscoveryVersion[];
  readonly retired?: DiscoveryStamp;
}

export interface ProductDiscovery {
  readonly schemaVersion: 1;
  readonly items: readonly DiscoveryItem[];
}

export interface DiscoveryError {
  readonly path: string;
  readonly message: string;
}
export type DiscoveryResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DiscoveryError };

export const DISCOVERY_LIMITS = { items: 400, text: 2_000, links: 32 } as const;

type ContentKey = Exclude<keyof DiscoveryContent, 'text'>;
interface KindRule {
  readonly prefix: string;
  readonly fields: readonly ContentKey[];
  readonly defaults: Partial<DiscoveryContent>;
  /** Kinds a link may point at. `line` is one of the eight brief lines. */
  readonly linksTo: readonly (DiscoveryKind | 'line')[];
  readonly minLinks: number;
  readonly maxLinks: number;
}

const ANYTHING: KindRule['linksTo'] = [...DISCOVERY_KINDS, 'line'];
const rule = (
  prefix: string,
  fields: readonly ContentKey[],
  linksTo: KindRule['linksTo'] = [],
  defaults: Partial<DiscoveryContent> = {},
  minLinks = 0,
  maxLinks: number = DISCOVERY_LIMITS.links,
): KindRule => ({ prefix, fields, defaults, linksTo, minLinks, maxLinks });

const KIND_RULES: Readonly<Record<DiscoveryKind, KindRule>> = {
  person: rule('person', ['role', 'detail'], [], { role: 'user' }),
  evidence: rule('evidence', ['strength', 'detail', 'links'], ANYTHING, { strength: 'reported' }),
  need: rule('need', ['detail', 'links'], ['person']),
  concept: rule(
    'concept',
    ['detail', 'tradeoff', 'feasibility', 'status', 'reason', 'links'],
    ANYTHING,
    { status: 'open' },
  ),
  requirement: rule(
    'req',
    ['detail', 'type', 'priority', 'scope', 'links'],
    ['person', 'need', 'evidence', 'concept', 'decision', 'line'],
    { type: 'functional', priority: 'should', scope: 'mvp' },
  ),
  criterion: rule('ac', ['priority', 'links'], ['requirement'], { priority: 'must' }, 1, 1),
  assumption: rule('assumption', ['detail', 'resolution', 'links'], ANYTHING),
  question: rule('question', ['reason', 'resolution', 'links'], ANYTHING),
  decision: rule('decision', ['reason', 'links'], ANYTHING),
  contradiction: rule('conflict', ['detail', 'resolution', 'links'], ANYTHING, {}, 2),
};

const CHOICES: Partial<Record<ContentKey, readonly string[]>> = {
  role: ['user', 'stakeholder'],
  strength: ['observed', 'reported', 'guess'],
  feasibility: ['easy', 'moderate', 'hard'],
  status: ['open', 'chosen', 'rejected'],
  type: REQUIREMENT_TYPES,
  priority: REQUIREMENT_PRIORITIES,
  scope: REQUIREMENT_SCOPES,
};

export const discoveryFieldsFor = (kind: DiscoveryKind): readonly string[] =>
  KIND_RULES[kind].fields;
export const discoveryDefaultsFor = (kind: DiscoveryKind): Partial<DiscoveryContent> =>
  KIND_RULES[kind].defaults;
/** Kinds an item may link to. `line` is one of the eight brief lines. */
export const discoveryLinkKindsFor = (kind: DiscoveryKind): readonly (DiscoveryKind | 'line')[] =>
  KIND_RULES[kind].linksTo;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key));
const bad = (path: string, message: string): { ok: false; error: DiscoveryError } => ({
  ok: false,
  error: { path, message },
});

const contentProblem = (kind: DiscoveryKind, value: unknown): string | null => {
  const { fields, minLinks, maxLinks } = KIND_RULES[kind];
  if (!isRecord(value)) return 'content must be an object';
  const unknown = Object.keys(value).filter(
    (key) => key !== 'text' && !fields.includes(key as ContentKey),
  );
  if (unknown.length > 0)
    return `a ${kind} has no ${unknown.join(', ')}; it can carry ${['text', ...fields].join(', ')}`;
  if (typeof value.text !== 'string' || value.text.trim() === '') return `a ${kind} needs text`;
  for (const [key, entry] of Object.entries(value)) {
    const choices = CHOICES[key as ContentKey];
    if (key === 'links') {
      if (
        !Array.isArray(entry) ||
        !entry.every((id) => typeof id === 'string') ||
        new Set(entry).size !== entry.length
      )
        return 'links must be a list of different ids';
    } else if (choices !== undefined) {
      if (!choices.includes(entry as string)) return `${key} must be one of ${choices.join(', ')}`;
    } else if (typeof entry !== 'string') return `${key} must be text`;
    else if (entry.length > DISCOVERY_LIMITS.text)
      return `${key} is longer than ${DISCOVERY_LIMITS.text} characters`;
  }
  const links = (value.links as readonly string[] | undefined) ?? [];
  if (links.length < minLinks)
    return kind === 'criterion'
      ? 'a criterion must link the one requirement it checks'
      : 'a contradiction must link the two or more items that conflict';
  if (links.length > maxLinks) return `a ${kind} can link at most ${maxLinks}`;
  if (kind === 'concept' && value.status === 'rejected' && !value.reason)
    return 'a rejected concept needs the reason it was rejected';
  return null;
};

const isStamp = (value: unknown): value is DiscoveryStamp =>
  isRecord(value) &&
  only(value, ['authority', 'why', 'at', 'revision', 'quote', 'instructionReference']) &&
  (DISCOVERY_AUTHORITIES as readonly unknown[]).includes(value.authority) &&
  typeof value.why === 'string' &&
  typeof value.at === 'string' &&
  Number.isSafeInteger(value.revision) &&
  (value.quote === undefined || typeof value.quote === 'string') &&
  (value.instructionReference === undefined || typeof value.instructionReference === 'string');

const numberOf = (kind: DiscoveryKind, id: string): number | null => {
  const match = /^([a-z]+)-(\d{3,6})$/u.exec(id);
  return match !== null && match[1] === KIND_RULES[kind].prefix ? Number(match[2]) : null;
};

const linkProblem = (
  item: Pick<DiscoveryItem, 'id' | 'kind'>,
  content: DiscoveryContent,
  kinds: ReadonlyMap<string, DiscoveryKind | 'line'>,
): string | null => {
  for (const link of content.links ?? []) {
    const target = kinds.get(link);
    if (target === undefined)
      return `The ${item.kind} "${content.text}" links "${link}", which is not in this plan.`;
    if (!KIND_RULES[item.kind].linksTo.includes(target) || link === item.id)
      return `The ${item.kind} "${content.text}" cannot link "${link}", which is ${link === item.id ? 'itself' : target === 'line' ? 'a brief line' : `a ${target}`}.`;
  }
  return null;
};

/** Strict check of a stored `discovery` field. `lineIds` are the brief lines links may name. */
export const parseProductDiscovery = (
  value: unknown,
  lineIds: readonly string[],
): DiscoveryResult<ProductDiscovery> => {
  if (
    !isRecord(value) ||
    !only(value, ['schemaVersion', 'items']) ||
    value.schemaVersion !== 1 ||
    !Array.isArray(value.items) ||
    value.items.length > DISCOVERY_LIMITS.items
  )
    return bad(
      'discovery',
      `Discovery needs schemaVersion 1 and at most ${DISCOVERY_LIMITS.items} items.`,
    );
  const kinds = new Map<string, DiscoveryKind | 'line'>(lineIds.map((id) => [id, 'line']));
  for (const [index, item] of value.items.entries()) {
    const path = `discovery.items[${index}]`;
    if (
      !isRecord(item) ||
      !only(item, [
        'id',
        'kind',
        'version',
        'content',
        'stamp',
        'confirmation',
        'history',
        'retired',
      ]) ||
      !(DISCOVERY_KINDS as readonly unknown[]).includes(item.kind) ||
      typeof item.id !== 'string' ||
      !Array.isArray(item.history)
    )
      return bad(path, 'Discovery item fields are invalid.');
    const kind = item.kind as DiscoveryKind;
    if (numberOf(kind, item.id) === null)
      return bad(path, `"${item.id}" is not a valid ${kind} id.`);
    if (kinds.has(item.id)) return bad(path, `The id "${item.id}" is used twice.`);
    kinds.set(item.id, kind);
    if (item.retired !== undefined && !isStamp(item.retired))
      return bad(path, 'The retirement record is invalid.');
    for (const [position, version] of [...item.history, item].entries()) {
      if (
        !isRecord(version) ||
        version.version !== position + 1 ||
        !isStamp(version.stamp) ||
        (version.confirmation !== undefined && !isStamp(version.confirmation)) ||
        (version !== item && !only(version, ['version', 'content', 'stamp', 'confirmation']))
      )
        return bad(path, 'Discovery versions must count up from 1, each with its stamp.');
      const problem = contentProblem(kind, version.content);
      if (problem !== null) return bad(path, `${item.id}: ${problem}.`);
    }
  }
  for (const [index, item] of (value.items as readonly DiscoveryItem[]).entries())
    for (const version of [...item.history, item]) {
      const problem = linkProblem(item, version.content, kinds);
      if (problem !== null) return bad(`discovery.items[${index}]`, problem);
    }
  return { ok: true, value: value as unknown as ProductDiscovery };
};

/** The person's agreement outranks who first wrote the words. */
export const discoveryAuthorityOf = (item: DiscoveryVersion): DiscoveryAuthority =>
  item.confirmation?.authority ?? item.stamp.authority;

export const activeDiscoveryItems = (
  discovery: ProductDiscovery | undefined,
  kind?: DiscoveryKind,
): readonly DiscoveryItem[] =>
  (discovery?.items ?? []).filter(
    (item) => item.retired === undefined && (kind === undefined || item.kind === kind),
  );

export type DiscoveryChange =
  | {
      readonly type: 'add';
      readonly kind: DiscoveryKind;
      readonly content: Partial<DiscoveryContent>;
      readonly stamp: DiscoveryStamp;
      /** A name other changes in the same batch may link to before the id exists. */
      readonly key?: string;
    }
  | {
      readonly type: 'revise';
      readonly id: string;
      /** Only the fields that change. An empty string or list clears an optional one. */
      readonly content: Partial<DiscoveryContent>;
      readonly stamp: DiscoveryStamp;
    }
  | { readonly type: 'retire'; readonly id: string; readonly stamp: DiscoveryStamp }
  | { readonly type: 'confirm'; readonly id: string; readonly stamp: DiscoveryStamp };

export interface DiscoveryChanged {
  readonly id: string;
  readonly kind: DiscoveryKind;
  readonly action: 'added' | 'revised' | 'removed' | 'confirmed' | 'unchanged';
}

const merged = (
  base: Partial<DiscoveryContent>,
  patch: Partial<DiscoveryContent>,
): DiscoveryContent =>
  Object.fromEntries(
    Object.entries({ ...base, ...patch })
      .map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value] as const)
      .filter(
        ([key, value]) =>
          key === 'text' ||
          (value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0)),
      ),
  ) as unknown as DiscoveryContent;

const sameContent = (left: DiscoveryContent, right: DiscoveryContent): boolean =>
  ([...Object.keys(left), ...Object.keys(right)] as (keyof DiscoveryContent)[]).every(
    (key) => JSON.stringify(left[key]) === JSON.stringify(right[key]),
  );

/**
 * Applies a batch as one change, or none of it.
 *
 * `reservedIds` are ids this project used before, for example in an accepted snapshot whose
 * work was later rolled back. They are never handed out again.
 */
export const applyDiscoveryChanges = (
  current: ProductDiscovery | undefined,
  changes: readonly DiscoveryChange[],
  options: { readonly lineIds: readonly string[]; readonly reservedIds?: readonly string[] },
): DiscoveryResult<{
  readonly discovery: ProductDiscovery;
  readonly changed: readonly DiscoveryChanged[];
}> => {
  const items: DiscoveryItem[] = [...(current?.items ?? [])];
  const changed: DiscoveryChanged[] = [];
  const used = [...items.map(({ id }) => id), ...(options.reservedIds ?? [])];

  // Ids first, so changes in one batch can name each other in any order.
  const keys = new Map<string, string>();
  const ids = changes.map((change) => {
    if (change.type !== 'add') return change.id;
    const highest = Math.max(0, ...used.map((id) => numberOf(change.kind, id) ?? 0));
    const id = `${KIND_RULES[change.kind].prefix}-${String(highest + 1).padStart(3, '0')}`;
    used.push(id);
    if (change.key !== undefined) keys.set(change.key, id);
    return id;
  });
  const resolve = (content: Partial<DiscoveryContent>): Partial<DiscoveryContent> =>
    content.links === undefined
      ? content
      : { ...content, links: [...new Set(content.links.map((link) => keys.get(link) ?? link))] };

  for (const [index, change] of changes.entries()) {
    const path = `changes[${index}]`;
    const id = ids[index]!;
    const { stamp } = change;
    if (change.type === 'add') {
      const { kind } = change;
      const content = merged(KIND_RULES[kind].defaults, resolve(change.content));
      const problem = contentProblem(kind, content);
      if (problem !== null) return bad(path, `${kind} "${content.text ?? ''}": ${problem}.`);
      items.push({ id, kind, version: 1, content, stamp, history: [] });
      changed.push({ id, kind, action: 'added' });
      continue;
    }
    const position = items.findIndex((item) => item.id === id);
    const item = items[position];
    if (item === undefined) return bad(path, `There is no item "${id}" in this plan.`);
    if (item.retired !== undefined)
      return bad(path, `"${id}" was removed and its id is never reused. Add a new item instead.`);
    const { kind, version, content: before, confirmation, history } = item;
    const byPerson = stamp.authority === 'user';
    if (change.type === 'confirm') {
      if (!byPerson) return bad(path, `Only the person can confirm "${id}".`);
      const already = discoveryAuthorityOf(item) === 'user';
      if (!already) items[position] = { ...item, confirmation: stamp };
      changed.push({ id, kind, action: already ? 'unchanged' : 'confirmed' });
      continue;
    }
    if (discoveryAuthorityOf(item) === 'user' && !byPerson)
      return bad(
        path,
        `The person said "${id}" ("${before.text}"), so only their words can change it. Ask them first.`,
      );
    if (change.type === 'retire') {
      const open =
        ['contradiction', 'question', 'assumption'].includes(kind) &&
        before.resolution === undefined;
      const about = (before.links ?? []).map((link) => items.find((other) => other.id === link));
      // A brief line cannot be removed, so it always counts as standing.
      const standing = about.filter((other) => other?.retired === undefined).length;
      const moot = about.length > 0 && standing < (kind === 'contradiction' ? 2 : 1);
      if (open && !byPerson && !moot)
        return bad(
          path,
          `"${id}" ("${before.text}") is still open, so removing it would only hide it. Ask the person and resolve it, or revise its words.`,
        );
      items[position] = { ...item, retired: stamp };
      changed.push({ id, kind, action: 'removed' });
      if (kind !== 'requirement') continue;
      // A criterion only means something for its requirement, so it goes with it, on the record.
      for (const [at, other] of items.entries())
        if (
          other.kind === 'criterion' &&
          other.retired === undefined &&
          other.content.links?.includes(id)
        ) {
          const why = `${id} was removed${stamp.why === '' ? '' : `: ${stamp.why}`}`;
          items[at] = { ...other, retired: { ...stamp, why } };
          changed.push({ id: other.id, kind: 'criterion', action: 'removed' });
        }
      continue;
    }
    const content = merged(before, resolve(change.content));
    if (content.resolution !== before.resolution && !byPerson)
      return bad(
        path,
        kind === 'contradiction'
          ? `Only the person can settle "${id}". Ask them which side wins.`
          : `Only the person can answer "${id}". If they do not know, record an assumption instead.`,
      );
    // What an open item is about decides when it is settled, so it does not change by itself.
    if (
      ['contradiction', 'question', 'assumption'].includes(kind) &&
      before.resolution === undefined &&
      !byPerson &&
      (before.links ?? []).some((link) => !content.links?.includes(link))
    )
      return bad(
        path,
        `"${id}" is still open, so it keeps its links: ${before.links!.join(', ')}.`,
      );
    const problem = contentProblem(kind, content);
    if (problem !== null) return bad(path, `${id}: ${problem}.`);
    if (sameContent(content, before)) {
      changed.push({ id, kind, action: 'unchanged' });
      continue;
    }
    items[position] = {
      id,
      kind,
      version: version + 1,
      content,
      stamp,
      history: [
        ...history,
        {
          version,
          content: before,
          stamp: item.stamp,
          ...(confirmation === undefined ? {} : { confirmation }),
        },
      ],
    };
    changed.push({ id, kind, action: 'revised' });
  }
  const parsed = parseProductDiscovery({ schemaVersion: 1, items }, options.lineIds);
  return parsed.ok ? { ok: true, value: { discovery: parsed.value, changed } } : parsed;
};
