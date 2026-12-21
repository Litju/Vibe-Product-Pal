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
