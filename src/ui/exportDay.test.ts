// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createEntry,
  total,
  type Entry,
  type ExportKind,
} from "../domain/ledger.ts";
import { prepare, confirmCopy } from "./exportDay.ts";

function historyKey() {
  const name = localStorage.key(0);
  if (!name) throw new Error("Missing copy history");
  return name;
}

const date = "2026-11-01";
function food(name: string) {
  return createEntry({
    id: crypto.randomUUID(),
    key: crypto.randomUUID(),
    expectedRevision: 0,
    date,
    capturedAt: "2026-11-01T10:00:00.000Z",
    timeZone: "UTC",
    label: {
      name,
      amount: 40,
      unit: "g",
      kcal: 55,
      protein: 1.1,
      carbs: 8,
      fat: 1,
      quantity: 0.5,
      portion: "serving",
      confirmed: false,
    },
  });
}
const first = food("First");
const added = food("Bread | jam");
const day = (entries: Entry[]) => ({
  date,
  entries,
  totals: total(entries),
  revision: entries.length,
});
function copy(entries: Entry[], kind: ExportKind = "day") {
  const value = prepare(day(entries), kind);
  if (typeof value === "string") throw new Error(value);
  return value;
}
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("navigator", {
    locks: {
      request: (_key: string, run: () => string) => Promise.resolve(run()),
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("exports only additions and computes the subtotal before rounding", async () => {
  await confirmCopy(copy([first]));
  const entries = [first, added, food("Milk")];
  const item = copy([added], "item");
  expect(item.text).toContain("Individual item");
  expect(item.text).not.toContain(added.id);
  await confirmCopy(item);
  const result = copy(entries, "additions");
  expect(result.text).toContain("Append only");
  expect(result.text).not.toMatch(/First|Replace/);
  expect(result.text).toContain(
    "Bread \\| jam | 20 g | 28 | 0.6 | 4.0 | 0.5 | Manual, unverified",
  );
  expect(result.text).toContain("| Subtotal | | 55 | 1.1 | 8.0 | 1.0 | |");
  await confirmCopy(result);
  expect(prepare(day(entries), "additions")).toBe("No new entries to copy.");
  expect(localStorage.getItem(historyKey())).not.toContain("Milk");
});

it("requires a full snapshot after edits, moves, removals or corrupt history", async () => {
  await confirmCopy(copy([first]));
  for (const rows of [[], [added], [{ ...first, revision: 2 }, added]])
    expect(prepare(day(rows), "additions")).toMatch(/Use Copy day/);
  await confirmCopy(copy([]));
  expect(copy([added], "additions").text).toContain("Bread");
  localStorage.setItem(historyKey(), "invalid");
  expect(prepare(day([added]), "additions")).toMatch(/Use Copy day first/);
});

it("does not roll back a newer copy from another tab and reports storage failures", async () => {
  const stale = copy([]);
  await confirmCopy(copy([first]));
  expect(await confirmCopy(stale)).toContain("Use Copy day");
  expect(prepare(day([first]), "additions")).toBe("No new entries to copy.");
  const blocked = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("quota");
    });
  try {
    expect(await confirmCopy(copy([first, added]))).toContain("Use Copy day");
    expect(prepare(day([first, added]), "additions")).toMatch(
      /Use Copy day first/,
    );
  } finally {
    blocked.mockRestore();
  }
});

it("keeps full copies available when browser storage is blocked", async () => {
  const blocked = vi
    .spyOn(window, "localStorage", "get")
    .mockImplementation(() => {
      throw new Error("blocked");
    });
  try {
    expect(await confirmCopy(copy([first]))).toContain("Use Copy day");
    expect(prepare(day([first]), "additions")).toMatch(/Use Copy day first/);
  } finally {
    blocked.mockRestore();
  }
});

it("rejects malformed history before writing browser storage", async () => {
  for (const checkpoint of [
    { date: "invalid", after: {} },
    { date, after: { invalid: 2 } },
    { date, after: { [first.id]: -1 } },
  ]) {
    expect(
      await confirmCopy({
        kind: "day",
        text: "",
        checkpoint: { ...checkpoint, before: null },
      }),
    ).toMatch(/Invalid copy history/);
    expect(localStorage).toHaveLength(0);
  }
});
