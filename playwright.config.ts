import { browserOptions } from "./scripts/browser-options.mjs";
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:9443",
    launchOptions: browserOptions(),
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run test:e2e:server",
    url: "http://127.0.0.1:9443/health",
    reuseExistingServer: false,
    timeout: 30_000,
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["iPhone 13"], browserName: "chromium" } },
  ],
});
