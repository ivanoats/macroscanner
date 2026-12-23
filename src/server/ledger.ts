import { productTable, products } from "./products.ts";
import type { Product } from "../adapters/off.ts";
import { ledgerLock } from "./ledgerLock.ts";
import { DatabaseSync } from "node:sqlite";
import { closeSync, mkdirSync, openSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import {
  createEntry,
  settingsSchema,
  type Settings,
  type SettingsWrite,
  reviseEntry,
  type Edit,
  total,
  type Entry,
  type Day,
  type Write,
  type Repeat,
  type Undo,
} from "../domain/ledger.ts";

// The caller holds the write lock. VACUUM needs a separate connection
// because SQLite forbids running it inside the migration transaction.
function backupLedger(path: string, version: number) {
  const backup = `${path}.v${version}-${crypto.randomUUID()}.db`;
  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    closeSync(openSync(backup, "wx", 0o600));
    try {
      reader.prepare("VACUUM INTO ?").run(backup);
    } catch (error) {
      unlinkSync(backup);
      throw error;
    }
  } finally {
    reader.close();
  }
}

function migrate(db: DatabaseSync, path: string) {
  if (db.prepare("PRAGMA user_version").get()?.user_version === 5) return;
  db.exec("BEGIN IMMEDIATE");
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (version === 5) {
    db.exec("ROLLBACK");
    return;
  }
  if (typeof version !== "number" || ![0, 1, 2, 3, 4].includes(version))
    throw new Error("Unsupported ledger version");
  if (version > 0 && path !== ":memory:") backupLedger(path, version);
  if (version === 0)
    db.exec(`
    CREATE TABLE entries (
      id TEXT PRIMARY KEY, day TEXT NOT NULL, snapshot TEXT NOT NULL,
      mutation_key TEXT UNIQUE NOT NULL, request TEXT NOT NULL
    ) STRICT;`);
  if (version < 2)
    db.exec(`CREATE TABLE deletions (
      entry_id TEXT PRIMARY KEY REFERENCES entries(id),
      mutation_key TEXT UNIQUE NOT NULL, request TEXT NOT NULL
    ) STRICT;`);
  // Original rows remain immutable receipts. Edits preserve their logging order.
  if (version < 3)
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
    `);
  // Each settings revision also serves as the immutable retry receipt.
  if (version < 4)
    db.exec(`
    CREATE TABLE settings (
      revision INTEGER PRIMARY KEY,
      mutation_key TEXT UNIQUE NOT NULL,
      targets TEXT NOT NULL
    ) STRICT;
    `);
  db.exec(`${productTable}
    PRAGMA user_version=5;
    COMMIT;`);
}

// Start both branches with a date index. An edit on this day is current
// only if no later revision exists, including moves to a different day.
export const dayQuery = `
  SELECT e.rowid AS sequence, e.snapshot,
    EXISTS(SELECT 1 FROM deletions WHERE entry_id=e.id) AS deleted
  FROM entries e WHERE e.day=:day
    AND NOT EXISTS(SELECT 1 FROM edits WHERE entry_id=e.id)
  UNION ALL
  SELECT e.rowid AS sequence, x.snapshot,
    EXISTS(SELECT 1 FROM deletions WHERE entry_id=x.entry_id) AS deleted
  FROM edits x JOIN entries e ON e.id=x.entry_id
  WHERE x.day=:day AND NOT EXISTS(
    SELECT 1 FROM edits newer
    WHERE newer.entry_id=x.entry_id AND newer.revision>x.revision
  )
  ORDER BY sequence`;

export const dayChangesQuery = `SELECT
    (SELECT count(*) FROM entries WHERE day=:day) +
    (SELECT count(*) FROM edits WHERE previous_day=:day) +
    (SELECT count(*) FROM edits WHERE day=:day AND previous_day<>:day)
    AS changes`;

export function openLedger(path: string) {
  if (path !== ":memory:")
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lock = ledgerLock(path);
  try {
    return connect(path, () => lock?.close());
  } catch (error) {
    lock?.close();
    throw error;
  }
}

function connect(path: string, release: () => void) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");
    migrate(db, path);
    // Earlier upgrades could reach v3 without the original date index.
    db.exec("CREATE INDEX IF NOT EXISTS entries_by_day ON entries(day)");
  } catch (error) {
    db.close();
    throw error;
  }
  const cache = products(db);
  const latestSettings = db.prepare(
    "SELECT revision, targets FROM settings ORDER BY revision DESC LIMIT 1",
  );
  const settingsReceipt = db.prepare(
    "SELECT revision, targets FROM settings WHERE mutation_key=?",
  );
  const insertSettings = db.prepare(
    "INSERT INTO settings (revision,mutation_key,targets) VALUES(?,?,?)",
  );
  function settings(): Settings {
    const row = latestSettings.get();
    if (!row)
      return {
        revision: 0,
        targets: { kcal: null, protein: null, carbs: null, fat: null },
      };
    return settingsSchema.parse({
      revision: row.revision,
      targets: JSON.parse(String(row.targets)),
    });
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
  const entries = db.prepare(dayQuery);
  const source = db.prepare("SELECT snapshot FROM active_entries WHERE id=?");
  const recordEdit = db.prepare("INSERT INTO edits VALUES(?,?,?,?,?,?,?)");
  const changes = db.prepare(dayChangesQuery);
  // Until products have IDs, group by barcode or by the full manual label.
  const recents = db.prepare(`
    WITH ranked AS (
      SELECT snapshot,sequence,row_number() OVER (
        PARTITION BY coalesce(
          json_extract(snapshot,'$.snapshot.provenance.gtin14'),
          CASE WHEN json_extract(snapshot,'$.snapshot.provenance.externalRef') LIKE 'fdc:%' THEN json_extract(snapshot,'$.snapshot.provenance.externalRef') END,
          substr('00000000000000' || json_extract(snapshot,'$.snapshot.provenance.externalRef'),-14),
          json_array(json_extract(snapshot,'$.snapshot.name'),json_extract(snapshot,'$.snapshot.facts.original'))
        ) ORDER BY sequence DESC
      ) AS position FROM active_entries
    )
    SELECT snapshot FROM ranked WHERE position=1 ORDER BY sequence DESC LIMIT 8`);
  function transaction<T>(
    operation: () => T,
    mode: "read" | "write" = "write",
  ): T {
    if (db.isTransaction) return operation();
    db.exec(mode === "read" ? "BEGIN" : "BEGIN IMMEDIATE");
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function add(
    input: Write | Repeat,
    make: () => Entry | null,
    afterInsert?: () => void,
  ): Entry | null {
    return transaction(() => {
      const request = JSON.stringify(input);
      const existing = receipt(input.key);
      if (existing)
        return existing.request === request
          ? JSON.parse(String(existing.snapshot))
          : null;
      if (removed.get(input.key) || settingsReceipt.get(input.key)) return null;
      const entry = make();
      if (!entry) return null;
      const inserted = insert.run(
        input.id,
        input.date,
        JSON.stringify(entry),
        input.key,
        request,
      ).changes;
      if (!inserted) return null;
      afterInsert?.();
      return entry;
    });
  }
  const decode = (row: Record<string, unknown>) =>
    JSON.parse(String(row.snapshot)) as Entry;
  function current(id: string) {
    const row = source.get(id);
    return row ? decode(row) : null;
  }
  return {
    batch: (operation: () => void) => transaction(operation),
    generation: String(
      db.prepare("PRAGMA application_id").get()?.application_id,
    ),
    close() {
      db.close();
      release();
    },
    settings,
    saveSettings(input: SettingsWrite) {
      return transaction(() => {
        const current = settings();
        const conflict = { status: "conflict" as const, current };
        const targets = JSON.stringify(input.targets);
        const revision = input.expectedRevision + 1;
        const old = settingsReceipt.get(input.key);
        if (old) {
          if (old.revision !== revision || old.targets !== targets)
            return conflict;
        } else {
          if (
            input.expectedRevision !== current.revision ||
            receipt(input.key) ||
            removed.get(input.key)
          )
            return conflict;
          insertSettings.run(revision, input.key, targets);
        }
        return {
          status: "saved" as const,
          settings: { revision, targets: input.targets },
        };
      });
    },
    day(date: string): Day {
      // Read the rows and revision from the same snapshot, even in WAL mode.
      const { rows, count } = transaction(
        () => ({
          rows: entries.all({ day: date }),
          count: Number(changes.get({ day: date })?.changes),
        }),
        "read",
      );
      const items = rows.filter((row) => !row.deleted).map(decode);
      const deleted = rows.length - items.length;
      return {
        date,
        entries: items,
        totals: total(items),
        revision: count + deleted,
      };
    },
    recent: () => recents.all().map(decode),
    cache,
    save(
      input: Write,
      matchesCatalog = false,
      update?: { match?: Product; unchanged: boolean },
    ) {
      return add(
        input,
        () => createEntry(input, matchesCatalog),
        () => {
          if (update) cache.log(input, update.match, update.unchanged);
        },
      );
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
          settingsReceipt.get(input.key) ||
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
          settingsReceipt.get(input.key) ||
          !target?.repeatOf ||
          target.revision !== input.expectedRevision
        )
          return false;
        return remove.run(input.key, request, input.id).changes === 1;
      });
    },
  };
}
