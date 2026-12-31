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
    APP_ENV: "development",
    FRONTEND_URL: "http://127.0.0.1:3138",
    BETTER_AUTH_URL: "http://127.0.0.1:3138",
    TRUSTED_ORIGINS: "",
    COOKIE_SAME_SITE: "lax",
    RAZORPAY_MODE: "mock",
    SMS_PROVIDER: "mock",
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

test.beforeEach(async ({ context }, info) => {
  if (info.project.name === "railway") return;
  // Only the disposable replica set created by setup.js may be cleared.
  if (!db || !api?.listening) throw new Error("Missing local test fixture");
  await fixture.clearTestDB();
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === "http://127.0.0.1:3138"
      ? route.continue()
      : route.abort()
  );
});

test.afterAll(async () => {
  if (api?.listening) await new Promise((resolve) => api.close(resolve));
  await fixture?.closeTestDB();
});

async function signedIn(page) {
  return page.evaluate(async (path) => {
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
    console.log(
      "Enter your number, request the SMS and verify it in this browser within 3 minutes."
    );
    await page.waitForURL(/\/account\/profile\/?$/, { timeout: 180000 });
    await exerciseSession(page, context);
    return;
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(login);
  const input = page.locator("#signin-phone");
  const submit = page.getByRole("button", { name: "Continue", exact: true });
  const otp = page.locator("#signin-otp");
  const verify = page.getByRole("button", { name: "Verify and continue" });
  const count = (name) => db.collection(name).countDocuments();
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

test.describe("isolated storefront", () => {
  test.beforeEach(async ({}, info) => {
    test.skip(info.project.name !== "local", "Never run fixture scenarios on Railway");
  });

  // Exercise the Next rewrite with a real browser-context cookie jar.
  function challenge(request, number) {
    const post = (action, code) =>
      request.post(auth + "/phone-number/" + action, {
        headers: { Origin: "http://127.0.0.1:3138" },
        data: { phoneNumber: number, ...(code ? { code } : {}) },
      });
    return {
      send: () => post("send-otp"),
      verify: (code) => post("verify", code),
      async issue() {
        expect((await post("send-otp")).status()).toBe(200);
        const code = await fixture.getTestPhoneOtp(number);
        expect(code).toMatch(/^\d{6}$/);
        return code;
      },
    };
  }

  async function rejected(response) {
    expect([400, 401, 403]).toContain(response.status());
    expect(response.headers()["set-cookie"]).toBeUndefined();
    expect(await db.collection("customerSession").countDocuments()).toBe(0);
  }

  test("expired code cannot register a customer", async ({ request }) => {
    const otp = challenge(request, "+919876500992");
    const code = await otp.issue();
    const result = await db
      .collection("customerSmsLimits")
      .updateOne(
        { "challenge.codeHash": { $exists: true } },
        { $set: { "challenge.expiresAt": new Date(Date.now() - 1000) } }
      );
    expect(result.modifiedCount).toBe(1);
    await rejected(await otp.verify(code));
    expect(await db.collection("customerUser").countDocuments()).toBe(0);
  });

  test("cooldown, replacement code and replay after logout", async ({ request }) => {
    const otp = challenge(request, "+919876500993");
    const first = await otp.issue();
    const blocked = await otp.send();
    expect(blocked.status()).toBe(429);
    expect(Number(blocked.headers()["retry-after"])).toBeGreaterThan(0);
    await fixture.elapseSmsCooldown();
    const second = await otp.issue();
    expect(second).not.toBe(first);
    await rejected(await otp.verify(first));
    expect((await otp.verify(second)).status()).toBe(200);
    expect(await db.collection("customerSession").countDocuments()).toBe(1);
    const logout = await request.post(auth + "/sign-out", {
      headers: { Origin: "http://127.0.0.1:3138" },
      data: {},
    });
    expect(logout.ok()).toBe(true);
    expect(await db.collection("customerSession").countDocuments()).toBe(0);
    await rejected(await otp.verify(second));
  });

  test("guest items merge once and remain private after logout", async ({ page, context }) => {
    const { default: Category } = await import("../server/src/models/admin/category.model.js");
    const { default: Brand } = await import("../server/src/models/admin/brand.model.js");
    const { default: Product } = await import("../server/src/models/admin/product.model.js");
    const { default: Variant } = await import("../server/src/models/admin/productVariant.model.js");
    const category = await Category.create({ name: "Clothing", slug: "clothing" });
    const brand = await Brand.create({ name: "Sample", slug: "sample" });
    const product = await Product.create({
      name: "Test Shirt",
      slug: "test-shirt",
      category: category._id,
      brand: brand._id,
      status: "active",
    });
    const variant = await Variant.create({
      product: product._id,
      sku: "SHIRT-001",
      price: 299,
      stock: 10,
    });
    const productId = String(product._id);
    const variantId = String(variant._id);
    await page.goto(login);
    await page.locator("#signin-phone").waitFor();
    await page.evaluate(
      ({ productId, variantId }) => {
        localStorage.setItem("ecommerce_guest_cart", JSON.stringify([{ variantId, quantity: 2 }]));
        localStorage.setItem(
          "ecommerce_guest_wishlist",
          JSON.stringify([
            {
              _id: productId,
              name: "Test Shirt",
              slug: "test-shirt",
              images: [],
              variants: [],
            },
          ])
        );
      },
      { productId, variantId }
    );
    await page.reload();
    await page.locator("#signin-phone").fill(phone);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    const input = page.locator("#signin-otp");
    await expect(input).toBeAttached();
    await input.fill(await fixture.getTestPhoneOtp("+91" + phone));
    await page.getByRole("button", { name: "Verify and continue" }).click();
    await expect(page).toHaveURL(/\/account\/profile\/?$/, { timeout: 60000 });

    async function contents() {
      const read = async (path) => {
        const r = await page.request.get("/api/customers/" + path);
        expect(r.ok()).toBe(true);
        return (await r.json()).data;
      };
      return {
        cart: (await read("cart")).items.map((item) => [item.variantId, item.quantity]),
        wishlist: (await read("wishlist")).products.map((item) => item._id),
      };
    }
    const expected = { cart: [[variantId, 2]], wishlist: [productId] };
    await expect.poll(contents).toEqual(expected);
    await expect
      .poll(() =>
        page.evaluate(() =>
          ["ecommerce_guest_cart", "ecommerce_guest_wishlist"].every(
            (key) => JSON.parse(localStorage.getItem(key) || "[]").length === 0
          )
        )
      )
      .toBe(true);
    await exerciseSession(page, context);
    await page.goto("/account/profile");
    await expect(page.getByText("Sign in to view your account", { exact: true })).toBeVisible();
    for (const path of ["cart", "wishlist"])
      expect((await page.request.get("/api/customers/" + path)).status()).toBe(401);
    const other = challenge(page.request, "+919876500994");
    expect((await other.verify(await other.issue())).status()).toBe(200);
    expect(await contents()).toEqual({ cart: [], wishlist: [] });
    await fixture.elapseSmsCooldown();
    const original = challenge(context.request, "+91" + phone);
    const logout = await page.request.post(auth + "/sign-out", {
      headers: { Origin: "http://127.0.0.1:3138" },
      data: {},
    });
    expect(logout.ok()).toBe(true);
    expect((await original.verify(await original.issue())).status()).toBe(200);
    expect(await contents()).toEqual(expected);
  });

  test("mobile product cards align and only the tapped item spins", async ({ page }) => {
    const { default: Category } = await import("../server/src/models/admin/category.model.js");
    const { default: Brand } = await import("../server/src/models/admin/brand.model.js");
    const { default: Product } = await import("../server/src/models/admin/product.model.js");
    const { default: Variant } = await import("../server/src/models/admin/productVariant.model.js");
    const category = await Category.create({ name: "Clothing", slug: "clothing" });
    const brand = await Brand.create({ name: "Sample", slug: "sample" });
    for (const [name, slug, price, salePrice] of [
      ["Compact Sewing Kit", "compact-sewing-kit", 1999, 1349],
      ["Travel Comb", "travel-comb", 699, 199],
    ]) {
      const product = await Product.create({
        name,
        slug,
        category: category._id,
        brand: brand._id,
        status: "active",
      });
      await Variant.create({
        product: product._id,
        sku: slug,
        price,
        salePrice,
        stock: 10,
        minPurchaseQuantity: slug === "travel-comb" ? 3 : 1,
      });
    }
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/");
    const card = (name) =>
      page
        .locator("div.group")
        .filter({
          has: page.getByRole("link", { name, exact: true }),
        })
        .first();
    const kit = card("Compact Sewing Kit");
    const comb = card("Travel Comb");
    const button = (item) => item.locator("button[aria-busy]");
    await expect(button(comb)).toBeVisible();
    await expect(button(kit)).toBeVisible();
    for (const width of [320, 375, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      const a = await button(kit).boundingBox();
      const b = await button(comb).boundingBox();
      expect(Math.abs(a.y - b.y)).toBeLessThan(1);
      expect(Math.abs(a.height - b.height)).toBeLessThan(1);
      expect(
        Math.abs((await kit.boundingBox()).height - (await comb.boundingBox()).height)
      ).toBeLessThan(1);
    }
    let release;
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    await page.route("**/api/customers/cart/quote", async (route) => {
      await hold;
      await route.continue();
    });
    try {
      await expect(button(comb)).toHaveText(/Add 3 to Cart/i);
      await button(comb).click();
      await expect(button(comb)).toBeDisabled();
      await expect(button(comb).locator(".animate-spin")).toHaveCount(1);
      await expect(button(kit)).toBeEnabled();
      await expect(button(kit)).toHaveText(/Add to Cart/i);
    } finally {
      release();
    }
    await expect(button(comb)).toHaveText(/In Cart/i);
    const saved = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("ecommerce_guest_cart"))
    );
    expect(saved).toMatchObject([{ quantity: 3 }]);
    await expect(button(kit)).toBeEnabled();
  });
});
