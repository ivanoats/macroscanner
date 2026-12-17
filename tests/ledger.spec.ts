import { test, expect } from "@playwright/test";
test("manual label is shared across browser contexts and copied from a fresh read", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await page.getByLabel("Ledger date").fill("2026-05-12");
  await page.getByText("Manual food").click();
  for (const [field, value] of Object.entries({
    "Food name": "Toast | jam",
    "Serving size": "40",
    "Calories (kcal)": "120",
    "Protein (g)": "4",
    "Carbs (g)": "20",
    "Fat (g)": "0",
  })) {
    await page.getByLabel(field, { exact: true }).fill(value);
  }
  await page.getByLabel("I checked the package label").check();
  await page.getByText("1.5×").click();
  await page.getByText("Log item").click();
  await expect(page.locator(".entry")).toContainText("60 g");
  const second = await browser.newPage({ baseURL });
  await second.goto("/");
  await second.getByLabel("Ledger date").fill("2026-05-12");
  await expect(second.locator(".entry")).toContainText("180 kcal");
  await second.close();
  await page.bringToFront();
  await page.getByText("Copy day").click();
  await expect(page.getByText("Day copied")).toBeVisible();
  const table = await page.evaluate(() => navigator.clipboard.readText());
  expect(table).toContain(
    "Toast \\| jam | 60 g | 180 | 6.0 | 30.0 | 0.0 | Manual, label confirmed",
  );
  expect(table).toContain("| Total | | 180 | 6.0 | 30.0 | 0.0 | |");
});
