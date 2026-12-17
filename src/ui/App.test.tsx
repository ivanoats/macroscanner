// @vitest-environment jsdom
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App } from "./main.tsx";
import { scan } from "../adapters/scanner.ts";
import { barcode } from "../domain/barcode.ts";
import {
  createEntry,
  total,
  type Entry,
  type Write,
} from "../domain/ledger.ts";

vi.mock("../adapters/scanner.ts", () => ({ scan: vi.fn() }));
const lookup = vi.fn();
const save = vi.fn();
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
beforeEach(() => {
  const entries: Entry[] = [];
  Element.prototype.scrollIntoView = vi.fn();
  lookup.mockImplementation(() => Promise.resolve(Response.json(item)));
  save.mockImplementation((body: string) => {
    const entry = createEntry(JSON.parse(body) as Write);
    entries.push(entry);
    return Promise.resolve(Response.json(entry));
  });
  vi.stubGlobal("fetch", (url: string, opts?: RequestInit) => {
    if (url === "/api/lookup") return lookup();
    if (opts?.method === "PUT") return save(opts.body);
    const date = url.split("/").pop();
    const selected = entries.filter((entry) => entry.date === date);
    return Promise.resolve(
      Response.json({ date, entries: selected, totals: total(selected) }),
    );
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
