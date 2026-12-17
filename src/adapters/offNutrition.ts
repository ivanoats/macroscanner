type Fields = Record<string, unknown>;
type Unit = "g" | "ml";
function number(value: unknown) {
  // A comma followed by three digits can denote thousands or a decimal.
  if (
    typeof value === "string" &&
    /^\d+(?:\.\d+|,\d{1,2})?$/.test(value.trim())
  )
    value = Number(value.trim().replace(",", "."));
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1e9
    ? value
    : undefined;
}
function unit(value: unknown): Unit | undefined {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return text === "ml" || text === "g" ? text : undefined;
}
function facts(fields: Fields, basis: "100g" | "serving") {
  const read = (key: string) => number(fields[`${key}_${basis}`]);
  const kj = read("energy");
  return {
    kcal: read("energy-kcal") ?? (kj === undefined ? undefined : kj / 4.184),
    protein: read("proteins"),
    carbs: read("carbohydrates"),
    fat: read("fat"),
  };
}
function nutrients(product: Fields) {
  const fields =
    product.nutriments && typeof product.nutriments === "object"
      ? (product.nutriments as Fields)
      : {};
  return fields;
}
function measurements(product: Fields) {
  const raw =
    typeof product.serving_size === "string" ? product.serving_size : "";
  // A truncated label could hide a second quantity or a multipack.
  const oversized = raw.length > 200;
  const label = oversized ? "" : raw.trim();
  const matches = [
    ...label.matchAll(/(?:^|[\s(])(\d+(?:[.,]\d+)?)\s*(g|ml)\b/gi),
  ];
  const printed = number(matches[0]?.[1]);
  const quantity = number(product.serving_quantity);
  const servingUnit = unit(product.serving_quantity_unit);
  const printedUnit = unit(matches[0]?.[2]);
  const packageUnit = unit(product.product_quantity_unit);
  // Package size can establish mass vs volume, never the serving amount.
  const packageText =
    typeof product.quantity === "string" ? product.quantity : "";
  const packageUnits = [...packageText.matchAll(/\d\s*(g|ml)\b/gi)].map((m) =>
    unit(m[1]),
  );
  const units = new Set(
    [
      quantity ? servingUnit : undefined,
      printedUnit,
      packageUnit,
      ...packageUnits,
    ].filter(Boolean),
  );
  const conflict =
    oversized ||
    /\d\s*[x×*]\s*\d/i.test(label) ||
    (matches.length > 0 && !printed) ||
    (product.serving_quantity != null && quantity === undefined) ||
    matches.length > 1 ||
    units.size > 1 ||
    (quantity !== undefined && printed !== undefined && quantity !== printed);
  const amount = quantity ?? printed;
  const measured =
    Boolean(amount) && !conflict && Boolean(servingUnit || printedUnit);
  const basis = conflict
    ? undefined
    : (printedUnit ??
      (amount ? servingUnit : undefined) ??
      packageUnit ??
      packageUnits[0]);
  return { label, conflict, measured, amount, basis };
}
export function nutrition(product: Fields) {
  const fields = nutrients(product);
  const { label, conflict, measured, amount, basis } = measurements(product);
  const per100 = facts(fields, "100g");
  const perServing = facts(fields, "serving");
  const coverage = (profile: typeof per100) =>
    Object.values(profile).filter((x) => x !== undefined).length;
  const available = coverage(perServing);
  const normalized = coverage(per100);
  const useServing =
    (measured || normalized === 0) &&
    available > 0 &&
    (available > normalized ||
      (available === normalized && product.nutrition_data_per === "serving"));
  const suggestedAmount = measured ? amount : undefined;
  // Keep the printed basis separate from the amount the user intends to eat.
  // The OFF "_100g" fields can also describe 100 mL.
  return {
    label,
    unit: basis,
    amount: useServing ? suggestedAmount : 100,
    reference: useServing ? ("serving" as const) : ("per100" as const),
    values: useServing ? perServing : per100,
    suggestedAmount,
    conflict,
  };
}
