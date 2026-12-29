import { test, expect, payload } from "./fixtures.mjs";
import { storefront } from "./environment.mjs";
import {
  adminPage,
  book,
  customerPage,
  reachDelivery,
  scan,
  shipping,
  signInAdmin,
} from "./workflows.mjs";

const indiaDate = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    dateStyle: "short",
  }).format(new Date());

async function sendWebhook(request, event) {
  const response = await request.post(storefront + "/api/webhooks/razorpay", {
    ...event,
    maxRedirects: 0,
  });
  expect(response.status()).toBe(204);
}

test("remittance synchronization serializes a date and reclaims an expired lease", async ({
  shop,
}) => {
  const admin = await shop.operator();
  const { mockProvider } = await import("../../server/src/providers/shipping/mock.js");
  const { RemittanceDay } = await import("../../server/src/models/remittance.model.js");
  const date = indiaDate();
  const id = "mock:" + date;
  const sync = () => admin("POST", shipping + "/remittances/sync", { date });
  const original = mockProvider.getRemittances;
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  mockProvider.getRemittances = async (requestedDate) => {
    entered.resolve();
    await release.promise;
    return original(requestedDate);
  };
  const inFlight = sync();
  try {
    await Promise.race([
      entered.promise,
      inFlight.then((response) => {
        throw new Error("Sync ended before the provider call: " + response.status());
      }),
    ]);
    expect((await sync()).status()).toBe(409);
    const lease = await RemittanceDay.findById(id).lean();
    expect(lease.claimUntil.getTime()).toBeGreaterThan(Date.now());
  } finally {
    release.resolve();
    mockProvider.getRemittances = original;
  }
  expect(await payload(await inFlight, 200)).toMatchObject({ summaries: 0, details: 0 });
  await RemittanceDay.updateOne(
    { _id: id },
    { $set: { claim: "interrupted-fixture-worker", claimUntil: new Date(0) } }
  );
  expect(await payload(await sync(), 200)).toMatchObject({ summaries: 0, details: 0 });
  const recovered = await RemittanceDay.findById(id).lean();
  expect(recovered.claim).toBeUndefined();
  expect(recovered.claimUntil).toBeUndefined();
  expect(recovered.lastSyncedAt).toBeInstanceOf(Date);
});

test("COD delivery, collection and remittance reconcile independently and preserve review history", async ({
  shop,
}) => {
  const customer = await shop.customer();
  const admin = await shop.operator();
  const { orderId } = await shop.createOrder(customer);
  const { awb } = await book(admin, orderId);
  await reachDelivery(admin, orderId);
  await scan(admin, orderId, "delivered");
  const date = indiaDate();
  const remittance = shipping + "/remittances";
  const sync = () => admin("POST", remittance + "/sync", { date });
  const details = async (search = "") =>
    (
      await payload(
        await admin("GET", remittance + "/details?" + new URLSearchParams({ date, search })),
        200
      )
    ).records;
  expect(await payload(await sync(), 200)).toMatchObject({ summaries: 0, details: 0 });
  expect(await details()).toEqual([]);
  expect(await shop.Shipment.findById(orderId).lean()).toMatchObject({
    status: "delivered",
  });
  const uncollected = await payload(await admin("GET", remittance + "/pending"), 200);
  expect(uncollected.records).toHaveLength(1);
  expect(uncollected.records[0].awb).toBe(awb);
  await payload(
    await admin("POST", `${shipping}/${orderId}/cod/confirm-collection`, { confirmed: true }),
    200
  );
  await payload(await sync(), 200);
  const [matched] = await details(awb);
  expect(matched.reconciliation).toMatchObject({ status: "reconciled", issues: [] });
  expect(await details("wrong-search")).toEqual([]);
  const unchanged = await details(awb);
  await payload(await sync(), 200);
  expect((await details(awb))[0].evidenceVersion).toBe(unchanged[0].evidenceVersion);

  for (const [scenario, expected] of [
    ["mismatch", "reported_amount_differs_from_expected_cod"],
    ["partial", "reported_amount_differs_from_expected_cod"],
    ["unknown", "unknown_awb"],
    ["duplicate", "duplicate_awb_entry"],
    ["wrong_reference", "order_reference_mismatch"],
    ["multiple", "multiple_summaries"],
    ["deductions", null],
  ]) {
    await payload(await admin("PATCH", shipping + "/mock/remittances", { date, scenario }), 200);
    await payload(await sync(), 200);
    const rows = await details();
    const issues = rows.flatMap((row) => row.reconciliation.issues);
    if (expected) expect(issues).toContain(expected);
    else expect(issues).toEqual([]);
  }

  await payload(
    await admin("PATCH", shipping + "/mock/remittances", { date, scenario: "mismatch" }),
    200
  );
  await payload(await sync(), 200);
  const [current] = await details(awb);
  const note = "Verified discrepancy with fixture carrier";
  const review = (row) =>
    admin("POST", remittance + "/review", {
      id: row._id,
      evidenceVersion: row.evidenceVersion,
      note,
    });
  expect((await review(matched)).status()).toBe(409);
  await payload(await review(current), 200);
  await payload(await sync(), 200);
  const [reviewed] = await details(awb);
  expect(reviewed.reconciliation.review).toMatchObject({ note });
  expect(await shop.Order.findById(orderId).lean()).toMatchObject({
    orderStatus: "delivered",
    payment: { method: "cod", status: "pending" },
  });
});

test("prepaid shipment cancellation preserves payment until a full order cancellation", async ({
  request,
  shop,
}) => {
  const customer = await shop.customer();
  const admin = await shop.operator();
  const { orderId, razorpayOrderId } = await shop.createOrder(customer, {
    paymentMethod: "prepaid",
  });
  const payment = shop.gateway.capture(razorpayOrderId);
  await sendWebhook(request, shop.gateway.webhook("payment.captured", payment));
  const original = await book(admin, orderId);
  expect(await payload(await admin("POST", `${shipping}/${orderId}/cancel`), 200)).toMatchObject({
    status: "cancelled",
  });
  expect(await shop.Order.findById(orderId).lean()).toMatchObject({
    payment: { status: "paid", refundStatus: "none" },
    stockRestored: false,
  });
  expect(shop.gateway.refundRequests).toBe(0);
  expect(await shop.stock()).toBe(10);
  expect((await book(admin, orderId)).awb).not.toBe(original.awb);
  const cancel = () => admin("POST", "/orders/" + orderId + "/cancel");
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await payload(await cancel(), 200)).toMatchObject({ orderStatus: "cancelled" });
  }
  expect(await shop.Order.findById(orderId).lean()).toMatchObject({
    payment: { status: "refunded", refundStatus: "processed", refundAmountPaise: payment.amount },
    stockRestored: true,
  });
  expect(await shop.stock()).toBe(12);
  expect(await shop.Movement.countDocuments({ order: orderId, type: "return" })).toBe(1);
  expect(shop.gateway.refundRequests).toBe(1);
});

test("prepaid checkout requires capture for booking and refunds an inspected return once", async ({
  page,
  shop,
}) => {
  const customer = await shop.customer("A", page.request);
  const admin = await shop.operator();
  const pending = await shop.createOrder(customer, { paymentMethod: "prepaid" });
  const id = pending.orderId;
  expect((await admin("POST", shipping + "/create", { orderId: id })).status()).toBe(409);
  expect(await shop.stock()).toBe(12);
  const payment = shop.gateway.capture(pending.razorpayOrderId);
  const event = shop.gateway.webhook("payment.captured", payment);
  for (let i = 0; i < 2; i++) await sendWebhook(page.request, event);
  expect(await shop.stock()).toBe(10);
  await book(admin, id);
  await reachDelivery(admin, id);
  for (const status of ["rto_initiated", "rto_in_transit", "rto_delivered"])
    await scan(admin, id, status);
  const approve = () => admin("POST", `${shipping}/${id}/rto/refund`, { confirmed: true });
  expect((await approve()).status()).toBe(409);
  expect(shop.gateway.refundRequests).toBe(0);
  await payload(
    await admin("POST", `${shipping}/${id}/rto/receive`, {
      confirmed: true,
      items: [{ index: 0, received: 2, restockable: 2, damaged: 0, missing: 0 }],
    }),
    200
  );
  expect(await shop.stock()).toBe(12);
  expect(shop.gateway.refundRequests).toBe(0);
  expect(await payload(await approve(), 200)).toMatchObject({ status: "processed" });
  expect(await payload(await approve(), 200)).toMatchObject({ status: "processed" });
  expect(shop.gateway.refundRequests).toBe(1);
  const refunded = await shop.Order.findById(id).lean();
  expect(refunded).toMatchObject({
    payment: { status: "refunded", refundStatus: "processed", refundAmountPaise: payment.amount },
    returnRefundApprovedAt: expect.any(Date),
  });
  await sendWebhook(
    page.request,
    shop.gateway.webhook("refund.processed", {
      id: refunded.payment.refundId,
      payment_id: payment.id,
      amount: payment.amount,
      status: "processed",
    })
  );
  expect(await shop.Movement.countDocuments({ order: id, type: "return" })).toBe(1);
  expect(shop.gateway.refundRequests).toBe(1);
  await page.goto(customerPage(id));
  await expect(
    page.getByText("Shipment returned to sender", { exact: true }).first()
  ).toBeVisible();
  await expect(page.getByText(/Razorpay\s+·\s+Refunded/)).toBeVisible();
  await expect(page.getByText(/Refund processed.*₹1,000/)).toBeVisible();
  await signInAdmin(page, shop.accounts.admin, adminPage(id));
  await expect(page.getByText(/Refund processed.*₹1,000/)).toBeVisible();
});
