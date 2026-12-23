import { afterEach, beforeEach, expect, it } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  statSync,
  writeFileSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { backup, restore } from "./backup.ts";
import { snapshotLedger } from "./archive.ts";
import { openLedger } from "./ledger.ts";
import { markdown, writeSchema } from "../domain/ledger.ts";

let root: string;
let live: string;
let store: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "macroscan-backup-"));
  live = join(root, "live.db");
  store = join(root, "store");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const date = "2026-12-17";
const next = "2026-12-18";
const base = () => ({
  key: crypto.randomUUID(),
  id: crypto.randomUUID(),
  date,
  expectedRevision: 0 as const,
  timeZone: "UTC",
  capturedAt: "2026-12-17T11:00:00Z",
});
const input = writeSchema.parse({
  ...base(),
  label: {
    name: "Oats",
    unit: "g",
    amount: 40,
    quantity: 1.5,
    portion: "serving",
    kcal: 152.4,
    protein: 5.1,
    carbs: 27,
    fat: 3,
    confirmed: true,
  },
  catalog: {
    code: "041303001233",
    capturedAt: "2026-12-17T10:00:00Z",
    corrected: false,
    reference: "serving",
  },
});
const edit = {
  key: crypto.randomUUID(),
  id: input.id,
  expectedRevision: 1,
  date: next,
  quantity: 25,
  portion: "g" as const,
};
const repeat = { ...base(), repeatOf: input.id, sourceRevision: 2 };
const undo = { key: crypto.randomUUID(), id: repeat.id, expectedRevision: 1 };
const settings = {
  key: crypto.randomUUID(),
  expectedRevision: 0,
  targets: { kcal: 2000, protein: 105.5, carbs: null, fat: 0 },
};

function populate() {
  const db = openLedger(live);
  try {
    db.save(input, true);
    db.edit(edit);
    db.repeat(repeat);
    db.repeat({ ...repeat, ...base() });
    db.edit({
      ...edit,
      expectedRevision: 2,
      key: crypto.randomUUID(),
      quantity: 55,
    });
    db.undo(undo);
    db.saveSettings(settings);
    db.saveSettings({
      ...settings,
      expectedRevision: 1,
      key: crypto.randomUUID(),
      targets: { ...settings.targets, kcal: null },
    });
    return {
      folder: backup(live, store),
      days: [db.day(date), db.day(next)],
      recent: db.recent(),
      targets: db.settings(),
    };
  } finally {
    db.close();
  }
}

it.each(["ledger.json", "ledger.db"])(
  "round trips %s including deleted repeats, dates, provenance and retries",
  (name) => {
    const { folder, days, recent, targets } = populate();
    const source = join(folder, name);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(source).mode & 0o777).toBe(0o600);
    const destination = join(root, "fresh.db");
    expect(restore(destination, source).restored).toBe(false);
    expect(existsSync(destination)).toBe(false);
    expect(restore(destination, source, true).rollback).toBeNull();
    expect(snapshotLedger(destination)).toEqual(snapshotLedger(live));
    const db = openLedger(destination);
    try {
      expect(db.generation).not.toBe("0");
      expect(db.save(input)).toMatchObject({
        snapshot: {
          provenance: {
            source: "openfoodfacts",
            externalRef: input.catalog?.code,
          },
        },
      });
      expect(db.edit(edit).status).toBe("saved");
      expect(db.repeat(repeat)?.id).toBe(repeat.id);
      expect(db.undo(undo)).toBe(true);
      expect(db.saveSettings(settings).status).toBe("saved");
      expect(db.settings()).toEqual(targets);
      expect([db.day(date), db.day(next)]).toEqual(days);
      expect(db.recent()).toEqual(recent);
    } finally {
      db.close();
    }
  },
);

it("blocks live replacement and restores the rollback copy after an offline swap", () => {
  const source = join(populate().folder, "ledger.db");
  const db = openLedger(live);
  try {
    db.save({ ...input, ...base() });
    expect(() => restore(live, source, true)).toThrow(/in use/);
  } finally {
    db.close();
  }
  const before = snapshotLedger(live);
  expect(restore(live, source).restored).toBe(false);
  expect(snapshotLedger(live)).toEqual(before);
  const { rollback } = restore(live, source, true);
  if (!rollback) throw new Error("Missing rollback");
  expect(snapshotLedger(live)).not.toEqual(before);
  restore(live, join(rollback, "ledger.json"), true);
  expect(snapshotLedger(live)).toEqual(before);
});

it("rejects damaged data, version changes and altered totals before replacement", () => {
  const { folder } = populate();
  const json = join(folder, "ledger.json");
  const sql = join(folder, "ledger.db");
  const before = readFileSync(live);
  const original = snapshotLedger(live);
  for (const archive of [
    { ...original, manifest: { ...original.manifest, version: 99 } },
    { ...original, manifest: { ...original.manifest, days: {} } },
    { ...original, rows: { ...original.rows, settings: [] } },
    { ...original, rows: { ...original.rows, deletions: [] } },
  ]) {
    writeFileSync(json, JSON.stringify(archive));
    expect(() => restore(live, json, true)).toThrow();
  }
  const db = new DatabaseSync(sql);
  db.exec("UPDATE settings SET targets='{}'");
  db.close();
  expect(() => restore(live, sql, true)).toThrow(/manifest/);
  writeFileSync(sql, "broken");
  expect(() => restore(live, sql, true)).toThrow();
  expect(readFileSync(live)).toEqual(before);
});

it("refuses broken references, inconsistent receipts and unsafe destinations", () => {
  populate();
  expect(() => backup(live, "dist/backups")).toThrow(/outside dist/);
  const link = join(root, "alias.db");
  symlinkSync(live, link);
  expect(() => backup(link, store)).toThrow(/regular/);
  expect(() => backup(join(root, "missing.db"), store)).toThrow(/exist/);
  const db = new DatabaseSync(live);
  try {
    db.exec("PRAGMA foreign_keys=OFF; UPDATE deletions SET entry_id='orphan'");
    expect(() => backup(live, store)).toThrow(/integrity/);
    db.exec(
      "DELETE FROM deletions; UPDATE edits SET previous_day='2020-01-01'",
    );
    expect(() => backup(live, store)).toThrow(/differs/);
    db.exec("PRAGMA user_version=99");
    expect(() => backup(live, store)).toThrow(/schema/);
  } finally {
    db.close();
  }
});

it("rejects a stale device write after restore until the client loads the new generation", async () => {
  const { createApp } = await import("./app.ts");
  const source = join(populate().folder, "ledger.json");
  restore(live, source, true);
  const db = openLedger(live);
  const origin = "http://127.0.0.1:3001";
  const app = createApp(origin, fetch, db);
  const headers = {
    host: new URL(origin).host,
    origin,
    "content-type": "application/json",
    "x-macroscan": "1",
  };
  const url = `${origin}/api/settings`;
  const write = (generation: string) =>
    app.request(url, {
      method: "PUT",
      headers: { ...headers, "x-macroscan-generation": generation },
      body: JSON.stringify({
        ...settings,
        key: crypto.randomUUID(),
        expectedRevision: 2,
      }),
    });
  try {
    expect((await write("0")).status).toBe(412);
    expect(db.settings().revision).toBe(2);
    const response = await app.request(url, { headers });
    expect(response.headers.get("x-macroscan-generation")).toBe(db.generation);
    expect((await write(db.generation)).status).toBe(200);
  } finally {
    db.close();
  }
});

it("runs the recovery commands against isolated files and rolls back a confirmed change", async () => {
  const { execFileSync } = await import("node:child_process");
  const run = (...args: string[]) =>
    execFileSync(process.execPath, ["src/server/recovery.ts", ...args], {
      encoding: "utf8",
      env: { ...process.env, LEDGER_PATH: live, BACKUP_DIR: store },
      stdio: "pipe",
    });
  populate();
  const before = snapshotLedger(live);
  const folder = run("backup").trim().replace("Verified backup ", "");
  const source = join(folder, "ledger.json");
  const db = openLedger(live);
  try {
    db.save({ ...input, ...base() });
    expect(() => run("restore", source, "--confirm")).toThrow(/in use/);
  } finally {
    db.close();
  }
  const latest = snapshotLedger(live);
  expect(run("restore", source)).toContain("Preview only");
  expect(() => run("restore", source, "--force")).toThrow();
  expect(snapshotLedger(live)).toEqual(latest);
  const result = run("restore", source, "--confirm");
  expect(snapshotLedger(live)).toEqual(before);
  const rollback = result.match(/Rollback backup (.+)/)?.[1];
  if (!rollback) throw new Error("Missing rollback location");
  run("restore", join(rollback, "ledger.db"), "--confirm");
  expect(snapshotLedger(live)).toEqual(latest);
});

it("does not swap a ledger with outstanding SQLite sidecars", () => {
  const source = join(populate().folder, "ledger.json");
  const original = readFileSync(live);
  writeFileSync(`${live}-wal`, "outstanding");
  expect(() => restore(live, source, true)).toThrow(/sidecars/);
  expect(readFileSync(live)).toEqual(original);
});

it("captures committed WAL changes and excludes a transaction still in flight", () => {
  const ledger = openLedger(live);
  const writer = new DatabaseSync(live);
  try {
    writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
    ledger.save(input, true);
    writer.exec("ANALYZE; BEGIN IMMEDIATE; DELETE FROM entries");
    const source = join(backup(live, store), "ledger.db");
    writer.exec("ROLLBACK");
    const destination = join(root, "wal-copy.db");
    restore(destination, source, true);
    expect(snapshotLedger(destination)).toEqual(snapshotLedger(live));
    expect(snapshotLedger(destination).manifest.counts.entries).toBe(1);
  } finally {
    writer.close();
    ledger.close();
  }
});

it("rejects an alias inside the served directory even when it points outside", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync } = await import("node:fs");
  populate();
  mkdirSync(join(root, "dist"));
  const alias = join(root, "dist", "archives");
  symlinkSync(store, alias);
  expect(() =>
    execFileSync(
      process.execPath,
      [join(process.cwd(), "src/server/recovery.ts"), "backup"],
      {
        cwd: root,
        env: { ...process.env, LEDGER_PATH: live, BACKUP_DIR: alias },
        stdio: "pipe",
      },
    ),
  ).toThrow(/outside dist/);
});

it("requires exclusive access even for clients without a guard lock", () => {
  const source = join(populate().folder, "ledger.json");
  const other = new DatabaseSync(live);
  try {
    other.exec("BEGIN IMMEDIATE");
    expect(() => restore(live, source, true)).toThrow(/locked/);
    other.exec("ROLLBACK");
  } finally {
    other.close();
  }
  writeFileSync(`${live}.guard.db`, "bad guard");
  expect(() => backup(live, store)).toThrow(/not a database/);
});

it.each([undefined, "00041303001233"])(
  "restores USDA provenance and keeps manual corrections distinct (GTIN %s)",
  (gtin14) => {
    const saved = {
      ...input,
      catalog: {
        code: "fdc:172187",
        ...(gtin14 ? { gtin14 } : {}),
        capturedAt: input.capturedAt,
        corrected: false,
        reference: "per100" as const,
      },
      label: {
        ...input.label,
        name: "Egg, whole, cooked, scrambled",
        confirmed: false,
        amount: 100,
      },
    };
    const ledger = openLedger(live);
    try {
      ledger.save(saved, true);
      ledger.save(
        { ...saved, ...base(), catalog: { ...saved.catalog, corrected: true } },
        true,
      );
    } finally {
      ledger.close();
    }
    const destination = join(root, "food.db");
    restore(destination, join(backup(live, store), "ledger.json"), true);
    const restored = openLedger(destination);
    try {
      const day = restored.day(date);
      expect(day.entries[0].snapshot.provenance).toMatchObject({
        source: "usda",
        externalRef: "fdc:172187",
        ...(gtin14 ? { gtin14 } : {}),
        verification: "unverified",
      });
      expect(markdown(day)).toContain("USDA FoodData Central, unverified");
      expect(markdown(day)).toContain("Manual (edited from USDA)");
    } finally {
      restored.close();
    }
  },
);
