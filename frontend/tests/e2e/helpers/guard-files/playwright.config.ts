import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "*.guard.ts",
  workers: 1,
  retries: 0,
  use: { ...devices["Desktop Chrome"], baseURL: "http://guard.test" },
});
