// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ledgerFetch, historyNamespace } from "./ledgerFetch.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("rejects invalid date and entry paths before sending a request", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  await expect(ledgerFetch({ day: "../settings" }, {})).rejects.toThrow();
  await expect(ledgerFetch({ entry: "//example.org/" }, {})).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

it("retains the loaded generation when a restored server refuses a write", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(null, { headers: { "X-MacroScan-Generation": "7" } }),
    )
    .mockResolvedValueOnce(
      new Response(null, {
        status: 412,
        headers: { "X-MacroScan-Generation": "8" },
      }),
    );
  vi.stubGlobal("fetch", request);
  const restored = vi.fn();
  window.addEventListener("macroscan-restored", restored, { once: true });
  await ledgerFetch({ day: "2026-01-01" }, {});
  await expect(ledgerFetch("settings", { method: "PUT" })).rejects.toThrow(
    "Ledger restored",
  );
  expect(request.mock.calls[1][1].headers.get("X-MacroScan-Generation")).toBe(
    "7",
  );
  expect(historyNamespace()).toBe("restored.7");
  expect(restored).toHaveBeenCalledOnce();
});
