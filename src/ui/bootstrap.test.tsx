// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";

vi.mock("react-dom/client", () => ({ createRoot: vi.fn() }));

afterEach(() => {
  document.body.replaceChildren();
  vi.resetAllMocks();
  vi.resetModules();
});

it("mounts MacroScan into the page root", async () => {
  const container = document.createElement("main");
  container.id = "root";
  document.body.append(container);
  const render = vi.fn();
  vi.mocked(createRoot).mockReturnValue({ render, unmount: vi.fn() });
  const { App } = await import("./main.tsx");
  await import("./bootstrap.tsx");
  expect(createRoot).toHaveBeenCalledExactlyOnceWith(container);
  expect(render).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ type: App }),
  );
});

it("fails before creating a React root when the mount point is missing", async () => {
  await expect(import("./bootstrap.tsx")).rejects.toThrow("Missing app root");
  expect(createRoot).not.toHaveBeenCalled();
});
