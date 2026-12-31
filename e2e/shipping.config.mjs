import { defineConfig } from "@playwright/test";
import {
  assertSafeEnvironment,
  backend,
  manualAdmin,
  storefront,
} from "./shipping/environment.mjs";

assertSafeEnvironment();

export default defineConfig({
  testDir: "./shipping",
  testMatch: manualAdmin ? "manual-admin.mjs" : "**/*.spec.mjs",
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  outputDir: manualAdmin ? "manual-admin-results" : "shipping-test-results",
  reporter: [
    ["list"],
    [
      "html",
      {
        open: "never",
        outputFolder: manualAdmin ? "manual-admin-report" : "shipping-report",
      },
    ],
  ],
  use: {
    baseURL: storefront,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    serviceWorkers: "block",
  },
  webServer: {
    command: "node node_modules/next/dist/bin/next dev -H 127.0.0.1 -p " + new URL(storefront).port,
    cwd: "../client",
    env: {
      FIBIO_E2E: manualAdmin ? "manual" : "1",
      NODE_ENV: "development",
      APP_ENV: "development",
      NEXT_PUBLIC_API_URL: "/api",
      NEXT_PUBLIC_SITE_URL: storefront,
      SERVER_API_URL: backend,
      NEXT_TELEMETRY_DISABLED: "1",
    },
    url: storefront + "/sign-in",
    timeout: 120_000,
    reuseExistingServer: false,
    stderr: "pipe",
  },
});
