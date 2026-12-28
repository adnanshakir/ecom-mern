import { test, expect } from "@playwright/test";
import { once } from "node:events";
import { createRequire } from "node:module";

const auth = "/api/v1/customers/auth";
const login = "/sign-in?from=%2Faccount%2Fprofile";
const phone = "9876500991";
let api, fixture, db;

test.beforeAll(async ({}, info) => {
  if (info.project.name === "railway") return;
  if (process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_ENVIRONMENT_ID)
    throw new Error("Local fixtures cannot run inside Railway");
  fixture = await import("../server/src/tests/setup.js");
  Object.assign(process.env, {
    APP_ENV: "development", FRONTEND_URL: "http://127.0.0.1:3138",
    BETTER_AUTH_URL: "http://127.0.0.1:3138", TRUSTED_ORIGINS: "",
    COOKIE_SAME_SITE: "lax", RAZORPAY_MODE: "mock", SMS_PROVIDER: "mock",
  });
  await fixture.connectTestDB();
  const requireServer = createRequire(new URL("../server/package.json", import.meta.url));
  db = requireServer("mongoose").connection.db;
  const { default: app } = await import("../server/src/app.js");
  const { createCustomerAuth } = await import("../server/src/config/customerAuth.js");
  await createCustomerAuth();
  api = app.listen(5138, "127.0.0.1");
  await once(api, "listening");
});

test.afterAll(async () => {
  if (api?.listening) await new Promise(resolve => api.close(resolve));
  await fixture?.closeTestDB();
});

async function signedIn(page) {
  return page.evaluate(async path => {
    const response = await fetch(path, { cache: "no-store" });
    if (!response.ok) throw new Error("Session check failed: " + response.status);
    return Boolean((await response.json())?.user?.id);
  }, auth + "/get-session");
}

async function exerciseSession(page, context) {
  await expect(page).toHaveURL(/\/account\/profile\/?(\?.*)?$/, { timeout: 60000 });
  await page.reload();
  expect(await signedIn(page)).toBe(true);
  const tab = await context.newPage();
  await tab.goto("/account/profile");
  await expect(tab).toHaveURL(/\/account\/profile\/?$/);
  expect(await signedIn(tab)).toBe(true);
  await page.setViewportSize({ width: 1366, height: 850 });
  for (const route of ["/cart", "/wishlist"]) {
    const response = await page.goto(route);
    expect(response.ok()).toBe(true);
    await expect(page).toHaveURL(new RegExp(route + "/?$"));
    expect(await signedIn(page)).toBe(true);
  }
  await page.locator('button[aria-label="Customer menu"]:visible').first().hover();
  await page.getByText("Logout", { exact: true }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(new URL("/", page.url()).href);
  await expect.poll(() => signedIn(tab)).toBe(false);
  await tab.close();
}

test("customer OTP, session and logout", async ({ page, context }, info) => {
  if (info.project.name === "railway") {
    await page.goto(login);
    console.log("Enter your number, request the SMS and verify it in this browser within 3 minutes.");
    await page.waitForURL(/\/account\/profile\/?$/, { timeout: 180000 });
    await exerciseSession(page, context);
    return;
  }

  await context.route("**/*", route =>
    new URL(route.request().url()).origin === "http://127.0.0.1:3138"
      ? route.continue() : route.abort()
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(login);
  const input = page.locator("#signin-phone");
  const submit = page.getByRole("button", { name: "Continue", exact: true });
  const otp = page.locator("#signin-otp");
  const verify = page.getByRole("button", { name: "Verify and continue" });
  const count = name => db.collection(name).countDocuments();
  await input.fill("1234567890");
  await submit.click();
  await expect(page.locator("#signin-error")).toBeVisible();
  for (let attempt = 0; attempt < 2; attempt++) {
    await input.fill(phone);
    await submit.click();
    await expect(otp).toBeAttached();
    await expect(page.getByRole("button", { name: /Resend in/ })).toBeDisabled();
    const code = await fixture.getTestPhoneOtp("+91" + phone);
    expect(code).toMatch(/^\d{6}$/);
    if (!attempt) {
      expect(await count("customerUser")).toBe(0);
      await otp.fill(code === "000000" ? "111111" : "000000");
      await verify.click();
      await expect(page.locator("#signin-error")).toBeVisible();
    }
    await otp.fill(code);
    await verify.click();
    await expect(page).toHaveURL(/\/account\/profile\/?$/, { timeout: 60000 });
    for (const name of ["customerUser", "customerprofiles", "customerSession"])
      await expect.poll(() => count(name)).toBe(1);
    await exerciseSession(page, context);
    await expect.poll(() => count("customerSession")).toBe(0);
    if (!attempt) {
      await fixture.elapseSmsCooldown();
      await page.goto(login);
    }
  }
});
