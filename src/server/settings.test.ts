import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, expect, vi } from "vitest";
import { createApp } from "./app.ts";
import { openLedger } from "./ledger.ts";
import { writeSchema } from "../domain/ledger.ts";

const origin = "http://127.0.0.1:3001";
const url = `${origin}/api/settings`;
const headers = {
  origin,
  host: new URL(origin).host,
  "content-type": "application/json",
  "x-macroscan": "1",
};
const empty = { kcal: null, protein: null, carbs: null, fat: null };
const targets = { kcal: 2100, protein: 110.5, carbs: null, fat: 0 };
const write = { targets, expectedRevision: 0, key: crypto.randomUUID() };

it("validates settings and protects revisions, retries and clearing through HTTP", async () => {
  const ledger = openLedger(":memory:");
  const app = createApp(origin, vi.fn(), ledger);
  const read = () => app.request(url, { headers });
  const put = (data: unknown, from = origin) =>
    app.request(url, {
      method: "PUT",
      headers: { ...headers, origin: from },
      body: JSON.stringify(data),
    });
  try {
    const initial = await read();
    expect(initial.headers.get("cache-control")).toBe("no-store");
    expect(await initial.json()).toEqual({ revision: 0, targets: empty });
    expect((await put(write, "https://example.org")).status).toBe(403);
    for (const invalid of [
      { ...write, key: "invalid" },
      { ...write, expectedRevision: -1 },
      { ...write, expectedRevision: 1.2 },
      { ...write, targets: { kcal: 100 } },
      { ...write, extra: true },
      ...[{ protein: -1 }, { fat: "20" }, { carbs: 1e10 }, { unknown: 1 }].map(
        (value) => ({ ...write, targets: { ...targets, ...value } }),
      ),
    ])
      expect((await put(invalid)).status).toBe(400);
    const saved = { revision: 1, targets };
    expect(await (await put(write)).json()).toEqual(saved);
    for (const conflict of [
      { ...write, key: crypto.randomUUID() },
      { ...write, targets: empty },
      { ...write, expectedRevision: 1 },
    ]) {
      const response = await put(conflict);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        status: "conflict",
        current: saved,
      });
    }
    const clear = {
      key: crypto.randomUUID(),
      expectedRevision: 1,
      targets: empty,
    };
    expect(await (await put(clear)).json()).toEqual({
      revision: 2,
      targets: empty,
    });
    expect(await (await put(write)).json()).toEqual(saved);
    expect(await (await read()).json()).toEqual({
      revision: 2,
      targets: empty,
    });
  } finally {
    ledger.close();
  }
});

it("upgrades v3 once, preserves the ledger and shares targets across connections and restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "settings-"));
  const path = join(dir, "ledger.db");
  try {
    const original = openLedger(path);
    const food = writeSchema.parse({
      key: crypto.randomUUID(),
      id: crypto.randomUUID(),
      expectedRevision: 0,
      date: "2026-11-01",
      capturedAt: "2026-11-01T13:00:00.000Z",
      timeZone: "UTC",
      label: {
        name: "Oats",
        amount: 50,
        unit: "g",
        quantity: 1,
        portion: "serving",
        confirmed: true,
        kcal: 200,
        protein: 5,
        carbs: 30,
        fat: 3,
      },
    });
    original.save(food);
    const day = original.day(food.date);
    original.close();
    const previous = new DatabaseSync(path);
    previous.exec("DROP TABLE products; DROP TABLE settings; PRAGMA user_version=3;");
    previous.close();

    const first = openLedger(path);
    const second = openLedger(path);
    try {
      expect(first.saveSettings({ ...write, key: food.key }).status).toBe(
        "conflict",
      );
      expect(first.saveSettings(write).status).toBe("saved");
      expect(
        first.save({ ...food, key: write.key, id: crypto.randomUUID() }),
      ).toBeNull();
      expect(
        second.saveSettings({ ...write, key: crypto.randomUUID() }).status,
      ).toBe("conflict");
      expect(second.settings()).toEqual({ revision: 1, targets });
      expect(second.day(food.date)).toEqual(day);
    } finally {
      first.close();
      second.close();
    }
    const reopened = openLedger(path);
    try {
      expect(reopened.settings()).toEqual({ revision: 1, targets });
      expect(reopened.saveSettings(write)).toEqual({
        status: "saved",
        settings: { revision: 1, targets },
      });
      expect(reopened.day(food.date)).toEqual(day);
    } finally {
      reopened.close();
    }
    const copies = readdirSync(dir).filter((file) =>
      file.startsWith("ledger.db.v3-"),
    );
    expect(copies).toHaveLength(1);
    const copy = join(dir, copies[0]);
    expect(statSync(copy).mode & 0o777).toBe(0o600);
    const backup = new DatabaseSync(copy, { readOnly: true });
    try {
      expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(3);
      expect(
        backup.prepare("PRAGMA integrity_check").get()?.integrity_check,
      ).toBe("ok");
      expect(backup.prepare("SELECT COUNT(*) AS n FROM entries").get()?.n).toBe(
        1,
      );
    } finally {
      backup.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
