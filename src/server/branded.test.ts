import { expect, it, vi, onTestFinished } from "vitest";
import { createApp } from "./app.ts";
import { openLedger } from "./ledger.ts";

const origin = "http://127.0.0.1:3001";
const raw = "041303001233";
const identity = { dataType: "Branded", fdcId: 123, gtinUpc: "0041303001233" };
const detail = {
  ...identity,
  description: "Example crackers",
  brandOwner: "Example",
  servingSize: 30,
  servingSizeUnit: "GRM",
  householdServingFullText: "6 crackers",
  labelNutrients: {
    calories: { value: 120 },
    fat: { value: 0 },
    protein: { value: 3 },
    carbohydrates: { value: 27 },
  },
};
const partial = {
  status: 1,
  product: {
    code: raw,
    product_name: "Crackers",
    serving_size: "30 g",
    nutriments: { "energy-kcal_100g": 401 },
  },
};
function setup(
  options: {
    off?: unknown;
    foods?: readonly unknown[];
    detail?: unknown;
    failure?: number;
    key?: string;
  } = {},
) {
  const request = vi.fn((url: URL | RequestInfo, init?: RequestInit) => {
    const endpoint = new URL(String(url));
    if (endpoint.hostname === "world.openfoodfacts.org")
      return Promise.resolve(Response.json(options.off ?? { status: 0 }));
    if (options.failure)
      return Promise.resolve(new Response(null, { status: options.failure }));
    if (endpoint.pathname.endsWith("/foods/search")) {
      const { query } = JSON.parse(String(init?.body));
      return Promise.resolve(
        Response.json({
          foods: query === raw ? (options.foods ?? [identity]) : [],
        }),
      );
    }
    return Promise.resolve(Response.json(options.detail ?? detail));
  });
  const ledger = openLedger(":memory:");
  const app = createApp(origin, request, ledger, options.key ?? "fixture");
  async function scan(digits = raw, format = "UPC_A") {
    const response = await app.request(origin + "/api/lookup", {
      method: "POST",
      headers: {
        host: new URL(origin).host,
        origin,
        "x-macroscan": "1",
        "content-type": "application/json",
      },
      body: JSON.stringify({ raw: digits, format }),
    });
    return { status: response.status, body: await response.json() };
  }
  onTestFinished(() => ledger.close());
  return { request, scan };
}

it("checks exact identities beyond the first result and coalesces UPC and EAN lookups", async () => {
  const { request, scan } = setup({
    foods: [
      { ...identity, fdcId: 999, gtinUpc: "10041303001230" },
      identity,
      identity,
    ],
  });

  const [first, second] = await Promise.all([
    scan(),
    scan("0041303001233", "EAN_13"),
  ]);
  expect(second).toEqual(first);
  expect(first).toMatchObject({
    status: 200,
    body: {
      status: "found",
      name: "Example crackers",
      code: "fdc:123",
      gtin14: "00041303001233",
      nutrition: {
        reference: "serving",
        unit: "g",
        amount: 30,
        values: { kcal: 120, fat: 0, protein: 3, carbs: 27 },
      },
    },
  });
  const calls = request.mock.calls;
  expect(
    calls.filter(([url]) => String(url).includes("openfoodfacts")),
  ).toHaveLength(2);
  expect(calls.filter(([url]) => String(url).includes("/food/"))).toHaveLength(
    1,
  );
  const searches = calls.filter(([url]) =>
    String(url).endsWith("/foods/search"),
  );
  expect(searches.map(([, init]) => JSON.parse(String(init?.body)))).toEqual(
    [raw, "0041303001233"].map((query) => ({
      query,
      dataType: ["Branded"],
      pageSize: 50,
    })),
  );
  for (const [url, init] of calls) {
    const endpoint = new URL(String(url));
    expect(endpoint.href).not.toContain("fixture");
    expect(new Headers(init?.headers).get("X-Api-Key")).toBe(
      endpoint.hostname === "api.nal.usda.gov" ? "fixture" : null,
    );
  }
  expect(JSON.stringify(first)).not.toContain("fixture");
});

it("uses a complete USDA profile without mixing OFF or serving values", async () => {
  const { scan } = setup({
    off: partial,
    detail: {
      ...detail,
      servingSizeUnit: "MLT",
      servingSize: 250,
      labelNutrients: { calories: { value: 99 } },
      foodNutrients: [
        [1008, 40],
        [1003, 0],
        [1005, 10],
        [1004, 0],
      ].map(([id, amount]) => ({
        nutrient: { id, unitName: id === 1008 ? "kcal" : "G" },
        amount,
      })),
    },
  });

  expect((await scan()).body).toMatchObject({
    code: "fdc:123",
    nutrition: {
      unit: "ml",
      amount: 100,
      suggestedAmount: 250,
      reference: "per100",
      values: { kcal: 40, protein: 0, carbs: 10, fat: 0 },
    },
  });
});

it("skips USDA when OFF has complete values including zeros", async () => {
  const { scan, request } = setup({
    off: {
      ...partial,
      product: {
        ...partial.product,
        nutriments: {
          ...partial.product.nutriments,
          proteins_100g: 1,
          carbohydrates_100g: 5,
          fat_100g: 0,
        },
      },
    },
  });

  expect((await scan()).body.code).toBe(raw);
  expect(request).toHaveBeenCalledTimes(1);
});

it("keeps the OFF draft on a rate limit and respects USDA backoff", async () => {
  const { scan, request } = setup({ off: partial, failure: 429 });

  for (let attempt = 0; attempt < 2; attempt++)
    expect((await scan()).body).toMatchObject({
      code: raw,
      nutrition: { values: { kcal: 401 } },
    });
  expect(
    request.mock.calls.filter(([url]) => String(url).includes("usda.gov")),
  ).toHaveLength(1);
});

it.each([
  [{ key: "" }, "not_found", 200],
  [{ off: { status: 1 }, foods: [] }, "incomplete", 200],
  [{ foods: [{ ...identity, gtinUpc: "10041303001230" }] }, "not_found", 200],
  [{ failure: 500 }, "unavailable", 503],
  [{ detail: { ...detail, servingSizeUnit: "oz" } }, "incomplete", 200],
  [{ detail: { ...detail, gtinUpc: "3017620422003" } }, "incomplete", 200],
  [{ detail: { ...detail, fdcId: 456 } }, "incomplete", 200],
  [{ detail: { ...detail, servingSize: null } }, "incomplete", 200],
] as const)("handles fallback case %#", async (options, outcome, status) => {
  const { scan, request } = setup(options);

  expect(await scan()).toEqual({ status, body: { status: outcome } });
  if ("key" in options) expect(request).toHaveBeenCalledTimes(2);
});

it("keeps partial records separate for review", async () => {
  const { scan } = setup({
    off: partial,
    detail: { ...detail, labelNutrients: { protein: { value: 3 } } },
  });
  const result = await scan();
  expect(result.body.status).toBe("choices");
  expect(result.body.items[0].nutrition.values).toEqual({ kcal: 401 });
  expect(result.body.items[1].nutrition.values).toEqual({ protein: 3 });
});

it("limits detail requests for ambiguous results", async () => {
  const { scan, request } = setup({
    foods: Array.from({ length: 6 }, (_, index) => ({
      ...identity,
      fdcId: index + 1,
    })),
  });
  expect(await scan()).toEqual({
    status: 503,
    body: { status: "unavailable" },
  });
  expect(
    request.mock.calls.some(([url]) => String(url).includes("/food/")),
  ).toBe(false);
});
