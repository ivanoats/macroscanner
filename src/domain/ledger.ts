import { z } from "zod";
import { catalogBarcode } from "./barcode.ts";

// Skip Zod's dynamic-code probe before building schemas under the browser CSP.
if (typeof window !== "undefined") z.config({ jitless: true });

const MAX_NUTRIENT = 1e9;
const nutrient = z.number().nonnegative().max(MAX_NUTRIENT);
const amount = z.number().positive().min(0.000001).max(1e9);
// Null means no target. A zero target remains distinct from a blank field.
export const targetsSchema = z.strictObject({
  kcal: nutrient.nullable(),
  protein: nutrient.nullable(),
  carbs: nutrient.nullable(),
  fat: nutrient.nullable(),
});
export const settingsSchema = z.strictObject({
  revision: z.int().nonnegative(),
  targets: targetsSchema,
});
export const settingsWriteSchema = z.strictObject({
  key: z.uuid(),
  expectedRevision: z.int().nonnegative(),
  targets: targetsSchema,
});
export type Settings = z.infer<typeof settingsSchema>;
export type SettingsWrite = z.infer<typeof settingsWriteSchema>;

export const daySchema = z.iso.date();
export const labelSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(180),
    unit: z.enum(["g", "ml"]),
    amount,
    kcal: nutrient,
    protein: nutrient,
    carbs: nutrient,
    fat: nutrient,
    quantity: amount,
    portion: z.enum(["serving", "g", "oz", "ml"]),
    confirmed: z.boolean(),
  })
  .refine(
    (v) =>
      v.portion === "serving" ||
      (v.unit === "ml" ? v.portion === "ml" : v.portion !== "ml"),
  )
  .superRefine((v, ctx) => {
    const nutrients = [v.kcal, v.protein, v.carbs, v.fat];
    const per100Factor = 100 / v.amount;
    const totalFactor =
      v.portion === "serving"
        ? v.quantity
        : (v.quantity * (v.portion === "oz" ? 28.349523125 : 1)) / v.amount;
    for (const [factor, path] of [
      [per100Factor, "amount"],
      [totalFactor, "quantity"],
    ] as const) {
      if (
        nutrients.some((value) => {
          const scaled = value * factor;
          return (
            !Number.isFinite(scaled) || scaled < 0 || scaled > MAX_NUTRIENT
          );
        })
      ) {
        ctx.addIssue({
          code: "custom",
          path: [path],
          message: "Derived nutrients must be finite and at most 1e9.",
        });
      }
    }
  });
export const writeSchema = z.strictObject({
  id: z.uuid(),
  key: z.uuid(),
  expectedRevision: z.literal(0),
  date: daySchema,
  capturedAt: z.iso.datetime(),
  timeZone: z
    .string()
    .max(100)
    .refine((t) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: t });
        return true;
      } catch {
        return false;
      }
    }),
  label: labelSchema,
  catalog: z
    .strictObject({
      code: z.string().regex(/^(?:[0-9]{8}|[0-9]{12,13}|fdc:[1-9]\d{0,14})$/),
      capturedAt: z.iso.datetime(),
      gtin14: z
        .string()
        .regex(/^\d{14}$/)
        .optional(),
      corrected: z.boolean(),
      revision: z.int().nonnegative().optional(),
      manualBarcode: z.literal(true).optional(),
      reference: z.enum(["serving", "per100"]),
    })
    .refine(
      ({ code, manualBarcode, corrected }) =>
        !manualBarcode || (corrected && !code.startsWith("fdc:")),
    )
    .refine(
      ({ code, gtin14 }) =>
        !gtin14 ||
        (code.startsWith("fdc:") &&
          catalogBarcode(gtin14.slice(1))?.gtin14 === gtin14),
    )
    .optional(),
});
export const repeatSchema = writeSchema
  .omit({ label: true, catalog: true })
  .extend({
    repeatOf: z.uuid(),
    sourceRevision: z.int().positive(),
  });
export const undoSchema = z.strictObject({
  id: z.uuid(),
  key: z.uuid(),
  expectedRevision: z.int().positive(),
});
export const editSchema = undoSchema.extend({
  date: daySchema,
  quantity: amount,
  portion: labelSchema.shape.portion,
});
export type Edit = z.infer<typeof editSchema>;
export type Repeat = z.infer<typeof repeatSchema>;
export type Undo = z.infer<typeof undoSchema>;
type Label = z.infer<typeof labelSchema>;
export type Write = z.infer<typeof writeSchema>;
type Nutrients = Pick<Label, "kcal" | "protein" | "carbs" | "fat">;
function scale(n: Nutrients, factor: number) {
  return {
    kcal: n.kcal * factor,
    protein: n.protein * factor,
    carbs: n.carbs * factor,
    fat: n.fat * factor,
  };
}
export function resolveServing(v: Label) {
  const factor =
    v.portion === "serving" ? v.amount : v.portion === "oz" ? 28.349523125 : 1;
  const resolved = { amount: v.quantity * factor, unit: v.unit };
  const per100 = scale(v, 100 / v.amount);
  const multiplier =
    v.portion === "serving" ? v.quantity : resolved.amount / v.amount;
  return { resolved, per100, nutrients: scale(v, multiplier) };
}
export function createEntry(w: Write, matchesCatalog = false) {
  const { id, date, capturedAt, timeZone, label: v } = w;
  const { resolved, per100, nutrients } = resolveServing(v);
  const measure = { amount: v.amount, unit: v.unit };
  const provider = w.catalog?.code.startsWith("fdc:")
    ? "usda"
    : "openfoodfacts";
  const verification = v.confirmed ? "label_confirmed" : "unverified";
  return {
    id,
    date,
    capturedAt,
    timeZone,
    revision: 1,
    resolved,
    nutrients,
    portion: {
      quantity: v.quantity,
      unit: v.portion,
      ...(v.portion === "serving" ? { servingId: "label" } : {}),
    },
    snapshot: {
      name: v.name,
      facts: {
        basis: { amount: 100, unit: v.unit },
        nutrients: per100,
        original: { basis: measure, nutrients: scale(v, 1) },
      },
      servings: [
        { id: "label", measure, label: "Label serving", isDefault: true },
      ],
      provenance: {
        source:
          matchesCatalog && w.catalog && !w.catalog.corrected
            ? provider
            : "manual",
        ...(w.catalog
          ? {
              externalRef: w.catalog.code,
              ...(w.catalog.manualBarcode ? { manualBarcode: true } : {}),
              ...(w.catalog.gtin14 ? { gtin14: w.catalog.gtin14 } : {}),
              lookupAt: w.catalog.capturedAt,
              reference: w.catalog.reference,
            }
          : {}),
        verification,
        capturedAt,
        ...(v.confirmed ? { verifiedAt: capturedAt } : {}),
      },
    },
  };
}
export type Entry = ReturnType<typeof createEntry> & { repeatOf?: string };
// Editing never accepts new label facts, provenance or capture timestamps.
export function reviseEntry(
  entry: Entry,
  edit: Pick<Edit, "date" | "quantity" | "portion">,
): Entry | null {
  const { basis, nutrients } = entry.snapshot.facts.original;
  const label = labelSchema.safeParse({
    ...basis,
    ...nutrients,
    name: entry.snapshot.name,
    confirmed: false,
    quantity: edit.quantity,
    portion: edit.portion,
  });
  if (!label.success) return null;
  const scaled = resolveServing(label.data);
  return {
    ...entry,
    date: edit.date,
    revision: entry.revision + 1,
    portion: {
      quantity: edit.quantity,
      unit: edit.portion,
      ...(edit.portion === "serving" ? { servingId: "label" } : {}),
    },
    resolved: scaled.resolved,
    nutrients: scaled.nutrients,
  };
}

export function total(entries: Entry[]) {
  const result = { kcal: 0, protein: 0, carbs: 0, fat: 0 };
  for (const { nutrients } of entries) {
    for (const key of Object.keys(result) as (keyof Nutrients)[])
      result[key] += nutrients[key];
  }
  return result;
}
export type Day = {
  date: string;
  entries: Entry[];
  totals: Nutrients;
  revision: number;
};
export function macros(n: Nutrients) {
  return [
    n.kcal.toFixed(0),
    n.protein.toFixed(1),
    n.carbs.toFixed(1),
    n.fat.toFixed(1),
  ];
}
export function summary(n: Nutrients) {
  const [k, p, c, f] = macros(n);
  return (
    k + " kcal · " + p + " g protein · " + c + " g carbs · " + f + " g fat"
  );
}
export function portionText({ resolved }: Pick<Entry, "resolved">) {
  return (
    Number(resolved.amount.toPrecision(8)) +
    " " +
    (resolved.unit === "ml" ? "mL" : "g")
  );
}
export function sourceName(entry: Entry) {
  const provenance = entry.snapshot.provenance;
  if (provenance.manualBarcode) return "Manual";
  if (provenance.source === "usda") return "USDA FoodData Central";
  if (provenance.externalRef?.startsWith("fdc:"))
    return "Manual (edited from USDA)";
  return provenance.source === "openfoodfacts"
    ? "Open Food Facts"
    : provenance.externalRef
      ? "Manual (edited from OFF)"
      : "Manual";
}
const instructions = {
  day: "Replace the previous MacroScan snapshot for this date. Keep meals recorded separately in chat.",
  additions:
    "Append only these new entries to the MacroScan log for this date.",
  partial:
    "Partial day. Only the entries shown on this device are included. Check for missing or unconfirmed changes.",
  item: "Individual item. Check for duplicates before adding it to this date.",
};

export type ExportKind = keyof typeof instructions;

export function markdown(day: Day, kind: ExportKind = "day") {
  const rows = day.entries.map((e) => {
    const name = e.snapshot.name
      .replace(/\\/g, "\\\\")
      .replace(/\|/g, "\\|")
      .replace(/[\p{Cc}\u2028\u2029]+/gu, " ");
    const verified =
      e.snapshot.provenance.verification === "label_confirmed"
        ? "label confirmed"
        : "unverified";
    return (
      "| " +
      [
        name,
        portionText(e),
        ...macros(e.nutrients),
        `${sourceName(e)}, ${verified}`,
      ].join(" | ") +
      " |"
    );
  });
  return [
    "## MacroScan food log for " + day.date,
    "",
    `${instructions[kind]} Macros are in grams.`,
    "",
    "| Food | Amount | kcal | Protein | Carbs | Fat | Source and verification |",
    "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
    ...rows,
    `| ${kind === "day" ? "Total" : "Subtotal"} | | ${macros(day.totals).join(" | ")} | |`,
  ].join("\n");
}
