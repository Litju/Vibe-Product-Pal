import { z } from 'zod';

export const id = z.string().min(1).max(128);
export const boundedText = z.string().max(20_000);
export const styleValue = z.union([z.string().max(2_000), z.number().finite(), z.boolean()]);
export const safeStyle = z.record(z.string().min(1).max(128), styleValue);
