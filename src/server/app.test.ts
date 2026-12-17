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
function post(request: typeof fetch, code = raw, overrides = {}) {
  return createApp(origin, request, ledger).request(origin + "/api/lookup", {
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
