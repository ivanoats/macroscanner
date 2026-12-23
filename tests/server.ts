import { serve } from "@hono/node-server";
import { createApp } from "../src/server/app.ts";
import { openLedger } from "../src/server/ledger.ts";

// Exercise the production parser and provenance checks without external I/O.
const fixture: typeof fetch = (url, init) => {
  const endpoint = new URL(url instanceof Request ? url.url : url);
  if (endpoint.hostname === "api.nal.usda.gov") {
    const packaged = {
      dataType: "Branded",
      gtinUpc: "041303001233",
      brandName: "Example",
      servingSize: 30,
      servingSizeUnit: "g",
      labelNutrients: {
        calories: { value: 120 },
        fat: { value: 0 },
        protein: { value: 3 },
        carbohydrates: { value: 27 },
      },
    };
    const choices = [
      { ...packaged, fdcId: 501, description: "Plain crackers" },
      { ...packaged, fdcId: 502, description: "Herb crackers" },
    ];
    if (
      endpoint.pathname.endsWith("/foods/search") &&
      JSON.parse(String(init?.body)).dataType.includes("Branded")
    )
      return Promise.resolve(Response.json({ foods: choices }));
    const selected = choices.find((choice) =>
      endpoint.pathname.endsWith(`/food/${choice.fdcId}`),
    );
    if (selected) return Promise.resolve(Response.json(selected));
    const item = {
      fdcId: 2709224,
      description: "Banana, raw",
      dataType: "Survey (FNDDS)",
    };
    if (endpoint.pathname.endsWith("/foods/search"))
      return Promise.resolve(Response.json({ foods: [item] }));
    return Promise.resolve(
      Response.json({
        ...item,
        foodPortions: [{ portionDescription: "1 banana", gramWeight: 126 }],
        foodNutrients: [
          [1008, 97],
          [1003, 0.74],
          [1005, 22.7],
          [1004, 0.28],
        ].map(([id, amount]) => ({
          nutrient: { id, unitName: id === 1008 ? "kcal" : "g" },
          amount,
        })),
      }),
    );
  }
  if (!endpoint.pathname.includes("/5449000000996.json"))
    return Promise.resolve(Response.json({ status: 0 }));
  return Promise.resolve(
    Response.json({
      status: 1,
      product: {
        code: "5449000000996",
        product_name: "Drink",
        serving_size: "1 can (330 ml)",
        nutriments: {
          "energy-kcal_100g": 44,
          proteins_100g: 0,
          carbohydrates_100g: 11,
          fat_100g: 0,
        },
      },
    }),
  );
};
const origin = process.env.APP_ORIGIN;
if (!origin) throw Error("Missing browser test origin");
serve({
  fetch: createApp(origin, fixture, openLedger(":memory:"), "fixture").fetch,
  hostname: "127.0.0.1",
  port: Number(process.env.PORT),
});
