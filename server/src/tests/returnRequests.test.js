import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import request from "supertest";
import app from "../app.js";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import Product from "../models/admin/product.model.js";
import Variant from "../models/admin/productVariant.model.js";
import Movement from "../models/admin/inventoryMovement.model.js";
import User from "../models/admin/user.model.js";
import ReturnRequest from "../models/returnRequest.model.js";
import { generateAccessToken } from "../utils/token.js";
import {
  inspectEligibility,
  openReturn,
  applyReturnAction,
  returnView,
} from "../services/returnRequests.js";
import { clearTestDB, closeTestDB, connectTestDB } from "./setup.js";
import {
  ithinkReverseBookingRequest,
  ithinkReverseRateRequest,
} from "../providers/shipping/ithink.js";

const objectId = () => new mongoose.Types.ObjectId();
const address = {
  fullName: "Fixture Customer",
  line1: "Market Road",
  city: "Mumbai",
  state: "Maharashtra",
  postalCode: "400001",
  country: "India",
  phone: "+919876500111",
};
let order, variants, customer, actor, admin;
const priorFlag = process.env.POST_DELIVERY_RETURNS_MOCK;
beforeAll(async () => {
  await connectTestDB();
  await ReturnRequest.init();
});
afterAll(async () => {
  if (priorFlag === undefined) delete process.env.POST_DELIVERY_RETURNS_MOCK;
  else process.env.POST_DELIVERY_RETURNS_MOCK = priorFlag;
  await closeTestDB();
});
afterEach(clearTestDB);

beforeEach(async () => {
  process.env.POST_DELIVERY_RETURNS_MOCK = "true";
  const product = await Product.create({ name: "Fixture shirt", slug: "fixture-shirt" });
  variants = await Variant.create(
    ["S", "M"].map((sku) => ({ product: product._id, sku, price: 10, stock: 3 }))
  );
  customer = objectId();
  admin = await User.create({
    name: "Admin",
    email: "returns@test.example",
    password: "Test1234!",
    role: "admin",
  });
  actor = admin.id;
  const deliveredAt = new Date(Date.now() - 1000);
  order = await Order.create({
    customer,
    createdAt: new Date(Date.now() - 3 * 86400_000),
    orderNumber: "ORDER-1",
    orderStatus: "delivered",
    shippingAddress: address,
    stockDeducted: true,
    items: variants.map((variant, index) => ({
      product: product._id,
      variantId: variant._id,
      sku: variant.sku,
      name: product.name,
      quantity: index + 1,
      unitPrice: 10,
      unitPricePaise: 1000,
    })),
    subtotal: 30,
    total: 35,
    totalPaise: 3500,
    shipping: 5,
    shippingPaise: 500,
    payment: {
      method: "razorpay",
      status: "paid",
      gatewayMode: "test",
      paidAt: deliveredAt,
      razorpayPaymentId: "pay_fixture",
    },
  });
  await Shipment.create({
    _id: order._id,
    mode: "mock",
    provider: "mock",
    status: "delivered",
    deliveredAt,
    history: [{ status: "delivered", at: deliveredAt.toISOString() }],
  });
});

const submit = (fields = {}) =>
  openReturn(order._id, customer, { key: randomUUID(), reason: "changed_mind", ...fields });
const action = (entry, name, fields = {}) =>
  applyReturnAction(entry._id, { action: name, key: randomUUID(), ...fields }, actor);
const scan = (entry, outcome, fields = {}) =>
  action(entry, "carrier_event", {
    reference: entry.reverse.awb,
    occurredAt: new Date(),
    outcome,
    ...fields,
  });
async function book(entry) {
  const reviewed = await action(entry, "review");
  const approved = await action(reviewed, "approve");
  return action(approved, "schedule_pickup", { scheduledFor: "2030-01-01" });
}
const submission = (body) =>
  request(app)
    .post("/api/returns/orders/" + order.id)
    .set("Authorization", "Bearer " + generateAccessToken(admin))
    .send(body);
const mutate = (id, body) =>
  request(app)
    .post("/api/returns/" + id + "/actions")
    .set("Authorization", "Bearer " + generateAccessToken(admin))
    .send(body);

test("enforces the two-day delivery window and allows every reason without proof", async () => {
  const eligibility = await inspectEligibility(order._id, customer);
  expect(eligibility).toMatchObject({
    canRequest: true,
    estimatePaise: 3000,
    reasons: expect.arrayContaining(["changed_mind", "other"]),
  });
  expect(eligibility.deadline.getTime() - eligibility.deliveryAt.getTime()).toBe(2 * 86400_000);
  await expect(inspectEligibility(order._id, objectId())).rejects.toMatchObject({
    statusCode: 404,
  });
  const at = new Date(Date.now() - 2 * 86400_000 - 5000);
  await Shipment.updateOne(
    { _id: order._id },
    { deliveredAt: at, history: [{ status: "delivered", at: at.toISOString() }] }
  );
  await expect(submit()).rejects.toMatchObject({
    code: "RETURN_INELIGIBLE",
    message: expect.stringMatching(/window/),
  });
});

test("rejects partial returns, exchanges and replacements through the API", async () => {
  for (const extra of [
    { type: "exchange" },
    { type: "replacement" },
    { itemIndex: 0, quantity: 1 },
  ]) {
    expect((await submission({ key: randomUUID(), reason: "fit", ...extra })).status).toBe(400);
  }
  expect(await ReturnRequest.countDocuments()).toBe(0);
  const result = await submission({ key: randomUUID(), reason: "other" });
  expect(result.status).toBe(201);
  expect(result.body.data).toMatchObject({
    type: "return",
    scope: "order",
    quantity: 3,
    evidence: [],
  });
  expect(
    (await mutate(result.body.data._id, { key: randomUUID(), action: "dispatch", confirmed: true }))
      .status
  ).toBe(400);
});

test("serializes full-order requests and replays the same submission without reserving twice", async () => {
  const key = randomUUID();
  const [first, second] = await Promise.all([submit({ key }), submit({ key })]);
  expect(first.id).toBe(second.id);
  await expect(submit()).rejects.toMatchObject({ code: "RETURN_INELIGIBLE" });
  await expect(submit({ key, reason: "fit" })).rejects.toMatchObject({ statusCode: 409 });
  expect(await ReturnRequest.countDocuments()).toBe(1);
  const rejected = await action(first, "reject", { reason: "Order reviewed with customer" });
  expect(returnView(rejected).timeline.at(-1).reason).toBe("Order reviewed with customer");
  expect((await submit()).status).toBe("requested");
});

test("refuses approval if the original allocation changed after submission", async () => {
  const entry = await submit();
  await Order.updateOne({ _id: order._id }, { stockDeducted: false });
  await expect(action(entry, "approve")).rejects.toMatchObject({ statusCode: 409 });
});

test("supports pickup retries and ignores stale scans from a superseded pickup", async () => {
  const pickup = await book(await submit());
  const failed = await scan(pickup, "pickup_failed");
  await expect(
    action(failed, "retry_pickup", { scheduledFor: "2030-01-01", fault: "timeout" })
  ).rejects.toMatchObject({ statusCode: 504 });
  const next = await action(failed, "retry_pickup", { scheduledFor: "2030-01-01" });
  expect(next.reverse.attempt).toBe(2);
  expect((await scan(next, "picked_up", { reference: pickup.reverse.awb })).status).toBe(
    "pickup_scheduled"
  );
  expect((await scan(next, "picked_up")).status).toBe("picked_up");
});

test("restocks only sellable units and approves a full merchandise refund once", async () => {
  const pickup = await book(await submit());
  const arrival = await scan(pickup, "received_at_warehouse");
  await action(arrival, "receive", { itemIndex: 0, quantity: 1 });
  await action(arrival, "receive", { itemIndex: 1, quantity: 1 });
  const inspection = {
    key: randomUUID(),
    action: "inspect",
    itemIndex: 0,
    quantity: 1,
    condition: "sellable",
    reason: "Sealed",
  };
  const reviews = await Promise.all([
    applyReturnAction(arrival.id, inspection, actor),
    applyReturnAction(arrival.id, inspection, actor),
  ]);
  expect(reviews[0].inspected).toBe(1);
  await expect(action(arrival, "approve_refund")).rejects.toMatchObject({ statusCode: 409 });
  await action(arrival, "inspect", {
    itemIndex: 1,
    quantity: 1,
    condition: "damaged",
    reason: "Torn",
  });
  const done = await action(arrival, "inspect", {
    itemIndex: 1,
    quantity: 1,
    condition: "missing",
    reason: "Absent",
  });
  expect(done).toMatchObject({ status: "inspection_complete", sellable: 1, inspected: 3 });
  expect(await Movement.countDocuments({ order: order.id })).toBe(1);
  expect(await Variant.findById(variants[0]._id)).toMatchObject({ stock: 4 });
  expect(await Variant.findById(variants[1]._id)).toMatchObject({ stock: 3 });

  await Order.updateOne({ _id: order.id }, { $set: { "payment.refundAmountPaise": 700 } });
  await expect(action(done, "approve_refund")).rejects.toMatchObject({
    code: "RETURN_REFUND_BALANCE",
  });
  await Order.updateOne({ _id: order.id }, { $unset: { "payment.refundAmountPaise": 1 } });
  const approved = await action(done, "approve_refund");
  expect(approved.refund).toMatchObject({ status: "approved", amountPaise: 3000 });
  const pending = await action(approved, "initiate_refund");
  const event = {
    reference: pending.refund.id,
    paymentId: pending.refund.paymentId,
    amountPaise: 3000,
    occurredAt: new Date(),
    outcome: "processed",
  };
  await expect(
    action(pending, "refund_event", { ...event, amountPaise: 3100 })
  ).rejects.toBeDefined();
  expect((await action(pending, "refund_event", event)).status).toBe("refunded");
  expect(
    (await action(pending, "refund_event", event)).audit.filter(
      (row) => row.action === "refund_event"
    )
  ).toHaveLength(1);
  expect((await action(pending, "complete")).status).toBe("completed");
  await expect(submit()).rejects.toMatchObject({ code: "RETURN_INELIGIBLE" });
});

test("keeps historical resolutions readable and gates mock mutations", async () => {
  const legacy = await ReturnRequest.create({
    number: "HISTORICAL",
    type: "exchange",
    status: "replacement_delivered",
    order: order._id,
    customer,
    quantity: 1,
    itemIndex: 0,
    item: order.items[0].toObject(),
    replacement: { awb: "HISTORY" },
  });
  const headers = { Authorization: "Bearer " + generateAccessToken(admin) };
  await expect(action(legacy, "complete")).rejects.toMatchObject({ statusCode: 409 });
  process.env.POST_DELIVERY_RETURNS_MOCK = "false";
  const historical = await request(app)
    .get("/api/returns/" + legacy.id)
    .set(headers);
  expect(historical.status).toBe(200);
  expect(historical.body.data).toMatchObject({ replacement: { awb: "HISTORY" }, actions: [] });
  expect((await submission({ key: randomUUID(), reason: "fit" })).status).toBe(404);
  expect((await request(app).get("/api/returns/" + legacy.id)).status).toBe(401);
});

test("previews the documented iThink reverse contract without live calls", () => {
  const parcel = { weightKg: 0.4, lengthCm: 10, widthCm: 8, heightCm: 2 };
  expect(
    ithinkReverseRateRequest({
      customer: address,
      warehouse: { pincode: "400002" },
      parcel,
      mrp: 10,
    })
  ).toMatchObject({
    from_pincode: "400001",
    to_pincode: "400002",
    shipping_weight_kg: 0.4,
    order_type: "reverse",
    payment_method: "Prepaid",
  });
  const booking = {
    customer: address,
    parcel,
    item: order.items[0],
    quantity: 1,
    reference: "RET-FIXTURE",
    createdAt: new Date(),
    courier: "delhivery",
    service: "surface",
    pickupWarehouseId: "1",
    returnWarehouseId: "2",
  };
  expect(() => ithinkReverseBookingRequest(booking)).toThrow(/verified/i);
  expect(() =>
    ithinkReverseBookingRequest({ ...booking, weightUnit: "kg", courier: "ekart" })
  ).toThrow(/courier/i);
  expect(ithinkReverseBookingRequest({ ...booking, weightUnit: "g" })).toMatchObject({
    order_type: "reverse",
    pickup_address_id: "1",
    shipments: [
      {
        pin: "400001",
        payment_mode: "Prepaid",
        cod_amount: 0,
        weight: 400,
        return_address_id: "2",
      },
    ],
  });
});
