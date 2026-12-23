import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberProduct, readProduct } from "./productCache.ts";
import type { Product } from "../adapters/off.ts";
import { historyNamespace } from "../ui/ledgerFetch.ts";

vi.mock("../ui/ledgerFetch.ts", () => ({ historyNamespace: vi.fn() }));
const key = "00041303001233";
const saved = {
  status: "found",
  name: "Crackers",
  brand: "Example",
  code: "041303001233",
  capturedAt: "2026-12-01T00:00:00Z",
  cache: {
    id: crypto.randomUUID(),
    revision: 1,
    confirmed: false,
    manual: false,
  },
  nutrition: {
    amount: 100,
    unit: "g",
    reference: "per100",
    values: { kcal: 120, protein: 3, carbs: 23, fat: 0 },
    label: "30 g",
    suggestedAmount: 30,
    conflict: false,
  },
} satisfies Product;
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.mocked(historyNamespace).mockReturnValue("v1");
});
afterEach(() => vi.unstubAllGlobals());

it("does not replace a newer label with a delayed response", async () => {
  const corrected = {
    ...saved,
    name: "Corrected",
    cache: { ...saved.cache, revision: 2, confirmed: true, manual: true },
  };
  await rememberProduct(corrected);
  await rememberProduct(saved);
  expect(await readProduct(key)).toEqual(corrected);
  vi.mocked(historyNamespace).mockReturnValue("restored.52");
  expect(await readProduct(key)).toBeUndefined();
  await rememberProduct(saved);
  expect(await readProduct(key)).toEqual(saved);
});
it("keeps branded and generic USDA references in separate namespaces", async () => {
  const generic = { ...saved, code: "fdc:123" };
  const branded = { ...generic, gtin14: key, name: "Box" };
  await rememberProduct(generic);
  await rememberProduct(branded);
  expect((await readProduct(key))?.name).toBe("Box");
  expect((await readProduct("fdc:123"))?.name).toBe("Crackers");
});
it("ignores invalid labels and survives unavailable browser storage", async () => {
  await rememberProduct({ ...saved, name: "" });
  expect(await readProduct(key)).toBeUndefined();
  vi.stubGlobal("indexedDB", null);
  await rememberProduct(saved);
  expect(await readProduct(key)).toBeUndefined();
});
it("replaces a label from an earlier database even at a lower revision", async () => {
  await rememberProduct({ ...saved, cache: { ...saved.cache, revision: 3 } });
  const fresh = {
    ...saved,
    name: "Fresh database",
    cache: { ...saved.cache, id: crypto.randomUUID() },
  };
  await rememberProduct(fresh);
  expect(await readProduct(key)).toEqual(fresh);
});
