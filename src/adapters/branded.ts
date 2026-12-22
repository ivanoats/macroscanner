import { z } from "zod";
import type { Barcode } from "../domain/barcode.ts";
import type { Product, Result } from "./off.ts";

type Read = (
  path: string,
  body?: string,
) => Promise<{ raw: unknown; capturedAt: string }>;
const identity = z.object({
  dataType: z.literal("Branded"),
  fdcId: z.int().positive().max(999999999999999),
  gtinUpc: z.string().regex(/^(?:\d{8}|\d{12,14})$/),
});
const branded = identity.extend({
  description: z.string().trim().min(1).max(180),
  brandName: z.string().nullish(),
  brandOwner: z.string().nullish(),
  servingSize: z.number().min(0.000001).max(1e9).nullish(),
  servingSizeUnit: z.string(),
  householdServingFullText: z.string().nullish(),
  labelNutrients: z.record(z.string(), z.unknown()).nullish(),
  foodNutrients: z.array(z.unknown()).nullish(),
});
const labelValue = z.object({ value: z.number().nonnegative().max(1e9) });
function count(values: Product["nutrition"]["values"]) {
  return Object.values(values).filter((value) => value !== undefined).length;
}
export function complete(product: Product) {
  const { unit, amount, conflict, values } = product.nutrition;
  return Boolean(unit && amount && !conflict && count(values) === 4);
}
function servingUnit(value: string) {
  switch (value.trim().toLowerCase()) {
    case "g":
    case "grm":
      return "g";
    case "ml":
    case "mlt":
      return "ml";
    default:
      return undefined;
  }
}

type Profile = (rows: unknown[]) => Product["nutrition"]["values"];
function parseProduct(
  data: z.infer<typeof branded>,
  capturedAt: string,
  profile: Profile,
): Product | undefined {
  const unit = servingUnit(data.servingSizeUnit);
  if (!unit) return;
  const size = data.servingSize ?? undefined;
  const readLabel = (key: string) =>
    labelValue.safeParse(data.labelNutrients?.[key]).data?.value;
  const label = {
    kcal: readLabel("calories"),
    protein: readLabel("protein"),
    carbs: readLabel("carbohydrates"),
    fat: readLabel("fat"),
  };
  const normalized = profile(data.foodNutrients ?? []);
  const perServing = size !== undefined && count(label) >= count(normalized);
  const values = perServing ? label : normalized;
  if (!count(values)) return;
  const text = data.householdServingFullText?.trim();
  return {
    status: "found",
    code: `fdc:${data.fdcId}`,
    gtin14: data.gtinUpc.padStart(14, "0"),
    name: data.description,
    brand: data.brandName?.trim() || data.brandOwner?.trim() || "",
    capturedAt,
    nutrition: {
      unit,
      amount: perServing ? size : 100,
      reference: perServing ? "serving" : "per100",
      values,
      suggestedAmount: size,
      conflict: false,
      label: size ? [text, `${size} ${unit}`].filter(Boolean).join(" · ") : "",
    },
  };
}

const responseSchema = z.object({
  foods: z.array(z.unknown()),
  totalHits: z.int().nonnegative().optional(),
});
async function candidates(code: Barcode, read: Read) {
  const ids = new Set<number>();
  for (const query of code.candidates) {
    const { raw } = await read(
      "foods/search",
      JSON.stringify({ query, dataType: ["Branded"], pageSize: 50 }),
    );
    const { foods, totalHits } = responseSchema.parse(raw);
    for (const row of foods) {
      const hit = identity.safeParse(row);
      if (hit.success && hit.data.gtinUpc.padStart(14, "0") === code.gtin14)
        ids.add(hit.data.fdcId);
    }
    if ((totalHits ?? 0) > foods.length || ids.size > 5)
      throw new Error("Ambiguous branded search");
  }
  return [...ids];
}

export async function brandedLookup(
  code: Barcode,
  read: Read,
  profile: Profile,
): Promise<Result> {
  try {
    const ids = await candidates(code, read);
    if (!ids.length) return { status: "not_found" };
    const products = await Promise.all(
      ids.map(async (id) => {
        const { raw, capturedAt } = await read(`food/${id}`);
        const detail = branded.safeParse(raw);
        if (
          !detail.success ||
          detail.data.fdcId !== id ||
          detail.data.gtinUpc.padStart(14, "0") !== code.gtin14
        )
          return;
        return parseProduct(detail.data, capturedAt, profile);
      }),
    );
    const usable = products.filter((p): p is Product => p !== undefined);
    if (!usable.length) return { status: "incomplete" };
    return usable.length === 1
      ? usable[0]
      : { status: "choices", items: usable };
  } catch {
    return { status: "unavailable" };
  }
}
