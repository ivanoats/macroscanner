import { ledgerFetch } from "./ledgerFetch.ts";
import type { Edit, Repeat, Undo, Write } from "../domain/ledger.ts";

export type EntryMutation = Write | Repeat | Undo | Edit;

export function sendEntry(write: EntryMutation) {
  return ledgerFetch(
    { entry: write.id },
    {
      method: "date" in write ? "PUT" : "DELETE",
      signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json", "X-MacroScan": "1" },
      body: JSON.stringify(write),
    },
  );
}
