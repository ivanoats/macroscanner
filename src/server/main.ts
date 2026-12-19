import { openLedger } from "./ledger.ts";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
const port = Number(process.env.PORT?.trim() || 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("PORT must be an integer from 1 to 65535");
const origin = process.env.APP_ORIGIN?.trim() || "http://127.0.0.1:" + port;
serve(
  {
    fetch: createApp(
      origin,
      fetch,
      openLedger(process.env.LEDGER_PATH ?? "./data/macro-scan.db"),
      process.env.USDA_API_KEY,
    ).fetch,
    hostname: "127.0.0.1",
    port,
  },
  () => console.log("MacroScan at " + origin),
);
