import { DatabaseSync } from "node:sqlite";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import {
  createEntry,
  reviseEntry,
  type Edit,
  total,
  type Entry,
  type Day,
  type Write,
  type Repeat,
  type Undo,
} from "../domain/ledger.ts";

function migrate(db: DatabaseSync, path: string) {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (version === 3) return;
  if (version !== 0 && version !== 1 && version !== 2)
    throw new Error("Unsupported ledger version");
  if (version > 0 && path !== ":memory:") {
    const backup = `${path}.v${version}-${crypto.randomUUID()}.db`;
    closeSync(openSync(backup, "wx", 0o600));
    db.prepare("VACUUM INTO ?").run(backup);
  }
  db.exec("BEGIN IMMEDIATE");
  const locked = db.prepare("PRAGMA user_version").get()?.user_version;
  if (locked !== version) {
    db.exec("ROLLBACK");
    if (locked === 3) return;
    throw new Error("Ledger changed during migration");
  }
  if (version === 0)
    db.exec(`
    CREATE TABLE entries (
      id TEXT PRIMARY KEY, day TEXT NOT NULL, snapshot TEXT NOT NULL,
      mutation_key TEXT UNIQUE NOT NULL, request TEXT NOT NULL
    ) STRICT;
    CREATE INDEX entries_by_day ON entries(day);`);
  if (version < 2)
    db.exec(`CREATE TABLE deletions (
      entry_id TEXT PRIMARY KEY REFERENCES entries(id),
      mutation_key TEXT UNIQUE NOT NULL, request TEXT NOT NULL
    ) STRICT;`);
  // Original rows remain immutable receipts. Edits preserve their logging order.
  db.exec(`
    CREATE TABLE edits (
      entry_id TEXT NOT NULL REFERENCES entries(id), revision INTEGER NOT NULL,
      previous_day TEXT NOT NULL, day TEXT NOT NULL, snapshot TEXT NOT NULL,
      mutation_key TEXT UNIQUE NOT NULL, request TEXT NOT NULL,
      PRIMARY KEY(entry_id,revision)
    ) STRICT;
    CREATE INDEX edits_by_day ON edits(day);
    CREATE INDEX edits_by_previous_day ON edits(previous_day);
    DROP VIEW IF EXISTS active_entries;
    CREATE VIEW current_entries AS
      SELECT e.rowid AS sequence, e.id, coalesce(x.day,e.day) AS day,
        coalesce(x.snapshot,e.snapshot) AS snapshot
      FROM entries e LEFT JOIN edits x ON x.rowid=(
        SELECT rowid FROM edits WHERE entry_id=e.id ORDER BY revision DESC LIMIT 1
      );
    CREATE VIEW active_entries AS
      SELECT * FROM current_entries c WHERE NOT EXISTS (
        SELECT 1 FROM deletions WHERE entry_id=c.id
      );
    PRAGMA user_version=3;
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
  const receiptQuery = db.prepare(
    `SELECT request,snapshot FROM entries WHERE mutation_key=?
     UNION ALL SELECT request,snapshot FROM edits WHERE mutation_key=?`,
  );
  const receipt = (key: string) => receiptQuery.get(key, key);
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
  const recordEdit = db.prepare("INSERT INTO edits VALUES(?,?,?,?,?,?,?)");
  // A move changes both days once. A portion change only touches its own day.
  const revision = db.prepare(`SELECT
    (SELECT count(*) FROM entries WHERE day=?) +
    (SELECT count(*) FROM edits WHERE previous_day=? OR day=?) +
    (SELECT count(*) FROM deletions d JOIN current_entries c ON d.entry_id=c.id WHERE c.day=?)
    AS revision`);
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
      const existing = receipt(input.key);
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
  function current(id: string) {
    const row = source.get(id);
    return row ? decode(row) : null;
  }
  return {
    close: () => db.close(),
    day(date: string): Day {
      const items = entries.all(date).map(decode);
      return {
        date,
        entries: items,
        totals: total(items),
        revision: Number(revision.get(date, date, date, date)?.revision),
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
    edit(input: Edit) {
      return transaction(() => {
        const request = JSON.stringify(input);
        const prior = current(input.id);
        const conflict = { status: "conflict" as const, current: prior };
        const old = receipt(input.key);
        if (old)
          return old.request === request
            ? { status: "saved" as const, entry: decode(old) }
            : conflict;
        if (
          removed.get(input.key) ||
          !prior ||
          prior.revision !== input.expectedRevision
        )
          return conflict;
        const entry = reviseEntry(prior, input);
        if (!entry) return { status: "invalid" as const };
        recordEdit.run(
          input.id,
          entry.revision,
          prior.date,
          entry.date,
          JSON.stringify(entry),
          input.key,
          request,
        );
        return { status: "saved" as const, entry };
      });
    },
    undo(input: Undo) {
      return transaction(() => {
        const request = JSON.stringify(input);
        const old = removed.get(input.key);
        if (old) return old.request === request;
        const target = current(input.id);
        if (
          receipt(input.key) ||
          !target?.repeatOf ||
          target.revision !== input.expectedRevision
        )
          return false;
        return remove.run(input.key, request, input.id).changes === 1;
      });
    },
  };
}
