import { z } from 'zod';

export const id = z.string().min(1).max(128);
export const boundedText = z.string().max(20_000);
export const styleValue = z.union([z.string().max(2_000), z.number().finite(), z.boolean()]);
export const safeStyle = z.strictObject({
  color: boundedText.optional(),
  backgroundColor: boundedText.optional(),
  fontSize: z.number().positive().finite().optional(),
  fontWeight: z.number().finite().optional(),
  textAlign: z.enum(['left', 'center', 'right']).optional(),
  opacity: z.number().min(0).max(1).optional(),
  borderRadius: z.number().nonnegative().finite().optional(),
  layout: z.enum(['free', 'row', 'column']).optional(),
  gap: z.number().nonnegative().finite().optional(),
  padding: z.number().nonnegative().finite().optional(),
  componentKey: id.optional(),
  locked: z.boolean().optional(),
  visible: z.boolean().optional(),
});

const bindingName = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);

/**
 * Connects a Design node to the accepted data model. Names are snake_case
 * entity and field names from the System; an unknown name is reported as a gap
 * when the app is generated, not rejected here.
 */
export const designBinding = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('collection'), entity: bindingName }),
  z.strictObject({
    kind: z.literal('form'),
    entity: bindingName,
    mode: z.enum(['create', 'edit']),
  }),
  z.strictObject({ kind: z.literal('field'), field: bindingName }),
  z.strictObject({ kind: z.literal('detail'), entity: bindingName }),
  z.strictObject({
    kind: z.literal('metric'),
    entity: bindingName,
    op: z.enum(['count', 'sum', 'avg']),
    field: bindingName.optional(),
  }),
  z.strictObject({ kind: z.literal('filter'), entity: bindingName, field: bindingName }),
]);

export const designAction = z.discriminatedUnion('type', [
  z.object({ type: z.literal('navigate'), targetScreenId: id }),
  z.object({ type: z.literal('setState'), key: id, value: z.json() }),
  z.object({ type: z.literal('submitInput'), key: id }),
  z.object({ type: z.literal('noop') }),
]);

/** The person's own words. VibeProductPal looks them up in the conversation. */
export const said = z
  .string()
  .max(500)
  .optional()
  .describe(
    "The person's exact words behind this, copied from one of their messages. The item counts as theirs only when its text is a whole sentence of their latest message, word for word, and the rest of that message is in the plan too. Leave it out when it is your idea: it is then kept as your proposal.",
  );

export const criteriaList = z.array(z.string().min(1).max(2_000)).max(12).optional();

/** Optional details shared by the discovery tools. Each kind of item takes only some of them. */
export const discoveryDetails = {
  links: z
    .array(z.string().min(1).max(200))
    .max(16)
    .optional()
    .describe(
      'Ids or keys of what this is about. requirement: the need or person it serves. question: the requirements it holds up. contradiction: the two or more that conflict. assumption: what rests on it.',
    ),
  type: z
    .enum(['functional', 'nonfunctional'])
    .optional()
    .describe(
      'requirement: nonfunctional is a quality, such as speed, privacy or working offline.',
    ),
  priority: z.enum(['must', 'should', 'could']).optional().describe('requirement'),
  scope: z
    .enum(['mvp', 'later', 'out'])
    .optional()
    .describe('requirement: mvp is the first version, out is ruled out. mvp when left out.'),
  reason: z
    .string()
    .max(2_000)
    .optional()
    .describe('question: why it matters. concept or decision: why it was chosen or rejected.'),
  tradeoff: z.string().max(2_000).optional().describe('concept: what you give up with it.'),
  feasibility: z.enum(['easy', 'moderate', 'hard']).optional().describe('concept'),
  status: z.enum(['open', 'chosen', 'rejected']).optional().describe('concept'),
  strength: z.enum(['observed', 'reported', 'guess']).optional().describe('evidence'),
  role: z.enum(['user', 'stakeholder']).optional().describe('person'),
  detail: z.string().max(2_000).optional().describe('Anything else worth keeping.'),
};
