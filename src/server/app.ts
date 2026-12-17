import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { bodyLimit } from "hono/body-limit";
import { barcode } from "../domain/barcode.ts";
import { lookup } from "../adapters/off.ts";

export function createApp(origin: string, request = fetch) {
  const app = new Hono();
  const host = new URL(origin).host;
  app.use("*", async (c, next) => {
    if (c.req.header("host") !== host) return c.text("Unexpected host", 403);
    await next();
  });
  app.post("/api/lookup", bodyLimit({ maxSize: 1024 }), async (c) => {
    if (
      c.req.header("origin") !== origin ||
      c.req.header("content-type") !== "application/json" ||
      c.req.header("x-macroscan") !== "1"
    )
      return c.text("Unexpected request", 403);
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
