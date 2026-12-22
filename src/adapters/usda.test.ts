import { expect, it, vi } from "vitest";
import { usdaClient } from "./usda.ts";
import { openLedger } from "../server/ledger.ts";
import { createApp } from "../server/app.ts";

const egg = {
  fdcId: 172187,
  description: "Egg, whole, cooked, scrambled",
  dataType: "SR Legacy",
};
const data = {
  ...egg,
  foodNutrients: [
    { nutrient: { id: 1008, unitName: "kJ" }, amount: 624 },
    { nutrient: { id: 1003, unitName: "G" }, amount: 9.99 },
    { nutrient: { id: 1005, unitName: "g" }, amount: 0 },
    { nutrient: { id: 1004, unitName: "g" }, amount: -1 },
  ],
  foodPortions: [
    { amount: 1, modifier: "large", gramWeight: 61 },
    { gramWeight: 0, portionDescription: "invalid" },
  ],
};

it("uses generic datasets, preserves partial USDA values and coalesces concurrent lookups", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ foods: [{ ...egg, dataType: "Branded" }, egg, egg] }),
    )
    .mockResolvedValueOnce(Response.json(data));
  const client = usdaClient("fixture", request);
  const matches = await client.search("scrambled eggs");
  expect(matches).toEqual([
    { name: egg.description, code: "fdc:172187", brand: "SR Legacy" },
  ]);
  const [a, b] = await Promise.all([
    client.lookup(matches[0].code),
    client.lookup(matches[0].code),
  ]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(a).toEqual(b);
  expect(a).toMatchObject({
    status: "found",
    portions: [{ label: "1 large", grams: 61 }],
    nutrition: {
      unit: "g",
      amount: 100,
      values: { protein: 9.99, carbs: 0, kcal: undefined, fat: undefined },
    },
  });
  const [url, options] = request.mock.calls[0];
  expect(url).toBe("https://api.nal.usda.gov/fdc/v1/foods/search");
  expect(options.method).toBe("POST");
  expect(options.headers["Content-Type"]).toBe("application/json");
  expect(JSON.parse(options.body)).toEqual({
    query: "scrambled eggs",
    dataType: ["Survey (FNDDS)", "SR Legacy", "Foundation"],
    pageSize: 25,
  });
  expect(request.mock.calls[1][1].method).toBe("GET");
  expect(request.mock.calls[0][1].headers["X-Api-Key"]).toBe("fixture");
});

it("validates identifiers and backs off after a rate limit", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(data))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "Retry-After": "60" } }),
    );
  const client = usdaClient("fixture", request);
  expect((await client.lookup("fdc:../bad")).status).toBe("invalid");
  expect((await client.lookup("fdc:1")).status).toBe("unavailable");
  expect((await client.lookup("fdc:2")).status).toBe("not_found");
  expect((await client.lookup("fdc:3")).status).toBe("unavailable");
  await expect(client.search("banana")).rejects.toThrow(/Rate limited/);
  expect(request).toHaveBeenCalledTimes(3);
});

it("skips USDA without a key", async () => {
  const ledger = openLedger(":memory:");
  const request = vi.fn();
  const origin = "http://127.0.0.1:3001";
  const app = createApp(origin, request, ledger);
  try {
    for (const [route, body] of [
      ["search", { source: "usda", query: "banana" }],
      ["lookup", { generic: "fdc:123" }],
    ] as const) {
      const response = await app.request(`${origin}/api/${route}`, {
        method: "POST",
        headers: {
          host: new URL(origin).host,
          origin,
          "content-type": "application/json",
          "x-macroscan": "1",
        },
        body: JSON.stringify(body),
      });
      expect(await response.json()).toEqual({ status: "disabled" });
    }
    expect(request).not.toHaveBeenCalled();
  } finally {
    ledger.close();
  }
});

it("keeps household units and modifiers when a description is missing", async () => {
  const measureUnit = { name: "cup" };
  const client = usdaClient("fixture", () =>
    Promise.resolve(
      Response.json({
        ...data,
        foodPortions: [
          { amount: 1, measureUnit, modifier: "", gramWeight: 100 },
          { amount: 1, measureUnit, modifier: "chopped", gramWeight: 90 },
          {
            amount: 1,
            measureUnit: { name: "undetermined" },
            modifier: "large",
            gramWeight: 61,
          },
        ],
      }),
    ),
  );
  expect(await client.lookup("fdc:172187")).toMatchObject({
    portions: [
      { label: "1 cup", grams: 100 },
      { label: "1 cup chopped", grams: 90 },
      { label: "1 large", grams: 61 },
    ],
  });
});

it.each([
  [[2047], 110],
  [[2047, 2048], 120],
  [[2047, 2048, 1008], 0],
] as const)("selects kcal from %j in priority order", async (ids, expected) => {
  const foodNutrients = ids.map((id, index) => ({
    nutrient: { id, unitName: "kcal" },
    amount: [110, 120, 0][index],
  }));
  const client = usdaClient("fixture", () =>
    Promise.resolve(
      Response.json({ ...egg, dataType: "Foundation", foodNutrients }),
    ),
  );
  expect(await client.lookup("fdc:172187")).toMatchObject({
    nutrition: { values: { kcal: expected } },
  });
});

it("shares the local search limit across USDA and packaged foods", async () => {
  const ledger = openLedger(":memory:");
  const request = vi.fn(() => Promise.resolve(Response.json({ foods: [egg] })));
  const origin = "http://127.0.0.1:3001";
  const app = createApp(origin, request, ledger, "fixture");
  const search = (source: string) =>
    app.request(`${origin}/api/search`, {
      method: "POST",
      headers: {
        host: new URL(origin).host,
        origin,
        "content-type": "application/json",
        "x-macroscan": "1",
      },
      body: JSON.stringify({ source, query: "eggs" }),
    });
  try {
    for (let attempt = 0; attempt < 10; attempt++)
      expect((await search("usda")).status).toBe(200);
    for (const source of ["usda", "off"])
      expect((await search(source)).status).toBe(429);
    expect(request).toHaveBeenCalledTimes(10);
  } finally {
    ledger.close();
  }
});

it("reports incomplete nutrition when the only energy value is in kJ", async () => {
  const request = vi.fn().mockResolvedValueOnce(
    Response.json({
      ...egg,
      foodNutrients: [{ nutrient: { id: 1008, unitName: "kJ" }, amount: 624 }],
    }),
  );
  expect(await usdaClient("fixture", request).lookup("fdc:172187")).toEqual({
    status: "incomplete",
  });
});
