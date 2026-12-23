import { it, expect, onTestFinished, vi } from "vitest";
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "./app.ts";
import { openLedger } from "./ledger.ts";
import { snapshotLedger } from "./archive.ts";
import { backup, restore } from "./backup.ts";
import type { Product } from "../adapters/off.ts";

const origin = "http://127.0.0.1:3001";
const headers = {
  host: new URL(origin).host,
  origin,
  "content-type": "application/json",
  "x-macroscan": "1",
};
const upc = { raw: "041303001233", format: "UPC_A" };
const ean = { raw: "0041303001233", format: "EAN_13" };
const date = "2026-11-01";
function rootDir() {
  const path = mkdtempSync(join(tmpdir(), "macroscan-cache-"));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
function provider(kcal = 120) {
  return Response.json({
    status: 1,
    product: {
      code: upc.raw,
      product_name: "Crackers",
      serving_size: "30 g",
      nutriments: {
        "energy-kcal_100g": kcal,
        proteins_100g: 3,
        carbohydrates_100g: 23,
        fat_100g: 0,
      },
    },
  });
}
function api(path: string, request: typeof fetch) {
  const ledger = openLedger(path);
  const app = createApp(origin, request, ledger);
  const scan = async (body: object) =>
    (
      await app.request(`${origin}/api/lookup`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      })
    ).json();
  const log = (body: { id: string }) =>
    app.request(`${origin}/api/entries/${body.id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
    });
  return { ledger, scan, log };
}
function entry(product: Product, kcal = 120) {
  return {
    id: crypto.randomUUID(),
    key: crypto.randomUUID(),
    expectedRevision: 0,
    date,
    capturedAt: new Date().toISOString(),
    timeZone: "UTC",
    catalog: {
      code: product.code,
      capturedAt: product.capturedAt,
      corrected: kcal !== product.nutrition.values.kcal,
      reference: "per100",
      revision: product.cache?.revision ?? product.proposedFor,
    },
    label: {
      name: product.name,
      unit: "g",
      amount: 100,
      kcal,
      protein: 3,
      carbs: 23,
      fat: 0,
      confirmed: true,
      quantity: 50,
      portion: "g",
    },
  };
}

it.each([
  [upc, ean],
  [ean, upc],
])(
  "persists aliases and label corrections through restart and recovery %#",
  async (first, alias) => {
    const root = rootDir();
    const path = join(root, "ledger.db");
    const request = vi
      .fn()
      .mockResolvedValueOnce(provider())
      .mockResolvedValueOnce(provider(200));
    const initial = api(path, request);
    const hit = await initial.scan(first);
    initial.ledger.close();
    expect(hit.cache.revision).toBe(1);
    const { ledger, scan, log } = api(path, request);
    try {
      expect(await scan(alias)).toEqual(hit);
      expect(request).toHaveBeenCalledTimes(1);
      const corrected = entry(hit, 140);
      const receipt = await (await log(corrected)).json();
      expect(receipt.snapshot.provenance.source).toBe("manual");
      expect(receipt.product.cache).toEqual({
        ...hit.cache,
        revision: 2,
        manual: true,
        confirmed: true,
      });
      expect((await log(corrected)).status).toBe(200);
      const stale = await log(entry(hit));
      expect(stale.status).toBe(409);
      expect(await stale.json()).toEqual({ status: "product_conflict" });
      expect(ledger.day(date).entries).toHaveLength(1);
      const refresh = await scan({ ...first, refresh: true });
      expect(refresh.status).toBe("choices");
      expect(refresh.items[0]).toEqual(receipt.product);
      expect(refresh.items[1].nutrition.values.kcal).toBe(200);
      expect(await scan(alias)).toEqual(receipt.product);
      expect((await log(entry(refresh.items[1], 200))).status).toBe(200);
      expect((await scan(first)).cache).toEqual({
        ...hit.cache,
        revision: 3,
        confirmed: true,
      });
      expect(ledger.day(date).entries.map((e) => e.nutrients.kcal)).toEqual([
        70, 100,
      ]);
    } finally {
      ledger.close();
    }
    const bundle = backup(path, join(root, "store"));
    for (const ext of ["db", "json"]) {
      const destination = join(root, `restore-${ext}.db`);
      restore(destination, join(bundle, `ledger.${ext}`), true);
      expect(snapshotLedger(destination)).toEqual(snapshotLedger(path));
      expect(snapshotLedger(destination).rows.products).toHaveLength(3);
    }
  },
);

it("restores legacy format 1 and backs up a version 4 database before migration", () => {
  const root = rootDir(),
    path = join(root, "old.db");
  openLedger(path).close();
  const db = new DatabaseSync(path);
  db.exec("DROP TABLE products;PRAGMA user_version=4");
  db.close();
  const archive = snapshotLedger(path);
  expect(archive.manifest.version).toBe(1);
  writeFileSync(join(root, "ledger.json"), JSON.stringify(archive));
  writeFileSync(join(root, "manifest.json"), JSON.stringify(archive.manifest));
  const destination = join(root, "restored.db");
  restore(destination, join(root, "ledger.json"), true);
  const fromDb = join(root, "restored-sqlite.db");
  restore(fromDb, path, true);
  expect(snapshotLedger(fromDb)).toEqual(snapshotLedger(destination));
  openLedger(path).close();
  expect(readdirSync(root).some((file) => file.startsWith("old.db.v4-"))).toBe(
    true,
  );
  expect(snapshotLedger(destination)).toEqual(snapshotLedger(path));
  expect(snapshotLedger(path).manifest.schema).toBe(5);
});

it("retries missed lookups and keeps the saved label when refresh fails", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ status: 0 }))
    .mockResolvedValueOnce(Response.json({ status: 0 }))
    .mockResolvedValueOnce(provider())
    .mockRejectedValueOnce(new Error("offline"));
  const { ledger, scan } = api(":memory:", request);
  onTestFinished(() => ledger.close());
  expect(await scan(upc)).toEqual({ status: "not_found" });
  const saved = await scan(upc);
  expect(saved.cache.revision).toBe(1);
  expect(await scan({ ...ean, refresh: true })).toEqual({
    status: "unavailable",
  });
  expect(await scan(upc)).toEqual(saved);
  expect(request).toHaveBeenCalledTimes(4);
});

it("rejects damaged or discontinuous product revisions during backup", async () => {
  const root = rootDir();
  const path = join(root, "ledger.db");
  const { ledger, scan } = api(path, () => Promise.resolve(provider()));
  await scan(upc);
  ledger.close();
  const store = join(root, "store");
  const db = new DatabaseSync(path);
  try {
    db.exec("UPDATE products SET revision=2");
    expect(() => backup(path, store)).toThrow("Invalid cached product");
    db.exec(
      "UPDATE products SET snapshot=json_set(snapshot, '$.cache.revision', 2)",
    );
    expect(() => backup(path, store)).toThrow("Invalid product revision");
    expect(readdirSync(store)).toEqual([]);
  } finally {
    db.close();
  }
});
