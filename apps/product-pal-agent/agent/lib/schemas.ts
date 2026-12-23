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
