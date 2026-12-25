import { randomBytes } from 'node:crypto';
import { makeClient, Sampler } from './api-checks.mjs';

/** Far from the days and numbers the other checks use on the same app. */
const FIRST_SLOT = 1000;

/** What a person types into a control for a value of this type. */
const typed = (field, value) =>
  field.type === 'datetime' ? String(value).slice(0, 16) : String(value);

const sameValue = (field, sent, stored) =>
  // A person types a local time, and where the page is read decides which moment that is.
  field.type === 'datetime' ? Number.isFinite(Date.parse(stored)) : stored === sent;

/**
 * Values for the form of an entity, and the rows of the app as the evaluator reads them itself.
 * The rows a reference needs are created over HTTP first.
 */
export class FormEntries {
  constructor({ url, entities, client = makeClient(url) }) {
    this.client = client;
    this.sampler = new Sampler(client, entities, randomBytes(3).toString('hex'));
    this.sampler.slot = FIRST_SLOT;
  }

  /** Every required field, optional ones a rule compares rows by, and text that no rule is about. */
  async entriesFor(entity) {
    const ruled = JSON.stringify(entity.invariants);
    // A rule compares the new row with those that are there.
    if (entity.invariants.length > 0 || entity.fields.some(({ unique }) => unique))
      await this.sampler.learn(entity);
    const body = await this.sampler.body(
      entity,
      // A checkbox is left as the form shows it.
      Object.fromEntries(
        entity.fields
          .filter(({ type }) => type === 'boolean')
          .map(({ name, defaultValue }) => [name, defaultValue ?? false]),
      ),
      {
        fill: entity.fields
          .filter(({ name, type }) => type === 'text' && !ruled.includes(`"${name}"`))
          .map(({ name }) => name),
      },
    );
    return entity.fields
      .filter(({ name, type }) => type !== 'boolean' && name in body)
      .map((field) => ({
        name: field.name,
        label: field.label,
        required: field.required,
        choose: field.type === 'enum' || field.type === 'reference',
        value: typed(field, body[field.name]),
        holds: (stored) => sameValue(field, body[field.name], stored),
      }));
  }

  /** The newest rows, or null when the app does not list them. */
  async rows(entity) {
    if (!entity.operations.includes('list')) return null;
    const first = await this.client('GET', `/api/${entity.plural}?limit=200`);
    if (first.status !== 200 || !Array.isArray(first.json?.items)) return null;
    // Rows beyond the first page could hide the new one.
    return first.json.total > first.json.items.length ? null : first.json.items;
  }
}
