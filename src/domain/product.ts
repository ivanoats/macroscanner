import { z } from "zod";
import { catalogBarcode } from "./barcode.ts";
import type { Product } from "../adapters/off.ts";

export function productKey(p: { code: string; gtin14?: string }) {
  return (
    p.gtin14 ??
    (p.code.startsWith("fdc:") ? p.code : catalogBarcode(p.code)?.gtin14)
  );
}
const value = z.number().nonnegative().max(1e9);
const measure = z.number().positive().max(1e9);
const cachedSchema = z
  .strictObject({
    status: z.literal("found"),
    manualBarcode: z.literal(true).optional(),
    code: z.string().regex(/^(?:fdc:[1-9]\d{0,14}|\d{8}|\d{12,13})$/),
    gtin14: z
      .string()
      .regex(/^\d{14}$/)
      .optional(),
    name: z.string().trim().min(1).max(180),
    brand: z.string().max(500),
    capturedAt: z.iso.datetime(),
    portions: z
      .array(z.strictObject({ label: z.string().max(90), grams: measure }))
      .max(8)
      .optional(),
    nutrition: z.strictObject({
      amount: measure,
      unit: z.enum(["ml", "g"]),
      reference: z.enum(["serving", "per100"]),
      label: z.string().max(500),
      suggestedAmount: measure.optional(),
      conflict: z.literal(false),
      values: z.strictObject({
        kcal: value,
        protein: value,
        fat: value,
        carbs: value,
      }),
    }),
    cache: z.strictObject({
      id: z.uuid(),
      revision: z.int().positive(),
      manual: z.boolean(),
      confirmed: z.boolean(),
    }),
  })
  .refine(
    (p) =>
      Boolean(productKey(p)) &&
      (!p.manualBarcode || (p.cache.manual && !p.code.startsWith("fdc:"))) &&
      (p.nutrition.reference !== "per100" || p.nutrition.amount === 100) &&
      (!p.gtin14 ||
        (p.code.startsWith("fdc:") &&
          catalogBarcode(p.gtin14.slice(1))?.gtin14 === p.gtin14)),
  );

export function cachedProduct(raw: unknown, key: string): Product | undefined {
  const parsed = cachedSchema.safeParse(raw);
  if (!parsed.success || productKey(parsed.data) !== key) return undefined;
  const { nutrition } = parsed.data;
  return {
    ...parsed.data,
    nutrition: { ...nutrition, suggestedAmount: nutrition.suggestedAmount },
  };
}
