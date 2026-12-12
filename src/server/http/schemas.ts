// Validation des corps de requête. Les actions des techniciens ont leur propre validation
// (shared/validate.ts), action par action.

import { z } from 'zod';

import { ALERT_TYPES, isIsoDate, LIMITS, LOCALES } from '../../shared/types.ts';
import { AppError } from '../context.ts';

// Une seule ligne : pas de retour à la ligne ni d'autre caractère de contrôle dans un nom.
const name = z
  .string()
  .trim()
  .min(1)
  .max(LIMITS.name)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u);
const email = z.string().trim().toLowerCase().email().max(LIMITS.email);
const password = z.string().min(LIMITS.passwordMin).max(LIMITS.passwordMax);
const id = z.string().min(1).max(64);
const locale = z.enum(LOCALES);
const isoDate = z.string().refine(isIsoDate);
const description = z.string().max(LIMITS.description);
// Nom de couleur de la palette de l'interface (green, red, orange…).
const color = z.string().regex(/^[a-z]{3,12}$/);
const sortOrder = z.number().int().min(0).max(100_000);

export const schemas = {
  login: z.object({ email, password: z.string().min(1).max(LIMITS.passwordMax) }),
  register: z.object({ name, email, locale: locale.optional() }),
  forgot: z.object({ email }),
  reset: z.object({ token: z.string().min(10).max(200), password }),
  mePatch: z.object({ name: name.optional(), locale: locale.optional() }),

  actions: z.object({ actions: z.array(z.unknown()).max(LIMITS.batch) }),

  toolCreate: z.object({
    name,
    description: description.optional(),
    locationId: id,
    statusId: id.optional(),
    categoryIds: z.array(id).max(50).optional(),
  }),
  toolPatch: z.object({
    name: name.optional(),
    description: description.optional(),
    locationId: id.optional(),
    statusId: id.optional(),
    categoryIds: z.array(id).max(50).optional(),
  }),
  duplicate: z.object({ count: z.number().int().min(1).max(LIMITS.duplicates) }),

  userCreate: z.object({ name, email, role: z.enum(['admin', 'tech']), locale: locale.optional() }),
  userPatch: z.object({
    name: name.optional(),
    role: z.enum(['admin', 'tech']).optional(),
    status: z.enum(['active', 'disabled']).optional(),
    locale: locale.optional(),
  }),

  nodeCreate: z.object({ parentId: id.nullable(), name }),
  nodePatch: z.object({ name: name.optional(), parentId: id.nullable().optional(), sortOrder: sortOrder.optional() }),

  statusCreate: z.object({ name, color, emailAlert: z.boolean().optional() }),
  statusPatch: z.object({
    name: name.optional(),
    color: color.optional(),
    emailAlert: z.boolean().optional(),
    isDefault: z.boolean().optional(),
    sortOrder: sortOrder.optional(),
  }),

  transferOp: z.object({
    ids: z.array(id).min(1).max(500),
    op: z.discriminatedUnion('type', [
      z.object({ type: z.literal('approve'), plannedDate: isoDate.optional() }),
      z.object({ type: z.literal('reschedule'), plannedDate: isoDate }),
      z.object({ type: z.literal('start') }),
      z.object({ type: z.literal('complete') }),
      z.object({ type: z.literal('cancel') }),
    ]),
  }),

  recipient: z.object({ alertType: z.enum(ALERT_TYPES), siteId: id.nullable(), email }),
};

export function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new AppError('invalid', result.error.issues[0]?.path.join('.'));
  }
  return result.data as z.infer<S>;
}
