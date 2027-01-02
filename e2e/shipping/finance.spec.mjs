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

async function sendWebhook(request, event) {
  const response = await request.post(storefront + "/api/webhooks/razorpay", {
    ...event,
    maxRedirects: 0,
  });
  expect(response.status()).toBe(204);
}

test("historical COD totals remain readable and COD operations are unavailable", async ({
  page,
  shop,
}) => {
  const customer = await shop.customer("A", page.request);
  const admin = await shop.operator();
  const { orderId } = await shop.createOrder(customer);
  await shop.Order.updateOne(
    { _id: orderId },
    {
      $set: {
        "payment.method": "cod",
        "payment.status": "pending",
        codConfirmedAt: new Date(),
        codFeePaise: 3000,
      },
    }
  );
  await page.goto(customerPage(orderId));
  await expect(page.getByText(/Cash on Delivery · Pending/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel order", exact: true })).toHaveCount(0);
  expect((await admin("GET", shipping + "/remittances")).status()).toBe(404);
  const rejected = await customer.call("POST", "/customers/payments/orders", {
    addressId: customer.addressId,
    paymentMethod: "cod",
  });
  expect(rejected.status()).toBe(400);
});

test("prepaid shipment cancellation preserves payment until a full order cancellation", async ({
  request,
  shop,
}) => {
  const customer = await shop.customer();
  const admin = await shop.operator();
  const { orderId, razorpayOrderId } = await shop.createOrder(customer, {
    capture: false,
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
  const pending = await shop.createOrder(customer, { capture: false });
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
  await expect(page.getByText("· Refund completed", { exact: true })).toBeVisible();
  await expect(page.getByText("Refund amount", { exact: true }).locator("xpath=../dd")).toHaveText(
    "₹1,000"
  );
  await signInAdmin(page, shop.accounts.admin, adminPage(id));
  await expect(page.getByText("Refund amount", { exact: true }).locator("xpath=../dd")).toHaveText(
    "₹1,000"
  );
});

test("customers can check a delayed refund and only an admin can retry it", async ({
  page,
  shop,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  const customer = await shop.customer("A", page.request);
  const { orderId } = await shop.createOrder(customer);
  shop.gateway.setRefundsFunded(false);
  await page.goto(customerPage(orderId));
  await page.getByRole("button", { name: "Cancel order", exact: true }).click();
  await page.getByRole("button", { name: "Confirm cancel order" }).click();
  await expect(
    page.getByText(
      "Your refund is delayed. No further action is needed from you."
    )
  ).toBeVisible();
  await page.getByRole("button", { name: "Check refund status" }).click();
  await expect(page.getByRole("button", { name: "Check refund status" })).toBeEnabled();
  await expect(page.getByText(/insufficient Razorpay balance/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry refund" })).toHaveCount(0);
  expect(shop.gateway.refundRequests).toBe(1);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await signInAdmin(page, shop.accounts.admin, adminPage(orderId));
  await expect(page.getByText(/Refund failed — insufficient Razorpay balance/)).toBeVisible();
  await page.getByRole("button", { name: "Check refund status" }).click();
  await expect(page.getByRole("button", { name: "Retry refund", exact: true })).toBeEnabled();
  expect(shop.gateway.refundRequests).toBe(1);
  shop.gateway.setRefundsFunded(true);
  await page.getByRole("button", { name: "Retry refund", exact: true }).click();
  await page.getByRole("button", { name: "Confirm retry refund" }).click();
  await expect(page.getByText("· Refund completed", { exact: true })).toBeVisible();
  expect(shop.gateway.refundRequests).toBe(2);
  expect(await shop.Movement.countDocuments({ order: orderId, type: "return" })).toBe(1);
});
