import { productKey } from "../domain/product.ts";
import { ProductConflict } from "./products.ts";
import { usdaClient } from "../adapters/usda.ts";
import { searchSchema, searchFoods } from "../adapters/search.ts";
import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { bodyLimit } from "hono/body-limit";
import { complete } from "../adapters/branded.ts";
import { barcode, type Barcode } from "../domain/barcode.ts";
import { lookup, type Product, type Result } from "../adapters/off.ts";

import {
  type Write,
  daySchema,
  settingsWriteSchema,
  writeSchema,
  repeatSchema,
  undoSchema,
  editSchema,
} from "../domain/ledger.ts";
import type { openLedger } from "./ledger.ts";
const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'none'",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data:",
  "media-src 'self'",
  "object-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "worker-src 'self'",
].join("; ");
export function createApp(
  origin: string,
  request: typeof fetch,
  ledger: ReturnType<typeof openLedger>,
  usdaKey?: string,
) {
  const app = new Hono();
  const usda = usdaKey?.trim() ? usdaClient(usdaKey.trim(), request) : null;
  const pendingBarcodes = new Map<string, Promise<Result>>();
  async function resolveBarcode(code: Barcode): Promise<Result> {
    const primary = await lookup(code, request);
    if (!usda || (primary.status === "found" && complete(primary)))
      return primary;
    const fallback = await usda.branded(code);
    if (fallback.status === "choices") {
      if (primary.status === "found" && !fallback.items.some(complete))
        return { status: "choices", items: [primary, ...fallback.items] };
      return fallback;
    }
    if (fallback.status === "found") {
      if (primary.status === "found" && !complete(fallback))
        return { status: "choices", items: [primary, fallback] };
      return primary.status === "unavailable"
        ? { ...fallback, partial: true }
        : fallback;
    }
    if (primary.status === "found") return primary;
    if (primary.status === "unavailable" || fallback.status === "unavailable")
      return { status: "unavailable" };
    if (primary.status === "incomplete") return primary;
    return fallback;
  }
  function lookupBarcode(code: Barcode) {
    const existing = pendingBarcodes.get(code.gtin14);
    if (existing) return existing;
    const work = resolveBarcode(code).finally(() =>
      pendingBarcodes.delete(code.gtin14),
    );
    pendingBarcodes.set(code.gtin14, work);
    return work;
  }
  // A proposed replacement has no persistent revision until the user logs it.
  // Keep only recent proposals for provider attribution.
  const lookups = new Map<string, Product>();

  const host = new URL(origin).host;
  app.use("*", (c, next) => {
    c.header("Content-Security-Policy", contentSecurityPolicy);
    c.header(
      "Permissions-Policy",
      "camera=(self), microphone=(), geolocation=()",
    );
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    if (c.req.header("host") !== host)
      return Promise.resolve(c.text("Unexpected host", 403));
    if (c.req.path.startsWith("/api/")) c.header("Cache-Control", "no-store");
    return next();
  });
  app.use("/api/*", (c, next) => {
    c.header("X-MacroScan-Generation", ledger.generation);
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    if (
      c.req.header("origin") !== origin ||
      c.req.header("content-type") !== "application/json" ||
      c.req.header("x-macroscan") !== "1"
    )
      return Promise.resolve(c.text("Unexpected request", 403));
    if (
      c.req.path !== "/api/lookup" &&
      c.req.path !== "/api/search" &&
      (c.req.header("x-macroscan-generation") ?? "0") !== ledger.generation
    )
      return Promise.resolve(c.json({ status: "restored" }, 412));
    return next();
  });
  app.get("/api/settings", (c) => c.json(ledger.settings()));
  app.put("/api/settings", bodyLimit({ maxSize: 1024 }), async (c) => {
    const input = settingsWriteSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success) return c.json({ status: "invalid" }, 400);
    const result = ledger.saveSettings(input.data);
    return result.status === "conflict"
      ? c.json(result, 409)
      : c.json(result.settings);
  });
  app.get("/api/days/:date", (c) => {
    const date = daySchema.safeParse(c.req.param("date"));
    return date.success
      ? c.json(ledger.day(date.data))
      : c.json({ status: "invalid" }, 400);
  });
  app.get("/api/recent", (c) => c.json(ledger.recent()));
  app.delete("/api/entries/:id", bodyLimit({ maxSize: 1024 }), async (c) => {
    const parsed = undoSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || parsed.data.id !== c.req.param("id"))
      return c.json({ status: "invalid" }, 400);
    return ledger.undo(parsed.data)
      ? c.json({
          status: "deleted",
          revision: parsed.data.expectedRevision + 1,
        })
      : c.json({ status: "conflict" }, 409);
  });
  function matchProduct({ catalog, label }: Write) {
    const identity = catalog && productKey(catalog);
    const current = identity ? ledger.cache.get(identity) : undefined;
    const match =
      catalog &&
      (current &&
      current.code === catalog.code &&
      current.capturedAt === catalog.capturedAt
        ? current
        : lookups.get(`${catalog.code}:${catalog.capturedAt}`));
    const original = match?.nutrition;
    const matchesCatalog =
      original !== undefined &&
      !original.conflict &&
      match?.name === label.name &&
      match.gtin14 === catalog?.gtin14 &&
      original.reference === catalog?.reference &&
      original.unit === label.unit &&
      original.amount === label.amount &&
      original.values.kcal === label.kcal &&
      original.values.protein === label.protein &&
      original.values.carbs === label.carbs &&
      original.values.fat === label.fat;
    return { match, matchesCatalog, identity };
  }
  app.put("/api/entries/:id", bodyLimit({ maxSize: 8192 }), async (c) => {
    const body = await c.req.json().catch(() => null);
    const edit = editSchema.safeParse(body);
    if (edit.success && edit.data.id === c.req.param("id")) {
      const result = ledger.edit(edit.data);
      if (result.status === "conflict") return c.json(result, 409);
      if (result.status === "invalid") return c.json(result, 400);
      return c.json(result.entry);
    }
    const repeat = repeatSchema.safeParse(body);
    if (repeat.success && repeat.data.id === c.req.param("id")) {
      const entry = ledger.repeat(repeat.data);
      return entry ? c.json(entry) : c.json({ status: "conflict" }, 409);
    }
    const input = writeSchema.safeParse(body);
    if (!input.success || input.data.id !== c.req.param("id"))
      return c.json({ status: "invalid" }, 400);
    const { catalog } = input.data;
    const { match, matchesCatalog, identity } = matchProduct(input.data);
    try {
      const entry = ledger.save(
        input.data,
        matchesCatalog && !match?.cache?.manual,
        { match, unchanged: matchesCatalog },
      );
      if (!entry) return c.json({ status: "conflict" }, 409);
      if (identity && catalog?.revision !== undefined)
        return c.json({ ...entry, product: ledger.cache.get(identity) });
      return c.json(entry);
    } catch (error) {
      if (error instanceof ProductConflict)
        return c.json({ status: "product_conflict" }, 409);
      throw error;
    }
  });
  let searches: number[] = [];
  app.post("/api/search", bodyLimit({ maxSize: 1024 }), async (c) => {
    const input = searchSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ status: "invalid" }, 400);
    const search =
      input.data.source === "usda"
        ? usda?.search
        : (query: string) => searchFoods(query, request);
    if (!search) return c.json({ status: "disabled" }, 503);
    const now = Date.now();
    searches = searches.filter((time) => time > now - 60000);
    if (searches.length >= 10) return c.json({ status: "limited" }, 429);
    searches.push(now);
    try {
      return c.json({ items: await search(input.data.query) });
    } catch {
      return c.json({ status: "unavailable" }, 503);
    }
  });
  function prepareResult(
    identity: string,
    cached: Product | undefined,
    result: Result,
  ): Result {
    if (
      result.status === "found" &&
      !cached &&
      !result.partial &&
      complete(result)
    ) {
      result = ledger.cache.remember(identity, result);
    }
    if (result.status === "found" && cached) {
      result = {
        status: "choices" as const,
        items: [
          cached,
          { ...result, proposedFor: cached.cache?.revision ?? 0 },
        ],
      };
    } else if (result.status === "choices") {
      const proposed = result.items.map((p) => ({
        ...p,
        proposedFor: cached?.cache?.revision ?? 0,
      }));
      result = {
        status: "choices" as const,
        items: cached ? [cached, ...proposed] : proposed,
      };
    } else if (result.status === "found" && !result.cache) {
      result = { ...result, proposedFor: 0 };
    }
    rememberProposals(result);
    return result;
  }
  function rememberProposals(result: Result) {
    const products =
      result.status === "found"
        ? [result]
        : result.status === "choices"
          ? result.items
          : [];
    for (const product of products) {
      if (product.cache) continue;
      lookups.set(`${product.code}:${product.capturedAt}`, product);
      const first = lookups.keys().next();
      if (lookups.size > 256 && !first.done) lookups.delete(first.value);
    }
  }
  app.post("/api/lookup", bodyLimit({ maxSize: 1024 }), async (c) => {
    const body = await c.req
      .json<{
        generic?: unknown;
        raw?: unknown;
        format?: unknown;
        refresh?: unknown;
      }>()
      .catch(() => null);
    const code = barcode(body?.raw, body?.format);
    const generic = body?.generic;
    const identity = typeof generic === "string" ? generic : code?.gtin14;
    if (
      !identity ||
      (typeof generic === "string" && !/^fdc:[1-9]\d{0,14}$/.test(generic))
    )
      return c.json({ status: "invalid" }, 400);
    const cached = ledger.cache.get(identity);
    if (cached && body?.refresh !== true) return c.json(cached);
    let result;
    if (typeof generic === "string") {
      if (!usda) return c.json({ status: "disabled" }, 503);
      result = await usda.lookup(generic);
    } else if (code) {
      result = await lookupBarcode(code);
    }
    if (!result || result.status === "invalid")
      return c.json({ status: "invalid" }, 400);
    const latest = ledger.cache.get(identity);
    if (latest && latest.cache?.revision !== cached?.cache?.revision)
      return c.json(latest);
    if (result.status === "found" || result.status === "choices")
      result = prepareResult(identity, cached, result);
    return c.json(result, result.status === "unavailable" ? 503 : 200);
  });
  app.use("/*", serveStatic({ root: "./dist" }));
  return app;
}
