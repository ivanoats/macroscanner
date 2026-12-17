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
  await second.getByText("Manual food").click();
  for (const [field, value] of Object.entries({
    "Food name": "Second device",
    "Serving size": "70",
    "Calories (kcal)": "55",
    "Protein (g)": "2",
    "Carbs (g)": "8",
    "Fat (g)": "1",
  })) {
    await second.getByLabel(field, { exact: true }).fill(value);
  }
  await second.getByText("0.5×").click();
  await second.getByText("Log item").click();
  await expect(second.locator(".entry").last()).toContainText("28 kcal");
  await expect(page.locator(".entry")).toHaveCount(1);
  await second.close();
  await page.bringToFront();
  await page.getByText("Copy day").click();
  await expect(page.getByText("Day copied")).toBeVisible();
  const table = await page.evaluate(() => navigator.clipboard.readText());
  expect(table).toContain(
    "Toast \\| jam | 60 g | 180 | 6.0 | 30.0 | 0.0 | Manual, label confirmed",
  );
  expect(table).toContain("Second device | 35 g | 28 | 1.0 | 4.0 | 0.5");
  expect(table).toContain("| Total | | 208 | 7.0 | 34.0 | 0.5 | |");
});

test("an imported drink keeps its volume, portion and provenance through reload", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Ledger date").fill("2026-05-10");
  await page.getByLabel("Barcode number").fill("5449000000996");
  await page.getByText("Look up").click();
  await expect(page.getByLabel("Serving unit")).toHaveValue("ml");
  await expect(page.getByText(/330 mL · 145 kcal/)).toBeVisible();
  await expect(page.locator(".entry")).toHaveCount(0);
  await page.getByText("0.5×").click();
  await expect(page.getByText(/165 mL · 73 kcal/)).toBeVisible();
  await page.getByText("Log item").click();
  await expect(page.locator(".entry")).toContainText(
    "Open Food Facts · Unverified",
  );
  await page.reload();
  await page.getByLabel("Ledger date").fill("2026-05-10");
  await expect(page.locator(".entry")).toContainText("165 mL");
});
test("partial matches require review and cannot overwrite an edit", async ({
  page,
}) => {
  let i = 0;
  await page.route("**/api/lookup", (route) =>
    route.fulfill({
      json: {
        status: "found",
        name: ++i === 1 ? "First" : "Second",
        code: "3017620422003",
        brand: "Sample",
        capturedAt: "2026-05-12T00:00:00.000Z",
        nutrition: {
          amount: 100,
          reference: "per100",
          values: { kcal: 539, carbs: 57.5, fat: 30.9 },
          label: "",
          conflict: true,
        },
      },
    }),
  );
  await page.goto("/");
  await page.getByLabel("Ledger date").fill("2026-05-11");
  await page.getByLabel("Barcode number").fill("3017620422003");
  await page.getByText("Look up").click();
  await expect(page.getByLabel("Protein (g)")).toHaveValue("");
  await page.getByLabel("Protein (g)").fill("6.3");
  await expect(page.getByText("Log item")).toBeDisabled();
  await page.getByLabel("Serving unit").selectOption("g");
  await page.getByText("Look up").click();
  await expect(page.getByText("Replace form with Second")).toBeVisible();
  await page.getByText("Replace form with Second").click();
  await page.getByText("Keep edits").click();
  await expect(page.getByLabel("Food name")).toHaveValue("First");
  await page.getByText("Log item").click();
  await expect(page.locator(".entry")).toContainText(
    "Manual (edited from OFF)",
  );
});

test("repeat survives a lost acknowledgment and undo leaves the original day intact", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Ledger date").fill("2026-10-31");
  await page.getByText("Manual food").click();
  for (const [field, value] of Object.entries({
    "Food name": "Morning oats",
    "Serving size": "45",
    "Calories (kcal)": "180",
    "Protein (g)": "5",
    "Carbs (g)": "30",
    "Fat (g)": "4",
  })) {
    await page.getByLabel(field, { exact: true }).fill(value);
  }
  await page.getByText("1.5×").click();
  await page.getByText("Log item").click();
  await expect(page.locator(".entry")).toContainText("270 kcal");
  await page.getByLabel("Ledger date").fill("2026-11-01");
  await expect(page.getByText("No food logged yet.")).toBeVisible();
  await page.route(
    "**/api/entries/*",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await page
    .getByRole("button", { name: "Repeat Morning oats, 67.5 g" })
    .click();
  await expect(page.getByText("Retry save")).toBeEnabled();
  await expect(page.getByText("Copy day")).toBeDisabled();
  await page.getByText("Retry save").click();
  await expect(page.locator(".entry")).toHaveCount(1);
  await expect(page.locator(".entry")).toContainText("270 kcal");
  await page.reload();
  await page.getByLabel("Ledger date").fill("2026-11-01");
  await page.getByText("Undo repeat").click();
  await expect(page.getByText("No food logged yet.")).toBeVisible();
  await page.reload();
  await page.getByLabel("Ledger date").fill("2026-10-31");
  await expect(page.locator(".entry")).toContainText("270 kcal");
});
