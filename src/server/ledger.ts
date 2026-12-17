import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  createEntry,
  total,
  type Entry,
  type Day,
  type Write,
} from "../domain/ledger.ts";

export function openLedger(path: string) {
  if (path !== ":memory:")
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (version === 0)
    db.exec(`
 BEGIN IMMEDIATE;
 CREATE TABLE entries (
  id TEXT PRIMARY KEY, day TEXT NOT NULL, snapshot TEXT NOT NULL,
  mutation_key TEXT UNIQUE NOT NULL, request TEXT NOT NULL
 ) STRICT;
 CREATE INDEX entries_by_day ON entries(day);
 PRAGMA user_version=1;
 COMMIT;`);
  else if (version !== 1) {
    db.close();
    throw Error("Unsupported ledger version");
  }
  // Phase 1 is append-only. The row also holds the original mutation receipt.
  const insert = db.prepare(
    "INSERT INTO entries VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING",
  );
  const receipt = db.prepare(
    "SELECT request,snapshot FROM entries WHERE mutation_key=?",
  );
  const entries = db.prepare(
    "SELECT snapshot FROM entries WHERE day=? ORDER BY rowid",
  );
  return {
    close: () => db.close(),
    day(date: string): Day {
      const items = entries
        .all(date)
        .map((row) => JSON.parse(String(row.snapshot)) as Entry);
      return {
        date,
        entries: items,
        totals: total(items),
        revision: items.length,
      };
    },
    save(input: Write, matchesCatalog = false): Entry | null {
      const request = JSON.stringify(input);
      const entry = createEntry(input, matchesCatalog);
      if (
        insert.run(
          input.id,
          input.date,
          JSON.stringify(entry),
          input.key,
          request,
        ).changes
      )
        return entry;
      const old = receipt.get(input.key);
      return old?.request === request ? JSON.parse(String(old.snapshot)) : null;
    },
  };
}
