import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { cachedProduct } from "../domain/product.ts";
import { openLedger } from "./ledger.ts";
import {
  daySchema,
  editSchema,
  repeatSchema,
  settingsWriteSchema,
  total,
  undoSchema,
  writeSchema,
  type Entry,
} from "../domain/ledger.ts";

const receipt = { mutation_key: z.uuid(), request: z.string() };
const snapshot = { ...receipt, day: daySchema, snapshot: z.string() };
const rowsSchema = z.strictObject({
  products: z
    .array(
      z.strictObject({
        identity: z.string(),
        revision: z.int().positive(),
        snapshot: z.string(),
      }),
    )
    .optional(),
  entries: z.array(z.strictObject({ id: z.uuid(), ...snapshot })),
  edits: z.array(
    z.strictObject({
      ...snapshot,
      entry_id: z.uuid(),
      revision: z.int().positive(),
      previous_day: daySchema,
    }),
  ),
  deletions: z.array(z.strictObject({ entry_id: z.uuid(), ...receipt })),
  settings: z.array(
    z.strictObject({
      revision: z.int().positive(),
      mutation_key: z.uuid(),
      targets: z.string(),
    }),
  ),
});
type Rows = z.infer<typeof rowsSchema>;

function readRows(db: DatabaseSync) {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  const expected =
    version === 5
      ? ["deletions", "edits", "entries", "products", "settings"]
      : ["deletions", "edits", "entries", "settings"];
  if ((version !== 4 && version !== 5) || !isDeepStrictEqual(tables, expected))
    throw new Error("Unsupported ledger schema");
  if (
    db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
    db.prepare("PRAGMA foreign_key_check").get()
  )
    throw new Error("Ledger integrity check failed");
  return rowsSchema.parse({
    ...(version === 5
      ? {
          products: db
            .prepare("SELECT * FROM products ORDER BY identity,revision")
            .all(),
        }
      : {}),
    entries: db.prepare("SELECT * FROM entries ORDER BY rowid").all(),
    edits: db.prepare("SELECT * FROM edits ORDER BY entry_id,revision").all(),
    deletions: db.prepare("SELECT * FROM deletions ORDER BY rowid").all(),
    settings: db.prepare("SELECT * FROM settings ORDER BY revision").all(),
  });
}

function describe(rows: Rows) {
  const current = new Map(rows.entries.map((row) => [row.id, row.snapshot]));
  for (const row of rows.edits) current.set(row.entry_id, row.snapshot);
  for (const row of rows.deletions) current.delete(row.entry_id);
  const groups = new Map<string, Entry[]>();
  for (const text of current.values()) {
    const entry = JSON.parse(text) as Entry;
    const day = groups.get(entry.date) ?? [];
    day.push(entry);
    groups.set(entry.date, day);
  }
  const days = Array.from(
    groups,
    ([date, entries]) =>
      [date, { count: entries.length, ...total(entries) }] as const,
  );
  return {
    format: "macroscan",
    version: rows.products ? 2 : 1,
    schema: rows.products ? 5 : 4,
    counts: {
      ...(rows.products ? { productRevisions: rows.products.length } : {}),
      entries: rows.entries.length,
      edits: rows.edits.length,
      deletions: rows.deletions.length,
      settings: rows.settings.length,
    },
    days: Object.fromEntries(days),
    sha256: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
  };
}

export function snapshotConnection(db: DatabaseSync) {
  const rows = readRows(db);
  return { manifest: describe(rows), rows };
}

export function snapshotLedger(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; BEGIN");
    return snapshotConnection(db);
  } finally {
    db.close();
  }
}

export function parseArchive(value: unknown) {
  const { manifest, rows } = z
    .strictObject({ manifest: z.unknown(), rows: rowsSchema })
    .parse(value);
  const expected = describe(rows);
  if (!isDeepStrictEqual(expected, manifest))
    throw new Error("Archive manifest mismatch");
  return { manifest: expected, rows };
}

// Receipts compare JSON text on retries. Preserve the stored property order
// after validation, including requests from earlier versions.
function receiptInput<T>(schema: z.ZodType<T>, text: string): T {
  const raw = JSON.parse(text);
  if (!isDeepStrictEqual(raw, schema.parse(raw)))
    throw new Error("Invalid receipt");
  return raw;
}

// Replay through the normal domain operations. A repeat can reference a
// historical revision, so advance its source only as far as that receipt.
function replayEntries(ledger: ReturnType<typeof openLedger>, rows: Rows) {
  const edits = new Map(
    rows.edits.map((row) => [`${row.entry_id}/${row.revision}`, row]),
  );
  const revisions = new Map<string, number>();
  function advance(id: string, target: number) {
    let revision = revisions.get(id);
    if (!revision || revision > target)
      throw new Error("Invalid repeat source");
    while (revision < target) {
      const row = edits.get(`${id}/${++revision}`);
      if (
        !row ||
        ledger.edit(receiptInput(editSchema, row.request)).status !== "saved"
      )
        throw new Error("Invalid edit sequence");
    }
    revisions.set(id, revision);
  }
  for (const row of rows.entries) {
    const request = JSON.parse(row.request);
    if ("repeatOf" in request) {
      const input = receiptInput(repeatSchema, row.request);
      advance(input.repeatOf, input.sourceRevision);
      if (!ledger.repeat(input)) throw new Error("Invalid repeat");
    } else {
      const matched = ["openfoodfacts", "usda"].includes(
        JSON.parse(row.snapshot).snapshot.provenance.source,
      );
      if (!ledger.save(receiptInput(writeSchema, row.request), matched))
        throw new Error("Invalid entry");
    }
    revisions.set(row.id, 1);
  }
  for (const row of rows.edits) {
    if ((revisions.get(row.entry_id) ?? 0) < row.revision)
      advance(row.entry_id, row.revision);
  }
}

function replay(ledger: ReturnType<typeof openLedger>, rows: Rows) {
  for (const row of rows.products ?? []) {
    const product = cachedProduct(JSON.parse(row.snapshot), row.identity);
    if (!product || product.cache?.revision !== row.revision)
      throw new Error("Invalid cached product");
    ledger.cache.append(row.identity, product);
  }
  replayEntries(ledger, rows);
  for (const row of rows.deletions) {
    if (!ledger.undo(receiptInput(undoSchema, row.request)))
      throw new Error("Invalid deletion");
  }
  for (const row of rows.settings) {
    const input = settingsWriteSchema.parse({
      key: row.mutation_key,
      expectedRevision: row.revision - 1,
      targets: JSON.parse(row.targets),
    });
    if (ledger.saveSettings(input).status !== "saved")
      throw new Error("Invalid settings history");
  }
}

export function rebuild(
  path: string,
  archive: ReturnType<typeof snapshotLedger>,
) {
  const ledger = openLedger(path);
  try {
    ledger.batch(() => replay(ledger, archive.rows));
    for (const [date, { count, ...totals }] of Object.entries(
      archive.manifest.days,
    )) {
      const day = ledger.day(date);
      if (
        day.entries.length !== count ||
        !isDeepStrictEqual(day.totals, totals)
      )
        throw new Error("Restored totals differ");
    }
  } finally {
    ledger.close();
  }
  const restored = snapshotLedger(path);
  if (!archive.rows.products && !restored.rows.products?.length) {
    delete restored.rows.products;
    restored.manifest = describe(restored.rows);
  }
  if (!isDeepStrictEqual(restored, archive))
    throw new Error("Restored ledger differs from archive");
}
