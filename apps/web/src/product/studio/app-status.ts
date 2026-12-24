import type {
  EntityField,
  EntityInvariant,
  ImplementationSpecV1,
  RequirementCoverage,
  SystemDataModel,
} from '@vibeproductpal/domain';

/**
 * Pure rules the Product and System screens use to describe an app honestly:
 * what kind of app it is, whether it can be previewed, whether it is behind the
 * approved plan, what checks actually ran, and what the data model means in
 * plain words. No React here, so each rule can be tested on its own.
 */

export const FULLSTACK_PROFILE = 'fullstack-hono-pglite.v1';

export type CheckTask =
  | 'lock_dependencies'
  | 'install_dependencies'
  | 'typecheck'
  | 'test'
  | 'build'
  | 'requirements';

export type CheckStepStatus = 'not-run' | 'running' | 'passed' | 'failed';

export interface CheckStep {
  readonly task: CheckTask;
  readonly label: string;
  readonly status: CheckStepStatus;
}

/** `app` means the whole app was checked; `types` means only the type check ran. */
export type CheckProfile = 'app' | 'types';

const CHECK_LABELS: Readonly<Record<CheckTask, string>> = {
  lock_dependencies: 'Dependencies locked',
  install_dependencies: 'Dependencies installed',
  typecheck: 'Types checked',
  test: 'Tests run',
  build: 'Built',
  requirements: 'Requirements observed',
};

/** The checks a product runs, in order. A full-stack app is also tested, built and observed. */
export const checkPlanFor = (
  profile: 'app' | 'v1',
  sourcePaths: readonly string[],
): { readonly checkProfile: CheckProfile; readonly steps: readonly CheckStep[] } => {
  const hasLockfile = sourcePaths.includes('pnpm-lock.yaml');
  const tasks: CheckTask[] =
    profile === 'app'
      ? [
          ...(hasLockfile ? [] : (['lock_dependencies'] as const)),
          'install_dependencies',
          'typecheck',
          'test',
          'build',
          'requirements',
        ]
      : ['lock_dependencies', 'install_dependencies', 'typecheck'];
  return {
    checkProfile: profile === 'app' ? 'app' : 'types',
    steps: tasks.map((task) => ({ task, label: CHECK_LABELS[task], status: 'not-run' })),
  };
};

/** Full-stack when the spec says so, or when package.json declares the profile. */
export const isFullStackProduct = (
  artifact: {
    readonly implementation?: { readonly profile?: unknown } | null;
    readonly source?: {
      readonly files?: readonly { readonly path: string; readonly content: string }[];
    } | null;
  } | null,
): boolean => {
  if (artifact === null) return false;
  if (artifact.implementation?.profile === FULLSTACK_PROFILE) return true;
  const manifest = artifact.source?.files?.find((file) => file.path === 'package.json');
  if (manifest === undefined) return false;
  try {
    const parsed = JSON.parse(manifest.content) as { vpp?: { profile?: unknown } };
    return parsed.vpp?.profile === FULLSTACK_PROFILE;
  } catch {
    return false;
  }
};

/**
 * The address the server returned for a running app, or null. Only the local
 * loopback address the sandbox binds, or an https address, is ever shown in a frame.
 */
export const appPreviewUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  if (/^http:\/\/127\.0\.0\.1:\d{2,5}(\/|$)/u.test(value)) return new URL(value).href;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
    return url.href;
  } catch {
    return null;
  }
};

export interface PlanStatus {
  readonly behind: boolean;
  /** The approved arenas whose accepted snapshot is no longer the one the app was built from. */
  readonly arenas: readonly ('System' | 'Design')[];
}

/** Whether the app was built from an older System or Design than the one now accepted. */
export const planStatusFor = (
  implementation: Pick<ImplementationSpecV1, 'upstream'> | undefined,
  project: {
    readonly arenas: {
      readonly System?: { readonly currentAcceptedSnapshotId?: string | null };
      readonly Design?: { readonly currentAcceptedSnapshotId?: string | null };
    };
  },
): PlanStatus => {
  if (implementation === undefined) return { behind: false, arenas: [] };
  const arenas: ('System' | 'Design')[] = [];
  const system = project.arenas.System?.currentAcceptedSnapshotId;
  const design = project.arenas.Design?.currentAcceptedSnapshotId;
  if (
    system !== undefined &&
    system !== null &&
    system !== implementation.upstream.systemSnapshotId
  )
    arenas.push('System');
  if (
    design !== undefined &&
    design !== null &&
    design !== implementation.upstream.designSnapshotId
  )
    arenas.push('Design');
  return { behind: arenas.length > 0, arenas };
};

/** The headline for the check state, in words that say what was checked. */
export const verificationHeadline = (
  verification: 'not-checked' | 'running' | 'passed' | 'failed' | 'stale',
  checkProfile: CheckProfile,
  problems: number,
  requirements: RequirementCoverage | null = null,
  behindPlan = false,
): string => {
  switch (verification) {
    case 'not-checked':
      return 'Not checked';
    case 'running':
      return 'Running checks…';
    case 'passed':
      if (checkProfile !== 'app') return 'Types checked';
      if (behindPlan) return 'Checks passed for the earlier plan';
      // Only the evaluator's own observations count. What the app's tests say is its claim.
      if (requirements?.basis !== 'evaluator') return 'Checks passed · requirements not verified';
      return requirements.passed < requirements.total
        ? `Checks passed · ${requirements.passed} of ${requirements.total} requirements verified`
        : 'All checks passed';
    case 'failed':
      return problems > 0 ? `${problems} problem${problems === 1 ? '' : 's'}` : 'Checks failed';
    case 'stale':
      return 'Checks stale';
  }
};

const TYPE_WORDS: Readonly<Record<EntityField['type'], string>> = {
  text: 'text',
  integer: 'whole number',
  number: 'number',
  boolean: 'yes or no',
  date: 'date',
  datetime: 'date and time',
  enum: 'one of a list',
  reference: 'an item from another list',
};

/** One field in plain words, for example "Title: text, required, up to 120 characters." */
export const describeField = (field: EntityField, model: SystemDataModel): string => {
  const parts: string[] = [];
  if (field.type === 'enum' && field.values !== undefined && field.values.length > 0)
    parts.push('one of ' + field.values.join(', '));
  else if (field.type === 'reference') {
    const target = model.entities.find((entity) => entity.name === field.references);
    parts.push('an item from ' + (target?.label ?? field.references ?? 'another list'));
  } else parts.push(TYPE_WORDS[field.type]);
  parts.push(field.required ? 'required' : 'optional');
  if (field.min !== undefined && field.max !== undefined)
    parts.push('from ' + field.min + ' to ' + field.max);
  else if (field.min !== undefined) parts.push('at least ' + field.min);
  else if (field.max !== undefined) parts.push('at most ' + field.max);
  if (field.maxLength !== undefined) parts.push('up to ' + field.maxLength + ' characters');
  if (field.defaultValue !== undefined) parts.push('starts as ' + String(field.defaultValue));
  return field.label + ': ' + parts.join(', ') + '.';
};

/** A rule in plain words, followed by the message its author wrote. */
export const describeRule = (
  invariant: EntityInvariant,
  entityLabel: string,
  fieldLabel: (name: string) => string,
): string => {
  const summary =
    invariant.kind === 'unique-together'
      ? 'No two ' +
        entityLabel +
        ' rows may share the same ' +
        invariant.fields.map(fieldLabel).join(' and ') +
        '.'
      : invariant.kind === 'ordered'
        ? fieldLabel(invariant.left) + ' must come before ' + fieldLabel(invariant.right) + '.'
        : invariant.kind === 'no-overlap'
          ? 'Time ranges from ' +
            fieldLabel(invariant.start) +
            ' to ' +
            fieldLabel(invariant.end) +
            ' may not overlap.'
          : invariant.kind === 'required-when'
            ? fieldLabel(invariant.field) +
              ' is needed once ' +
              fieldLabel(invariant.when.field) +
              ' is ' +
              invariant.when.values.join(' or ') +
              '.'
            : invariant.kind === 'locked-when'
              ? 'Once ' +
                fieldLabel(invariant.when.field) +
                ' is ' +
                invariant.when.values.join(' or ') +
                ', nothing else may change and the ' +
                entityLabel +
                ' cannot be deleted.'
              : invariant.kind === 'limit'
                ? 'At most ' +
                  invariant.max +
                  ' ' +
                  entityLabel +
                  ' rows for the same ' +
                  invariant.scope.map(fieldLabel).join(' and ') +
                  (invariant.ignoreWhen === undefined
                    ? '.'
                    : ', not counting ' + invariant.ignoreWhen.values.join(' or ') + '.')
                : fieldLabel(invariant.field) +
                  ' moves only along these steps: ' +
                  invariant.allowed.map((edge) => edge.from + ' → ' + edge.to).join(', ') +
                  '. A new one starts as ' +
                  invariant.initial +
                  '.';
  return summary + ' Rule message: "' + invariant.message + '"';
};

/** A rule in prose, as the architecture has it. */
export interface ProseRule {
  readonly name: string;
  readonly text: string;
  readonly enforcedBy: readonly string[];
}

/** Rules, limits and failure modes of a System payload or proposal, read defensively. */
export const proseRulesOf = (payload: unknown): readonly ProseRule[] => {
  const record = (value: unknown): Readonly<Record<string, unknown>> =>
    value !== null && typeof value === 'object' ? (value as Readonly<Record<string, unknown>>) : {};
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return ['rules', 'constraints', 'failureModes'].flatMap((collection) => {
    const list = record(payload)[collection];
    return (Array.isArray(list) ? list : []).map(record).map((item) => ({
      name: text(item.name),
      text: [item.condition, item.effect, item.description].map(text).filter(Boolean).join(' '),
      enforcedBy: Array.isArray(item.enforcedBy) ? item.enforcedBy.map(text) : [],
    }));
  });
};

/**
 * What the plan counts as enforced, next to what really would be. Product Pal makes the link, so
 * the person has to see both sides to approve it.
 */
export const enforcementLine = (rule: ProseRule, model: SystemDataModel): string => {
  if (rule.enforcedBy.length === 0) return `${rule.name}: the app does not enforce this.`;
  const kept = rule.enforcedBy.map((target) => {
    if (target === 'access') return 'the rules of who may do what';
    const [name, id] = target.split('.');
    const entity = model.entities.find((candidate) => candidate.name === name);
    const invariant = entity?.invariants.find((candidate) => candidate.id === id);
    if (entity === undefined || invariant === undefined) return `${target}, which does not exist`;
    return describeRule(
      invariant,
      entity.label,
      (field) => entity.fields.find((candidate) => candidate.name === field)?.label ?? field,
    ).split(' Rule message:')[0]!;
  });
  return `${rule.name} (“${rule.text}”) is kept as: ${kept.join(' ')}`;
};

/** The data model as rows a person can read before they approve it. */
export interface DataModelRow {
  readonly entity: string;
  readonly description: string;
  readonly fields: readonly string[];
  readonly rules: readonly string[];
  /** The decisions this counts as an answer to. */
  readonly answers: readonly string[];
}

export const dataModelRows = (model: SystemDataModel): readonly DataModelRow[] =>
  model.entities.map((entity) => {
    const fieldLabel = (name: string) =>
      entity.fields.find((field) => field.name === name)?.label ?? name;
    return {
      entity: entity.label,
      description: entity.description,
      fields: entity.fields.map((field) => describeField(field, model)),
      answers: entity.brainstormRefs,
      rules: entity.invariants.map((invariant) =>
        describeRule(invariant, entity.label, fieldLabel),
      ),
    };
  });

const OPERATION_WORDS = {
  list: 'see the list',
  read: 'open one',
  create: 'add',
  update: 'change',
  delete: 'delete',
} as const;

/** Who may do what, one entity at a time, in the words a person approves. */
export const accessRows = (
  model: SystemDataModel,
): readonly { readonly entity: string; readonly rules: readonly string[] }[] => {
  const { access } = model;
  if (access === undefined) return [];
  const people = (roles: readonly string[] = []) =>
    roles.map((name) => access.roles.find((role) => role.name === name)?.label ?? name).join(', ');
  return access.entities.map((rule) => {
    const entity = model.entities.find(({ name }) => name === rule.entity);
    const fieldLabel = (name: string) =>
      entity?.fields.find((field) => field.name === name)?.label ?? name;
    return {
      entity: entity?.label ?? rule.entity,
      rules: [
        ...(entity?.operations ?? []).map(
          (operation) =>
            'May ' + OPERATION_WORDS[operation] + ': ' + people(rule.allow[operation]) + '.',
        ),
        ...(rule.ownRows === undefined
          ? []
          : [
              people(rule.ownRows.roles) +
                ': only what they added themselves (' +
                rule.ownRows.operations.join(', ') +
                ').',
            ]),
        ...(rule.guards ?? []).map(
          (guard) =>
            'Only ' +
            people(guard.roles) +
            ' may set ' +
            fieldLabel(guard.field) +
            ' to ' +
            guard.values.join(', ') +
            ', or change a row that has it.',
        ),
      ],
    };
  });
};

/** The gaps as "Not built" lines, in the order the spec gives them. */
export const notBuiltLines = (
  gaps: readonly { readonly reason: string }[] | undefined,
): readonly string[] => (gaps ?? []).map((gap) => gap.reason);
