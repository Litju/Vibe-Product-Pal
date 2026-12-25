import { ChevronRight } from 'lucide-react';
import type { SystemDataModel } from '@vibeproductpal/domain';
import { accessRows, dataModelRows, enforcementLine, type ProseRule } from './app-status';

/**
 * The data model a person approves, read-only: each entity, its fields in plain
 * words, and each rule with the message its author wrote. Nothing here edits.
 */
export const DataModelView = ({
  model,
  prose = [],
  heading = 'Data model',
}: {
  readonly model: SystemDataModel;
  readonly heading?: string;
  /** Rules written in words, to show which of them the app would really keep. */
  readonly prose?: readonly ProseRule[];
}) => {
  const rows = dataModelRows(model);
  return (
    <section className="data-model-view" aria-label={heading}>
      <header className="data-model-heading">
        <h3 className="overline">{heading}</h3>
        <span className="chip">
          {rows.length} {rows.length === 1 ? 'entity' : 'entities'}
        </span>
      </header>
      {rows.map((row) => (
        <details key={row.entity} className="data-model-entity" open={rows.length <= 2}>
          <summary>
            <ChevronRight aria-hidden="true" />
            <strong>{row.entity}</strong>
          </summary>
          {row.description.trim() === '' ? null : (
            <p className="data-model-description">{row.description}</p>
          )}
          {row.answers.length === 0 ? null : (
            <p className="data-model-description">
              Counts as an answer to: {row.answers.join(', ')}
            </p>
          )}
          <p className="data-model-label">Fields</p>
          <ul className="data-model-list">
            {row.fields.map((text, index) => (
              <li key={`field-${index}`}>{text}</li>
            ))}
          </ul>
          {row.rules.length === 0 ? null : (
            <>
              <p className="data-model-label">Rules</p>
              <ul className="data-model-list">
                {row.rules.map((text, index) => (
                  <li key={`rule-${index}`}>{text}</li>
                ))}
              </ul>
            </>
          )}
        </details>
      ))}
      {prose.length === 0 ? null : (
        <details className="data-model-entity" open>
          <summary>
            <ChevronRight aria-hidden="true" />
            <strong>What keeps each rule</strong>
          </summary>
          <p className="data-model-description">
            Product Pal matched these. Check that each pair says the same.
          </p>
          <ul className="data-model-list">
            {prose.map((rule, index) => (
              <li key={`prose-${index}`}>{enforcementLine(rule, model)}</li>
            ))}
          </ul>
        </details>
      )}
      {model.access === undefined ? null : (
        <details className="data-model-entity" open>
          <summary>
            <ChevronRight aria-hidden="true" />
            <strong>Who may do what</strong>
          </summary>
          <p className="data-model-description">
            People sign in. Each organization sees only its own data, and an administrator invites
            the others with a link. No email is sent, checked or used to recover a password.
          </p>
          {accessRows(model).map((row) => (
            <div key={row.entity}>
              <p className="data-model-label">{row.entity}</p>
              <ul className="data-model-list">
                {row.rules.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      )}
    </section>
  );
};
