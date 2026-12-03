import { z } from 'zod';

export const patchId = z.string().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const mode = z.enum(['one-shot', 'parametric']);
export const automation = z.array(z.object({
  time: z.number().min(0), id: z.string().min(1), value: z.number(),
})).max(500).optional();
export const target = z.enum(['web', 'android-oneshot', 'android-parametric']);
export const variations = z.number().int().min(1).max(16).optional();

export const initialParams = z.record(z.string(), z.number()).optional();
