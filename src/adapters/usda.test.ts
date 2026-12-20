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
  expect(request.mock.calls[0][0]).not.toContain("fixture");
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
