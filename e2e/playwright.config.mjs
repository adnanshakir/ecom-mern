import { defineConfig } from "@playwright/test";

const live = process.argv.includes("--project=railway");
if (live && process.env.CI) throw new Error("Railway smoke requires a human at the browser");
const local = "http://127.0.0.1:3138";

export default defineConfig({
  testMatch: "auth.spec.mjs",
  workers: 1,
  retries: 0,
  timeout: live ? 240000 : 180000,
  expect: { timeout: 20000 },
  reporter: live ? "line" : [["list"], ["html", { open: "never" }]],
  projects: [{ name: live ? "railway" : "local" }],
  use: {
    baseURL: live ? "https://www.fibio.in" : local,
    headless: !live && !process.argv.includes("--headed"),
    screenshot: live ? "off" : "only-on-failure",
    video: live ? "off" : "retain-on-failure",
    trace: "off",
  },
  webServer: live
    ? undefined
    : {
        command: "node node_modules/next/dist/bin/next dev -H 127.0.0.1 -p 3138",
        cwd: "../client",
        env: {
          FIBIO_E2E: "auth",
          NODE_ENV: "development",
          APP_ENV: "development",
          NEXT_PUBLIC_API_URL: "/api",
          NEXT_PUBLIC_SITE_URL: local,
          SERVER_API_URL: "http://127.0.0.1:5138",
          NEXT_TELEMETRY_DISABLED: "1",
        },
        url: local + "/sign-in",
        timeout: 180000,
        reuseExistingServer: false,
      },
});
