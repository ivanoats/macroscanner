import { expect, it, vi } from "vitest";
import { openLedger } from "./ledger.ts";
import { createApp } from "./app.ts";

it("filters invalid and duplicate matches and caps provider requests", async () => {
  const ledger = openLedger(":memory:");
  const origin = "http://127.0.0.1:3001";
  const request = vi.fn((_url: RequestInfo | URL) =>
    Promise.resolve(
      Response.json({
        hits: [
          {
            code: "742753327019",
            product_name: "Egg bites",
            brands: ["xx:Three Bridges"],
          },
          {
            code: "0742753327019",
            product_name: "Egg bites",
            brands: ["xx:Three Bridges"],
          },
          { code: "00000000", product_name: "Bad" },
          { code: "041303001234", product_name: "Invalid" },
        ],
      }),
    ),
  );
  const app = createApp(origin, request, ledger);
  const search = (query: string, site = origin) =>
    app.request(`${origin}/api/search`, {
      method: "POST",
      body: JSON.stringify({ query }),
      headers: {
        origin: site,
        host: new URL(origin).host,
        "content-type": "application/json",
        "x-macroscan": "1",
      },
    });
  try {
    expect((await search("three bridges", "https://example.org")).status).toBe(
      403,
    );
    expect((await search(" ")).status).toBe(400);
    expect(request).not.toHaveBeenCalled();
    const result = await search("Three Bridges egg bites");
    expect(await result.json()).toEqual({
      items: [
        { code: "742753327019", name: "Egg bites", brand: "Three Bridges" },
      ],
    });
    const url = new URL(String(request.mock.calls[0][0]));
    expect(url.origin).toBe("https://search.openfoodfacts.org");
    expect(url.searchParams.get("q")).toBe("Three Bridges egg bites");
    request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await search("oats")).status).toBe(503);
    for (let i = 0; i < 8; i++) await search("oats");
    expect((await search("oats")).status).toBe(429);
    expect(request).toHaveBeenCalledTimes(10);
    expect(ledger.recent()).toEqual([]);
  } finally {
    ledger.close();
  }
});
