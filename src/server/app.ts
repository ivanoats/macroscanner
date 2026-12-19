import { usdaClient } from "../adapters/usda.ts";
import { searchSchema, searchFoods } from "../adapters/search.ts";
import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { bodyLimit } from "hono/body-limit";
import { barcode } from "../domain/barcode.ts";
import { lookup, type Product } from "../adapters/off.ts";

import {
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
  // Only attribute facts that this server actually returned. Bound memory
  // and fall back to manual attribution after eviction or a restart.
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
    const { catalog, label } = input.data;
    const match =
      catalog && lookups.get(`${catalog.code}:${catalog.capturedAt}`);
    const original = match?.nutrition;
    const matchesCatalog =
      original !== undefined &&
      match?.name === label.name &&
      original.reference === catalog?.reference &&
      original.unit === label.unit &&
      original.amount === label.amount &&
      original.values.kcal === label.kcal &&
      original.values.protein === label.protein &&
      original.values.carbs === label.carbs &&
      original.values.fat === label.fat;
    const entry = ledger.save(input.data, matchesCatalog);
    return entry ? c.json(entry) : c.json({ status: "conflict" }, 409);
  });
  let searches: number[] = [];
  app.post("/api/search", bodyLimit({ maxSize: 1024 }), async (c) => {
    const input = searchSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ status: "invalid" }, 400);
    if (input.data.source === "usda") {
      if (!usda) return c.json({ status: "disabled" }, 503);
      try {
        return c.json({ items: await usda.search(input.data.query) });
      } catch {
        return c.json({ status: "unavailable" }, 503);
      }
    }
    const now = Date.now();
    searches = searches.filter((time) => time > now - 60000);
    if (searches.length >= 10) return c.json({ status: "limited" }, 429);
    searches.push(now);
    try {
      return c.json({ items: await searchFoods(input.data.query, request) });
    } catch {
      return c.json({ status: "unavailable" }, 503);
    }
  });
  app.post("/api/lookup", bodyLimit({ maxSize: 1024 }), async (c) => {
    const body = await c.req
      .json<{ generic?: unknown; raw?: unknown; format?: unknown }>()
      .catch(() => null);
    const code = barcode(body?.raw, body?.format);
    const generic = body?.generic;
    if (typeof generic === "string" && !usda)
      return c.json({ status: "disabled" }, 503);
    const result =
      typeof generic === "string" && usda
        ? await usda.lookup(generic)
        : code
          ? await lookup(code, request)
          : null;
    if (!result || result.status === "invalid")
      return c.json({ status: "invalid" }, 400);
    if (result.status === "found") {
      lookups.set(`${result.code}:${result.capturedAt}`, result);
      const first = lookups.keys().next();
      if (lookups.size > 256 && !first.done) lookups.delete(first.value);
    }
    return c.json(result, result.status === "unavailable" ? 503 : 200);
  });
  app.use("/*", serveStatic({ root: "./dist" }));
  return app;
}
