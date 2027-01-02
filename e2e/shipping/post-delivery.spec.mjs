import { randomUUID } from "node:crypto";
import { test, expect, payload } from "./fixtures.mjs";
import { book, customerPage, reachDelivery, scan, signInAdmin } from "./workflows.mjs";

test("requests a full-order return from the storefront and completes inspection and refund", async ({
  page,
  shop,
}) => {
  const customer = await shop.customer("A", page.request);
  const admin = await shop.operator();
  const { orderId } = await shop.createOrder(customer);
  await book(admin, orderId);
  await reachDelivery(admin, orderId);
  await scan(admin, orderId, "delivered");
  await page.goto(customerPage(orderId));
  await expect(page.getByRole("button", { name: "Request full-order return" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Replace item|Exchange item/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Request full-order return" }).click();
  await page.getByRole("combobox", { name: "Reason", exact: true }).selectOption("changed_mind");
  await page.getByRole("button", { name: "Submit return request" }).click();
  await expect(page.getByText("Return request submitted.")).toBeVisible();

  const list = await payload(await admin("GET", "/returns?orderId=" + orderId), 200);
  const id = list.records[0]._id;
  const path = "/returns/" + id + "/actions";
  const act = async (action, fields = {}) =>
    payload(
      await admin("POST", path, {
        key: randomUUID(),
        action,
        ...fields,
      }),
      200
    );
  await act("review");
  await act("approve", { confirmed: true });
  const pickup = await act("schedule_pickup", { confirmed: true, scheduledFor: "2030-01-01" });
  await act("carrier_event", {
    reference: pickup.reverse.awb,
    occurredAt: new Date().toISOString(),
    outcome: "received_at_warehouse",
  });
  await act("receive", { confirmed: true, itemIndex: 0, quantity: 2 });
  await act("inspect", {
    confirmed: true,
    itemIndex: 0,
    quantity: 1,
    condition: "sellable",
    reason: "Saleable unit",
  });
  await act("inspect", {
    confirmed: true,
    itemIndex: 0,
    quantity: 1,
    condition: "damaged",
    reason: "Damaged unit",
  });
  await act("approve_refund", { confirmed: true });
  const refund = (await act("initiate_refund", { confirmed: true })).refund;
  await act("refund_event", {
    reference: refund.id,
    paymentId: refund.paymentId,
    amountPaise: refund.amountPaise,
    occurredAt: new Date().toISOString(),
    outcome: "processed",
  });
  expect((await act("complete")).status).toBe("completed");
  expect(await shop.stock()).toBe(11);
  expect(await shop.Movement.countDocuments({ order: orderId, type: "return" })).toBe(1);

  await page.getByRole("button", { name: "Refresh requests" }).click();
  await expect(page.getByText("completed", { exact: true }).first()).toBeVisible();
  await signInAdmin(page, shop.accounts.admin, "/admin/returns");
  await expect(page.getByRole("heading", { name: "Returns", exact: true })).toBeVisible();
  await page.getByRole("button", { name: list.records[0].number }).click();
  await expect(page.getByText("Full-order return", { exact: true })).toBeVisible();
});
