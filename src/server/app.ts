import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { bodyLimit } from "hono/body-limit";
import { barcode } from "../domain/barcode.ts";
import { lookup } from "../adapters/off.ts";

import { daySchema, writeSchema } from "../domain/ledger.ts";
import type { openLedger } from "./ledger.ts";
export function createApp(
  origin: string,
  request: typeof fetch,
  ledger: ReturnType<typeof openLedger>,
) {
  const app = new Hono();
  const host = new URL(origin).host;
  app.use("*", async (c, next) => {
    if (c.req.header("host") !== host) return c.text("Unexpected host", 403);
    if (c.req.path.startsWith("/api/")) c.header("Cache-Control", "no-store");
    await next();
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
  app.put("/api/entries/:id", bodyLimit({ maxSize: 8192 }), async (c) => {
    const input = writeSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success || input.data.id !== c.req.param("id"))
      return c.json({ status: "invalid" }, 400);
    const entry = ledger.save(input.data);
    return entry ? c.json(entry) : c.json({ status: "conflict" }, 409);
  });
  app.post("/api/lookup", bodyLimit({ maxSize: 1024 }), async (c) => {
    const body = await c.req
      .json<{ raw?: unknown; format?: unknown }>()
      .catch(() => null);
    const code = barcode(body?.raw, body?.format);
    if (!code) return c.json({ status: "invalid" }, 400);
    const result = await lookup(code, request);
    return c.json(result, result.status === "unavailable" ? 503 : 200);
  });
  app.use("/*", serveStatic({ root: "./dist" }));
  return app;
}
