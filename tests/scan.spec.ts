import { test, expect } from "@playwright/test";
import { barcode } from "../src/domain/barcode.ts";
import bwipjs from "bwip-js";

for (const [bcid, text] of [
  ["ean13", "3017620422003"],
  ["ean8", "96385074"],
  ["upca", "041303001233"],
  ["upce", "04252614"],
]) {
  test(
    "decode " + bcid + " on device and release camera",
    async ({ page, baseURL }) => {
      const png = await bwipjs.toBuffer({
        bcid,
        text,
        scale: 3,
        height: 25,
        padding: 15,
        backgroundcolor: "FFFFFF",
      });
      await page.addInitScript(
        (src) => {
          const violations: string[] = [];
          Object.assign(window, { violations });
          document.addEventListener("securitypolicyviolation", (event) => {
            violations.push(event.effectiveDirective);
          });
          navigator.mediaDevices.getUserMedia = async () => {
            const img = new Image();
            img.src = src;
            await img.decode();
            const canvas = document.createElement("canvas");
            canvas.width = img.width;
            canvas.height = img.height;
            const stream = canvas.captureStream(10);
            Object.assign(window, { cameraTrack: stream.getVideoTracks()[0] });
            canvas.getContext("2d")!.drawImage(img, 0, 0);
            return stream;
          };
        },
        "data:image/png;base64," + png.toString("base64"),
      );
      const requests: string[] = [];
      const external: string[] = [];
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== baseURL) {
          external.push(url.host);
          return route.abort();
        }
        if (url.pathname !== "/api/lookup") return route.continue();
        const body = route.request().postDataJSON();
        requests.push(barcode(body.raw, body.format)?.gtin14 ?? "invalid");
        return route.fulfill({
          json: {
            status: "found",
            name: "Test product",
            brand: "Demo",
            code: body.raw,
            capturedAt: "2026-05-12T00:00:00.000Z",
            nutrition: {
              amount: 100,
              unit: "g",
              reference: "per100",
              values: { kcal: 200, protein: 10, carbs: 25, fat: 0 },
              label: "1 patty (50 g)",
              suggestedAmount: 50,
              conflict: false,
            },
          },
        });
      });
      await page.goto("/");
      const wasm = page.waitForResponse((r) => r.url().endsWith(".wasm"));
      await page.getByText("Scan barcode").click();
      expect((await wasm).headers()["content-type"]).toContain(
        "application/wasm",
      );
      await expect(page.getByText("Test product")).toBeVisible();
      await expect(page.getByLabel("Food name")).toHaveValue("Test product");
      await expect(page.getByLabel("Calories (kcal)")).toHaveValue("200");
      await expect(page.getByLabel("Quantity")).toHaveValue("50");
      await expect(page.getByText(/50 g · 100 kcal/)).toBeVisible();
      // ZXing may report UPC-A as an equivalent zero-prefixed EAN-13.
      expect(requests).toEqual([
        (bcid === "upce" ? "042100005264" : text).padStart(14, "0"),
      ]);
      expect(
        await page.evaluate(
          () => Reflect.get(window, "cameraTrack").readyState,
        ),
      ).toBe("ended");
      expect(external).toEqual([]);
      expect(
        await page.evaluate(() => Reflect.get(window, "violations")),
      ).toEqual([]);
      expect(
        await page
          .locator("video")
          .evaluate((v) => (v as HTMLVideoElement).srcObject),
      ).toBeNull();
    },
  );
}
test("camera denial leaves typed entry available", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("Denied", "NotAllowedError");
    };
  });
  await page.goto("/");
  await page.getByText("Scan barcode").click();
  await expect(page.getByRole("status")).toContainText("denied");
  await page.getByLabel("Barcode number").fill("041303001234");
  await page.getByText("Look up").click();
  await expect(page.getByRole("status")).toContainText("check digit");
});

test("switching formats cancels a pending lookup", async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = (url, options) => {
      if (url !== "/api/lookup") return original(url, options);
      return new Promise((_, reject) => {
        options?.signal?.addEventListener("abort", () => {
          document.body.dataset.cancelled = "yes";
          reject(new DOMException("Cancelled", "AbortError"));
        });
      });
    };
  });
  await page.goto("/");
  await page.getByLabel("Barcode number").fill("96385074");
  const format = page.getByLabel("Barcode format");
  await format.selectOption("EAN_8");
  await page.getByText("Look up").click();
  await expect(page.getByRole("status")).toContainText("Looking up");
  await format.selectOption("UPC_E");
  await expect(page.locator("body")).toHaveAttribute("data-cancelled", "yes");
  await expect(page.getByRole("status")).toBeEmpty();
});
