import { openLedger } from "./ledger.ts";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
const port = Number(process.env.PORT ?? 3001);
const origin = process.env.APP_ORIGIN ?? "http://127.0.0.1:" + port;
serve(
  {
    fetch: createApp(
      origin,
      fetch,
      openLedger(process.env.LEDGER_PATH ?? "./data/macro-scan.db"),
    ).fetch,
    hostname: "127.0.0.1",
    port,
  },
  () => console.log("MacroScan at " + origin),
);
