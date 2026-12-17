import { DatabaseSync } from "node:sqlite";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import {
  createEntry,
  total,
  type Entry,
  type Day,
  type Write,
  type Repeat,
  type Undo,
} from "../domain/ledger.ts";

function migrate(db: DatabaseSync, path: string) {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (version === 2) return;
  if (version !== 0 && version !== 1)
    throw new Error("Unsupported ledger version");
  if (version === 1 && path !== ":memory:") {
    const backup = `${path}.v1-${crypto.randomUUID()}.db`;
    closeSync(openSync(backup, "wx", 0o600));
    db.prepare("VACUUM INTO ?").run(backup);
  }
  db.exec("BEGIN IMMEDIATE");
  // Another process may have finished migration while we waited for the lock.
  if (db.prepare("PRAGMA user_version").get()?.user_version === 2) {
    db.exec("ROLLBACK");
    return;
  }
  if (version === 0)
    db.exec(`
    CREATE TABLE entries (
      id TEXT PRIMARY KEY, day TEXT NOT NULL, snapshot TEXT NOT NULL,
      mutation_key TEXT UNIQUE NOT NULL, request TEXT NOT NULL
    ) STRICT;
    CREATE INDEX entries_by_day ON entries(day);`);
  // Each tombstone is revision 2 and doubles as the deletion receipt.
  db.exec(`
    CREATE TABLE deletions (
      entry_id TEXT PRIMARY KEY REFERENCES entries(id),
      mutation_key TEXT UNIQUE NOT NULL, request TEXT NOT NULL
    ) STRICT;
    CREATE VIEW active_entries AS
      SELECT rowid AS sequence, * FROM entries
      WHERE NOT EXISTS (SELECT 1 FROM deletions WHERE entry_id=entries.id);
    PRAGMA user_version=2;
    COMMIT;`);
}

export function openLedger(path: string) {
  if (path !== ":memory:")
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");
    migrate(db, path);
  } catch (error) {
    db.close();
    throw error;
  }
  const insert = db.prepare(
    "INSERT INTO entries VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING",
  );
  const receipt = db.prepare(
    "SELECT request,snapshot FROM entries WHERE mutation_key=?",
  );
  const removed = db.prepare(
    "SELECT request FROM deletions WHERE mutation_key=?",
  );
  const remove = db.prepare(
    "INSERT INTO deletions SELECT id,?,? FROM active_entries WHERE id=?",
  );
  const entries = db.prepare(
    "SELECT snapshot FROM active_entries WHERE day=? ORDER BY sequence",
  );
  const source = db.prepare("SELECT snapshot FROM active_entries WHERE id=?");
  const revision = db.prepare(`SELECT count(*) + count(d.entry_id) AS revision
    FROM entries e LEFT JOIN deletions d ON e.id=d.entry_id WHERE e.day=?`);
  // Until products have IDs, group by barcode or by the full manual label.
  const recents = db.prepare(`
    WITH ranked AS (
      SELECT snapshot,sequence,row_number() OVER (
        PARTITION BY coalesce(
          substr('00000000000000' || json_extract(snapshot,'$.snapshot.provenance.externalRef'),-14),
          json_array(json_extract(snapshot,'$.snapshot.name'),json_extract(snapshot,'$.snapshot.facts.original'))
        ) ORDER BY sequence DESC
      ) AS position FROM active_entries
    )
    SELECT snapshot FROM ranked WHERE position=1 ORDER BY sequence DESC LIMIT 8`);
  function transaction<T>(operation: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function add(input: Write | Repeat, make: () => Entry | null): Entry | null {
    return transaction(() => {
      const request = JSON.stringify(input);
      const existing = receipt.get(input.key);
      if (existing)
        return existing.request === request
          ? JSON.parse(String(existing.snapshot))
          : null;
      if (removed.get(input.key)) return null;
      const entry = make();
      if (!entry) return null;
      return insert.run(
        input.id,
        input.date,
        JSON.stringify(entry),
        input.key,
        request,
      ).changes
        ? entry
        : null;
    });
  }
  const decode = (row: Record<string, unknown>) =>
    JSON.parse(String(row.snapshot)) as Entry;
  return {
    close: () => db.close(),
    day(date: string): Day {
      const items = entries.all(date).map(decode);
      return {
        date,
        entries: items,
        totals: total(items),
        revision: Number(revision.get(date)?.revision),
      };
    },
    recent: () => recents.all().map(decode),
    save(input: Write, matchesCatalog = false) {
      return add(input, () => createEntry(input, matchesCatalog));
    },
    repeat(input: Repeat) {
      return add(input, () => {
        const row = source.get(input.repeatOf);
        if (!row) return null;
        const prior = decode(row);
        if (prior.revision !== input.sourceRevision) return null;
        const { id, date, capturedAt, timeZone } = input;
        return {
          ...prior,
          id,
          date,
          capturedAt,
          timeZone,
          revision: 1,
          repeatOf: prior.id,
        };
      });
    },
    undo(input: Undo) {
      return transaction(() => {
        const request = JSON.stringify(input);
        const old = removed.get(input.key);
        if (old) return old.request === request;
        if (receipt.get(input.key) || input.expectedRevision !== 1)
          return false;
        const target = source.get(input.id);
        if (!target || !decode(target).repeatOf) return false;
        return remove.run(input.key, request, input.id).changes === 1;
      });
    },
  };
}
