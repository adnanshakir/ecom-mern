import { randomUUID } from "node:crypto";
import { test, expect, payload } from "./fixtures.mjs";
import {
  book,
  customerPage,
  noPageOverflow,
  reachDelivery,
  scan,
  signInAdmin,
} from "./workflows.mjs";

const customerReturns = "/customers/returns";
const date = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", dateStyle: "short" }).format(
    new Date()
  );

test("customer requests a partial return and admin updates the reverse pickup", async ({
  page,
  shop,
}) => {
  await shop.products[0].updateOne({ returnPolicy: { mode: "inherit" } });
  const customer = await shop.customer("A", page.request);
  const other = await shop.customer("B");
  const admin = await shop.operator();
  const { orderId } = await shop.createOrder(customer);
  await book(admin, orderId);
  await reachDelivery(admin, orderId);
  await scan(admin, orderId, "delivered");

  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(customerPage(orderId));
  await page.getByRole("button", { name: "Return item", exact: true }).click();
  await page.getByLabel("Quantity").fill("1");
  await page.getByRole("combobox", { name: "Reason", exact: true }).selectOption("defective");
  await page.getByLabel("Comments (optional)").fill("The seam is loose.");
  await page.getByRole("button", { name: "Review request" }).click();
  await expect(page.getByText("Estimated merchandise refund")).toBeVisible();
  await page.getByRole("button", { name: "Submit request" }).click();
  const number = page.getByText(/^RET-[A-F0-9]+$/);
  await expect(number).toBeVisible();
  await noPageOverflow(page);
  const [record] = (
    await payload(await customer.call("GET", customerReturns + "?orderId=" + orderId), 200)
  ).records;
  expect(record.quantity).toBe(1);
  expect((await other.call("GET", customerReturns + "/" + record._id)).status()).toBe(404);

  await signInAdmin(page, shop.accounts.admin, "/admin/returns");
  await page.getByRole("button", { name: record.number }).click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("combobox", { name: "Action", exact: true }).selectOption("approve");
  await drawer.getByRole("button", { name: "Approve request", exact: true }).click();
  await page.getByRole("button", { name: "Confirm approve request" }).click();
  await expect(drawer.getByText("approved", { exact: true })).toBeVisible();
  await drawer
    .getByRole("combobox", { name: "Action", exact: true })
    .selectOption("schedule_pickup");
  await drawer.getByLabel("Pickup date").fill(date());
  await drawer.getByRole("button", { name: "Schedule pickup", exact: true }).click();
  await page.getByRole("button", { name: "Confirm schedule pickup" }).click();
  await expect(drawer.getByText("pickup scheduled", { exact: true })).toBeVisible();

  await shop.restartListener();
  const restartedAdmin = await shop.operator();
  const actionPath = "/returns/" + record._id + "/actions";
  const track = await payload(
    await customer.call("GET", customerReturns + "/" + record._id + "/tracking"),
    200
  );
  const event = {
    key: randomUUID(),
    action: "carrier_event",
    reference: track.reverse.awb,
    leg: "reverse",
    outcome: "received_at_warehouse",
    occurredAt: new Date().toISOString(),
  };
  for (let i = 0; i < 2; i++) {
    const scan = await payload(await restartedAdmin("POST", actionPath, event), 200);
    expect(scan.status).toBe("received_at_warehouse");
  }
  const received = await payload(
    await restartedAdmin("POST", actionPath, {
      key: randomUUID(),
      action: "receive",
      quantity: 1,
      confirmed: true,
    }),
    200
  );
  expect(received.received).toBe(1);
  const inspected = await payload(
    await restartedAdmin("POST", actionPath, {
      key: randomUUID(),
      action: "inspect",
      quantity: 1,
      confirmed: true,
      condition: "sellable",
      reason: "Fixture inspection",
    }),
    200
  );
  expect(inspected.status).toBe("inspection_passed");
  const visible = await payload(
    await customer.call("GET", customerReturns + "/" + record._id),
    200
  );
  expect(visible).toMatchObject({ status: "inspection_passed", estimatePaise: 45000 });
  expect(JSON.stringify(visible)).not.toContain("Fixture inspection");
  expect(await shop.stock()).toBe(11);
});
