import { defineConfig } from "@playwright/test";
const baseURL = "http://127.0.0.1:3187";
export default defineConfig({
  testDir: "tests",
  timeout: 12000,
  use: {
    baseURL,
    viewport: { width: 390, height: 844 },
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
  webServer: {
    command: "node tests/server.ts",
    env: { LEDGER_PATH: ":memory:", PORT: "3187", APP_ORIGIN: baseURL },
    url: baseURL,
  },
});
