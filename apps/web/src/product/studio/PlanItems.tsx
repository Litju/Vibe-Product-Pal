import { useState } from 'react';
import { Check, ChevronDown, PenLine, Plus, X } from 'lucide-react';
import {
  activeDiscoveryItems,
  discoveryAuthorityOf,
  discoveryDefaultsFor,
  discoveryFieldsFor,
  discoveryLinkKindsFor,
  isDiscoverySettled,
  type DiscoveryContent,
  type DiscoveryItem,
  type DiscoveryKind,
  type ProductDiscovery,
} from '@vibeproductpal/domain';
import { Mark, type MarkKind } from '../components/atelier/Atelier';
import type { BrainstormArenaSession, BrainstormPayload } from './arena-sessions';

/** The order a plan is read in: who and why, then what, then what is not known. */
const GROUPS: readonly {
  readonly kind: DiscoveryKind;
  readonly heading: string;
  readonly one: string;
}[] = [
  { kind: 'person', heading: 'People', one: 'Person' },
  { kind: 'evidence', heading: 'What shows the problem', one: 'Evidence' },
  { kind: 'need', heading: 'Needs', one: 'Need' },
  { kind: 'concept', heading: 'Alternatives', one: 'Alternative' },
  { kind: 'requirement', heading: 'Requirements', one: 'Requirement' },
  { kind: 'decision', heading: 'Decisions', one: 'Decision' },
  { kind: 'contradiction', heading: 'Contradictions', one: 'Contradiction' },
  { kind: 'question', heading: 'Open questions', one: 'Question' },
  { kind: 'assumption', heading: 'Assumptions', one: 'Assumption' },
];
const nameOf = (kind: DiscoveryKind): string =>
  kind === 'criterion' ? 'Check' : (GROUPS.find((group) => group.kind === kind)?.one ?? kind);

const LABELS: Readonly<Record<string, string>> = {
  user: 'User',
  stakeholder: 'Has a stake in it',
  observed: 'Seen first hand',
  reported: 'Somebody said so',
  guess: 'A guess',
  easy: 'Easy to build',
  moderate: 'Some work',
  hard: 'Hard to build',
  open: 'Undecided',
  chosen: 'Chosen',
  rejected: 'Rejected',
  functional: 'Something it does',
  nonfunctional: 'A quality it has',
  must: 'Must have',
  should: 'Should have',
  could: 'Could have',
  mvp: 'First version',
  later: 'Later',
  out: 'Not in this product',
};

type ChoiceField = 'role' | 'strength' | 'feasibility' | 'status' | 'type' | 'priority' | 'scope';
const CHOICES: readonly {
  readonly field: ChoiceField;
  readonly label: string;
  readonly options: readonly string[];
}[] = [
  { field: 'role', label: 'Role', options: ['user', 'stakeholder'] },
  { field: 'strength', label: 'How we know', options: ['observed', 'reported', 'guess'] },
  { field: 'type', label: 'Type', options: ['functional', 'nonfunctional'] },
  { field: 'priority', label: 'Priority', options: ['must', 'should', 'could'] },
  { field: 'scope', label: 'When', options: ['mvp', 'later', 'out'] },
  { field: 'status', label: 'State', options: ['open', 'chosen', 'rejected'] },
  { field: 'feasibility', label: 'Effort', options: ['', 'easy', 'moderate', 'hard'] },
];

type TextField = 'detail' | 'tradeoff' | 'reason' | 'resolution';
const TEXTS: readonly {
  readonly field: TextField;
  readonly label: (kind: DiscoveryKind) => string;
}[] = [
  { field: 'tradeoff', label: () => 'What you give up' },
  { field: 'reason', label: (kind) => (kind === 'question' ? 'Why it matters' : 'Reason') },
  {
    field: 'resolution',
    label: (kind) =>
      kind === 'question'
        ? 'Answer'
        : kind === 'contradiction'
          ? 'How it was settled'
          : 'What it turned out to be',
  },
  { field: 'detail', label: () => 'Details' },
];

const SOURCE = {
  user: 'confirmed',
  'product-pal': 'proposed by Product Pal',
  assumption: 'assumed',
} as const;

const markFor = (item: DiscoveryItem): MarkKind => {
  if (item.content.status === 'rejected' || item.content.scope === 'out') return 'rejected';
  if (item.kind === 'question' || item.kind === 'contradiction')
    return isDiscoverySettled(item) ? 'confirmed' : 'unresolved';
  return discoveryAuthorityOf(item) === 'user' ? 'confirmed' : 'open';
};

type Draft = Record<string, unknown> & { readonly text: string };

/** One form for every kind: it shows only what that kind can say. */
const ItemForm = ({
  kind,
  item,
  candidates,
  requirementId,
  onSave,
  onCancel,
}: {
  readonly kind: DiscoveryKind;
  readonly item?: DiscoveryItem;
  /** What this item may be about, by id. */
  readonly candidates: readonly { readonly id: string; readonly text: string }[];
  /** A new check belongs to this requirement. */
  readonly requirementId?: string;
  readonly onSave: (draft: Draft) => void;
  readonly onCancel: () => void;
}) => {
  const [text, setText] = useState(item?.content.text ?? '');
  const [values, setValues] = useState<Partial<DiscoveryContent>>({
    ...discoveryDefaultsFor(kind),
    ...item?.content,
  });
  const [links, setLinks] = useState<readonly string[]>(
    item?.content.links ?? (requirementId === undefined ? [] : [requirementId]),
  );
  const [why, setWhy] = useState('');
  const fields = discoveryFieldsFor(kind);
  const set = (field: string, value: string) =>
    setValues((current) => ({ ...current, [field]: value }));
  const needsTwo = kind === 'contradiction' && links.length < 2;
  const needsReason = values.status === 'rejected' && !values.reason?.trim();
  const choices = CHOICES.filter(({ field }) => fields.includes(field));
  const label = item === undefined ? `New ${nameOf(kind).toLowerCase()}` : `Edit ${item.id}`;
  return (
    <form
      className="decision-editor"
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim() || needsTwo || needsReason) return;
        const sent = [...choices.map(({ field }) => field), ...TEXTS.map(({ field }) => field)]
          .filter((field) => fields.includes(field) && values[field] !== undefined)
          .map((field) => [field, values[field]] as const);
        onSave({
          text: text.trim(),
          ...Object.fromEntries(sent),
          ...(fields.includes('links') ? { links } : {}),
          ...(why.trim() === '' ? {} : { why: why.trim() }),
        });
      }}
    >
      <textarea
        className="decision-editor-input"
        aria-label={nameOf(kind)}
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
        rows={3}
        autoFocus
      />
      <div className="plan-item-fields">
        {choices.length === 0 ? null : (
          <div className="inspector-grid">
            {choices.map(({ field, label: name, options }) => (
              <label className="field" key={field}>
                {name}
                <select
                  value={values[field] ?? options[0]}
                  onChange={(event) => set(field, event.target.value)}
                >
                  {options.map((option) => (
                    <option key={option} value={option}>
                      {LABELS[option] ?? 'Not judged yet'}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )}
        {TEXTS.filter(({ field }) => fields.includes(field)).map(({ field, label: name }) => (
          <label className="field" key={field}>
            {name(kind)}
            <textarea
              rows={2}
              value={values[field] ?? ''}
              onChange={(event) => set(field, event.target.value)}
            />
          </label>
        ))}
        {!fields.includes('links') || kind === 'criterion' || candidates.length === 0 ? null : (
          <fieldset className="plan-item-links">
            <legend className="field-label">
              {kind === 'contradiction' ? 'What conflicts (two or more)' : 'What it is about'}
            </legend>
            {candidates.map((candidate) => (
              <label key={candidate.id}>
                <input
                  type="checkbox"
                  checked={links.includes(candidate.id)}
                  onChange={(event) =>
                    setLinks((current) =>
                      event.target.checked
                        ? [...current, candidate.id]
                        : current.filter((id) => id !== candidate.id),
                    )
                  }
                />
                <span>{candidate.text}</span>
              </label>
            ))}
          </fieldset>
        )}
        {item === undefined ? null : (
          <label className="field">
            Why it changes
            <input
              value={why}
              placeholder="Optional"
              onChange={(event) => setWhy(event.target.value)}
            />
          </label>
        )}
        {needsReason ? <p className="field-hint">Say why it was rejected.</p> : null}
      </div>
      <div className="inline-actions">
        <button
          className="button button-accent button-sm"
          type="submit"
          disabled={!text.trim() || needsTwo || needsReason}
        >
          <Check aria-hidden="true" />
          Save
        </button>
        <button className="button button-quiet button-sm" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
};

/** One item, with its checks under it when it is a requirement. */
const PlanItem = ({
  item,
  checks = [],
  describe,
  candidatesFor,
  session,
}: {
  readonly item: DiscoveryItem;
  readonly checks?: readonly DiscoveryItem[];
  readonly describe: (id: string) => string;
  readonly candidatesFor: (
    kind: DiscoveryKind,
    self?: string,
  ) => readonly { readonly id: string; readonly text: string }[];
  readonly session: BrainstormArenaSession;
}) => {
  const [open, setOpen] = useState<'edit' | 'check' | null>(null);
  const { content, id, kind, version, history } = item;
  const mark = markFor(item);
  const authority = discoveryAuthorityOf(item);
  // What Product Pal took as the person's word for this, so they can see when it was not.
  const quote = (item.confirmation ?? item.stamp).quote;
  const facts = [
    content.scope,
    content.priority,
    content.type === 'nonfunctional' ? content.type : undefined,
    content.role === 'stakeholder' ? content.role : undefined,
    content.strength,
    content.status,
    content.feasibility,
  ].flatMap((value) => (value === undefined ? [] : [LABELS[value] ?? value]));
  const about =
    kind === 'criterion' ? [] : (content.links ?? []).map((link) => `“${describe(link)}”`);
  return (
    <li className="ledger-entry" data-editing={open === 'edit'} data-state={mark}>
      <article className="brainstorm-decision" aria-label={`${id} ${nameOf(kind)}`}>
        <span className="ledger-entry-mark">
          <Mark kind={mark} r={6} />
        </span>
        <header className="ledger-entry-heading">
          <span className="overline ledger-entry-label">
            {id}
            {version > 1 ? ` · v${version}` : ''}
          </span>
          <span className="ledger-entry-source">
            {isDiscoverySettled(item)
              ? 'settled'
              : mark === 'unresolved'
                ? 'open'
                : SOURCE[authority]}
          </span>
        </header>
        {open === 'edit' ? (
          <ItemForm
            kind={kind}
            item={item}
            candidates={candidatesFor(kind, id)}
            onCancel={() => setOpen(null)}
            onSave={(draft) => {
              session.applyDiscovery({ change: [{ ...draft, id, action: 'revise' }] });
              setOpen(null);
            }}
          />
        ) : (
          <>
            <p className="ledger-entry-value">{content.text}</p>
            {facts.length === 0 ? null : <p className="field-hint">{facts.join(' · ')}</p>}
            {TEXTS.flatMap(({ field, label }) =>
              content[field] === undefined
                ? []
                : [
                    <p className="field-hint" key={field}>
                      {label(kind)}: {content[field]}
                    </p>,
                  ],
            )}
            {about.length === 0 ? null : (
              <p className="field-hint">
                {kind === 'contradiction' ? 'Between' : 'About'} {about.join(', ')}
              </p>
            )}
            {quote === undefined ? null : <p className="field-hint">You wrote: “{quote}”</p>}
            {history.length === 0 ? null : (
              <details className="inspector-collapsible">
                <summary className="field-hint">
                  Earlier versions
                  <ChevronDown aria-hidden="true" />
                </summary>
                <ul>
                  {history.map((earlier, index) => {
                    const { why } = (history[index + 1] ?? item).stamp;
                    return (
                      <li className="field-hint" key={earlier.version}>
                        v{earlier.version}: {earlier.content.text}
                        {why === '' ? '' : ` Changed because: ${why}`}
                      </li>
                    );
                  })}
                </ul>
              </details>
            )}
            <div className="ledger-entry-actions">
              {authority === 'user' ? null : (
                <button
                  className="icon-button icon-button-raised"
                  type="button"
                  aria-label={`Confirm ${id}`}
                  title={`Confirm ${id}`}
                  onClick={() => session.applyDiscovery({ change: [{ id, action: 'confirm' }] })}
                >
                  <Check aria-hidden="true" />
                </button>
              )}
              <button
                className="icon-button icon-button-raised"
                type="button"
                aria-label={`Edit ${id}`}
                title={`Edit ${id}`}
                onClick={() => setOpen('edit')}
              >
                <PenLine aria-hidden="true" />
              </button>
              <button
                className="icon-button icon-button-raised"
                type="button"
                aria-label={`Remove ${id}`}
                title={`Remove ${id}`}
                onClick={() => session.applyDiscovery({ change: [{ id, action: 'remove' }] })}
              >
                <X aria-hidden="true" />
              </button>
            </div>
          </>
        )}
      </article>
      {kind !== 'requirement' ? null : (
        <div className="plan-item-checks">
          {checks.length === 0 ? null : (
            <ol className="ledger-entries" aria-label={`How to tell that ${id} works`}>
              {checks.map((check) => (
                <PlanItem
                  key={check.id}
                  item={check}
                  describe={describe}
                  candidatesFor={candidatesFor}
                  session={session}
                />
              ))}
            </ol>
          )}
          {open === 'check' ? (
            <ItemForm
              kind="criterion"
              candidates={[]}
              requirementId={id}
              onCancel={() => setOpen(null)}
              onSave={(draft) => {
                session.applyDiscovery({ add: [{ ...draft, kind: 'criterion' }] });
                setOpen(null);
              }}
            />
          ) : (
            <button
              className="button button-quiet button-sm"
              type="button"
              onClick={() => setOpen('check')}
            >
              <Plus aria-hidden="true" />
              Add a check
            </button>
          )}
        </div>
      )}
    </li>
  );
};

const describeWith = (payload: BrainstormPayload) => {
  const names = new Map<string, string>([
    ...payload.decisions.map(({ id, label }) => [id, label] as const),
    ...(payload.discovery?.items ?? []).map(({ id, content }) => [id, content.text] as const),
  ]);
  return (id: string): string => names.get(id) ?? id;
};

/** What was found out behind the eight lines, where the person can change every part of it. */
export const PlanItems = ({
  payload,
  session,
}: {
  readonly payload: BrainstormPayload;
  readonly session: BrainstormArenaSession;
}) => {
  const [adding, setAdding] = useState<DiscoveryKind | null>(null);
  const discovery: ProductDiscovery | undefined = payload.discovery;
  const active = activeDiscoveryItems(discovery);
  const removed = (discovery?.items ?? []).filter(({ retired }) => retired !== undefined);
  const describe = describeWith(payload);
  const candidatesFor = (kind: DiscoveryKind, self?: string) => {
    const kinds = discoveryLinkKindsFor(kind);
    return [
      ...active
        .filter((item) => item.id !== self && kinds.includes(item.kind))
        .map(({ id, content }) => ({ id, text: content.text })),
      ...(kinds.includes('line')
        ? payload.decisions
            .filter(({ value }) => value.trim() !== '')
            .map(({ id, label }) => ({ id, text: label }))
        : []),
    ];
  };
  return (
    <section className="plan-items" aria-labelledby="plan-items-title">
      <header className="data-model-heading">
        <h2 id="plan-items-title" className="overline">
          Behind the brief
        </h2>
        {active.length === 0 ? null : <span className="chip">{active.length}</span>}
      </header>
      {GROUPS.map(({ kind, heading }) => {
        const items = active.filter((item) => item.kind === kind);
        return items.length === 0 ? null : (
          <section key={kind} aria-label={heading}>
            <h3 className="field-label plan-items-heading">{heading}</h3>
            <ol className="ledger-entries">
              {items.map((item) => (
                <PlanItem
                  key={item.id}
                  item={item}
                  checks={active.filter(
                    (check) =>
                      check.kind === 'criterion' && check.content.links?.includes(item.id) === true,
                  )}
                  describe={describe}
                  candidatesFor={candidatesFor}
                  session={session}
                />
              ))}
            </ol>
          </section>
        );
      })}
      {removed.length === 0 ? null : (
        <details className="inspector-collapsible plan-items-removed">
          <summary className="field-hint">
            Removed · {removed.length}
            <ChevronDown aria-hidden="true" />
          </summary>
          <ul>
            {removed.map(({ id, content, retired }) => (
              <li className="field-hint" key={id}>
                {id}: {content.text}
                {retired === undefined || retired.why === ''
                  ? ''
                  : ` Removed because: ${retired.why}`}
              </li>
            ))}
          </ul>
        </details>
      )}
      {adding === null ? (
        <label className="field plan-items-add">
          Add to the plan
          <select
            value=""
            onChange={(event) => setAdding((event.target.value || null) as DiscoveryKind | null)}
          >
            <option value="">Choose what to add</option>
            {GROUPS.map(({ kind, one }) => (
              <option key={kind} value={kind}>
                {one}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <ItemForm
          key={adding}
          kind={adding}
          candidates={candidatesFor(adding)}
          onCancel={() => setAdding(null)}
          onSave={(draft) => {
            session.applyDiscovery({ add: [{ ...draft, kind: adding }] });
            setAdding(null);
          }}
        />
      )}
    </section>
  );
};
