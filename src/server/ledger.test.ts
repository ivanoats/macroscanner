import { it, expect, vi } from "vitest";
import { mkdtempSync, rmSync, readdirSync, statSync } from "node:fs";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { openLedger, dayQuery, dayChangesQuery } from "./ledger.ts";
import {
  writeSchema,
  createEntry,
  total,
  resolveServing,
  markdown,
} from "../domain/ledger.ts";
const input = writeSchema.parse({
  id: crypto.randomUUID(),
  key: crypto.randomUUID(),
  expectedRevision: 0,
  date: "2026-03-08",
  timeZone: "America/Los_Angeles",
  capturedAt: "2026-03-09T06:58:00.000Z",
  label: {
    name: "Oats",
    amount: 100,
    unit: "g",
    quantity: 1,
    portion: "serving",
    kcal: 0.4,
    carbs: 0,
    protein: 0,
    fat: 0,
    confirmed: false,
  },
});
it("keeps local date, precision and snapshot across restart and retries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-"));
  const path = join(dir, "test.db");
  const origin = "http://127.0.0.1:3001";
  let db = openLedger(path);
  try {
    const put = (data: unknown, from = origin) =>
      createApp(origin, fetch, db).request(
        origin + "/api/entries/" + input.id,
        {
          method: "PUT",
          headers: {
            host: "127.0.0.1:3001",
            origin: from,
            "Content-Type": "application/json",
            "X-MacroScan": "1",
          },
          body: JSON.stringify(data),
        },
      );
    expect((await put(input, "https://example.org")).status).toBe(403);
    expect((await put({ ...input, nutrients: { kcal: 999 } })).status).toBe(
      400,
    );
    expect((await put(input)).status).toBe(200);
    db.close();
    db = openLedger(path);
    expect(await (await put(input)).json()).toEqual(createEntry(input));
    expect((await put({ ...input, date: "2026-03-09" })).status).toBe(409);
    expect((await put({ ...input, key: crypto.randomUUID() })).status).toBe(
      409,
    );
    expect(db.day(input.date).entries).toEqual([createEntry(input)]);
    expect(db.day("2026-03-09").entries).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true });
  }
});
it("rounds only after summing", () => {
  const entries = Array.from({ length: 3 }, () => createEntry(input));
  const totals = total(entries);
  expect(totals.kcal).toBeCloseTo(1.2);
  expect(
    markdown({ date: input.date, entries, totals, revision: 3 }),
  ).toContain("| Total | | 1 |");
});
it("distinguishes incompatible units, missing fields and real zeros", () => {
  for (const change of [
    { protein: undefined },
    { quantity: 0 },
    { unit: "ml", portion: "oz" },
    { fat: -1 },
    { quantity: Infinity },
  ]) {
    expect(
      writeSchema.safeParse({ ...input, label: { ...input.label, ...change } })
        .success,
    ).toBe(false);
  }
  expect(
    resolveServing({ ...input.label, portion: "oz" }).resolved.amount,
  ).toBeCloseTo(28.35);
  expect(
    resolveServing({ ...input.label, unit: "ml", portion: "ml", quantity: 250 })
      .nutrients.kcal,
  ).toBeCloseTo(1);
});
it("scales from the original label at a half-calorie boundary", () => {
  for (const [portion, quantity] of [
    ["serving", 0.5],
    ["g", 35],
  ] as const) {
    expect(
      resolveServing({
        ...input.label,
        kcal: 55,
        amount: 70,
        portion,
        quantity,
      }).nutrients.kcal,
    ).toBe(27.5);
  }
});
it("rejects labels whose derived nutrients exceed the storage bound", () => {
  expect(
    writeSchema.safeParse({
      ...input,
      label: { ...input.label, kcal: 2, quantity: 1e9 },
    }).success,
  ).toBe(false);
  expect(
    writeSchema.safeParse({
      ...input,
      label: { ...input.label, amount: 0.000001, kcal: 1e9 },
    }).success,
  ).toBe(false);
  expect(
    writeSchema.safeParse({
      ...input,
      label: { ...input.label, kcal: 1e9 },
    }).success,
  ).toBe(true);
});

it("repeats the original snapshot once per intent, then tombstones only the chosen repeat", async () => {
  const ledger = openLedger(":memory:");
  const origin = "http://127.0.0.1:3001";
  const provider = vi.fn();
  const app = createApp(origin, provider, ledger);
  const headers = {
    host: new URL(origin).host,
    origin,
    "content-type": "application/json",
    "x-macroscan": "1",
  };
  const mutate = <T extends { id: string }>(data: T, method = "PUT") =>
    app.request(`${origin}/api/entries/${data.id}`, {
      headers,
      method,
      body: JSON.stringify(data),
    });
  const recent = async () =>
    (await app.request(`${origin}/api/recent`, { headers })).json();
  try {
    const original = ledger.save(
      {
        ...input,
        label: { ...input.label, confirmed: true, quantity: 1.5 },
        catalog: {
          code: "041303001233",
          capturedAt: input.capturedAt,
          corrected: false,
          reference: "serving",
        },
      },
      true,
    );
    const undoOriginal = {
      id: input.id,
      key: crypto.randomUUID(),
      expectedRevision: 1,
    };
    expect((await mutate(undoOriginal, "DELETE")).status).toBe(409);
    expect(ledger.day(input.date).entries).toEqual([original]);
    const repeat = {
      id: crypto.randomUUID(),
      key: crypto.randomUUID(),
      date: "2026-03-09",
      timeZone: "UTC",
      capturedAt: "2026-03-09T13:00:00.000Z",
      expectedRevision: 0,
      repeatOf: input.id,
      sourceRevision: 1,
    };
    const first = await (await mutate(repeat)).json();
    expect(first).toEqual({
      ...original,
      repeatOf: input.id,
      id: repeat.id,
      date: repeat.date,
      timeZone: "UTC",
      capturedAt: repeat.capturedAt,
    });
    expect(await (await mutate(repeat)).json()).toEqual(first);
    expect((await mutate({ ...repeat, date: input.date })).status).toBe(409);
    const second = {
      ...repeat,
      id: crypto.randomUUID(),
      key: crypto.randomUUID(),
    };
    const next = await (await mutate(second)).json();
    expect(await recent()).toEqual([next]);
    expect(ledger.day(repeat.date).entries).toEqual([first, next]);
    const undo = {
      id: repeat.id,
      key: crypto.randomUUID(),
      expectedRevision: 1,
    };
    const stale = { ...undo, expectedRevision: 0 };
    expect((await mutate(stale, "DELETE")).status).toBe(400);
    expect((await mutate(undo, "DELETE")).status).toBe(200);
    expect((await mutate(undo, "DELETE")).status).toBe(200);
    expect((await mutate({ ...undo, id: second.id }, "DELETE")).status).toBe(
      409,
    );
    expect((await mutate(repeat)).status).toBe(200);
    expect(ledger.day(repeat.date)).toEqual({
      date: repeat.date,
      entries: [next],
      totals: next.nutrients,
      revision: 3,
    });
    const fromDeleted = {
      ...second,
      id: crypto.randomUUID(),
      key: crypto.randomUUID(),
      repeatOf: repeat.id,
    };
    expect((await mutate(fromDeleted)).status).toBe(409);
    expect(ledger.day(input.date).entries).toEqual([original]);
    expect(provider).not.toHaveBeenCalled();
  } finally {
    ledger.close();
  }
});

it("backs up a v1 ledger before migrating and preserves receipts across restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-"));
  const path = join(dir, "ledger.db");
  try {
    const old = new DatabaseSync(path);
    old.exec(
      "CREATE TABLE entries (id TEXT PRIMARY KEY,day TEXT NOT NULL,snapshot TEXT NOT NULL,mutation_key TEXT UNIQUE NOT NULL,request TEXT NOT NULL) STRICT; PRAGMA user_version=1;",
    );
    const original = createEntry(input);
    old
      .prepare("INSERT INTO entries VALUES (?,?,?,?,?)")
      .run(
        input.id,
        input.date,
        JSON.stringify(original),
        input.key,
        JSON.stringify(input),
      );
    old.close();
    const ledger = openLedger(path);
    const deletion = {
      id: crypto.randomUUID(),
      key: crypto.randomUUID(),
      expectedRevision: 1 as const,
    };
    const repeat = {
      id: deletion.id,
      key: crypto.randomUUID(),
      expectedRevision: 0 as const,
      date: "2026-03-09",
      timeZone: "UTC",
      capturedAt: "2026-03-09T13:00:00.000Z",
      repeatOf: input.id,
      sourceRevision: 1 as const,
    };
    try {
      expect(ledger.recent()).toEqual([original]);
      expect(ledger.repeat(repeat)).not.toBeNull();
      expect(ledger.undo(deletion)).toBe(true);
    } finally {
      ledger.close();
    }
    const reopened = openLedger(path);
    try {
      expect(reopened.undo(deletion)).toBe(true);
      expect(reopened.save(input)).toEqual(original);
      expect(reopened.recent()).toEqual([original]);
      expect(reopened.day(repeat.date).revision).toBe(2);
    } finally {
      reopened.close();
    }
    const copies = readdirSync(dir).filter((file) =>
      file.startsWith("ledger.db.v1-"),
    );
    expect(copies).toHaveLength(1);
    expect(statSync(join(dir, copies[0])).mode & 0o777).toBe(0o600);
    const backup = new DatabaseSync(join(dir, copies[0]), { readOnly: true });
    try {
      expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(1);
      expect(
        backup.prepare("PRAGMA integrity_check").get()?.integrity_check,
      ).toBe("ok");
      expect(
        backup.prepare("SELECT snapshot FROM entries").get()?.snapshot,
      ).toBe(JSON.stringify(original));
    } finally {
      backup.close();
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});

it("keeps the latest portion per barcode alias or distinct manual label", () => {
  const ledger = openLedger(":memory:");
  function add(quantity: number, kcal: number, code?: string) {
    return ledger.save({
      ...input,
      id: crypto.randomUUID(),
      key: crypto.randomUUID(),
      label: { ...input.label, quantity, kcal },
      catalog: code
        ? {
            code,
            capturedAt: input.capturedAt,
            corrected: false,
            reference: "per100",
          }
        : undefined,
    });
  }
  try {
    add(1, 100);
    const latest = add(2, 100);
    const other = add(1, 120);
    add(1, 130, "041303001233");
    const ean = add(3, 130, "0041303001233");
    if (!ean) throw new Error("Expected a saved alias");
    expect(ledger.recent()).toEqual([ean, other, latest]);
    expect(
      ledger.undo({
        key: crypto.randomUUID(),
        id: ean.id,
        expectedRevision: 1,
      }),
    ).toBe(false);
    expect(ledger.recent()).toEqual([ean, other, latest]);
    for (let index = 0; index < 10; index++) add(1, index);
    expect(ledger.recent().map((entry) => entry.nutrients.kcal)).toEqual([
      9, 8, 7, 6, 5, 4, 3, 2,
    ]);
  } finally {
    ledger.close();
  }
});

it("edits from saved facts, moves the day, and rejects stale edits or altered receipts", async () => {
  const ledger = openLedger(":memory:");
  const origin = "http://127.0.0.1:3001";
  const app = createApp(origin, vi.fn(), ledger);
  const put = (body: object) =>
    app.request(`${origin}/api/entries/${input.id}`, {
      method: "PUT",
      headers: {
        host: new URL(origin).host,
        origin,
        "content-type": "application/json",
        "x-macroscan": "1",
      },
      body: JSON.stringify(body),
    });
  try {
    const original = ledger.save(
      {
        ...input,
        label: { ...input.label, confirmed: true, kcal: 180, amount: 45 },
        catalog: {
          code: "041303001233",
          capturedAt: input.capturedAt,
          reference: "serving",
          corrected: false,
        },
      },
      true,
    );
    const edit = {
      id: input.id,
      key: crypto.randomUUID(),
      expectedRevision: 1,
      date: "2026-11-01",
      quantity: 1.5,
      portion: "serving",
    };
    for (const invalid of [
      { quantity: 0 },
      { portion: "ml" },
      { date: "2026-02-30" },
      { snapshot: {} },
      { expectedRevision: 0 },
    ]) {
      expect((await put({ ...edit, ...invalid })).status).toBe(400);
    }
    expect((await put({ ...edit, key: input.key })).status).toBe(409);
    const saved = await (await put(edit)).json();
    expect(saved).toMatchObject({
      ...original,
      date: edit.date,
      revision: 2,
      portion: { quantity: 1.5, unit: "serving", servingId: "label" },
      resolved: { amount: 67.5, unit: "g" },
      nutrients: { ...original?.nutrients, kcal: 270 },
    });
    expect(ledger.day(input.date)).toMatchObject({
      revision: 2,
      entries: [],
      totals: { kcal: 0 },
    });
    expect(ledger.day(edit.date)).toMatchObject({
      revision: 1,
      entries: [saved],
      totals: { kcal: 270 },
    });
    expect(ledger.recent()).toEqual([saved]);
    const stale = await put({ ...edit, key: crypto.randomUUID(), quantity: 3 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ status: "conflict", current: saved });
    expect((await put({ ...edit, quantity: 2 })).status).toBe(409);
    const second = await (
      await put({
        ...edit,
        key: crypto.randomUUID(),
        quantity: 30,
        portion: "g",
        expectedRevision: 2,
      })
    ).json();
    expect(second).toMatchObject({
      revision: 3,
      nutrients: { kcal: 120 },
      snapshot: original?.snapshot,
    });
    expect(await (await put(edit)).json()).toEqual(saved);
    expect(ledger.day(edit.date)).toMatchObject({
      revision: 2,
      entries: [second],
    });
    expect(
      ledger.save({ ...input, id: crypto.randomUUID(), key: edit.key }),
    ).toBeNull();
    const repeat = {
      id: crypto.randomUUID(),
      key: crypto.randomUUID(),
      expectedRevision: 0 as const,
      date: input.date,
      capturedAt: input.capturedAt,
      timeZone: "UTC",
      repeatOf: input.id,
      sourceRevision: 3,
    };
    expect(ledger.repeat({ ...repeat, sourceRevision: 1 })).toBeNull();
    expect(ledger.repeat(repeat)).toMatchObject({
      revision: 1,
      nutrients: second.nutrients,
    });
    expect(
      ledger.edit({
        ...edit,
        id: repeat.id,
        key: crypto.randomUUID(),
        portion: "oz",
        quantity: 1,
      }),
    ).toMatchObject({
      status: "saved",
      entry: { revision: 2, resolved: { amount: 28.349523125, unit: "g" } },
    });
    const undo = {
      id: repeat.id,
      key: crypto.randomUUID(),
      expectedRevision: 2,
    };
    expect(ledger.undo({ ...undo, expectedRevision: 1 })).toBe(false);
    expect(ledger.undo(undo)).toBe(true);
    expect(ledger.day(edit.date)).toMatchObject({
      revision: 4,
      entries: [second],
    });
    expect(
      ledger.edit({
        ...edit,
        id: repeat.id,
        key: crypto.randomUUID(),
        portion: "g",
        expectedRevision: 2,
      }),
    ).toEqual({ status: "conflict", current: null });
  } finally {
    ledger.close();
  }
});

it("upgrades a v2 ledger without losing deleted repeats or edit history across restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-v2-"));
  const path = join(dir, "ledger.db");
  try {
    const db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE entries(id TEXT PRIMARY KEY,day TEXT NOT NULL,snapshot TEXT NOT NULL,mutation_key TEXT UNIQUE NOT NULL,request TEXT NOT NULL) STRICT;
      CREATE TABLE deletions(entry_id TEXT PRIMARY KEY REFERENCES entries(id),mutation_key TEXT UNIQUE NOT NULL,request TEXT NOT NULL) STRICT;
      CREATE VIEW active_entries AS SELECT rowid AS sequence,* FROM entries WHERE NOT EXISTS (SELECT 1 FROM deletions WHERE entry_id=entries.id);
      PRAGMA user_version=2;`);
    const insert = db.prepare("INSERT INTO entries VALUES(?,?,?,?,?)");
    const original = createEntry(input);
    insert.run(
      input.id,
      input.date,
      JSON.stringify(original),
      input.key,
      JSON.stringify(input),
    );
    const id = crypto.randomUUID();
    const undo = { id, key: crypto.randomUUID(), expectedRevision: 1 };
    insert.run(
      id,
      input.date,
      JSON.stringify({ ...original, id, repeatOf: input.id }),
      crypto.randomUUID(),
      "{}",
    );
    db.prepare("INSERT INTO deletions VALUES(?,?,?)").run(
      id,
      undo.key,
      JSON.stringify(undo),
    );
    db.close();
    const ledger = openLedger(path);
    const edit = {
      id: input.id,
      key: crypto.randomUUID(),
      expectedRevision: 1,
      date: input.date,
      quantity: 2,
      portion: "serving" as const,
    };
    try {
      expect(ledger.day(input.date)).toMatchObject({
        entries: [original],
        revision: 3,
      });
      expect(ledger.edit({ ...edit, key: undo.key }).status).toBe("conflict");
      expect(ledger.edit(edit).status).toBe("saved");
    } finally {
      ledger.close();
    }
    const reopened = openLedger(path);
    try {
      expect(reopened.undo(undo)).toBe(true);
      expect(reopened.edit(edit)).toMatchObject({
        status: "saved",
        entry: { revision: 2 },
      });
      expect(reopened.save(input)).toEqual(original);
      expect(reopened.day(input.date)).toMatchObject({
        revision: 4,
        totals: { kcal: 0.8 },
      });
    } finally {
      reopened.close();
    }
    const copies = readdirSync(dir).filter((name) =>
      name.startsWith("ledger.db.v2-"),
    );
    expect(copies).toHaveLength(1);
    const backup = new DatabaseSync(join(dir, copies[0]), { readOnly: true });
    try {
      expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(2);
      expect(
        backup.prepare("SELECT snapshot FROM active_entries").get()?.snapshot,
      ).toBe(JSON.stringify(original));
    } finally {
      backup.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("holds a write lock before copying a legacy database", () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-lock-"));
  const path = join(dir, "ledger.db");
  const rival = new DatabaseSync(path);
  rival.exec(
    "PRAGMA busy_timeout=0; CREATE TABLE entries(id TEXT PRIMARY KEY,day TEXT NOT NULL,snapshot TEXT NOT NULL,mutation_key TEXT UNIQUE NOT NULL,request TEXT NOT NULL) STRICT; PRAGMA user_version=1;",
  );
  const prepare = DatabaseSync.prototype.prepare;
  let checked = false;
  const spy = vi
    .spyOn(DatabaseSync.prototype, "prepare")
    .mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql.startsWith("VACUUM INTO")) {
        expect(() => rival.exec("BEGIN IMMEDIATE")).toThrow(/locked/);
        checked = true;
      }
      return prepare.call(this, sql);
    });
  try {
    openLedger(path).close();
    expect(checked).toBe(true);
    rival.exec("BEGIN IMMEDIATE; ROLLBACK");
  } finally {
    spy.mockRestore();
    rival.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("uses date indexes for day rows and revision counts while keeping logging order", () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-index-"));
  const path = join(dir, "ledger.db");
  openLedger(path).close();
  const legacy = new DatabaseSync(path);
  legacy.exec("DROP INDEX entries_by_day");
  legacy.close();
  const ledger = openLedger(path);
  try {
    const other = {
      ...input,
      id: crypto.randomUUID(),
      key: crypto.randomUUID(),
    };
    ledger.save(input);
    ledger.save(other);
    const edit = {
      id: input.id,
      key: crypto.randomUUID(),
      expectedRevision: 1,
      date: "2026-11-02",
      portion: "g" as const,
      quantity: 25,
    };
    ledger.edit(edit);
    ledger.edit({
      ...edit,
      key: crypto.randomUUID(),
      expectedRevision: 2,
      date: input.date,
    });
    expect(ledger.day(input.date).entries.map((entry) => entry.id)).toEqual([
      input.id,
      other.id,
    ]);
    expect(ledger.day(edit.date)).toMatchObject({ entries: [], revision: 2 });
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      for (const sql of [dayQuery, dayChangesQuery]) {
        const plan = db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all({ day: input.date })
          .map((row) => String(row.detail));
        expect(plan.join(" ")).toContain("entries_by_day");
        expect(plan.join(" ")).toContain("edits_by_day");
        expect(
          plan.filter((detail) => /^SCAN (?!CONSTANT)/u.test(detail)),
        ).toEqual([]);
      }
    } finally {
      db.close();
    }
  } finally {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps a day and its revision in one snapshot when another writer commits", () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-snapshot-"));
  const path = join(dir, "ledger.db");
  const setup = new DatabaseSync(path);
  setup.exec("PRAGMA journal_mode=WAL");
  setup.close();
  const reader = openLedger(path);
  const writer = openLedger(path);
  const all = StatementSync.prototype.all;
  const spy = vi
    .spyOn(StatementSync.prototype, "all")
    .mockImplementationOnce(function (
      this: StatementSync,
      ...args: Parameters<typeof all>
    ) {
      const result = all.apply(this, args);
      writer.save(input);
      return result;
    });
  try {
    expect(reader.day(input.date)).toMatchObject({ entries: [], revision: 0 });
    expect(reader.day(input.date)).toMatchObject({
      entries: [createEntry(input)],
      revision: 1,
    });
  } finally {
    spy.mockRestore();
    writer.close();
    reader.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
