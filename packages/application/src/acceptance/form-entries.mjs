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

  /** Every required field, and optional text that no rule is about. */
  async entriesFor(entity) {
    this.sampler.slot += 1;
    const { slot } = this.sampler;
    const ruled = JSON.stringify(entity.invariants);
    const entries = [];
    for (const [index, field] of entity.fields.entries()) {
      if (field.type === 'boolean') continue;
      if (!field.required && (field.type !== 'text' || ruled.includes(`"${field.name}"`))) continue;
      const value = await this.sampler.value(entity, field, slot, index + 1);
      entries.push({
        name: field.name,
        label: field.label,
        required: field.required,
        choose: field.type === 'enum' || field.type === 'reference',
        value: typed(field, value),
        holds: (stored) => sameValue(field, value, stored),
      });
    }
    return entries;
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
