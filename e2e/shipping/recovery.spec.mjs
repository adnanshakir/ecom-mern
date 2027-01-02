import { test, expect, payload } from "./fixtures.mjs";
import { book, paymentOrders, scan, shipping } from "./workflows.mjs";

test("checkout rejects a quote from before an address edit and accepts a fresh price", async ({
  shop,
}) => {
  const customer = await shop.customer();
  const selection = { variantId: shop.variants[0].id, quantity: 2 };
  const original = await shop.quote(customer, "prepaid", selection);
  const profile = await payload(await customer.call("GET", "/customers/profile"), 200);
  const addresses = profile.addresses.map(
    ({ _id, type, fullName, phone, postalCode, line1, city, state, country, isDefault }) => ({
      _id,
      type,
      fullName,
      phone,
      postalCode,
      line1: isDefault ? "Edited Market Road" : line1,
      city,
      state,
      country,
      isDefault,
    })
  );
  const saved = await customer.call("PUT", "/customers/profile", {
    addresses,
    addressVersion: profile.addressVersion,
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const place = (quoteId) =>
    customer.call("POST", paymentOrders, {
      ...selection,
      addressId: customer.addressId,
      quoteId,
      idempotencyKey: "same-checkout",
    });
  expect((await place(original.pricing.quoteId)).status()).toBe(409);
  expect(await shop.Order.countDocuments()).toBe(0);
  expect(await shop.stock()).toBe(12);
  const revised = await shop.quote(customer, "prepaid", selection);
  expect(revised.pricing.quoteId).not.toBe(original.pricing.quoteId);
  expect(revised.pricing.totalPaise).toBe(original.pricing.totalPaise);
  const submissions = await Promise.all([
    place(revised.pricing.quoteId),
    place(revised.pricing.quoteId),
  ]);
  expect(submissions.map((response) => response.status()).sort()).toEqual([200, 201]);
  const ids = await Promise.all(
    submissions.map(async (response) => (await response.json()).data.orderId)
  );
  expect(ids[1]).toBe(ids[0]);
  expect(await shop.Order.findById(ids[0]).lean()).toMatchObject({
    shippingAddress: { line1: "Edited Market Road", postalCode: "400001" },
  });
  const paid = await shop.Order.findById(ids[0]);
  await shop.captureOrder(paid.payment.razorpayOrderId);
  expect(await shop.stock()).toBe(10);
});

test("rejected booking can be retried, pending shipment cancellation survives listener restart and rebooks once", async ({
  shop,
}) => {
  const customer = await shop.customer();
  const admin = await shop.operator();
  const { orderId } = await shop.createOrder(customer);
  const orderPath = shipping + "/" + orderId;
  expect((await admin("POST", shipping + "/create", { orderId, fault: "failure" })).status()).toBe(
    502
  );
  const initial = await book(admin, orderId);
  const initialRecord = await shop.Shipment.findById(orderId).lean();
  expect((await admin("POST", shipping + "/create", { orderId })).status()).toBe(409);
  const control = (data) => admin("PATCH", `${shipping}/mock/${orderId}/status`, data);
  await payload(await control({ cancelOutcome: "pending" }), 200);
  const pending = await payload(await admin("POST", orderPath + "/cancel"), 202);
  expect(pending).toMatchObject({ cancellationPending: true, awb: initial.awb });
  await shop.restartListener();
  expect(await shop.Shipment.findById(orderId).lean()).toMatchObject({ cancellationPending: true });
  expect((await admin("POST", shipping + "/create", { orderId })).status()).toBe(409);
  await scan(admin, orderId, "cancelled");
  const next = await book(admin, orderId);
  const nextRecord = await shop.Shipment.findById(orderId).lean();
  expect(next.awb).not.toBe(initial.awb);
  expect(nextRecord.bookingReference).not.toBe(initialRecord.bookingReference);
  expect(nextRecord).toMatchObject({
    awb: next.awb,
    previousBookings: [
      expect.objectContaining({
        awb: initial.awb,
        bookingReference: initialRecord.bookingReference,
      }),
    ],
  });
  expect(await shop.Order.findById(orderId).lean()).toMatchObject({
    payment: { status: "paid" },
    stockRestored: false,
  });
  expect(await shop.stock()).toBe(10);
  expect(await shop.Movement.countDocuments({ order: orderId, type: "return" })).toBe(0);
});

test("an owned full cancellation restores prepaid inventory once under concurrent requests", async ({
  shop,
}) => {
  const customer = await shop.customer();
  const admin = await shop.operator();
  const { orderId } = await shop.createOrder(customer);
  const attempts = await Promise.all([
    customer.call("POST", paymentOrders + "/" + orderId + "/cancel"),
    admin("POST", "/orders/" + orderId + "/cancel"),
  ]);
  expect(attempts.some((response) => response.status() === 200)).toBe(true);
  for (const response of attempts) {
    expect([200, 202, 409]).toContain(response.status());
    if (response.status() === 202) {
      expect((await response.json()).success).toBe(true);
    }
  }
  await expect
    .poll(async () => (await shop.Order.findById(orderId).lean()).payment.status)
    .toBe("refunded");
  expect(await shop.Order.findById(orderId).lean()).toMatchObject({
    orderStatus: "cancelled",
    stockRestored: true,
  });
  expect(shop.gateway.refundRequests).toBe(1);
  expect(await shop.stock()).toBe(12);
  expect(await shop.Movement.countDocuments({ order: orderId, type: "return" })).toBe(1);
});
