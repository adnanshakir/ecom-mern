import { readFile } from "node:fs/promises";
import { test, expect, payload } from "./fixtures.mjs";
import {
  adminPage,
  book,
  customerPage,
  noPageOverflow,
  paymentOrders,
  scan,
  shipping,
  signInAdmin,
  stages,
} from "./workflows.mjs";

test(
  "admin books a COD order, copies the AWB and downloads the correct shipment documents",
  {
    tag: "@smoke",
  },
  async ({ page, context, shop }) => {
    const customer = await shop.customer();
    const { orderId } = await shop.createOrder(customer);
    const path = adminPage(orderId);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 1366, height: 850 });
    await signInAdmin(page, shop.accounts.admin, path);
    await expect(page.getByText("Mock Mumbai warehouse")).toBeVisible();
    await expect(page.getByText("0.8 kg", { exact: false })).toBeVisible();
    await expect(page.getByText("Mock Surface", { exact: false })).toBeVisible();
    const bookButton = page.getByRole("button", { name: "Book shipment", exact: true });
    const response = page.waitForResponse((response) =>
      response.url().endsWith("/api/shipping/create")
    );
    await bookButton.click();
    const shipment = await payload(await response, 201);
    await expect(bookButton).toHaveCount(0);
    expect(shipment.awb).toMatch(/^MOCK/);
    expect(await shop.Shipment.findById(orderId).lean()).toMatchObject({
      awb: shipment.awb,
      courier: "Mock Surface",
      status: "created",
    });

    const copy = page.getByRole("button", { name: "Copy AWB", exact: true });
    const copyTip = page.getByRole("tooltip").filter({ hasText: "Copy AWB" });
    expect(await copy.boundingBox()).toMatchObject({ width: 32, height: 32 });
    await page.clock.install();
    await copy.hover();
    await expect(copyTip).toBeVisible();
    // Advance the page clock while the pointer remains on the trigger.
    await page.clock.runFor(1000);
    await expect(copyTip).toBeVisible();
    await expect(copyTip).toHaveCSS("opacity", "1");
    await copy.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(shipment.awb);
    await page.mouse.move(0, 0);
    await expect(copyTip).toBeHidden();

    const order = await shop.Order.findById(orderId).lean();
    for (const [kind, name, marker] of [
      ["label", "Download shipping label", "MOCK SHIPPING LABEL"],
      ["invoice", "Download invoice", "MOCK SAMPLE INVOICE"],
      ["manifest", "Download manifest", "MOCK SAMPLE MANIFEST"],
    ]) {
      const event = page.waitForEvent("download");
      await page.getByRole("button", { name, exact: true }).click();
      const download = await event;
      expect(download.suggestedFilename()).toBe(`${kind}-${orderId}.txt`);
      const contents = await readFile(await download.path(), "utf8");
      expect(contents).toContain(marker);
      expect(contents).toContain("AWB " + shipment.awb);
      if (kind !== "label") expect(contents).toContain(order.orderNumber);
    }
    await page.getByRole("button", { name: "Synchronize shipment" }).click();
    await expect(page.getByText("Shipment synchronized.")).toBeVisible();
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: 850 });
      await noPageOverflow(page);
      await expect(copy).toBeVisible();
      await expect(page.getByRole("list", { name: "Delivery milestones" })).toBeVisible();
      const switchToLight = page.getByRole("button", { name: "Switch to light mode" });
      await expect(switchToLight).toHaveCount(1);
      await switchToLight.click();
      await expect(page.locator("html")).toHaveClass(/\blight\b/);
      await noPageOverflow(page);
      await expect(copy).toBeVisible();
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    }
  }
);

test("carrier stages persist in admin and customer records and in the refreshed tracking UI", async ({
  page,
  shop,
}) => {
  const customer = await shop.customer("A", page.request);
  const admin = await shop.operator();
  const { orderId } = await shop.createOrder(customer);
  await book(admin, orderId);
  await page.setViewportSize({ width: 768, height: 850 });
  for (const [status, expected, label] of stages) {
    await scan(admin, orderId, status);
    const shipment = await shop.Shipment.findById(orderId).lean();
    expect(shipment.status).toBe(status);
    expect(shipment.history.at(-1)).toMatchObject({ status, at: expect.any(String) });
    for (const [call, base] of [
      [customer.call, paymentOrders],
      [admin, "/orders"],
    ]) {
      expect(await payload(await call("GET", base + "/" + orderId), 200)).toMatchObject({
        orderStatus: expected,
        payment: { status: "pending" },
      });
    }
    const url = customerPage(orderId);
    if (page.url().endsWith(url)) await page.reload();
    else await page.goto(url);
    await page.getByRole("button", { name: "View tracking history" }).click();
    const event = page
      .getByRole("list", { name: "Carrier tracking events" })
      .getByRole("listitem")
      .filter({ hasText: label });
    await expect(event).toBeVisible();
    await expect(event.locator("time")).toHaveAttribute("datetime", shipment.history.at(-1).at);
    await noPageOverflow(page);
    expect(await shop.stock()).toBe(10);
    if (expected !== "packed") {
      await expect(page.getByRole("button", { name: "Cancel order", exact: true })).toHaveCount(0);
    }
  }
  expect(
    (await admin("PATCH", `${shipping}/mock/${orderId}/status`, { status: "in_transit" })).status()
  ).toBe(409);
  expect(
    (await admin("PATCH", `${shipping}/mock/${orderId}/status`, { status: "delivered" })).status()
  ).toBe(409);
  const final = await payload(await admin("POST", `${shipping}/${orderId}/sync`), 200);
  expect(final.status).toBe("delivered");
  expect(final.history).toHaveLength(6);
});

test("two shoppers and staff cannot read or mutate another role's shipping resources", async ({
  page,
  shop,
}) => {
  const owner = await shop.customer();
  const other = await shop.customer("B", page.request);
  const admin = await shop.operator();
  const staff = await shop.operator("staff");
  const anonymous = await shop.anonymous();
  const { orderId } = await shop.createOrder(owner);
  await book(admin, orderId);
  for (const path of [
    paymentOrders + "/" + orderId,
    `${shipping}/${orderId}/track`,
    `${shipping}/${orderId}/invoice?download=1`,
  ]) {
    expect((await other.call("GET", path)).status()).toBe(404);
    expect((await anonymous("GET", path)).status()).toBe(401);
  }
  expect((await staff("POST", shipping + "/create", { orderId })).status()).toBe(403);
  expect(
    (await staff("POST", `${shipping}/${orderId}/rto/refund`, { confirmed: true })).status()
  ).toBe(403);
  expect((await staff("GET", shipping + "/remittances/pending")).status()).toBe(403);
  expect(
    (await staff("PATCH", `${shipping}/mock/${orderId}/status`, { status: "picked_up" })).status()
  ).toBe(403);
  expect(
    (
      await anonymous("PATCH", `${shipping}/mock/${orderId}/status`, { status: "picked_up" })
    ).status()
  ).toBe(401);
  await page.goto(customerPage(orderId));
  await expect(page.getByText(/order not found/i)).toBeVisible();
  for (const path of ["/orders", "/orders/" + orderId, "/order?orderId=" + orderId]) {
    expect((await page.goto(path)).status()).toBe(404);
  }
});
