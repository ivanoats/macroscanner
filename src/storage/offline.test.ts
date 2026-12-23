import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  enqueue,
  listJobs,
  snapshot,
  transition,
  withPending,
  storeView,
  view,
} from "./offline.ts";
import { historyNamespace } from "../ui/ledgerFetch.ts";
import { sendEntry } from "../ui/entryRequest.ts";
import { replay } from "../ui/Outbox.tsx";
import type { Write, Day } from "../domain/ledger.ts";

vi.mock("../ui/ledgerFetch.ts", () => ({
  historyNamespace: vi.fn(),
  canSync: () => true,
}));
vi.mock("../ui/entryRequest.ts", () => ({ sendEntry: vi.fn() }));
const write: Write = {
  id: crypto.randomUUID(),
  key: crypto.randomUUID(),
  expectedRevision: 0,
  date: "2026-12-23",
  capturedAt: new Date().toISOString(),
  timeZone: "UTC",
  label: {
    name: "Toast",
    amount: 40,
    unit: "g",
    kcal: 80,
    protein: 4,
    fat: 0,
    carbs: 16,
    portion: "serving",
    quantity: 2,
    confirmed: false,
  },
};
const day: Day = {
  date: write.date,
  revision: 0,
  entries: [],
  totals: { kcal: 0, protein: 0, fat: 0, carbs: 0 },
};
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.mocked(historyNamespace).mockReturnValue("v1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("preserves the complete request across uncertain delivery and reconciles once", async () => {
  const job = snapshot(write);
  await enqueue(job);
  vi.mocked(sendEntry)
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(Response.json(job.entry));
  expect(await replay()).toBe(false);
  expect(await transition(write.key, "cancel")).toBe(false);
  const pending = await listJobs();
  expect(pending[0].state).toBe("uncertain");
  expect(withPending(day, pending).totals.kcal).toBe(160);
  expect(
    withPending({ ...day, entries: [job.entry] }, pending).totals.kcal,
  ).toBe(160);
  expect(await replay()).toBe(true);
  expect(vi.mocked(sendEntry).mock.calls).toEqual([[write], [write]]);
  expect(await listJobs()).toEqual([]);
});
it("keeps rejected repeats visible without resending or counting them", async () => {
  const source = snapshot(write).entry;
  const { label, ...base } = write;
  const repeat = {
    ...base,
    id: crypto.randomUUID(),
    repeatOf: source.id,
    sourceRevision: 1,
  };
  expect(() => snapshot(repeat)).toThrow();
  await enqueue(snapshot(repeat, source));
  vi.mocked(sendEntry).mockResolvedValueOnce(
    new Response(null, { status: 409 }),
  );
  await replay();
  await replay();
  expect(sendEntry).toHaveBeenCalledTimes(1);
  const jobs = await listJobs();
  expect(jobs[0].entry.snapshot.name).toBe(label.name);
  expect(withPending(day, jobs).entries).toEqual([]);
  expect(await transition(write.key, "cancel")).toBe(true);
  expect(await transition(write.key, "send")).toBe(false);
});
it("isolates pre-restore drafts and cached days", async () => {
  await storeView(day.date, day);
  expect((await view(day.date))?.value).toEqual(day);
  await enqueue(snapshot(write));
  vi.mocked(historyNamespace).mockReturnValue("restored.3");
  expect(await view(day.date)).toBeUndefined();
  expect(await replay()).toBe(false);
  expect(sendEntry).not.toHaveBeenCalled();
  expect(await transition(write.key, "send")).toBe(false);
  expect(await transition(write.key, "dismiss")).toBe(true);
  expect(await listJobs()).toEqual([]);
});
