/**
 * The executable half of a System architecture.
 *
 * Components and flows describe a product; entities, fields and invariants are
 * what a backend can be generated from and what an independent test can check.
 * The model is optional on a System payload so every V1 project still parses.
 */
export const ENTITY_FIELD_TYPES = [
  'text',
  'integer',
  'number',
  'boolean',
  'date',
  'datetime',
  'enum',
  'reference',
] as const;
export type EntityFieldType = (typeof ENTITY_FIELD_TYPES)[number];

export const ENTITY_OPERATIONS = ['list', 'read', 'create', 'update', 'delete'] as const;
export type EntityOperation = (typeof ENTITY_OPERATIONS)[number];

export const DATA_MODEL_LIMITS = Object.freeze({
  maxEntities: 16,
  maxFieldsPerEntity: 32,
  maxInvariantsPerEntity: 12,
  maxEnumValues: 32,
  maxSeedRows: 20,
});

export interface EntityField {
  /** snake_case identifier; the column name and the JSON property name. */
  readonly name: string;
  readonly label: string;
  readonly type: EntityFieldType;
  readonly required: boolean;
  readonly unique?: boolean;
  /** enum only. */
  readonly values?: readonly string[];
  /** integer and number only. */
  readonly min?: number;
  readonly max?: number;
  /** text only. */
  readonly maxLength?: number;
  /** reference only: the name of another entity in this model. */
  readonly references?: string;
  readonly onDelete?: 'restrict' | 'cascade';
  readonly defaultValue?: string | number | boolean;
}

/** Business rules a server enforces, expressed as data rather than prose. */
export type EntityInvariant =
  | {
      readonly kind: 'unique-together';
      readonly id: string;
      readonly fields: readonly string[];
      readonly message: string;
    }
  | {
      /** `left` must be strictly before/less than `right`. */
      readonly kind: 'ordered';
      readonly id: string;
      readonly left: string;
      readonly right: string;
      readonly message: string;
    }
  | {
      /** Half-open [start, end) ranges may not overlap within the same scope values. */
      readonly kind: 'no-overlap';
      readonly id: string;
      readonly start: string;
      readonly end: string;
      readonly scope: readonly string[];
      /** Rows whose `field` holds one of `values` do not occupy the range. */
      readonly ignoreWhen?: { readonly field: string; readonly values: readonly string[] };
      readonly message: string;
    }
  | {
      /** An enum field may only move along these edges; a new row starts at `initial`. */
      readonly kind: 'transitions';
      readonly id: string;
      readonly field: string;
      readonly initial: string;
      readonly allowed: readonly { readonly from: string; readonly to: string }[];
      readonly message: string;
    };

export interface SystemEntity {
  /** snake_case singular identifier, for example `booking`. */
  readonly name: string;
  /** snake_case plural identifier: table name and URL segment, for example `bookings`. */
  readonly plural: string;
  readonly label: string;
  readonly description: string;
  readonly fields: readonly EntityField[];
  readonly operations: readonly EntityOperation[];
  readonly invariants: readonly EntityInvariant[];
  /** Synthetic example rows. References use the 1-based position of the seeded target row. */
  readonly seed?: readonly Readonly<Record<string, string | number | boolean | null>>[];
  readonly brainstormRefs: readonly string[];
}

export interface SystemDataModel {
  readonly entities: readonly SystemEntity[];
}

export type DataModelResult =
  | { readonly ok: true; readonly value: SystemDataModel }
  | { readonly ok: false; readonly path: string; readonly message: string };
