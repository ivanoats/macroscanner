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

test("an edit moves one entry, survives a lost response, and protects another device's draft", async ({
  page,
  browser,
  baseURL,
}) => {
  const original = "2026-03-08";
  const destination = "2026-11-02";
  await page.goto("/");
  await page.getByLabel("Ledger date").fill(original);
  await page.getByLabel("Barcode number").fill("5449000000996");
  await page.getByText("Look up").click();
  await page.getByLabel("I checked the package label").check();
  await page.getByText("Log item").click();
  const row = page.locator(".entry");
  await expect(row).toContainText("330 mL");
  const other = await browser.newPage({ baseURL });
  try {
    await other.goto("/");
    await other.getByLabel("Ledger date").fill(original);
    await other.getByRole("button", { name: /Edit Drink/ }).click();
    await other.getByLabel("Quantity").fill("300");
    await page.getByRole("button", { name: /Edit Drink/ }).click();
    await expect(page.getByLabel("Portion unit").locator("option")).toHaveCount(
      2,
    );
    await page.getByText("Cancel").click();
    await expect(page.getByLabel("Ledger date")).toBeFocused();
    await page.getByRole("button", { name: /Edit Drink/ }).click();
    await page.getByLabel("Entry date").fill(destination);
    await page.getByLabel("Quantity").fill("250");
    await expect(page.getByText(/Your edit/)).toContainText(
      "250 mL · 110 kcal",
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.route(
      "**/api/entries/*",
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
    await page.getByText("Save changes").click();
    await expect(page.getByLabel("Quantity")).toBeDisabled();
    await page.getByText("Retry edit").click();
    await expect(page.getByLabel("Ledger date")).toHaveValue(destination);
    await expect(page.getByLabel("Ledger date")).toBeFocused();
    await expect(page.getByText("Edit saved.")).toBeVisible();
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("250 mL");
    await expect(row).toContainText("Open Food Facts · Label confirmed");
    await expect(
      page.getByRole("button", { name: "Repeat Drink, 250 mL" }),
    ).toBeVisible();
    await other.getByText("Save changes").click();
    await expect(other.getByRole("alert")).toContainText("250 mL");
    await expect(other.getByText(/Your edit/)).toContainText("300 mL");
    await other.getByText("Discard draft and refresh").click();
    await expect(other.getByLabel("Ledger date")).toHaveValue(destination);
    await expect(other.getByLabel("Ledger date")).toBeFocused();
    await page.getByText("Undo edit").click();
    await expect(page.getByText("Edit undone.")).toBeVisible();
    await expect(page.getByLabel("Ledger date")).toBeFocused();
    await expect(page.getByLabel("Ledger date")).toHaveValue(original);
    await expect(row).toContainText("330 mL");
    await page.reload();
    await page.getByLabel("Ledger date").fill(destination);
    await expect(page.getByText("No food logged yet.")).toBeVisible();
  } finally {
    await other.close();
  }
});

test("daily targets follow dates and devices without overwriting a newer revision", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.goto("/");
  const other = await browser.newPage({ baseURL });
  try {
    await other.addInitScript(() => {
      Reflect.deleteProperty(AbortSignal, "any");
    });
    await other.goto("/");
    await other.getByText("Set targets").click();
    await other.getByLabel("Calories (kcal)").fill("1800");
    await page.getByText("Set targets").click();
    await page.getByLabel("Calories (kcal)").fill("2100");
    await page.getByLabel("Protein (g)").fill("125.5");
    await expect(page.getByLabel("Ledger date")).toBeDisabled();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.route(
      "**/api/settings",
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
    await page.getByText("Save targets").click();
    await page.getByText("Retry save").click();
    await expect(page.getByText("Daily targets saved.")).toBeVisible();
    await expect(page.getByText("Edit targets")).toBeFocused();
    await other.getByText("Save targets").click();
    await expect(other.getByRole("alert")).toContainText("Targets changed");
    await expect(other.getByText("Saved 2100")).toBeVisible();
    await expect(other.getByLabel("Calories (kcal)")).toHaveValue("1800");
    await other.getByText("Cancel").click();
    await expect(other.getByText("of 2100 kcal")).toBeVisible();
    await page.reload();
    await page.getByLabel("Ledger date").fill("2026-12-01");
    await expect(page.getByText("of 125.5 g")).toBeVisible();
    await page.getByLabel("Barcode number").fill("5449000000996");
    await page.getByText("Look up").click();
    await page.getByText("Log item").click();
    await expect(
      page.getByRole("progressbar", { name: "Calories target" }),
    ).toHaveAttribute("value", "145.2");
    await page.getByText("Edit targets").click();
    await page.getByLabel("Calories (kcal)").clear();
    await page.getByLabel("Protein (g)").clear();
    await page.getByText("Save targets").click();
    await expect(page.getByText("Set targets")).toBeVisible();
    await expect(page.locator(".entry")).toContainText("145 kcal");
    await other.getByText("Refresh").click();
    await expect(other.getByText("Set targets")).toBeVisible();
  } finally {
    await other.close();
  }
});

test("copy history survives reload and detects remote additions and undo", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const date = "2026-03-07";
  await page.goto("/");
  await page.getByLabel("Ledger date").fill(date);
  await page.getByText("Manual food").click();
  for (const [name, value] of Object.entries({
    "Food name": "Export oats",
    "Serving size": "45",
    "Calories (kcal)": "180",
    "Protein (g)": "5",
    "Carbs (g)": "30",
    "Fat (g)": "4",
  }))
    await page.getByLabel(name, { exact: true }).fill(value);
  await page.getByText("Log item").click();
  await expect(page.locator(".entry")).toHaveCount(1);
  await page.getByText("Copy day").click();
  await expect(page.getByText("Day copied")).toBeVisible();
  await page.reload();
  await page.getByLabel("Ledger date").fill(date);
  await expect(page.locator(".entry")).toHaveCount(1);
  const other = await browser.newPage({ baseURL });
  try {
    await other.goto("/");
    await other.getByLabel("Ledger date").fill(date);
    await other
      .getByRole("button", { name: "Repeat Export oats, 45 g" })
      .click();
    await expect(other.locator(".entry")).toHaveCount(2);
    await page.bringToFront();
    await page.getByText("Copy new entries").click();
    await expect(page.getByText("New entries copied")).toBeVisible();
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    const text = await clipboard();
    expect(text.match(/Export oats/g)).toHaveLength(1);
    expect(text).toContain("| Subtotal | | 180 | 5.0 | 30.0 | 4.0 | |");
    await page.getByText("Copy new entries").click();
    await expect(page.getByText("No new entries to copy.")).toBeVisible();
    expect(await clipboard()).toBe(text);
    await other.getByText("Undo repeat").click();
    await expect(other.locator(".entry")).toHaveCount(1);
    await page.bringToFront();
    await page.getByText("Copy new entries").click();
    await expect(page.getByText(/A copied entry changed/)).toBeVisible();
    expect(await clipboard()).toBe(text);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  } finally {
    await other.close();
  }
});

test("manual confirmation cannot overwrite a newer copy in another tab", async ({
  page,
  context,
}) => {
  await context.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", { value: undefined }),
  );
  const other = await context.newPage();
  const date = "2026-03-09";
  for (const tab of [page, other]) {
    await tab.goto("/");
    await tab.getByLabel("Ledger date").fill(date);
    await expect(tab.getByText("No food logged yet.")).toBeVisible();
  }
  await page.getByText("Copy day").click();
  await expect(page.getByText("I copied it")).toBeVisible();
  await other.getByText("Manual food").click();
  for (const [name, value] of Object.entries({
    "Food name": "Tab oats",
    "Serving size": "45",
    "Calories (kcal)": "180",
    "Protein (g)": "5",
    "Carbs (g)": "30",
    "Fat (g)": "4",
  }))
    await other.getByLabel(name, { exact: true }).fill(value);
  await other.getByText("Log item").click();
  await expect(other.locator(".entry")).toHaveCount(1);
  await other.getByText("Copy day").click();
  await other.getByText("I copied it").click();
  await expect(other.getByText("Day copied", { exact: true })).toBeVisible();
  await page.getByText("I copied it").click();
  await expect(page.getByText(/Copy history changed/)).toBeVisible();
  await page.getByText("Copy new entries").click();
  await expect(page.getByText("No new entries to copy.")).toBeVisible();
});

test("a restored ledger pauses the old tab and starts fresh copy history", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-write"]);
  await page.goto("/");
  await page.getByText("Copy day").click();
  await expect(page.getByText("Day copied", { exact: true })).toBeVisible();
  await page.route("**/api/**", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "x-macroscan-generation": "1234" },
    });
  });
  await page.getByText("Refresh", { exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Ledger restored" }),
  ).toBeVisible();
  await page.getByText("Reload ledger").click();
  await page.getByText("Copy new entries").click();
  await expect(page.getByText(/Use Copy day first/)).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
});

test("food search offers choices and imports only the selected label", async ({
  page,
}) => {
  await page.goto("/");
  const input = page.getByLabel("Food or brand name");
  const submit = page.getByRole("button", { name: "Search", exact: true });
  await page.route("**/api/search", (route) => {
    const { query } = route.request().postDataJSON();
    if (query === "offline") return route.abort();
    return route.fulfill({
      json: {
        items:
          query === "drink"
            ? [
                {
                  code: "5449000000996",
                  name: "Canned drink",
                  brand: "Example",
                },
              ]
            : [],
      },
    });
  });
  for (const query of ["offline", "missing", "drink"]) {
    await input.fill(query);
    await submit.click();
    if (query !== "drink") {
      await expect(
        page.getByText(
          query === "offline" ? /Search unavailable/ : /No matches/,
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Manual food" }),
      ).toBeEnabled();
    }
  }
  await expect(page.getByLabel("Food name", { exact: true })).toHaveCount(0);
  const match = page.getByRole("button", { name: /Canned drink/ });
  await page.route("**/api/lookup", (route) => route.abort(), { times: 1 });
  await match.press("Enter");
  await expect(page.getByText(/Cannot reach the lookup/)).toBeFocused();
  await submit.click();
  await match.press("Enter");
  await expect(page.getByLabel("Food name", { exact: true })).toBeFocused();
  await expect(page.getByLabel("Food name", { exact: true })).toHaveValue(
    "Drink",
  );
  await expect(page.getByLabel("Protein (g)", { exact: true })).toHaveValue(
    "0",
  );
  await expect(page.locator(".entry")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("generic food selection uses household weights and preserves USDA credit", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Ledger date").fill("2026-11-09");
  await page.getByRole("combobox", { name: "Search in" }).selectOption("usda");
  await page.getByLabel("Generic food name").fill("bananas");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: /Banana, raw/ }).click();
  await expect(page.getByLabel("Calories (kcal)", { exact: true })).toHaveValue(
    "97",
  );
  await page.getByRole("button", { name: "1 banana · 126 g" }).click();
  await page.getByLabel("Serving size", { exact: true }).fill("50");
  await page.getByText("2×", { exact: true }).click();
  await expect(page.getByLabel("Quantity")).toHaveValue("252");
  await page.getByLabel("Serving size", { exact: true }).fill("100");
  await page.getByText("2×", { exact: true }).click();
  await expect(page.getByLabel("Quantity")).toHaveValue("252");
  await page.getByText("Log item").click();
  const entry = page.locator(".entry");
  await expect(entry).toContainText("244 kcal");
  await expect(entry).toContainText("USDA FoodData Central");
  await page.getByRole("button", { name: /Repeat Banana, raw/ }).click();
  await expect(entry).toHaveCount(2);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("a branded barcode requires a choice and keeps USDA attribution after confirmation", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  const day = new Date(Date.UTC(2026, 10, 14 + testInfo.repeatEachIndex))
    .toISOString()
    .slice(0, 10);
  await page.getByLabel("Ledger date").fill(day);
  await page.getByLabel("Barcode number").fill("041303001233");
  await page.getByText("Look up").click();
  await expect(page.getByText(/Multiple records match/)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await expect(page.getByLabel("Food name", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /Herb crackers .*fdc:502/ }).click();
  await expect(page.getByLabel("Food name", { exact: true })).toHaveValue(
    "Herb crackers",
  );
  await expect(page.getByLabel("Serving size", { exact: true })).toHaveValue(
    "30",
  );
  await page.getByLabel("I checked the package label").check();
  await page.getByText("2×", { exact: true }).click();
  await page.getByText("Log item").click();
  const entry = page.locator(".entry");
  await expect(entry).toContainText("USDA FoodData Central · Label confirmed");
  await expect(entry).toContainText("60 g");
  await expect(entry).toContainText("240 kcal");
});

test("a manual UPC-E label is available by UPC-A in a fresh browser and offline in the original tab", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.goto("/");
  await page.getByLabel("Ledger date").fill("2026-11-27");
  const code = page.getByLabel("Barcode number");
  await code.fill("04252614");
  await page.getByLabel("Barcode format").selectOption("UPC_E");
  await page.getByText("Look up").click();
  await page.getByRole("button", { name: "Enter label for 04252614" }).click();
  for (const [field, value] of Object.entries({
    "Food name": "Manual rye",
    "Serving size": "40",
    "Calories (kcal)": "90",
    "Protein (g)": "3",
    "Carbs (g)": "18",
    "Fat (g)": "1",
  }))
    await page.getByLabel(field, { exact: true }).fill(value);
  await page.getByLabel("I checked the package label").check();
  await page.getByText("Log item").click();
  await expect(page.locator(".entry")).toContainText(
    "Manual · Label confirmed",
  );
  const other = await browser.newPage({ baseURL });
  try {
    await other.goto("/");
    await other.getByLabel("Barcode number").fill("042100005264");
    await other.getByText("Look up").click();
    await expect(other.getByLabel("Food name", { exact: true })).toHaveValue(
      "Manual rye",
    );
    await expect(other.getByLabel("I checked the package label")).toBeChecked();
  } finally {
    await other.close();
  }
  await page.reload();
  await page.getByLabel("Ledger date").fill("2026-11-27");
  await expect(page.locator(".entry")).toHaveCount(1);
  await page.context().setOffline(true);
  await code.fill("042100005264");
  await page.getByText("Look up").click();
  await expect(page.getByText(/Offline · showing/)).toBeVisible();
  await expect(page.getByLabel("Calories (kcal)", { exact: true })).toHaveValue(
    "90",
  );
  await page.getByText("Log item").click();
  await expect(page.getByText("Pending · not sent")).toBeVisible();
  await expect(page.locator(".entry")).toHaveCount(2);
  await page.context().setOffline(false);
  await expect(page.getByText("Copy day")).toBeEnabled();
  await expect(page.locator(".entry")).toHaveCount(2);
  await expect(page.locator(".entry").last()).toContainText(
    "Manual · Label confirmed",
  );
});

test("refresh compares a corrected label without silently replacing it", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Ledger date").fill("2026-11-28");
  const code = page.getByLabel("Barcode number");
  await code.fill("5449000000996");
  await page.getByText("Look up").click();
  const calories = page.getByLabel("Calories (kcal)", { exact: true });
  await calories.fill("50");
  await page.getByLabel("I checked the package label").check();
  await page.getByText("Log item").click();
  await expect(page.locator(".entry")).toContainText(
    "Manual (edited from OFF)",
  );
  await page.reload();
  await code.fill("5449000000996");
  await page.getByText("Look up").click();
  await expect(calories).toHaveValue("50");
  await page.getByText("Refresh product").click();
  await expect(
    page.getByRole("button", { name: /Saved label.*50 kcal/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Catalog.*44 kcal/ }).click();
  await expect(calories).toHaveValue("44");
  await page.reload();
  await code.fill("5449000000996");
  await page.getByText("Look up").click();
  await expect(calories).toHaveValue("50");
});

test("a saved label can be reused at once and survives a stopped or silent host", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Ledger date").fill("2026-11-29");
  const code = page.getByLabel("Barcode number");
  const calories = page.getByLabel("Calories (kcal)", { exact: true });
  await code.fill("036000291452");
  await page.getByText("Look up").click();
  await page
    .getByRole("button", { name: "Enter label for 036000291452" })
    .click();
  for (const [field, value] of Object.entries({
    "Food name": "Oat bar",
    "Serving size": "40",
    "Calories (kcal)": "90",
    "Protein (g)": "3",
    "Carbs (g)": "18",
    "Fat (g)": "1",
  }))
    await page.getByLabel(field, { exact: true }).fill(value);
  await page.getByText("Log item").click();
  await expect(page.locator(".entry")).toHaveCount(1);
  // The saved product must not reopen the form on its own.
  await expect(calories).toBeHidden();

  for (const [count, kcal] of [
    [2, "95"],
    [3, "97"],
  ] as const) {
    await page.getByText("Manual food", { exact: true }).click();
    await page
      .getByRole("button", { name: "Replace form with Oat bar" })
      .click();
    await page.getByRole("button", { name: "Discard edits" }).click();
    await expect(calories).toHaveValue(count === 2 ? "90" : "95");
    await calories.fill(kcal);
    await page.getByText("Log item").click();
    await expect(page.locator(".entry")).toHaveCount(count);
  }

  const offline = page.getByText(/Offline · showing/);
  await page.reload();
  await expect(page.getByText("Daily totals")).toBeVisible();
  await page.route("**/api/lookup", (route) =>
    route.fulfill({ status: 502, body: "" }),
  );
  await code.fill("036000291452");
  await page.getByText("Look up").click();
  await expect(offline).toBeVisible();
  await expect(calories).toHaveValue("97");

  await page.unroute("**/api/lookup");
  await page.route("**/api/lookup", () => undefined);
  await page.getByText("Look up").click();
  await expect(offline).toBeHidden();
  await expect(offline).toBeVisible({ timeout: 7000 });
});

test("offline launch, multiple pending portions, cancellation and reconnect", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  const date = page.getByLabel("Ledger date");
  await date.fill("2026-07-08");
  await expect(page.getByText("No food logged yet.")).toBeVisible();
  await page.getByText("Manual food").click();
  for (const [label, value] of Object.entries({
    "Food name": "Offline pear",
    "Serving size": "100",
    "Calories (kcal)": "56",
    "Protein (g)": "1",
    "Carbs (g)": "13",
    "Fat (g)": "0",
  }))
    await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByText("Log item").click();
  const repeat = page.getByRole("button", { name: /Repeat Offline pear/ });
  await expect(repeat).toBeVisible();
  const assets = await page.evaluate(async () => {
    const paths = await Promise.all(
      (await caches.keys()).map(async (key) =>
        (await (await caches.open(key)).keys()).map(
          (request) => new URL(request.url).pathname,
        ),
      ),
    );
    return paths.flat();
  });
  expect(assets.some((path) => path.endsWith(".wasm"))).toBe(true);
  expect(assets.some((path) => path.startsWith("/api/"))).toBe(false);
  await context.setOffline(true);
  await page.reload();
  await date.fill("2026-07-08");
  await expect(page.getByText(/Cached day/)).toBeVisible();
  await repeat.click();
  await expect(page.locator(".entry")).toHaveCount(2);
  await repeat.click();
  await expect(page.locator(".entry")).toHaveCount(3);
  await page.getByText("Cancel unsent entry").first().click();
  await expect(page.locator(".entry")).toHaveCount(2);
  await page.reload();
  await date.fill("2026-07-08");
  await expect(page.locator(".entry")).toHaveCount(2);
  await expect(page.getByText("Copy day")).toBeDisabled();
  await context.setOffline(false);
  await expect(page.getByText("Retry save")).toHaveCount(0);
  await expect(page.getByText("Copy day")).toBeEnabled();
  await page.reload();
  await date.fill("2026-07-08");
  await expect(page.locator(".entry")).toHaveCount(2);
});
