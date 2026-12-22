import { openLedger } from "./ledger.ts";
import { afterAll } from "vitest";
import { it, expect, vi } from "vitest";
import { barcode } from "../domain/barcode.ts";
import { createApp } from "./app.ts";
const ledger = openLedger(":memory:");
afterAll(() => ledger.close());
const origin = "http://127.0.0.1:3001";
const raw = "041303001233";
const headers = {
  host: "127.0.0.1:3001",
  origin,
  "content-type": "application/json",
  "x-macroscan": "1",
};
it("sets restrictive policies compatible with the same-origin scanner", async () => {
  const response = await createApp(origin, fetch, ledger).request(
    `${origin}/api/recent`,
    { headers },
  );
  expect(response.headers.get("content-security-policy")).toBe(
    "default-src 'self'; base-uri 'none'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; media-src 'self'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'",
  );
  expect(response.headers.get("content-security-policy")).not.toContain(
    "'unsafe-eval'",
  );
  expect(response.headers.get("permissions-policy")).toBe(
    "camera=(self), microphone=(), geolocation=()",
  );
});
function post(request: typeof fetch, code = raw, overrides = {}) {
  return createApp(origin, request, ledger).request(`${origin}/api/lookup`, {
    method: "POST",
    headers: { ...headers, ...overrides },
    body: JSON.stringify({ raw: code, format: "UPC_A" }),
  });
}
it("preserves barcode identity", () => {
  expect(barcode(raw, "UPC_A")?.gtin14).toBe(
    barcode("0" + raw, "EAN_13")?.gtin14,
  );
  expect(barcode("04252614", "UPC_E")?.candidates[0]).toBe("042100005264");
  expect(barcode("00000030", "UPC_E")).toBeNull();
  expect(barcode("00000000", "EAN_8")).toBeNull();
});
it("rejects invalid and foreign requests before lookup", async () => {
  const request = vi.fn();
  expect((await post(request, "041303001234")).status).toBe(400);
  expect(
    (await post(request, raw, { origin: "https://example.org" })).status,
  ).toBe(403);
  expect(request).not.toHaveBeenCalled();
});
it("tries the equivalent EAN after an HTTP 200 miss", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ status: 0 }))
    .mockResolvedValueOnce(
      Response.json({
        status: 1,
        product: { product_name: "Example", code: "0" + raw },
      }),
    );
  expect(await (await post(request)).json()).toMatchObject({
    status: "found",
    name: "Example",
  });
  expect(request.mock.calls[1][0]).toContain("0" + raw);
});
it("distinguishes misses, failures and incomplete products", async () => {
  for (const [status, request] of Object.entries({
    not_found: async () => Response.json({ status: 0 }),
    unavailable: async () => new Response(null, { status: 429 }),
    incomplete: async () =>
      Response.json({ status: 1, product: { code: raw } }),
  })) {
    expect(await (await post(request)).json()).toEqual({ status });
  }
});
it("checks aliases after an incomplete record or transient server error", async () => {
  for (const first of [
    Response.json({ status: 1, product: { code: raw, product_name: " " } }),
    new Response(null, { status: 500 }),
  ]) {
    const request = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(
        Response.json({
          status: 1,
          product: { code: "0" + raw, product_name: "Alias" },
        }),
      );
    expect(await (await post(request)).json()).toMatchObject({ name: "Alias" });
    expect(request.mock.calls[0][1].signal).toBe(
      request.mock.calls[1][1].signal,
    );
  }
});
it("does not retry a rate limit", async () => {
  const request = vi
    .fn()
    .mockResolvedValue(new Response(null, { status: 429 }));
  expect((await post(request)).status).toBe(503);
  expect(request).toHaveBeenCalledTimes(1);
});
it("attributes only unchanged facts to the original lookup", async () => {
  const app = createApp(
    origin,
    () =>
      Promise.resolve(
        Response.json({
          status: 1,
          product: {
            code: raw,
            product_name: "Test",
            quantity: "400 g",
            nutriments: {
              "energy-kcal_100g": 200,
              proteins_100g: 5,
              carbohydrates_100g: 10,
              fat_100g: 2,
            },
          },
        }),
      ),
    ledger,
  );
  const match = await (
    await app.request(`${origin}/api/lookup`, {
      method: "POST",
      headers,
      body: JSON.stringify({ raw, format: "UPC_A" }),
    })
  ).json();
  for (const kcal of [200, 500]) {
    const id = crypto.randomUUID();
    const data = {
      id,
      key: crypto.randomUUID(),
      expectedRevision: 0,
      date: "2026-12-17",
      capturedAt: new Date().toISOString(),
      timeZone: "UTC",
      label: {
        name: "Test",
        amount: 100,
        unit: "g",
        kcal,
        protein: 5,
        carbs: 10,
        fat: 2,
        quantity: 0.5,
        portion: "serving",
        confirmed: false,
      },
      catalog: {
        code: raw,
        reference: "per100",
        capturedAt: match.capturedAt,
        corrected: false,
      },
    };
    const result = await app.request(`${origin}/api/entries/${id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify(data),
    });
    expect((await result.json()).snapshot.provenance.source).toBe(
      kcal === 200 ? "openfoodfacts" : "manual",
    );
  }
});
it("sends CSP and hardening headers on API, static and rejected responses", async () => {
  const app = createApp(origin, vi.fn(), ledger);
  const responses = [
    await app.request(`${origin}/api/recent`, { headers }),
    await app.request(`${origin}/`, { headers }),
    await app.request(`${origin}/api/recent`, {
      headers: { ...headers, host: "evil.example" },
    }),
  ];
  for (const response of responses) {
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  }
  expect(responses[2].status).toBe(403);
});

it("routes a generic food identifier to USDA and returns nutrition per 100 grams", async () => {
  const request = vi.fn().mockResolvedValueOnce(
    Response.json({
      fdcId: 172187,
      description: "Scrambled eggs",
      dataType: "SR Legacy",
      foodNutrients: [
        { nutrient: { id: 1008, unitName: "kcal" }, amount: 149 },
      ],
    }),
  );
  const app = createApp(origin, request, ledger, "fixture");
  const response = await app.request(`${origin}/api/lookup`, {
    method: "POST",
    headers,
    body: JSON.stringify({ generic: "fdc:172187" }),
  });
  expect(response.status).toBe(200);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe(
    "https://api.nal.usda.gov/fdc/v1/food/172187",
  );
  expect(await response.json()).toMatchObject({
    status: "found",
    code: "fdc:172187",
    name: "Scrambled eggs",
    nutrition: { amount: 100, unit: "g", values: { kcal: 149 } },
  });
});
