import { describe, expect, it } from 'vitest';
import {
  BRIEF_LINE_IDS,
  applyDiscoveryChanges,
  createBrainstormArtifact,
  discoveryAuthorityOf,
  parseProductDiscovery,
  planReadiness,
  validateBrainstormArtifact,
  type DiscoveryAuthority,
  type DiscoveryChange,
  type DiscoveryStamp,
  type PlanFindingCode,
  type ProductDiscovery,
} from '../src';

const stamp = (authority: DiscoveryAuthority, why = '', revision = 2): DiscoveryStamp => ({
  authority,
  why,
  at: '2026-12-23T10:00:00.000Z',
  revision,
});
const user = stamp('user');
const pal = stamp('product-pal');

const change = (
  current: ProductDiscovery | undefined,
  changes: readonly DiscoveryChange[],
  reservedIds: readonly string[] = [],
) => applyDiscoveryChanges(current, changes, { lineIds: BRIEF_LINE_IDS, reservedIds });
const applied = (
  current: ProductDiscovery | undefined,
  ...changes: readonly DiscoveryChange[]
): ProductDiscovery => {
  const result = change(current, changes);
  if (!result.ok) throw new Error(result.error.message);
  return result.value.discovery;
};
const item = (discovery: ProductDiscovery, id: string) => {
  const found = discovery.items.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`no ${id}`);
  return found;
};
const add = (
  kind: Extract<DiscoveryChange, { type: 'add' }>['kind'],
  text: string,
  content: Extract<DiscoveryChange, { type: 'add' }>['content'] = {},
  by: DiscoveryStamp = user,
  key?: string,
): DiscoveryChange => ({
  type: 'add',
  kind,
  content: { text, ...content },
  stamp: by,
  ...(key === undefined ? {} : { key }),
});

/** A small plan with nothing wrong in it. */
const sound = (): ProductDiscovery =>
  applied(
    undefined,
    add('person', 'Desk volunteer', {}, user, 'volunteer'),
    add('need', 'See which tools are free', { links: ['volunteer'] }, user, 'need'),
    add('requirement', 'Lend a tool to a borrower', { links: ['need'] }, user, 'lend'),
    add('criterion', 'Given a free tool, when it is lent, then it shows as out', {
      links: ['lend'],
    }),
  );
const plan = (discovery: ProductDiscovery | undefined, settled = true) => ({
  decisions: BRIEF_LINE_IDS.map((id) => ({
    id,
    label: id,
    value: settled ? `About ${id}` : '',
    status: settled ? 'Confirmed' : 'Not discussed',
    lineage: [],
  })),
  directions: [],
  unresolvedItems: [],
  contradictions: [],
  ...(discovery === undefined ? {} : { discovery }),
});
const codes = (payload: unknown, severity?: string): PlanFindingCode[] =>
  planReadiness(payload)
    .findings.filter((finding) => severity === undefined || finding.severity === severity)
    .map(({ code }) => code);

describe('requirement identities', () => {
  it('numbers each kind on its own and links items of the same batch by key', () => {
    const discovery = sound();
    expect(discovery.items.map(({ id }) => id)).toEqual([
      'person-001',
      'need-001',
      'req-001',
      'ac-001',
    ]);
    expect(item(discovery, 'req-001').content).toEqual({
      text: 'Lend a tool to a borrower',
      type: 'functional',
      priority: 'should',
      scope: 'mvp',
      links: ['need-001'],
    });
  });

  it('keeps the id, the earlier words and who changed them, for every revision', () => {
    const first = sound();
    const second = applied(first, {
      type: 'revise',
      id: 'req-001',
      content: { text: 'Lend a tool for at most 14 days' },
      stamp: stamp('user', 'Loans went on for months', 5),
    });
    const revised = item(second, 'req-001');
    expect(revised.version).toBe(2);
    expect(revised.content.links).toEqual(['need-001']);
    expect(revised.stamp).toMatchObject({ authority: 'user', why: 'Loans went on for months' });
    expect(revised.history).toEqual([
      { version: 1, content: item(first, 'req-001').content, stamp: user },
    ]);
  });

  it('does not make a new version when nothing changed', () => {
    const result = change(sound(), [
      { type: 'revise', id: 'req-001', content: { priority: 'should' }, stamp: user },
    ]);
    expect(result).toMatchObject({ ok: true, value: { changed: [{ action: 'unchanged' }] } });
    if (result.ok) expect(item(result.value.discovery, 'req-001').version).toBe(1);
  });

  it('records a removal with its reason, takes the criteria along, and never reuses the id', () => {
    const removed = applied(sound(), {
      type: 'retire',
      id: 'req-001',
      stamp: stamp('user', 'We only want a list'),
    });
    expect(item(removed, 'req-001').retired).toMatchObject({ why: 'We only want a list' });
    expect(item(removed, 'req-001').content.text).toBe('Lend a tool to a borrower');
    expect(item(removed, 'ac-001').retired?.why).toBe('req-001 was removed: We only want a list');
    const next = applied(removed, add('requirement', 'List the tools'));
    expect(next.items.at(-1)?.id).toBe('req-002');
    expect(
      change(next, [{ type: 'revise', id: 'req-001', content: { text: 'x' }, stamp: user }]),
    ).toMatchObject({ ok: false, error: { message: expect.stringContaining('never reused') } });
  });

  it('does not hand out an id that an accepted snapshot already used', () => {
    const result = change(undefined, [add('requirement', 'Another thing')], ['req-004', 'x']);
    expect(result).toMatchObject({ ok: true, value: { changed: [{ id: 'req-005' }] } });
  });

  it('applies all of a batch or none of it', () => {
    const before = sound();
    const result = change(before, [add('person', 'Borrower'), add('criterion', 'It works')]);
    expect(result).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('must link the one requirement') },
    });
    expect(before.items).toHaveLength(4);
  });
});

describe('who stands behind an item', () => {
  it('lets only the person change or remove what the person said', () => {
    const before = sound();
    for (const attempt of [
      { type: 'revise', id: 'req-001', content: { text: 'Sell tools' }, stamp: pal },
      { type: 'retire', id: 'req-001', stamp: pal },
    ] as const)
      expect(change(before, [attempt])).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('only their words can change it') },
      });
  });

  it('keeps who proposed a line apart from who agreed to it', () => {
    const proposed = applied(undefined, add('requirement', 'Remind late borrowers', {}, pal));
    expect(discoveryAuthorityOf(item(proposed, 'req-001'))).toBe('product-pal');
    expect(change(proposed, [{ type: 'confirm', id: 'req-001', stamp: pal }]).ok).toBe(false);
    const confirmed = applied(proposed, { type: 'confirm', id: 'req-001', stamp: user });
    const agreed = item(confirmed, 'req-001');
    expect(discoveryAuthorityOf(agreed)).toBe('user');
    expect(agreed).toMatchObject({ version: 1, stamp: { authority: 'product-pal' } });
    // New words from Product Pal would need the person again.
    const revised = applied(confirmed, {
      type: 'revise',
      id: 'req-001',
      content: { text: 'Remind late borrowers daily' },
      stamp: user,
    });
    expect(item(revised, 'req-001').history[0]?.confirmation).toEqual(user);
    expect(item(revised, 'req-001').confirmation).toBeUndefined();
  });

  it('lets only the person answer a question or settle a contradiction', () => {
    const open = applied(
      sound(),
      add('question', 'How long is a loan?', { links: ['req-001'] }, pal),
      add('contradiction', 'No sign-in, yet private notes', { links: ['req-001', 'problem'] }, pal),
    );
    for (const id of ['question-001', 'conflict-001'])
      expect(
        change(open, [{ type: 'revise', id, content: { resolution: 'Yes' }, stamp: pal }]),
      ).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('Only the person') },
      });
  });
});

describe('what a stored plan may contain', () => {
  it('rejects unknown fields, broken links and reused ids', () => {
    const good = sound();
    const [person, need, requirement, criterion] = good.items;
    const check = (items: readonly unknown[]) =>
      parseProductDiscovery({ schemaVersion: 1, items }, BRIEF_LINE_IDS).ok;
    expect(check(good.items)).toBe(true);
    expect(check([person, person])).toBe(false);
    expect(check([need])).toBe(false);
    expect(check([person, need, requirement, { ...criterion!, extra: 1 }])).toBe(false);
    expect(check([{ ...person!, version: 2 }])).toBe(false);
    expect(check([{ ...person!, id: 'req-001' }])).toBe(false);
    expect(check([{ ...person!, content: { text: 'A', scope: 'mvp' } }])).toBe(false);
  });

  it('needs a reason for a rejected concept', () => {
    expect(change(undefined, [add('concept', 'A paper form', { status: 'rejected' })]).ok).toBe(
      false,
    );
    expect(
      change(undefined, [
        add('concept', 'A paper form', { status: 'rejected', reason: 'It is what fails today' }),
      ]).ok,
    ).toBe(true);
  });

  it('is part of the Brainstorm artifact, and an artifact without it stays valid', () => {
    const plain = createBrainstormArtifact('p1', 'A tool library');
    expect(validateBrainstormArtifact(plain)).toEqual({ ok: true, value: plain });
    expect(validateBrainstormArtifact({ ...plain, discovery: sound() }).ok).toBe(true);
    expect(validateBrainstormArtifact({ ...plain, discovery: { items: [] } }).ok).toBe(false);
  });
});

describe('planReadiness', () => {
  it('keeps the eight-line rule for a plan without discovery items', () => {
    expect(planReadiness(plan(undefined))).toEqual({ ready: true, findings: [] });
    expect(codes(plan(undefined, false), 'blocker')).toEqual(['INCOMPLETE_BRIEF']);
    expect(planReadiness(null).ready).toBe(false);
  });

  it('finds nothing in a sound plan, and only mentions unwritten lines', () => {
    expect(planReadiness(plan(sound()))).toEqual({ ready: true, findings: [] });
    const partial = planReadiness(plan(sound(), false));
    expect(partial.ready).toBe(true);
    expect(partial.findings.map(({ code }) => code)).toEqual(['LINE_NOT_SETTLED']);
  });

  it('stops at a contradiction until the person settles it', () => {
    const open = applied(
      sound(),
      add('contradiction', 'Shared desk, private notes', { links: ['req-001', 'primary-user'] }),
    );
    expect(codes(plan(open), 'blocker')).toEqual(['CONTRADICTION_UNRESOLVED']);
    const settled = applied(open, {
      type: 'revise',
      id: 'conflict-001',
      content: { resolution: 'Notes are shared' },
      stamp: user,
    });
    expect(planReadiness(plan(settled)).ready).toBe(true);
  });

  it('stops at an empty first version', () => {
    const later = applied(sound(), {
      type: 'revise',
      id: 'req-001',
      content: { scope: 'later' },
      stamp: user,
    });
    expect(codes(plan(later), 'blocker')).toEqual(['EMPTY_MVP']);
    const question = applied(undefined, add('question', 'Who pays?'));
    expect(codes(plan(question, false), 'blocker')).toEqual(['EMPTY_MVP']);
    // One open question does not make eight confirmed lines unusable.
    expect(planReadiness(plan(question)).ready).toBe(true);
  });

  it('tells, without stopping, what is weak', () => {
    const weak = applied(
      sound(),
      add('requirement', 'Text the borrower', {}, pal, 'text'),
      add('question', 'Which number do we text?', { links: ['text'], reason: 'Costs' }, pal),
      add('question', 'What is the name?', {}, pal),
      add('evidence', 'Most tools come back late', { strength: 'observed' }, pal),
      add('evidence', 'Maybe people forget', { strength: 'guess' }, pal),
      add('assumption', 'Every borrower has a phone', { links: ['req-001'] }, stamp('assumption')),
      add('decision', 'One shared phone', {}, pal),
    );
    const result = planReadiness(plan(weak));
    expect(result.ready).toBe(true);
    const ids = (code: PlanFindingCode) =>
      result.findings.filter((finding) => finding.code === code).map((finding) => finding.ids[0]);
    expect(ids('MVP_WITHOUT_CRITERIA')).toEqual(['req-002']);
    expect(ids('QUESTION_BLOCKS_REQUIREMENT')).toEqual(['question-001']);
    expect(ids('QUESTION_OPEN')).toEqual(['question-002']);
    expect(ids('REQUIREMENT_WITHOUT_NEED')).toEqual(['req-002']);
    expect(ids('ASSUMPTION_AS_FACT')).toEqual(['req-001', 'evidence-001']);
    expect(ids('NOT_CONFIRMED_BY_PERSON')).toEqual(['req-002', 'decision-001']);
  });

  it('finds a criterion whose requirement was removed in imported data', () => {
    const good = sound();
    const items = good.items.map((entry) =>
      entry.id === 'req-001' ? { ...entry, retired: user } : entry,
    );
    expect(codes(plan({ ...good, items }))).toContain('ORPHANED_CRITERION');
  });

  it('refuses to read a broken discovery part instead of ignoring it', () => {
    expect(codes({ ...plan(undefined), discovery: { schemaVersion: 2, items: [] } })).toEqual([
      'INVALID_DISCOVERY',
    ]);
  });
});
