import { expect, it } from "vitest";
import { nutrition } from "./offNutrition.ts";
import { lookup } from "./off.ts";
import { barcode } from "../domain/barcode.ts";
const nutriments = {
  "energy-kcal_100g": 0,
  energy_100g: 418.4,
  proteins_100g: "4",
  carbohydrates_100g: 0,
  fat_100g: "2.5",
};
it("imports normalized as-sold fields while preserving zero kcal", async () => {
  const code = barcode("3017620422003", "EAN_13");
  if (!code) throw Error("Invalid test barcode");
  const result = await lookup(code, (url) => {
    expect(String(url)).toContain("nutriments");
    return Promise.resolve(
      Response.json({
        status: 1,
        product: {
          code: "3017620422003",
          product_name: "Sample",
          serving_size: "1 patty (82.7g)",
          nutriments,
        },
      }),
    );
  });
  expect(result).toMatchObject({
    status: "found",
    nutrition: {
      unit: "g",
      reference: "per100",
      suggestedAmount: 82.7,
      values: { kcal: 0, protein: 4, carbs: 0, fat: 2.5 },
    },
  });
});
it("converts kJ and leaves invalid and unknown macros empty", () => {
  const n = nutrition({
    nutriments: {
      energy_100g: 418.4,
      fat_100g: -2,
      proteins_100g: "",
      carbohydrates_prepared_100g: 27,
    },
  });
  expect(n.values.kcal).toBeCloseTo(100);
  expect(n.values.protein).toBeUndefined();
  expect(n.values.fat).toBeUndefined();
  expect(n.values.carbs).toBeUndefined();
  expect(n.unit).toBeUndefined();
});
it("keeps volume separate even when the normalized field suffix says 100g", () => {
  expect(
    nutrition({
      nutrition_data_per: "100g",
      serving_quantity: 330,
      serving_quantity_unit: "ml",
      nutriments,
    }),
  ).toMatchObject({ amount: 100, unit: "ml", suggestedAmount: 330 });
});
it("prefers a complete serving label without scaling twice", () => {
  const n = nutrition({
    nutrition_data_per: "serving",
    serving_size: "1 muffin (57 g)",
    nutriments: {
      ...nutriments,
      "energy-kcal_serving": 130,
      proteins_serving: 5,
      carbohydrates_serving: 25,
      fat_serving: 1,
    },
  });
  expect(n).toMatchObject({
    amount: 57,
    unit: "g",
    reference: "serving",
    values: { kcal: 130, protein: 5, carbs: 25, fat: 1 },
  });
});
it("does not infer a unit from conflicting serving measurements", () => {
  const n = nutrition({
    serving_size: "1 cup (240 ml)",
    serving_quantity: 250,
    serving_quantity_unit: "g",
    nutriments,
  });
  expect(n.conflict).toBe(true);
  expect(n.unit).toBeUndefined();
  expect(n.suggestedAmount).toBeUndefined();
});
it("uses package units without treating the whole package as a serving", () => {
  const n = nutrition({ quantity: "400 g e", nutriments });
  expect(n.unit).toBe("g");
  expect(n.amount).toBe(100);
  expect(n.suggestedAmount).toBeUndefined();
});
it.each(["2 x 30 g", "2×30 g", "2 * 30 g", "1,000 g"])(
  "requires review for ambiguous serving %s",
  (serving_size) => {
    const n = nutrition({
      serving_size,
      nutrition_data_per: "serving",
      nutriments: { ...nutriments, "energy-kcal_serving": 120 },
    });
    expect(n.conflict).toBe(true);
    expect(n.unit).toBeUndefined();
    expect(n.suggestedAmount).toBeUndefined();
    expect(n.reference).toBe("per100");
  },
);
it("accepts decimal commas but rejects ambiguous digit grouping", () => {
  const n = nutrition({
    nutriments: { proteins_100g: "1,000", fat_100g: "1,5" },
  });
  expect(n.values.protein).toBeUndefined();
  expect(n.values.fat).toBe(1.5);
});
it("keeps serving-only facts without inventing a weight", () => {
  const result = nutrition({
    serving_size: "1 bar",
    nutriments: {
      "energy-kcal_serving": 150,
      proteins_serving: 6,
      carbohydrates_serving: 20,
      fat_serving: 4,
    },
  });
  expect(result.reference).toBe("serving");
  expect(result.values).toEqual({ kcal: 150, protein: 6, carbs: 20, fat: 4 });
  expect(result.amount).toBeUndefined();
  expect(result.unit).toBeUndefined();
});
