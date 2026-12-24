import type { GeneratedFile, ImplementationSpecV1 } from '../implementation-spec';
import { ACCESS_NOT_SUPPORTED, accessRuleLines } from './access-docs';
import { entityPaths } from './naming';

/** A markdown table cell: pipes and line breaks would break the table, so both are neutralised. */
const cell = (value: string): string => value.replace(/\|/gu, '\\|').replace(/\r?\n/gu, ' ');

const table = (headers: readonly string[], rows: readonly (readonly string[])[]): string[] => [
  '| ' + headers.map(cell).join(' | ') + ' |',
  '| ' + headers.map(() => '---').join(' | ') + ' |',
  ...rows.map((row) => '| ' + row.map(cell).join(' | ') + ' |'),
];

/** The plan's own checks, for a person to go through. Nothing for a plan that has none. */
const criteriaSection = (spec: ImplementationSpecV1): readonly string[] => {
  const rows = spec.requirements.flatMap(({ id, version, criteria }) =>
    (criteria ?? []).map((criterion) => [
      criterion.id,
      `${id} v${version ?? 1}`,
      criterion.priority,
      criterion.text,
    ]),
  );
  return rows.length === 0
    ? []
    : [
        '## Acceptance criteria',
        '',
        ...table(['Check', 'Requirement', 'Priority', 'How to tell'], rows),
        '',
      ];
};

const requirementsDoc = (spec: ImplementationSpecV1): string => {
  const traced = (id: string): string[] =>
    spec.dataModel.entities
      .filter((entity) => entity.brainstormRefs.includes(id))
      .map((entity) => entity.name)
      .concat(spec.dataModel.access?.brainstormRefs.includes(id) ? ['the access rules'] : []);
  const rows = spec.requirements.map((requirement) => {
    const by = traced(requirement.id);
    return [
      requirement.id,
      requirement.title,
      requirement.statement,
      by.length > 0 ? 'Traced to ' + by.join(', ') : 'GAP: no entity traces to this decision',
    ];
  });
  return [
    '# Requirements',
    '',
    'Generated from the accepted Brainstorm decisions. Do not edit: regenerate from the snapshots.',
    '',
    '- Product: ' + spec.productName,
    '- Profile: ' + spec.profile,
    '- Specification fingerprint: `' + spec.specFingerprint + '`',
    '',
    '## Accepted decisions',
    '',
    ...table(['Decision', 'Title', 'Statement', 'Status'], rows),
    '',
    ...criteriaSection(spec),
    '## Gaps',
    '',
    spec.gaps.length === 0
      ? 'None.'
      : 'These approved items are not implemented by the generated code. They are listed, never assumed done.',
    '',
    ...table(
      ['Gap', 'Source', 'Reason'],
      spec.gaps.map((gap) => [gap.sourceId, gap.source, gap.reason]),
    ),
    '',
  ].join('\n');
};

const architectureDoc = (spec: ImplementationSpecV1): string => {
  const sections: string[] = [
    '# Architecture',
    '',
    'Generated from the accepted System architecture and data model.',
    '',
    '## Runtime',
    '',
    'One Node 24 process serves the API and the built UI on one port (`PORT`, default 3000).',
    'The database is PGlite in `DATA_DIR` (default `./data`), or PostgreSQL when `DATABASE_URL` is set.',
    'Migrations are Drizzle migrations in `drizzle/`, applied at startup and idempotent on restart.',
    '',
    '## Entities',
    '',
  ];
  if (spec.dataModel.entities.length === 0)
    sections.push('No entities: this product stores no data.', '');
  for (const entity of spec.dataModel.entities) {
    sections.push('### ' + entity.label + ' (`' + entity.plural + '`)', '', entity.description, '');
    sections.push(
      ...table(
        ['Field', 'Type', 'Required', 'Options'],
        entity.fields.map((field) => [
          field.name,
          field.type,
          field.required ? 'yes' : 'no',
          [
            field.unique ? 'unique' : '',
            field.values ? 'values: ' + field.values.join(', ') : '',
            field.min !== undefined ? 'min ' + String(field.min) : '',
            field.max !== undefined ? 'max ' + String(field.max) : '',
            field.maxLength !== undefined ? 'maxLength ' + String(field.maxLength) : '',
            field.references
              ? 'references ' +
                field.references +
                ' (on delete ' +
                (field.onDelete ?? 'restrict') +
                ')'
              : '',
            field.defaultValue !== undefined ? 'default ' + String(field.defaultValue) : '',
          ]
            .filter((part) => part !== '')
            .join('; ') || '-',
        ]),
      ),
      '',
    );
    if (entity.invariants.length > 0) {
      sections.push('Rules:', '');
      for (const invariant of entity.invariants)
        sections.push('- `' + invariant.id + '` (' + invariant.kind + '): ' + invariant.message);
      sections.push('');
    }
    sections.push(
      'Operations: ' +
        entity.operations.join(', ') +
        '. Files: ' +
        entityPaths(entity).join(', ') +
        '.',
      '',
    );
  }
  if (spec.dataModel.access !== undefined)
    sections.push(
      '## Access',
      '',
      '`users`, `organizations` and `memberships` are separate tables; a unique constraint keeps an account in',
      'one organization. Every other table has `organization_id`, and its foreign keys include it, so the',
      'database refuses a row that points into another organization. `server/auth/guard.ts` runs before every',
      '`/api` route and applies `server/auth/policy.ts`. A route without a rule there is refused.',
      '',
      ...accessRuleLines(spec, spec.dataModel.access),
      '',
      'Not supported:',
      '',
      ...ACCESS_NOT_SUPPORTED.map((line) => '- ' + line),
      '',
    );
  sections.push('## Endpoints', '');
  sections.push(
    ...table(
      ['Id', 'Method', 'Path', 'Success', 'Errors'],
      spec.endpoints.map((endpoint) => [
        endpoint.id,
        endpoint.method,
        endpoint.path,
        String(endpoint.successStatus),
        endpoint.errorStatuses.join(', '),
      ]),
    ),
    '',
  );
  sections.push(
    '## Layout',
    '',
    'Server: `server/` (app, db, schema, errors, values, routes per entity, seed, migrate, dev, index, static).',
    'Database: `drizzle/0000_init.sql` and `drizzle/meta/_journal.json`.',
    'Client: `src/` and `index.html`, built by Vite into `dist/`.',
    '',
  );
  return sections.join('\n');
};

const traceabilityDoc = (spec: ImplementationSpecV1): string =>
  [
    '# Traceability',
    '',
    'Each upstream item and the generated paths that implement it. Gaps are listed, not hidden.',
    '',
    '## Sources',
    '',
    ...table(
      ['Kind', 'Source', 'Generated paths'],
      spec.traces.map((trace) => [
        trace.sourceKind,
        trace.sourceId,
        trace.paths.length > 0 ? trace.paths.join(', ') : '-',
      ]),
    ),
    '',
    '## Acceptance predicates',
    '',
    ...table(
      ['Kind', 'Target', 'Requirements', 'Statement'],
      spec.predicates.map((predicate) => [
        predicate.kind,
        predicate.target,
        predicate.requirementIds.length > 0 ? predicate.requirementIds.join(', ') : '-',
        predicate.statement,
      ]),
    ),
    '',
    '## Gaps',
    '',
    ...table(
      ['Gap', 'Source', 'Reason'],
      spec.gaps.map((gap) => [gap.sourceId, gap.source, gap.reason]),
    ),
    '',
  ].join('\n');

/** docs/requirements.md, docs/architecture.md and docs/traceability.md, generated from the spec. */
export const generateDocs = (spec: ImplementationSpecV1): GeneratedFile[] => [
  { path: 'docs/architecture.md', content: architectureDoc(spec) },
  { path: 'docs/requirements.md', content: requirementsDoc(spec) },
  { path: 'docs/traceability.md', content: traceabilityDoc(spec) },
];
