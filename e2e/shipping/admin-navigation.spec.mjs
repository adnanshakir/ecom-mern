import { readdirSync } from "node:fs";
import { test, expect } from "./fixtures.mjs";
import { noPageOverflow, signInAdmin } from "./workflows.mjs";

const routes = readdirSync(new URL("../../client/src/app/admin/", import.meta.url), {
  recursive: true,
})
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => /(?:^|\/)page\.[jt]sx?$/.test(file))
  .map((file) => "/admin/" + file.replace(/^\(admin\)\//, "").replace(/\/page\.[^.]+$/, ""))
  .sort();

const widths = [390, 768, 1366, 1920];
const emptyStates = new Map([
  ["/admin/delivery-exceptions", "No matching shipments."],
  ["/admin/remittances", "No matching records."],
  ["/admin/returns", "No requests match these filters."],
]);

async function assertWidths(page) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 950 });
    await noPageOverflow(page);
    const main = page.getByRole("main");
    if (await main.count()) {
      await expect
        .poll(() => main.evaluate((element) => element.scrollWidth - element.clientWidth))
        .toBeLessThanOrEqual(1);
    }
  }
}

test("all registered admin pages render from isolated fixtures", async ({ page, shop }) => {
  test.setTimeout(360_000);
  const { orderId } = await shop.createOrder(await shop.customer());
  const productId = shop.products[0].id;
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/admin/login");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await assertWidths(page);
  await signInAdmin(page, shop.accounts.super_admin, "/admin/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/api/") && response.status() >= 400) {
      errors.push(`${response.status()} ${path}`);
    }
  });
  page.on("requestfailed", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/") && request.failure()?.errorText !== "net::ERR_ABORTED") {
      errors.push(`${request.failure()?.errorText} ${path}`);
    }
  });

  for (const route of routes.filter((path) => path !== "/admin/login")) {
    await test.step(route, async () => {
      const target = route.replace("[id]", route.startsWith("/admin/orders") ? orderId : productId);
      const link = page.locator(`nav a[href="${target}"]`);
      if (await link.count()) {
        await link.click();
      } else {
        expect((await page.goto(target)).ok()).toBe(true);
      }
      await expect.poll(() => new URL(page.url()).pathname).toBe(target);
      await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
      if (emptyStates.has(route))
        await expect(page.getByText(emptyStates.get(route))).toBeVisible();
      await page.waitForLoadState("networkidle");
      for (const theme of ["dark", "light"]) {
        const toggle = page
          .getByRole("button", { name: `Switch to ${theme} mode` })
          .filter({ visible: true });
        if (await toggle.count()) await toggle.click();
        await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`));
        await assertWidths(page);
      }
      expect(errors).toEqual([]);
    });
  }
});

test("deleting the last matching user returns to the previous page", async ({ page, shop }) => {
  await shop.db.collection("users").insertMany([
    {
      name: "Paging fixture older",
      email: "older@shipping.example",
      role: "staff",
      isActive: true,
      createdAt: new Date(0),
    },
    {
      name: "Paging fixture newer",
      email: "newer@shipping.example",
      role: "staff",
      isActive: true,
      createdAt: new Date(1),
    },
  ]);
  await signInAdmin(page, shop.accounts.super_admin, "/admin/users");
  await page.goto("/admin/users?search=Paging+fixture&limit=1&page=2");
  await page.getByRole("button", { name: "Delete Paging fixture older" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).toHaveURL(/[?&]page=1(?:&|$)/);
  await expect(page.getByRole("row", { name: /Paging fixture newer/ })).toBeVisible();
});

test("staff dashboard and navigation avoid admin-only notification and import requests", async ({
  page,
  shop,
}) => {
  const restricted = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      /^\/api\/(?:products\/import|(?:admin\/)?notifications|(?:admin\/)?notification-templates)(?:\/|$)/.test(
        path
      )
    ) {
      restricted.push(path);
    }
  });
  await page.setViewportSize({ width: 1366, height: 950 });
  await signInAdmin(page, shop.accounts.staff, "/admin/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Import History" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Notifications" })).toHaveCount(0);
  for (const route of ["notifications", "csv-import", "users", "returns", "products/new"]) {
    await page.goto(`/admin/${route}`);
    await expect(page).toHaveURL(/\/admin\/dashboard$/);
  }
  expect(restricted).toEqual([]);
  const staff = await shop.operator("staff");
  expect((await staff("GET", "/admin/notifications")).status()).toBe(403);
  expect((await staff("GET", "/products/import")).status()).toBe(403);
});
