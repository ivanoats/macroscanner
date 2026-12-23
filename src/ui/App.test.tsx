// @vitest-environment jsdom
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App } from "./main.tsx";
import { scan } from "../adapters/scanner.ts";
import { barcode } from "../domain/barcode.ts";
import {
  createEntry,
  reviseEntry,
  total,
  type Entry,
  type Write,
} from "../domain/ledger.ts";

vi.mock("../adapters/scanner.ts", () => ({ scan: vi.fn() }));
const lookup = vi.fn();
const searchFoods = vi.fn();
const save = vi.fn();
const remove = vi.fn();
const recent = vi.fn();
const code = "3017620422003";
const item = {
  status: "found",
  name: "Spread",
  code,
  capturedAt: "2026-01-01T12:00:00.000Z",
  nutrition: {
    amount: 100,
    unit: "g",
    reference: "per100",
    suggestedAmount: 25,
    label: "25 g",
    values: { kcal: 500, protein: 6, carbs: 50, fat: 30 },
  },
};
const entries: Entry[] = [];
const readDay = vi.fn();
const settingsRequest = vi.fn();
const noTargets = { kcal: null, protein: null, carbs: null, fat: null };
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("navigator", {
    locks: {
      request: (_key: string, run: () => string) => Promise.resolve(run()),
    },
  });
  entries.length = 0;
  readDay.mockImplementation((date: string) => {
    const selected = entries.filter((entry) => entry.date === date);
    return Promise.resolve(
      Response.json(
        { date, entries: selected, totals: total(selected) },
        { headers: { "X-MacroScan-Generation": "0" } },
      ),
    );
  });
  recent.mockImplementation(() => Promise.resolve(Response.json(entries)));
  Element.prototype.scrollIntoView = vi.fn();
  lookup.mockImplementation(() => Promise.resolve(Response.json(item)));
  remove.mockImplementation((body: string) => {
    const index = entries.findIndex(
      (entry) => entry.id === JSON.parse(body).id,
    );
    if (index < 0) return Promise.resolve(new Response(null, { status: 409 }));
    entries.splice(index, 1);
    return Promise.resolve(Response.json({ status: "deleted", revision: 2 }));
  });
  save.mockImplementation((body: string) => {
    const data = JSON.parse(body);
    if (data.expectedRevision > 0) {
      const index = entries.findIndex((entry) => entry.id === data.id);
      const current = entries[index];
      if (current?.revision !== data.expectedRevision)
        return Promise.resolve(Response.json({ current }, { status: 409 }));
      const updated = reviseEntry(current, data);
      if (!updated) return Promise.resolve(new Response(null, { status: 400 }));
      entries[index] = updated;
      return Promise.resolve(Response.json(updated));
    }
    const source = entries.find((entry) => entry.id === data.repeatOf);
    const entry = source
      ? {
          ...source,
          revision: 1,
          id: data.id,
          date: data.date,
          capturedAt: data.capturedAt,
          timeZone: data.timeZone,
          repeatOf: source.id,
        }
      : createEntry(data as Write);
    entries.push(entry);
    return Promise.resolve(Response.json(entry));
  });
  settingsRequest.mockImplementation(() =>
    Promise.resolve(Response.json({ revision: 0, targets: noTargets })),
  );
  vi.stubGlobal("fetch", (url: string, opts?: RequestInit) => {
    if (url === "/api/settings") return settingsRequest(opts);
    if (url === "/api/search") return searchFoods(opts?.body);
    if (url === "/api/lookup") return lookup(opts?.body);
    if (url === "/api/recent") return recent();
    if (opts?.method === "DELETE") return remove(opts.body);
    if (opts?.method === "PUT") return save(opts.body);
    return readDay(url.split("/").pop());
  });
  render(<App />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function click(text: string) {
  fireEvent.click(screen.getByRole("button", { name: text }));
}
function search(raw = code) {
  change("Barcode number", raw);
  click("Look up");
}
it("retries an ambiguous save with the same receipt and exports the confirmed day", async () => {
  await screen.findByText("No food logged yet.");
  search();
  await screen.findByDisplayValue("Spread");
  click("2×");
  expect((screen.getByLabelText("Quantity") as HTMLInputElement).value).toBe(
    "50",
  );
  change("Protein (g)", "8");
  fireEvent.click(screen.getByLabelText("I checked the package label"));
  save.mockRejectedValueOnce(new Error("connection lost"));
  click("Log item");
  await screen.findByText(/Save not confirmed/);
  expect(screen.getByText("Copy day").hasAttribute("disabled")).toBe(true);
  click("Copy partial day");
  const partial =
    await screen.findByLabelText<HTMLTextAreaElement>("Copy this text");
  expect(partial.value).toContain("Partial day");
  expect(partial.value).not.toContain("Replace");
  click("I copied it");
  await screen.findByText("Partial day copied");
  expect(localStorage).toHaveLength(0);
  click("Retry save");
  await screen.findByText(/Label confirmed/);
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
  expect(JSON.parse(save.mock.calls[0][0])).toMatchObject({
    label: { quantity: 50, protein: 8, confirmed: true },
    catalog: { corrected: true },
  });
  click("Copy day");
  const field = await screen.findByLabelText("Copy this text");
  expect((field as HTMLTextAreaElement).value).toContain("Spread | 50 g");
  change("Ledger date", "2000-01-01");
  await screen.findByText("No food logged yet.");
  click("Today");
  await screen.findByText(/Label confirmed/);
});
it("protects the current label until discard is explicitly selected", async () => {
  click("Manual food");
  change("Food name", "My meal");
  search();
  await screen.findByText("Replace form with Spread");
  click("Replace form with Spread");
  click("Keep edits");
  screen.getByDisplayValue("My meal");
  click("Replace form with Spread");
  click("Discard edits");
  screen.getByDisplayValue("Spread");
  change("Serving unit", "ml");
  change("Portion unit", "ml");
  change("Serving size", "200");
  change("Quantity", "80");
  save.mockResolvedValueOnce(new Response(null, { status: 409 }));
  click("Log item");
  await screen.findByText(/Entry conflict/);
  click("Cancel");
  expect(screen.queryByLabelText("Food name")).toBeNull();
});
it("leaves a serving-only product unsavable until its measure is supplied", async () => {
  lookup.mockResolvedValueOnce(
    Response.json({
      ...item,
      nutrition: {
        reference: "serving",
        label: "1 bar",
        values: item.nutrition.values,
      },
    }),
  );
  search();
  await screen.findByDisplayValue("Spread");
  const submit = screen.getByRole("button", {
    name: "Log item",
  }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  change("Serving unit", "g");
  expect(submit.disabled).toBe(true);
  change("Serving size", "55");
  expect(submit.disabled).toBe(false);
});
it("handles camera denial, then allows another scan", async () => {
  vi.mocked(scan).mockRejectedValueOnce(
    new DOMException("Denied", "NotAllowedError"),
  );
  click("Scan barcode");
  await screen.findByText(/Camera access denied/);
  const match = barcode(code, "EAN_13");
  if (!match) throw new Error("Invalid fixture");
  vi.mocked(scan).mockResolvedValueOnce(match);
  click("Scan barcode");
  await screen.findByDisplayValue("Spread");
  expect(lookup).toHaveBeenCalledOnce();
});
it("rejects a bad check digit locally and handles an offline lookup", async () => {
  search("3017620422004");
  await screen.findByText(/check digit/);
  expect(lookup).not.toHaveBeenCalled();
  lookup.mockRejectedValueOnce(new Error("offline"));
  change("Barcode number", "04252614");
  change("Barcode format", "UPC_E");
  click("Look up");
  await screen.findByText(/Cannot reach/);
});
it.each([
  ["not_found", /No matching/],
  ["incomplete", /record is incomplete/],
  ["unknown", /Lookup unavailable/],
] as const)("handles %s without opening a label", async (status, message) => {
  lookup.mockResolvedValueOnce(Response.json({ status }));
  search();
  await screen.findByText(message);
  expect(screen.queryByLabelText("Food name")).toBeNull();
});

it("keeps a visible scan active and cancels it when the page is hidden", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  try {
    const match = barcode(code, "EAN_13");
    if (!match) throw new Error("Invalid fixture");
    vi.mocked(scan).mockImplementationOnce(
      (_video, signal) =>
        new Promise((resolve) => {
          // Simulate a decoder returning a late result as the camera stops.
          signal.addEventListener("abort", () => resolve(match), {
            once: true,
          });
        }),
    );
    click("Scan barcode");
    await vi.waitFor(() => expect(scan).toHaveBeenCalledOnce());
    const signal = vi.mocked(scan).mock.calls[0][1];
    fireEvent(document, new Event("visibilitychange"));
    expect(signal.aborted).toBe(false);
    screen.getByRole("button", { name: "Cancel scan" });

    hidden.mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    expect(signal.aborted).toBe(true);
    screen.getByRole("button", { name: "Scan barcode" });

    await vi.mocked(scan).mock.results[0].value;
    expect(lookup).not.toHaveBeenCalled();
  } finally {
    hidden.mockRestore();
  }
});
it("retries undo with the same receipt and restores the prior total", async () => {
  search();
  await screen.findByDisplayValue("Spread");
  click("Log item");
  await screen.findByRole("button", { name: "Repeat Spread, 25 g" });
  click("Repeat Spread, 25 g");
  await screen.findByText("Undo repeat");
  expect(save).toHaveBeenCalledTimes(2);
  const original = JSON.parse(save.mock.calls[0][0]);
  const repeat = JSON.parse(save.mock.calls[1][0]);
  expect(repeat.repeatOf).toBe(original.id);
  expect(repeat.id).not.toBe(original.id);
  expect(repeat.key).not.toBe(original.key);
  remove.mockRejectedValueOnce(new Error("offline"));
  click("Undo repeat Spread, 25 g");
  await screen.findByText(/Undo not confirmed/);
  click("Retry undo");
  await screen.findByText("Repeat undone.");
  await screen.findByText("Daily totals");
  expect(remove.mock.calls[1]).toEqual(remove.mock.calls[0]);
  expect(screen.queryByText("Undo repeat")).toBeNull();
  expect(document.querySelector("dd")?.textContent).toContain("125 kcal");
});

it("recovers from a failed recent list and expands longer lists", async () => {
  await screen.findByText("No food logged yet.");
  await vi.waitFor(() => expect(recent).toHaveBeenCalled());
  recent.mockResolvedValueOnce(new Response(null, { status: 503 }));
  click("Refresh");
  await screen.findByText(/Recents unavailable/);
  const foods = ["Bread", "Milk", "Yogurt", "Pasta"].map((name) =>
    createEntry({
      id: crypto.randomUUID(),
      key: crypto.randomUUID(),
      expectedRevision: 0,
      date: "2026-03-08",
      capturedAt: item.capturedAt,
      timeZone: "UTC",
      label: {
        name,
        amount: 100,
        unit: "g",
        ...item.nutrition.values,
        portion: "serving",
        quantity: 1,
        confirmed: true,
      },
    }),
  );
  recent.mockResolvedValueOnce(Response.json(foods));
  click("Refresh");
  await screen.findByText("Bread");
  expect(screen.queryByText("Pasta")).toBeNull();
  click("Show all recent foods");
  screen.getByText("Pasta");
  click("Show fewer");
  expect(screen.queryByText("Pasta")).toBeNull();
  save.mockResolvedValueOnce(new Response(null, { status: 409 }));
  click("Repeat Bread, 100 g");
  await screen.findByText(/entry changed/);
  expect(screen.queryByText("Retry save")).toBeNull();
});

it("loads a new lookup after resolving an uncertain save", async () => {
  search();
  await screen.findByDisplayValue("Spread");
  save.mockRejectedValueOnce(new Error("offline"));
  click("Log item");
  await screen.findByText(/Save not confirmed/);
  lookup.mockResolvedValueOnce(Response.json({ ...item, name: "Oats" }));
  search();
  await screen.findByText("Replace form with Oats");
  click("Retry save");
  await screen.findByDisplayValue("Oats");
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
});

it.each([404, 422])("unlocks the form after HTTP %s", async (status) => {
  search();
  await screen.findByDisplayValue("Spread");
  save.mockResolvedValueOnce(new Response(null, { status }));
  click("Log item");
  await screen.findByText("Check the label and date.");
  expect(screen.queryByText("Retry save")).toBeNull();
  click("Log item");
  await screen.findByText("Recents");
});

it("reports a replayed receipt for a repeat already removed elsewhere", async () => {
  search();
  await screen.findByDisplayValue("Spread");
  click("Log item");
  await screen.findByRole("button", { name: "Repeat Spread, 25 g" });
  save.mockResolvedValueOnce(Response.json({ revision: 1 }));
  click("Repeat Spread, 25 g");
  await screen.findByText("This entry was saved and later removed.");
  expect(screen.queryByText("Portion logged.")).toBeNull();
});

async function editSpread() {
  search();
  await screen.findByDisplayValue("Spread");
  click("Log item");
  await screen.findByRole("button", { name: "Edit Spread, 25 g" });
  click("Edit Spread, 25 g");
}
it("previews only compatible portions, cancels, then retries and undoes an edit", async () => {
  await editSpread();
  expect(screen.queryByRole("option", { name: "mL" })).toBeNull();
  change("Quantity", "0");
  expect(screen.getByText("Save changes").hasAttribute("disabled")).toBe(true);
  change("Quantity", "1");
  change("Portion unit", "oz");
  screen.getByText(/Your edit .*142 kcal/);
  click("Cancel");
  expect(save).toHaveBeenCalledTimes(1);
  click("Edit Spread, 25 g");
  click("1.5×");
  screen.getByText(/Your edit .*150 g .*750 kcal/);
  save.mockRejectedValueOnce(new Error("Lost connection"));
  click("Save changes");
  await screen.findByText(/Edit not confirmed/);
  click("Retry edit");
  await screen.findByText("Undo edit");
  expect(save.mock.calls[1]).toEqual(save.mock.calls[2]);
  expect(JSON.parse(save.mock.calls[1][0])).toEqual({
    id: JSON.parse(save.mock.calls[0][0]).id,
    key: expect.any(String),
    date: expect.any(String),
    expectedRevision: 1,
    quantity: 1.5,
    portion: "serving",
  });
  click("Undo edit");
  await screen.findByRole("button", { name: "Edit Spread, 25 g" });
  expect(screen.queryByText("Undo edit")).toBeNull();
  expect(lookup).toHaveBeenCalledOnce();
});

it("keeps rejected edits visible and refreshes after an entry disappears", async () => {
  await editSpread();
  change("Entry date", "2026-11-01");
  change("Quantity", "50");
  save.mockResolvedValueOnce(new Response(null, { status: 400 }));
  click("Save changes");
  await screen.findByText(/Check the portion/);
  save.mockResolvedValueOnce(Response.json({ current: null }, { status: 409 }));
  click("Save changes");
  await screen.findByText(/entry was removed/);
  screen.getByText(/Your edit .*2026-11-01 .*50 g/);
  click("Discard draft and refresh");
  await screen.findByText("Daily totals");
  expect(screen.queryByText("Save changes")).toBeNull();
});

it("reports a later revision instead of announcing a replayed save as current", async () => {
  await editSpread();
  change("Quantity", "50");
  save.mockRejectedValueOnce(new Error("lost response"));
  click("Save changes");
  await screen.findByText("Retry edit");
  const receipt = { ...entries[0], revision: 2 };
  entries[0] = { ...receipt, revision: 3 };
  save.mockResolvedValueOnce(Response.json(receipt));
  click("Retry edit");
  await screen.findByText(/Showing the latest saved version/);
  expect(screen.queryByText("Edit saved.")).toBeNull();
  expect(screen.queryByText("Undo edit")).toBeNull();
});

it("warns when an acknowledged undo was followed by removal", async () => {
  await editSpread();
  change("Quantity", "50");
  click("Save changes");
  await screen.findByText("Edit saved.");
  save.mockRejectedValueOnce(new Error("lost response"));
  click("Undo edit");
  await screen.findByText("Retry undo");
  const receipt = { ...entries[0], revision: 3 };
  entries.length = 0;
  save.mockResolvedValueOnce(Response.json(receipt));
  click("Retry undo");
  await screen.findByText(/was moved or removed/);
  expect(save.mock.calls[2]).toEqual(save.mock.calls[3]);
  expect(screen.queryByText("Edit undone.")).toBeNull();
});

it("opens the current day after a conflicting undo and preserves the other device's edit", async () => {
  await editSpread();
  change("Quantity", "50");
  click("Save changes");
  await screen.findByText("Undo edit");
  entries[0] = { ...entries[0], date: "2026-10-14", revision: 3 };
  click("Undo edit");
  await screen.findByText(/Undo skipped.*2026-10-14/);
  expect(screen.getByLabelText("Ledger date")).toBe(document.activeElement);
  expect(screen.queryByText("Undo edit")).toBeNull();
  expect(entries[0].revision).toBe(3);
});

it("announces a deleted entry when undo conflicts", async () => {
  await editSpread();
  change("Quantity", "50");
  click("Save changes");
  await screen.findByText("Undo edit");
  entries.length = 0;
  click("Undo edit");
  await screen.findByText("Undo skipped. This entry was removed.");
  expect(screen.queryByText("Undo edit")).toBeNull();
});

it("unlocks after an edit refresh fails and checks the receipt on refresh without writing again", async () => {
  await editSpread();
  change("Quantity", "50");
  readDay.mockRejectedValueOnce(new Error("timeout"));
  click("Save changes");
  await screen.findByText(/Change received/);
  expect(document.activeElement).toBe(screen.getByLabelText("Ledger date"));
  click("Refresh");
  await screen.findByText("Edit saved.");
  expect(save).toHaveBeenCalledTimes(2);
});

it("reports a second move between an undo conflict and the next day read", async () => {
  await editSpread();
  change("Quantity", "50");
  click("Save changes");
  await screen.findByText("Undo edit");
  save.mockResolvedValueOnce(
    Response.json(
      { current: { ...entries[0], date: "2026-10-14", revision: 3 } },
      { status: 409 },
    ),
  );
  entries[0] = { ...entries[0], date: "2026-10-15", revision: 4 };
  click("Undo edit");
  await screen.findByText(/moved again or was removed/);
  expect(screen.queryByText(/entry is now on/)).toBeNull();
});

it("validates individual targets and preserves a draft across a rejected save", async () => {
  await screen.findByText("Set targets");
  click("Set targets");
  change("Protein (g)", "-5");
  screen.getByText(/nonnegative number/);
  expect(screen.getByText("Save targets").hasAttribute("disabled")).toBe(true);
  change("Protein (g)", "112.5");
  change("Fat (g)", "0");
  settingsRequest.mockResolvedValueOnce(new Response(null, { status: 400 }));
  click("Save targets");
  await screen.findByText(/Could not save targets/);
  const targets = { ...noTargets, protein: 112.5, fat: 0 };
  settingsRequest.mockResolvedValueOnce(
    Response.json({ revision: 1, targets }),
  );
  click("Save targets");
  await screen.findByText("Daily targets saved.");
  expect(JSON.parse(settingsRequest.mock.calls[2][0].body)).toEqual({
    targets,
    key: expect.any(String),
    expectedRevision: 0,
  });
  expect(screen.getAllByRole("progressbar")).toHaveLength(1);
  screen.getByText("of 0 g");
  click("Edit targets");
  change("Protein (g)", "");
  click("Cancel");
  screen.getByText("of 112.5 g");
  expect(document.activeElement).toBe(screen.getByText("Edit targets"));
});

it("compares both sets of targets before an explicit replacement", async () => {
  await screen.findByText("Set targets");
  click("Set targets");
  change("Carbs (g)", "220");
  const current = { revision: 3, targets: { ...noTargets, carbs: 200 } };
  settingsRequest.mockResolvedValueOnce(
    Response.json({ current }, { status: 409 }),
  );
  click("Save targets");
  await screen.findByText("Saved 200");
  screen.getByDisplayValue("220");
  settingsRequest.mockResolvedValueOnce(
    Response.json({ revision: 4, targets: { ...noTargets, carbs: 220 } }),
  );
  click("Replace targets");
  await screen.findByText("of 220 g");
  const writes = settingsRequest.mock.calls
    .slice(1)
    .map(([options]) => JSON.parse(options.body));
  expect(writes[1].expectedRevision).toBe(3);
  expect(writes[0].key).not.toBe(writes[1].key);
});

it("retries a target write with its original key and shows any newer targets", async () => {
  await screen.findByText("Set targets");
  click("Set targets");
  change("Calories (kcal)", "2050");
  settingsRequest.mockRejectedValueOnce(new Error("lost response"));
  click("Save targets");
  await screen.findByText("Retry save");
  settingsRequest
    .mockResolvedValueOnce(
      Response.json({ revision: 1, targets: { ...noTargets, kcal: 2050 } }),
    )
    .mockResolvedValueOnce(
      Response.json({ revision: 2, targets: { ...noTargets, kcal: 2150 } }),
    );
  click("Retry save");
  await screen.findByText(/Targets changed again/);
  screen.getByText("of 2150 kcal");
  expect(settingsRequest.mock.calls[1][0].body).toBe(
    settingsRequest.mock.calls[2][0].body,
  );
});

it("keeps the original key through a rejected retry and honors a confirmed write when the read fails", async () => {
  await screen.findByText("Set targets");
  click("Set targets");
  change("Calories (kcal)", "2050");
  settingsRequest
    .mockRejectedValueOnce(new Error("lost response"))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(
      Response.json({ revision: 1, targets: { ...noTargets, kcal: 2050 } }),
    )
    .mockRejectedValueOnce(new Error("offline"));
  click("Save targets");
  await screen.findByText("Retry save");
  click("Retry save");
  await screen.findByText(/Save not confirmed/);
  click("Retry save");
  await screen.findByText(/Daily targets saved. Refresh/);
  screen.getByText("of 2050 kcal");
  const writes = settingsRequest.mock.calls
    .slice(1, 4)
    .map(([req]) => req.body);
  expect(new Set(writes).size).toBe(1);
});

it("hides stale targets after closing an unconfirmed save until refresh", async () => {
  await screen.findByText("Set targets");
  click("Set targets");
  change("Calories (kcal)", "2050");
  settingsRequest.mockRejectedValueOnce(new Error("lost response"));
  click("Save targets");
  await screen.findByText("Retry save");
  click("Close");
  screen.getByText(/Save unconfirmed/);
  expect(screen.queryByText("Set targets")).toBeNull();
  settingsRequest.mockResolvedValueOnce(
    Response.json({ revision: 1, targets: { ...noTargets, kcal: 2050 } }),
  );
  click("Refresh");
  await screen.findByText("of 2050 kcal");
  screen.getByText("Edit targets");
});

it("keeps the ledger usable when settings cannot be read", async () => {
  await screen.findByText("Set targets");
  settingsRequest.mockResolvedValueOnce(new Response(null, { status: 503 }));
  click("Refresh");
  await screen.findByText(/Targets unavailable/);
  expect(screen.queryByText("Set targets")).toBeNull();
  click("Refresh");
  await screen.findByText("Set targets");
  expect(screen.getByText("Manual food").hasAttribute("disabled")).toBe(false);
});

it("advances copy history only after confirmation and never for a partial day", async () => {
  await screen.findByText("No food logged yet.");
  click("Copy day");
  const field =
    await screen.findByLabelText<HTMLTextAreaElement>("Copy this text");
  expect(field.value).toContain("| Total | | 0 | 0.0 | 0.0 | 0.0 | |");
  click("Copy new entries");
  await screen.findByText(/Use Copy day first/);
  readDay.mockRejectedValueOnce(new Error("offline"));
  click("Copy day");
  await screen.findByText(/Could not refresh this day/);
  click("Copy partial day");
  await screen.findByText("I copied it");
  click("I copied it");
  await screen.findByText("Partial day copied");
  click("Copy new entries");
  await screen.findByText(/Use Copy day first/);
  click("Copy day");
  await screen.findByText("I copied it");
  click("I copied it");
  await screen.findByText("Day copied");
  click("Copy new entries");
  await screen.findByText("No new entries to copy.");
  change("Ledger date", "2000-01-01");
  await screen.findByText("No food logged yet.");
  click("Copy new entries");
  await screen.findByText(/Use Copy day first/);
});

function searchBananas() {
  change("Search in", "usda");
  change("Generic food name", " bananas ");
  click("Search");
}

it("looks up a USDA match and keeps the selected weight when doubling a portion", async () => {
  const match = {
    code: "fdc:2709224",
    name: "Banana, raw",
    brand: "Survey (FNDDS)",
  };
  searchFoods.mockResolvedValueOnce(Response.json({ items: [match] }));
  lookup.mockResolvedValueOnce(
    Response.json({
      status: "found",
      ...match,
      capturedAt: item.capturedAt,
      portions: [{ label: "1 banana", grams: 126 }],
      nutrition: {
        amount: 100,
        unit: "g",
        reference: "per100",
        values: { kcal: 97, protein: 0.74, carbs: 22.7, fat: 0.28 },
      },
    }),
  );
  searchBananas();
  expect(screen.getByText("Searching USDA FoodData Central…")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: /Banana, raw/ }));
  expect(JSON.parse(searchFoods.mock.calls[0][0])).toEqual({
    query: "bananas",
    source: "usda",
  });
  expect(JSON.parse(lookup.mock.calls[0][0])).toEqual({ generic: match.code });
  fireEvent.click(
    await screen.findByRole("button", { name: "1 banana · 126 g" }),
  );
  const quantity = screen.getByLabelText<HTMLInputElement>("Quantity");
  expect(quantity.value).toBe("126");
  change("Serving size", "50");
  click("2×");
  expect(quantity.value).toBe("252");
  expect(save).not.toHaveBeenCalled();
});

it("offers a packaged food search when USDA is disabled", async () => {
  searchFoods
    .mockResolvedValueOnce(
      Response.json({ status: "disabled" }, { status: 503 }),
    )
    .mockResolvedValueOnce(Response.json({ items: [] }));
  searchBananas();
  await screen.findByText(/USDA search is not configured/);
  change("Search in", "off");
  click("Search");
  await screen.findByText(/No matches/);
  expect(JSON.parse(searchFoods.mock.calls[1][0])).toEqual({
    query: "bananas",
    source: "off",
  });
  expect(lookup).not.toHaveBeenCalled();
});

it.each([
  [400, /Try a simpler food or brand name/],
  [429, /Please wait a minute/],
  [503, /Search unavailable/],
] as const)(
  "keeps USDA search retryable after HTTP %i",
  async (status, message) => {
    searchFoods.mockResolvedValueOnce(Response.json({}, { status }));
    searchBananas();
    await screen.findByText(message);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Search" })
        .disabled,
    ).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  },
);

it("shows separate branded matches and submits only the chosen USDA identity", async () => {
  const branded = {
    ...item,
    gtin14: "03017620422003",
    brand: "Example",
    code: "fdc:123",
  };
  lookup.mockResolvedValueOnce(
    Response.json({
      status: "choices",
      items: [
        {
          ...item,
          nutrition: {
            ...item.nutrition,
            values: { ...item.nutrition.values, kcal: 406.3097514340344 },
          },
        },
        branded,
        { ...branded, code: "fdc:456", name: "Spread light" },
      ],
    }),
  );
  search();
  await screen.findByRole("button", { name: /· 406\.3 kcal per/ });
  const selected = await screen.findByRole("button", {
    name: /Spread light .*fdc:456/,
  });
  expect(screen.queryByLabelText("Food name")).toBeNull();
  fireEvent.click(selected);
  await screen.findByDisplayValue("Spread light");
  fireEvent.click(screen.getByLabelText("I checked the package label"));
  click("Log item");
  await screen.findByText(/Label confirmed/);
  expect(JSON.parse(save.mock.calls[0][0])).toMatchObject({
    catalog: { code: "fdc:456", gtin14: branded.gtin14, corrected: false },
    label: { confirmed: true },
  });
});
