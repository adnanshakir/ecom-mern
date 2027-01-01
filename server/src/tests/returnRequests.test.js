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
import { effectiveReturnPolicy } from "../services/returnPolicies.js";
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

const policy = { mode: "custom", windowDays: 10, types: ["return", "replacement", "exchange"] };
const newId = () => new mongoose.Types.ObjectId();
let customer, original, alternative, expensive, product, order, admin;
const address = {
  fullName: "Fixture Customer",
  line1: "Market Road",
  city: "Mumbai",
  state: "Maharashtra",
  postalCode: "400001",
  country: "India",
  phone: "+919876500111",
};

beforeAll(async () => {
  await connectTestDB();
  await ReturnRequest.init();
});
afterAll(closeTestDB);
afterEach(clearTestDB);

beforeEach(async () => {
  customer = newId();
  admin = String(newId());
  product = await Product.create({
    name: "Example shirt",
    slug: "example-shirt",
    returnPolicy: policy,
  });
  [original, alternative, expensive] = await Variant.create(
    [
      ["S", 10],
      ["M", 10],
      ["L", 20],
    ].map(([sku, price]) => ({
      product: product._id,
      sku,
      price,
      stock: 3,
      isActive: true,
    }))
  );
  const deliveredAt = new Date(Date.now() - 1000);
  order = await Order.create({
    customer,
    createdAt: new Date(Date.now() - 86400000),
    orderNumber: "ORDER-1",
    orderStatus: "delivered",
    shippingAddress: address,
    stockDeducted: true,
    items: [
      {
        product: product._id,
        variantId: original._id,
        sku: original.sku,
        name: product.name,
        quantity: 3,
        unitPrice: 10,
        unitPricePaise: 1000,
        returnPolicy: effectiveReturnPolicy(policy),
      },
    ],
    subtotal: 30,
    total: 35,
    totalPaise: 3500,
    shipping: 5,
    shippingPaise: 500,
    codFeePaise: 0,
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

const submit = (overrides = {}, owner = customer) =>
  openReturn(order._id, owner, {
    key: randomUUID(),
    itemIndex: 0,
    type: "return",
    quantity: 1,
    reason: "defective",
    description: "",
    evidence: [],
    ...overrides,
  });
const act = (entry, action, fields = {}, owner) =>
  applyReturnAction(
    entry._id,
    { key: randomUUID(), action, ...fields },
    owner ? String(owner) : admin,
    owner
  );
const scan = (entry, outcome, extras = {}) =>
  act(entry, "carrier_event", {
    leg: "reverse",
    reference: entry.reverse.awb,
    occurredAt: new Date(),
    outcome,
    ...extras,
  });
async function approved(entry) {
  return act(entry, "approve");
}
async function booked(entry) {
  return act(await approved(entry), "schedule_pickup", { scheduledFor: "2026-12-31" });
}
async function received(entry, quantity) {
  const pickup = await booked(entry);
  const delivered = await scan(pickup, "received_at_warehouse");
  return act(delivered, "receive", { quantity });
}
async function sellable(entry) {
  const receipt = await received(entry, entry.quantity);
  return act(receipt, "inspect", {
    quantity: entry.quantity,
    condition: "sellable",
    reason: "Verified",
  });
}

test("uses snapshotted policy, delivery timestamp and owner, and keeps unverified orders in assisted review", async () => {
  await Product.updateOne({ _id: product._id }, { returnPolicy: { mode: "disabled" } });
  expect((await inspectEligibility(order._id, customer)).items[0].types).toContain("exchange");
  await expect(inspectEligibility(order._id, newId())).rejects.toMatchObject({ statusCode: 404 });
  const beforeWindow = new Date(Date.now() - 11 * 86400000);
  await Order.updateOne(
    { _id: order._id },
    { createdAt: new Date(Date.now() - 12 * 86400000) },
    { overwriteImmutable: true }
  );
  await Shipment.updateOne(
    { _id: order._id },
    {
      deliveredAt: beforeWindow,
      history: [{ status: "delivered", at: beforeWindow.toISOString() }],
    }
  );
  const eligibility = await inspectEligibility(order._id, customer);
  expect(eligibility.items[0].issues).toContain("The request window has ended.");
  await expect(submit()).rejects.toMatchObject({ code: "RETURN_INELIGIBLE" });
  await Shipment.updateOne({ _id: order._id }, { history: [] });
  const assisted = await submit({ assisted: true });
  expect(assisted.status).toBe("manual_resolution");
  await expect(act(assisted, "resolve", { reason: "No delivery proof" })).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(
    (
      await act(assisted, "resolve", {
        deliveryAt: beforeWindow,
        reason: "Verified carrier receipt",
      })
    ).status
  ).toBe("under_review");
});

test("disabled policies and order-level transactional quantity bounds protect multiple lines", async () => {
  await Order.updateOne(
    { _id: order._id },
    {
      $push: {
        items: {
          ...order.items[0].toObject(),
          variantId: alternative._id,
          sku: alternative.sku,
          returnPolicy: effectiveReturnPolicy(undefined),
        },
      },
    }
  );
  await expect(submit({ itemIndex: 1 })).rejects.toMatchObject({ code: "RETURN_INELIGIBLE" });
  const [one, two] = await Promise.allSettled([submit({ quantity: 2 }), submit({ quantity: 2 })]);
  expect([one.status, two.status].sort()).toEqual(["fulfilled", "rejected"]);
  const entry = one.value ?? two.value;
  await expect(act(entry, "cancel", {}, newId())).rejects.toMatchObject({ statusCode: 404 });
  const rejected = await act(entry, "reject", { reason: "Customer asked to withdraw the request" });
  expect(returnView(rejected).timeline.at(-1).reason).toBe(
    "Customer asked to withdraw the request"
  );
  const key = randomUUID();
  const accepted = await submit({ key, quantity: 3 });
  expect((await submit({ key, quantity: 3 })).id).toBe(accepted.id);
  await expect(submit({ key, quantity: 1 })).rejects.toMatchObject({ statusCode: 409 });
  expect((await act(accepted, "cancel", {}, customer)).status).toBe("cancelled");
  expect((await inspectEligibility(order._id, customer)).items[0].available).toBe(3);
});

test("handles timeouts, retry, cancellation, duplicate and out-of-order carrier events", async () => {
  const request = await approved(await submit());
  const parameters = { scheduledFor: "2026-12-31" };
  await expect(
    act(request, "schedule_pickup", { ...parameters, fault: "timeout" })
  ).rejects.toMatchObject({ statusCode: 504 });
  let pickup = await act(request, "schedule_pickup", parameters);
  expect(pickup.reverse).toMatchObject({ paymentMode: "prepaid", codAmountPaise: 0 });
  const failed = await scan(pickup, "pickup_failed");
  const second = await act(failed, "retry_pickup", parameters);
  expect(second.reverse.attempt).toBe(2);
  expect((await scan(second, "picked_up", { reference: pickup.reverse.awb })).status).toBe(
    "pickup_scheduled"
  );
  const cancelled = await act(second, "cancel_pickup");
  expect(cancelled.reverse.status).toBe("cancelled");
  pickup = await act(cancelled, "schedule_pickup", parameters);
  const key = randomUUID();
  const occurredAt = new Date();
  const history = await scan(pickup, "in_transit", { key, occurredAt });
  expect((await scan(pickup, "in_transit", { key, occurredAt })).audit).toEqual(history.audit);
  expect((await scan(pickup, "picked_up")).status).toBe("in_transit");
  expect((await scan(pickup, "received_at_warehouse")).status).toBe("received_at_warehouse");
});

test("restores only sellable stock with partial receipts and concurrent inspection retries", async () => {
  let entry = await received(await submit({ quantity: 3 }), 1);
  const key = randomUUID();
  const first = { key, quantity: 1, condition: "sellable", reason: "Packaging intact" };
  const results = await Promise.all([act(entry, "inspect", first), act(entry, "inspect", first)]);
  expect(results.every(({ sellable }) => sellable === 1)).toBe(true);
  entry = await act(entry, "receive", { quantity: 1 });
  await act(entry, "inspect", { quantity: 1, condition: "damaged", reason: "Torn fabric" });
  entry = await act(entry, "inspect", {
    quantity: 1,
    condition: "missing",
    reason: "Only two received",
  });
  expect(entry.status).toBe("inspection_failed");
  expect((await Variant.findById(original._id)).stock).toBe(4);
  expect(
    await Movement.countDocuments({ order: order._id, reference: entry.number, type: "return" })
  ).toBe(1);
  expect(JSON.stringify(returnView(entry))).not.toContain("Torn fabric");
});

test("settles partial prepaid refunds using the historical net price, with failed attempts and durable replay", async () => {
  const entry = await sellable(await submit({ quantity: 2 }));
  await Order.updateOne({ _id: order._id }, { "payment.refundAmountPaise": 1600 });
  await expect(act(entry, "initiate_refund")).rejects.toMatchObject({
    code: "RETURN_REFUND_BALANCE",
  });
  await Order.updateOne({ _id: order._id }, { "payment.refundAmountPaise": 0 });
  const pending = await act(entry, "initiate_refund");
  expect(pending.refund.amountPaise).toBe(2000);
  const event = (fixture, outcome, overrides = {}) =>
    act(fixture, "refund_event", {
      reference: fixture.refund.id,
      paymentId: "pay_fixture",
      amountPaise: 2000,
      occurredAt: new Date(),
      outcome,
      ...overrides,
    });
  await expect(event(pending, "processed", { amountPaise: 3500 })).rejects.toMatchObject({
    statusCode: 502,
  });
  const failed = await event(pending, "failed");
  const retry = await act(failed, "initiate_refund");
  expect(retry.refund.id).not.toBe(pending.refund.id);
  expect((await event(pending, "processed")).status).toBe("refund_pending");
  const reloaded = await ReturnRequest.findById(retry._id);
  const key = randomUUID();
  const occurredAt = new Date();
  const refunded = await event(reloaded, "processed", { key, occurredAt });
  expect((await event(reloaded, "processed", { key, occurredAt })).status).toBe("refunded");
  expect((await event(refunded, "failed")).status).toBe("refunded");
  expect((await act(refunded, "complete")).status).toBe("completed");
});

test("requires confirmed COD collection and an explicit settlement reference for a full merchandise refund", async () => {
  await Order.updateOne(
    { _id: order._id },
    { "payment.method": "cod", "payment.status": "pending" }
  );
  const entry = await sellable(await submit({ quantity: 3 }));
  await expect(act(entry, "initiate_refund")).rejects.toMatchObject({ statusCode: 409 });
  await Shipment.updateOne({ _id: order._id }, { codCollection: { status: "collected" } });
  const pending = await act(entry, "initiate_refund");
  expect(pending.refund).toMatchObject({ method: "cod", amountPaise: 3000, status: "pending" });
  const settled = await act(pending, "settle_cod", { reference: "UPI-fixture-1" });
  expect(settled.refund.settlementReference).toBe("UPI-fixture-1");
  expect(returnView(settled).refund).toEqual({ amountPaise: 3000, status: "processed" });
});

test("commits a same-price exchange or replacement exactly once without a new sale order", async () => {
  await expect(
    submit({ type: "exchange", replacementVariantId: expensive._id })
  ).rejects.toMatchObject({ code: "EXCHANGE_PRICE" });
  const entry = await sellable(
    await submit({ type: "exchange", replacementVariantId: alternative._id })
  );
  const key = randomUUID();
  const [first, second] = await Promise.all([
    act(entry, "dispatch", { key }),
    act(entry, "dispatch", { key }),
  ]);
  expect(first.replacement.awb).toBe(second.replacement.awb);
  expect(first.replacement).toMatchObject({ sku: "M", codAmountPaise: 0, customerChargePaise: 0 });
  expect((await Variant.findById(alternative._id)).stock).toBe(2);
  expect(await Order.countDocuments()).toBe(1);
  expect(
    (
      await act(first, "carrier_event", {
        leg: "replacement",
        reference: first.replacement.awb,
        occurredAt: new Date(),
        outcome: "delivered",
      })
    ).status
  ).toBe("replacement_delivered");
  const replacement = await sellable(await submit({ type: "replacement" }));
  expect((await act(replacement, "dispatch")).replacement.sku).toBe("S");
});

test("requires a fulfillment admin and shields the mock API when it is disabled", async () => {
  const previous = process.env.POST_DELIVERY_RETURNS_MOCK;
  try {
    process.env.POST_DELIVERY_RETURNS_MOCK = "false";
    expect((await request(app).get("/api/returns")).status).toBe(404);
    process.env.POST_DELIVERY_RETURNS_MOCK = "true";
    expect((await request(app).get("/api/returns")).status).toBe(401);
    const staff = await User.create({
      name: "Fixture Staff",
      email: "staff@example.com",
      role: "staff",
      password: "Test-staff-123!",
    });
    const result = await request(app)
      .get("/api/returns")
      .set("Authorization", "Bearer " + generateAccessToken(staff));
    expect(result.status).toBe(403);
  } finally {
    if (previous === undefined) delete process.env.POST_DELIVERY_RETURNS_MOCK;
    else process.env.POST_DELIVERY_RETURNS_MOCK = previous;
  }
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

test("recovers a pending exchange without repeating inspection or allocating stock twice", async () => {
  const entry = await sellable(
    await submit({ type: "exchange", replacementVariantId: alternative._id })
  );
  await Variant.updateOne({ _id: alternative._id }, { stock: 0 });
  await expect(act(entry, "dispatch")).rejects.toMatchObject({ code: "RETURN_STOCK_UNAVAILABLE" });
  const input = {
    replacementVariantId: expensive._id,
    reason: "Customer approved alternate size",
    key: randomUUID(),
  };
  await expect(act(entry, "reselect", input)).rejects.toMatchObject({ code: "EXCHANGE_PRICE" });
  await Variant.updateOne({ _id: expensive._id }, { price: 10 });
  const updated = await act(entry, "reselect", input);
  expect(updated.status).toBe("replacement_pending");
  expect((await act(entry, "reselect", input)).replacement.variantId.toString()).toBe(
    String(expensive._id)
  );
  expect((await Variant.findById(expensive._id)).stock).toBe(3);
  expect((await act(updated, "dispatch")).replacement.sku).toBe("L");
  expect((await Variant.findById(expensive._id)).stock).toBe(2);
});

test("blocks approval when the order has no inventory deduction", async () => {
  const entry = await submit();
  await Order.updateOne({ _id: order._id }, { stockDeducted: false });
  await expect(approved(entry)).rejects.toThrow(/inventory allocation/);
});

test("admin API accepts a zero receipt once for an all-missing parcel", async () => {
  const previous = process.env.POST_DELIVERY_RETURNS_MOCK;
  try {
    process.env.POST_DELIVERY_RETURNS_MOCK = "true";
    const user = await User.create({
      name: "Fixture Admin",
      email: "returns@example.com",
      role: "admin",
      password: "Test-admin-123!",
    });
    const entry = await scan(await booked(await submit()), "received_at_warehouse");
    const receive = () =>
      request(app)
        .post("/api/returns/" + entry._id + "/actions")
        .set("Authorization", "Bearer " + generateAccessToken(user))
        .send({ action: "receive", key: randomUUID(), confirmed: true, quantity: 0 });
    await receive().expect(200);
    await receive().expect(409);
  } finally {
    if (previous === undefined) delete process.env.POST_DELIVERY_RETURNS_MOCK;
    else process.env.POST_DELIVERY_RETURNS_MOCK = previous;
  }
});
