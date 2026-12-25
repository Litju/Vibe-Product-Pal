import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { boundedText } from '../lib/schemas.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

const name = z.string().min(1).max(200);
const trace = z
  .array(z.string().min(1).max(128))
  .max(32)
  .optional()
  .describe(
    'REQUIRED on actors, capabilities, components and responsibilities. Ids of accepted Brainstorm decisions this element answers to, taken from the accepted brief — for example req-001, problem or constraints-and-boundaries. When the brief has req- ids, trace each one from every part and entity that fulfils it, so a later change to it finds them. Only ids the accepted snapshot actually contains are allowed; a proposal where nothing traces back is rejected.',
  );

const endpoint = z.object({
  kind: z.enum(['actor', 'component']),
  name,
});

const identifier = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/)
  .describe('snake_case, lowercase letters, digits and underscores, at most 40 characters.');

const entityField = z.object({
  name: identifier,
  label: z.string().min(1).max(120),
  type: z.enum(['text', 'integer', 'number', 'boolean', 'date', 'datetime', 'enum', 'reference']),
  required: z.boolean(),
  unique: z.boolean().optional().describe('True when no two rows may share this value.'),
  values: z
    .array(z.string().min(1).max(64))
    .min(1)
    .max(32)
    .optional()
    .describe('enum only: the allowed values, 1 to 32 distinct.'),
  min: z.number().optional().describe('integer and number only: the smallest allowed value.'),
  max: z.number().optional().describe('integer and number only: the largest allowed value.'),
  maxLength: z
    .number()
    .int()
    .min(1)
    .max(10000)
    .optional()
    .describe('text only: the longest allowed string.'),
  references: identifier
    .optional()
    .describe('reference only: the name (not plural) of the entity this field points to.'),
  onDelete: z
    .enum(['restrict', 'cascade'])
    .optional()
    .describe(
      'reference only: restrict (default) refuses to delete a referenced row; cascade deletes the children.',
    ),
  defaultValue: z
    .union([z.string(), z.number(), z.boolean()])
    .optional()
    .describe('The value used when a create omits this field. Not allowed on reference fields.'),
});

const enumCondition = z.object({
  field: identifier.describe('An enum field with a transitions rule or a defaultValue.'),
  values: z.array(z.string().min(1)).min(1),
});

const entityInvariant = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('required-when'),
    id: identifier,
    message: boundedText,
    field: identifier.describe('An optional field, for example the reason of a rejection.'),
    when: enumCondition.describe('It must be filled in while the enum holds one of these.'),
  }),
  z.object({
    kind: z.literal('locked-when'),
    id: identifier,
    message: boundedText,
    when: enumCondition.describe(
      'While the enum holds one of these, nothing else changes and nobody deletes the row, for example a returned loan.',
    ),
  }),
  z.object({
    kind: z.literal('limit'),
    id: identifier,
    message: boundedText,
    max: z.number().int().min(1).max(20),
    scope: z
      .array(identifier)
      .min(1)
      .describe(
        'Rows are counted for each of these, for example the member. One must be a required reference.',
      ),
    ignoreWhen: enumCondition
      .optional()
      .describe('Rows that do not count, for example returned loans.'),
  }),
  z.object({
    kind: z.literal('unique-together'),
    id: identifier,
    message: boundedText.describe('The sentence shown when the rule fails.'),
    fields: z.array(identifier).min(2).max(8),
  }),
  z.object({
    kind: z.literal('ordered'),
    id: identifier,
    message: boundedText,
    left: identifier.describe(
      'Must be strictly before/less than right. Same orderable type as right.',
    ),
    right: identifier,
  }),
  z.object({
    kind: z.literal('no-overlap'),
    id: identifier,
    message: boundedText,
    start: identifier.describe(
      'Start of a half-open [start, end) range. Date, datetime, integer or number.',
    ),
    end: identifier,
    scope: z
      .array(identifier)
      .max(4)
      .describe(
        'Fields whose values must match for two rows to collide, for example the room. [] for the whole table.',
      ),
    ignoreWhen: z
      .object({ field: identifier, values: z.array(z.string().min(1)).min(1) })
      .optional()
      .describe(
        'Rows whose enum field holds one of these values do not occupy the range, for example cancelled bookings.',
      ),
  }),
  z.object({
    kind: z.literal('transitions'),
    id: identifier,
    message: boundedText,
    field: identifier.describe('An enum field.'),
    initial: z.string().min(1).describe('The value a new row starts at.'),
    allowed: z
      .array(z.object({ from: z.string().min(1), to: z.string().min(1) }))
      .min(1)
      .max(64)
      .describe('The only moves an update may make.'),
  }),
]);

const enforcedBy = z
  .array(z.string().min(1))
  .max(12)
  .optional()
  .describe(
    'What makes the server keep this: invariants of dataModel as "entity.invariant_id", for example "loan.one_at_a_time", or "access". Leave it out when nothing does; the person is then told that it is not enforced.',
  );

const dataModelEntity = z.object({
  name: identifier.describe('Singular snake_case entity name, for example booking.'),
  plural: identifier.describe(
    'Plural snake_case name used for the table and URL, for example bookings.',
  ),
  label: boundedText,
  description: boundedText,
  fields: z.array(entityField).min(1).max(32),
  operations: z
    .array(z.enum(['list', 'read', 'create', 'update', 'delete']))
    .min(1)
    .describe('The API operations this entity exposes.'),
  invariants: z
    .array(entityInvariant)
    .max(12)
    .describe('Business rules the server enforces. Use [] when there are none.'),
  seed: z
    .array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])))
    .max(20)
    .optional()
    .describe(
      'Synthetic example rows keyed by field name. A reference holds the 1-based position of the seeded target row. The rows must keep every rule of this data model, for example no more open rows than a limit allows and every field a state requires; otherwise the proposal is refused.',
    ),
  traceIds: trace,
});

const roleList = z.array(identifier).min(1).max(8);

const dataModelAccess = z.object({
  roles: z
    .array(z.object({ name: identifier, label: z.string().min(1).max(60) }))
    .min(2)
    .max(8)
    .describe(
      'admin and member are required. Add a role only when the brief names one, for example finance.',
    ),
  entities: z
    .array(
      z.object({
        entity: identifier.describe('The name of an entity in this model.'),
        allow: z
          .partialRecord(z.enum(['list', 'read', 'create', 'update', 'delete']), roleList)
          .describe(
            'For each operation the entity has, the roles that may use it. admin is in every list.',
          ),
        ownRows: z
          .object({
            roles: roleList,
            operations: z
              .array(z.enum(['read', 'update', 'delete']))
              .min(1)
              .max(3),
          })
          .optional()
          .describe(
            'These roles may use the operations only on rows they created. read covers lists. Never admin.',
          ),
        guards: z
          .array(
            z.object({
              id: identifier,
              field: identifier.describe('An enum field.'),
              values: z.array(z.string().min(1).max(64)).min(1).max(32),
              roles: roleList,
              message: boundedText.describe('The sentence shown when the rule refuses someone.'),
            }),
          )
          .max(8)
          .optional()
          .describe(
            'Only these roles may set the field to one of these values, and change or delete a row that has one. Use it for approvals. Include admin.',
          ),
      }),
    )
    .min(1)
    .max(16)
    .describe('Exactly one rule for each entity. What no rule allows is refused.'),
  traceIds: trace,
});

export default defineTool({
  description:
    'ACTIVE SYSTEM ARCHITECTURE REQUEST: call this tool when the active arena is System and the user asks for an architecture proposal. Derive it from the accepted Brainstorm brief. Elements are referred to by name; VibeProductPal assigns all identifiers. This produces a proposal for the user to inspect and apply — it does not change the project by itself. Compose an architecture that fits THIS product; never reuse a generic template.',
  inputSchema: z.object({
    actors: z
      .array(z.object({ name, summary: boundedText, traceIds: trace }))
      .max(24)
      .optional()
      .describe('People or external systems that interact with the product.'),
    capabilities: z
      .array(
        z.object({
          name,
          outcome: boundedText,
          components: z.array(name).max(24).optional(),
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
    components: z
      .array(
        z.object({
          name,
          boundary: boundedText.describe('What this component owns and is responsible for.'),
          kind: z
            .enum([
              'Client',
              'Service',
              'API',
              'Database',
              'Auth',
              'Worker',
              'Queue',
              'Storage',
              'ExternalService',
              'Boundary',
            ])
            .optional(),
          technology: boundedText.optional(),
          capabilities: z.array(name).max(24).optional(),
          endpoints: z.array(boundedText).max(32).optional(),
          traceIds: trace,
        }),
      )
      .max(40)
      .optional(),
    responsibilities: z
      .array(
        z.object({
          name,
          description: boundedText,
          owner: name.describe('The name of an actor defined in this proposal.'),
          capabilities: z.array(name).max(24).optional(),
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
    relationships: z
      .array(
        z.object({
          name,
          relationshipType: z.enum([
            'collaboration',
            'dependency',
            'ownership',
            'request',
            'data',
            'event',
          ]),
          from: endpoint,
          to: endpoint,
          description: boundedText,
          traceIds: trace,
        }),
      )
      .max(60)
      .optional(),
    flows: z
      .array(
        z.object({
          name,
          flowType: z.enum(['information', 'control']),
          steps: z
            .array(z.object({ from: endpoint, to: endpoint, description: boundedText }))
            .min(1)
            .max(24),
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
    rules: z
      .array(
        z.object({
          name,
          condition: boundedText,
          effect: boundedText,
          appliesTo: z.array(endpoint).max(24).optional(),
          enforcedBy,
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
    stateModels: z
      .array(
        z.object({
          name,
          subject: endpoint,
          states: z
            .array(z.object({ name, description: boundedText }))
            .min(1)
            .max(24),
          initialState: name,
          transitions: z
            .array(
              z.object({
                from: name.describe('The name of a state defined in this state model.'),
                to: name.describe('The name of a state defined in this state model.'),
                trigger: boundedText,
                rules: z
                  .array(name)
                  .max(24)
                  .optional()
                  .describe(
                    'Names of rules defined in the rules array of this same proposal. Use the rule name exactly, never its condition or description.',
                  ),
              }),
            )
            .max(48)
            .optional(),
          traceIds: trace,
        }),
      )
      .max(16)
      .optional()
      .describe(
        'How something moves between states. It counts as built only when an entity has a "transitions" invariant with the same state names, start and changes; otherwise it is reported as not enforced.',
      ),
    constraints: z
      .array(
        z.object({
          name,
          description: boundedText,
          appliesTo: z.array(endpoint).max(24).optional(),
          enforcedBy,
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
    failureModes: z
      .array(
        z.object({
          name,
          description: boundedText,
          affectedComponents: z.array(name).max(24).optional(),
          mitigations: z.array(boundedText).max(16).optional(),
          detection: boundedText,
          enforcedBy,
          traceIds: trace,
        }),
      )
      .max(24)
      .optional(),
    dataModel: z
      .object({
        entities: z
          .array(dataModelEntity)
          .max(16)
          .describe(
            'Supply whenever the product stores data: one entity per stored thing, with its fields, the operations the product needs and the business rules as invariants (no-overlap for bookings that may not collide, ordered for start before end, transitions for status workflows, unique-together for compound keys, required-when for a field a status needs, locked-when for closed records, limit for at most N per something). Omit only when the product stores nothing. Example entity: {"name":"room","plural":"rooms","label":"Room","description":"A bookable room","fields":[{"name":"name","label":"Name","type":"text","required":true,"unique":true,"maxLength":80}],"operations":["list","read","create","update","delete"],"invariants":[],"traceIds":["core-use-cases"]}',
          ),
        access: dataModelAccess
          .optional()
          .describe(
            'Supply only when the brief asks for sign-in, roles or private data. It generates accounts, sessions, one organization for each customer, invitation links and these rules. It never includes email verification, password recovery, sign-in through another service, a second factor or several organizations for one account.',
          ),
      })
      .optional()
      .describe(
        'The executable data model. Entities, fields and invariants become a generated backend with a real database. Every field name, entity name and rule is data here, not prose.',
      ),
  }),
  execute: (input, ctx) => executeSemanticTool('system_compose', input, ctx),
});
