import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "test/e2e",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:3001",
    channel: "chrome", // Uses the installed browser.
    screenshot: "only-on-failure",
  },
});
