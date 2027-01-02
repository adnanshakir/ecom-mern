import { test, expect, payload } from "./fixtures.mjs";
import { book, customerPage, paymentOrders, reachDelivery, scan, shipping } from "./workflows.mjs";

const istDate = (days = 0) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", dateStyle: "short" }).format(
    new Date(Date.now() + days * 86_400_000)
  );

test("NDR reattempt acknowledges corrected details while tracking remains at the failed attempt", async ({
  page,
  shop,
}) => {
  const customer = await shop.customer("A", page.request);
  const admin = await shop.operator();
  const { orderId } = await shop.createOrder(customer);
  const path = shipping + "/" + orderId;
  await book(admin, orderId);
  await reachDelivery(admin, orderId);
  await scan(admin, orderId, "delivery_failed", { reason: "Incorrect address" });
  const queue = await payload(await admin("GET", shipping + "/ndr?status=open"), 200);
  expect(queue.records).toHaveLength(1);
  const attemptId = queue.records[0]._id;
  const reattempt = (overrides = {}) =>
    admin("POST", path + "/ndr/reattempt", {
      attemptId,
      reattemptDate: istDate(1),
      phone: "+919876500702",
      address: "Corrected address near Station Road",
      addressType: "work",
      ...overrides,
    });
  expect((await reattempt({ reattemptDate: "2000-01-01" })).status()).toBe(400);
  expect((await reattempt({ phone: "02012345678" })).status()).toBe(400);
  const attempts = await Promise.all([reattempt(), reattempt()]);
  expect(attempts.map((response) => response.status()).sort()).toEqual([200, 409]);
  expect(
    await payload(
      attempts.find((response) => response.ok()),
      200
    )
  ).toMatchObject({
    status: "reattempt_accepted",
    action: { outcome: "accepted" },
  });
  expect(await shop.Shipment.findById(orderId).lean()).toMatchObject({
    status: "delivery_failed",
    resolutionStatus: "reattempt_accepted",
  });
  expect(await shop.Order.findById(orderId).lean()).toMatchObject({
    shippingAddress: { line1: "Market Road" },
  });
  await page.goto(customerPage(orderId));
  await expect(page.getByText("Another delivery attempt has been requested.")).toBeVisible();
  await scan(admin, orderId, "out_for_delivery");
  await scan(admin, orderId, "delivered");
  await page.reload();
  await expect(
    page
      .getByRole("list", { name: "Delivery milestones" })
      .getByRole("listitem")
      .filter({ hasText: "Delivered" })
      .getByLabel("Completed")
  ).toBeVisible();
  expect(await shop.stock()).toBe(10);
});

test("warehouse inspection restores only sellable units from a multi-variant prepaid return", async ({
  shop,
}) => {
  const customer = await shop.customer();
  const admin = await shop.operator();
  for (const [variant, quantity] of [
    [shop.variants[0], 2],
    [shop.variants[1], 1],
  ]) {
    expect(
      (
        await customer.call("POST", "/customers/cart/items", { variantId: variant.id, quantity })
      ).ok()
    ).toBe(true);
  }
  const quote = await shop.quote(customer);
  const { orderId, razorpayOrderId } = await payload(
    await customer.call("POST", paymentOrders, {
      addressId: customer.addressId,
      paymentMethod: "prepaid",
      quoteId: quote.pricing.quoteId,
    }),
    201
  );
  await shop.captureOrder(razorpayOrderId);
  await book(admin, orderId);
  await reachDelivery(admin, orderId);
  for (const status of ["rto_initiated", "rto_in_transit", "rto_delivered"]) {
    await scan(admin, orderId, status);
    expect(await shop.stock()).toBe(10);
    expect(await shop.stock(shop.variants[1])).toBe(7);
    expect(await shop.Movement.countDocuments({ order: orderId, type: "return" })).toBe(0);
  }
  const order = await shop.Order.findById(orderId).lean();
  const items = order.items.map((item, index) => ({
    index,
    ...(item.quantity === 2
      ? { received: 2, restockable: 1, damaged: 1, missing: 0 }
      : { received: 0, restockable: 0, damaged: 0, missing: 1 }),
  }));
  const path = `${shipping}/${orderId}/rto/receive`;
  const notes = "One sellable, one damaged, one missing";
  expect(
    (
      await admin("POST", path, {
        confirmed: true,
        items: [{ ...items[0], restockable: 99 }, items[1]],
      })
    ).status()
  ).toBe(400);
  const receipts = await Promise.all([
    admin("POST", path, { confirmed: true, items, notes }),
    admin("POST", path, { confirmed: true, items, notes }),
  ]);
  const committed = await payload(receipts[0], 200);
  expect(await payload(receipts[1], 200)).toEqual(committed);
  expect(committed).toMatchObject({ notes, admin: expect.any(String), at: expect.any(String) });
  expect(await shop.stock()).toBe(11);
  expect(await shop.stock(shop.variants[1])).toBe(7);
  expect(await shop.Movement.countDocuments({ order: orderId, type: "return" })).toBe(1);
  const visible = await payload(await customer.call("GET", paymentOrders + "/" + orderId), 200);
  expect(visible).toMatchObject({ shipmentStatus: "return_received" });
});
