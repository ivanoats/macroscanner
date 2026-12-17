import { it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { openLedger } from "./ledger.ts";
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
