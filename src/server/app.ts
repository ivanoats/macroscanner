import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { bodyLimit } from "hono/body-limit";
import { barcode } from "../domain/barcode.ts";
import { lookup, type Product } from "../adapters/off.ts";

import {
  daySchema,
  writeSchema,
  repeatSchema,
  undoSchema,
} from "../domain/ledger.ts";
import type { openLedger } from "./ledger.ts";
// The UI only talks to its own origin and instantiates a self-hosted WASM
// reader, so everything else can be denied.
export const securityHeaders = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
};
export function createApp(
  origin: string,
  request: typeof fetch,
  ledger: ReturnType<typeof openLedger>,
) {
  const app = new Hono();
  // Only attribute facts that this server actually returned. Bound memory
  // and fall back to manual attribution after eviction or a restart.
  const lookups = new Map<string, Product>();

  const host = new URL(origin).host;
  app.use("*", async (c, next) => {
    // Set before the host check so rejections carry the same headers.
    for (const [name, value] of Object.entries(securityHeaders))
      c.header(name, value);
    if (c.req.header("host") !== host) return c.text("Unexpected host", 403);
    if (c.req.path.startsWith("/api/")) c.header("Cache-Control", "no-store");
    await next();
    for (const [name, value] of Object.entries(securityHeaders))
      c.res.headers.set(name, value);
  });
  app.use("/api/*", async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    if (
      c.req.header("origin") !== origin ||
      c.req.header("content-type") !== "application/json" ||
      c.req.header("x-macroscan") !== "1"
    )
      return c.text("Unexpected request", 403);
    return next();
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
      ? c.json({ status: "deleted", revision: 2 })
      : c.json({ status: "conflict" }, 409);
  });
  app.put("/api/entries/:id", bodyLimit({ maxSize: 8192 }), async (c) => {
    const body = await c.req.json().catch(() => null);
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
  app.post("/api/lookup", bodyLimit({ maxSize: 1024 }), async (c) => {
    const body = await c.req
      .json<{ raw?: unknown; format?: unknown }>()
      .catch(() => null);
    const code = barcode(body?.raw, body?.format);
    if (!code) return c.json({ status: "invalid" }, 400);
    const result = await lookup(code, request);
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
