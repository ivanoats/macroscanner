import { openLedger } from "./ledger.ts";
openLedger(process.env.LEDGER_PATH ?? "./data/macro-scan.db").close();
