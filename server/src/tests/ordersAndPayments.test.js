import crypto from "crypto";
import { jest } from "@jest/globals";
import request from "supertest";
import mongoose from "mongoose";
import app from "../app.js";
import User from "../models/admin/user.model.js";
import Brand from "../models/admin/brand.model.js";
import Category from "../models/admin/category.model.js";
import Product from "../models/admin/product.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import InventoryMovement from "../models/admin/inventoryMovement.model.js";
import CustomerProfile from "../models/customer/customer.model.js";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import Ndr from "../models/ndr.model.js";
import Remittance, { RemittanceAudit, RemittanceDay } from "../models/remittance.model.js";
import { indiaDateTime } from "../utils/shippingDates.js";
import { mockProvider } from "../providers/shipping/mock.js";
import { mockRemittanceDetails, mockRemittances } from "../providers/shipping/mockRemittance.js";
import { syncDueRemittances } from "../services/remittance.js";
import { reconcileShipmentCancellation, trackShipment } from "../services/shipping.js";
import { syncDueCancellations, syncDueShipments } from "../services/shippingScheduler.js";
import Cart from "../models/customer/cart.model.js";
import { createCustomerAuth } from "../config/customerAuth.js";
import { cleanupLegacyOrderIndexes } from "../config/db.js";
import { generateAccessToken } from "../utils/token.js";
import { connectTestDB, closeTestDB, clearTestDB, getTestPhoneOtp } from "./setup.js";

let adminToken;
let staffToken;
let adminUser;
let customerCookies;
let customerProfile;
let customerUserId;
let addressId;
let variantA;
let variantB;

const originalFetch = global.fetch;
const origKeyId = process.env.RAZORPAY_KEY_ID;
const origKeySecret = process.env.RAZORPAY_KEY_SECRET;

const signRazorpay = (orderId, paymentId) =>
  crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

beforeAll(async () => {
  await connectTestDB();
  await createCustomerAuth();
});

afterAll(async () => {
  global.fetch = originalFetch;
  if (origKeyId !== undefined) process.env.RAZORPAY_KEY_ID = origKeyId;
  else delete process.env.RAZORPAY_KEY_ID;
  if (origKeySecret !== undefined) process.env.RAZORPAY_KEY_SECRET = origKeySecret;
  else delete process.env.RAZORPAY_KEY_SECRET;
  await closeTestDB();
});

beforeEach(async () => {
  process.env.RAZORPAY_KEY_ID = "rzp_test_key";
  process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret";

  adminUser = await User.create({
    name: "Admin User",
    email: "admin-orders@test.com",
    password: "Password123!",
    role: "admin",
  });
  adminToken = generateAccessToken(adminUser);

  const staffUser = await User.create({
    name: "Staff User",
    email: "staff-orders@test.com",
    password: "Password123!",
    role: "staff",
  });
  staffToken = generateAccessToken(staffUser);

  const phone = "+919876500111";
  await request(app)
    .post("/api/v1/customers/auth/phone-number/send-otp")
    .set("Origin", "http://localhost:3000")
    .send({ phoneNumber: phone });

  const code = await getTestPhoneOtp(phone);
  const verifyRes = await request(app)
    .post("/api/v1/customers/auth/phone-number/verify")
    .set("Origin", "http://localhost:3000")
    .send({ phoneNumber: phone, code });

  customerCookies = verifyRes.headers["set-cookie"];
  customerUserId = verifyRes.body.user.id;

  customerProfile = await CustomerProfile.findOneAndUpdate(
    { authUserId: customerUserId },
    {
      $set: {
        addresses: [
          {
            label: "Warehouse",
            fullName: "Test Recipient",
            line1: "42 Market Road",
            city: "Mumbai",
            state: "MH",
            postalCode: "400001",
            country: "India",
            phone,
            isDefault: true,
          },
        ],
      },
    },
    { returnDocument: "after" }
  );
  addressId = customerProfile.addresses[0]._id.toString();

  const category = await Category.create({ name: "Apparel", slug: "apparel" });
  const brand = await Brand.create({ name: "Fibio", slug: "fibio" });
  const product = await Product.create({
    name: "Heavyweight Hoodie",
    slug: "heavyweight-hoodie",
    description: "Warm fleece wholesale hoodie.",
    category: category._id,
    brand: brand._id,
    status: "active",
  });

  variantA = await ProductVariant.create({
    product: product._id,
    sku: "HOODIE-BLK-L",
    price: 1000,
    stock: 10,
    isActive: true,
  });

  variantB = await ProductVariant.create({
    product: product._id,
    sku: "HOODIE-NVY-M",
    price: 800,
    stock: 2,
    isActive: true,
  });

  await Cart.create({
    customer: customerProfile._id,
    items: [
      { variant: variantA._id, quantity: 2 },
      { variant: variantB._id, quantity: 2 },
    ],
  });
});

afterEach(async () => {
  global.fetch = originalFetch;
  await clearTestDB();
  jest.restoreAllMocks();
});

describe("Controlled Razorpay checkout", () => {
  const gatewayOrderId = "order_fibio_fixture";
  const gatewayPaymentId = "pay_fibio_fixture";
  const gatewayRefundId = "rfnd_fibio_fixture";
  const webhookSecret = "fixture-webhook-secret";
  const normalShippingPaise = 10000;
  const payments = (route) =>
    request(app).post(`/api/customers/payments/${route}`).set("Cookie", customerCookies);
  const rates = (paymentMethod) =>
    request(app)
      .post("/api/shipping/rates")
      .set("Cookie", customerCookies)
      .send({ addressId, paymentMethod });
  const quote = (paymentMethod, selection = {}) =>
    payments("quote").send({ addressId, paymentMethod, ...selection });
  const webhook = (event, entityName, entity) => {
    const body = JSON.stringify({ event, payload: { [entityName]: { entity } } }, null, 2);
    return request(app)
      .post("/api/webhooks/razorpay")
      .set("Content-Type", "application/json")
      .set("X-Razorpay-Event-Id", `${event}-${entity.id}`)
      .set(
        "X-Razorpay-Signature",
        crypto.createHmac("sha256", webhookSecret).update(body).digest("hex")
      )
      .send(body);
  };

  beforeEach(async () => {
    await Product.updateOne({ _id: variantA.product }, { $set: { name: "Pencil" } });
    await ProductVariant.updateOne({ _id: variantA._id }, { $set: { price: 1 } });
    await Cart.updateOne(
      { customer: customerProfile._id },
      { $set: { items: [{ variant: variantA._id, quantity: 1 }] } }
    );
    Object.assign(process.env, {
      PAYMENT_TEST_ENABLED: "true",
      PAYMENT_TEST_USER_ID: customerUserId,
      PAYMENT_TEST_PRODUCT_ID: String(variantA.product),
      RAZORPAY_WEBHOOK_SECRET: webhookSecret,
    });
  });

  afterEach(() => {
    Object.assign(process.env, {
      PAYMENT_TEST_ENABLED: "false",
      PAYMENT_TEST_USER_ID: "",
      PAYMENT_TEST_PRODUCT_ID: "",
      RAZORPAY_WEBHOOK_SECRET: "",
    });
  });

  it("quotes free shipping for the eligible Better Auth customer and Pencil only after address validation", async () => {
    const [delivery, checkout] = await Promise.all([rates("prepaid"), quote("prepaid")]);
    expect(delivery.status).toBe(200);
    expect(delivery.body.data.options[0].chargePaise).toBe(0);
    expect(checkout.status).toBe(200);
    expect(checkout.body.data.pricing).toMatchObject({ subtotal: 1, shipping: 0, totalPaise: 100 });
    expect(checkout.body.data).not.toHaveProperty("paymentTestShippingApplied");

    await CustomerProfile.updateOne(
      { "addresses._id": addressId },
      { $set: { "addresses.$.postalCode": "999999" } }
    );
    expect((await rates("prepaid")).status).toBe(422);
    expect((await quote("prepaid")).body.data.pricing.canCheckout).toBe(false);
    await CustomerProfile.updateOne(
      { "addresses._id": addressId },
      { $set: { "addresses.$.postalCode": "400001", "addresses.$.fullName": "" } }
    );
    expect((await rates("prepaid")).status).toBe(422);
    expect((await quote("prepaid")).status).toBe(422);
  });

  it.each([
    [
      "a different customer",
      () => {
        process.env.PAYMENT_TEST_USER_ID = String(customerProfile._id);
      },
    ],
    [
      "a different product",
      () => {
        process.env.PAYMENT_TEST_PRODUCT_ID = String(new mongoose.Types.ObjectId());
      },
    ],
    [
      "multiple products",
      async () => {
        const { category, brand } = await Product.findById(variantA.product);
        const product = await Product.create({
          name: "Notebook",
          slug: "notebook",
          category,
          brand,
          status: "active",
        });
        await ProductVariant.updateOne(
          { _id: variantB._id },
          { $set: { product: product._id, price: 0 } }
        );
        await Cart.updateOne(
          { customer: customerProfile._id },
          { $push: { items: { variant: variantB._id, quantity: 1 } } }
        );
      },
    ],
    [
      "quantity above one",
      async () => {
        await ProductVariant.updateOne({ _id: variantA._id }, { $set: { price: 0.5 } });
        await Cart.updateOne(
          { customer: customerProfile._id },
          { $set: { "items.0.quantity": 2 } }
        );
      },
    ],
    ["COD", () => {}, "cod"],
    [
      "a changed merchandise price",
      () => ProductVariant.updateOne({ _id: variantA._id }, { $set: { price: 1.01 } }),
    ],
    [
      "the exemption disabled",
      () => {
        process.env.PAYMENT_TEST_ENABLED = "false";
      },
    ],
    [
      "a missing auth user ID",
      () => {
        delete process.env.PAYMENT_TEST_USER_ID;
      },
    ],
    [
      "an invalid product ID",
      () => {
        process.env.PAYMENT_TEST_PRODUCT_ID = "invalid";
      },
    ],
    [
      "an invalid enable value",
      () => {
        process.env.PAYMENT_TEST_ENABLED = "1";
      },
    ],
  ])("charges normal shipping for %s", async (_label, arrange, method = "prepaid") => {
    await arrange();
    const [delivery, checkout] = await Promise.all([rates(method), quote(method)]);
    const shippingPaise = normalShippingPaise + (method === "cod" ? 3000 : 0);
    expect(delivery.status).toBe(200);
    expect(delivery.body.data.options[0].chargePaise).toBe(shippingPaise);
    expect(checkout.status).toBe(200);
    expect(checkout.body.data.pricing.shipping).toBe(shippingPaise / 100);
  });

  it("never applies the cart exemption to public or direct checkout pricing", async () => {
    const variantId = String(variantA._id);
    const selection = { variantId, quantity: 1 };
    const guest = await request(app)
      .post("/api/customers/cart/quote")
      .send({
        items: [selection],
        customerId: customerUserId,
        addressId,
        paymentMethod: "prepaid",
      });
    expect(guest.status).toBe(200);
    expect(guest.body.data.pricing.shippingPaise).toBe(normalShippingPaise);
    expect(
      (await request(app).post("/api/customers/payments/quote").send({ addressId })).status
    ).toBe(401);
    expect((await quote("prepaid", selection)).body.data.pricing.shippingPaise).toBe(
      normalShippingPaise
    );
  });

  it("rejects a stale waived quote and stops reopening a waived order when the flag is disabled", async () => {
    global.fetch = jest.fn(async (url) => {
      if (url.endsWith(`/orders/${gatewayOrderId}/payments`)) return Response.json({ items: [] });
      if (url.endsWith("/orders"))
        return Response.json({ id: gatewayOrderId, amount: 100, currency: "INR" });
      throw new Error("Unexpected gateway call");
    });
    const { quoteId } = (await quote("prepaid")).body.data.pricing;
    const order = () =>
      payments("orders").set("Idempotency-Key", "waived-attempt").send({ addressId, quoteId });
    const created = await order();
    expect(created.status).toBe(201);
    process.env.PAYMENT_TEST_ENABLED = "false";
    const attempts = [
      await order(),
      await payments("orders").send({ addressId, quoteId }),
      await payments(`orders/${created.body.data.orderId}/retry`).send(),
    ];
    for (const attempt of attempts) {
      expect(attempt.status).toBe(409);
      expect(attempt.body.code).toBe("QUOTE_CHANGED");
    }
    expect(global.fetch.mock.calls.filter(([url]) => url.endsWith("/orders"))).toHaveLength(1);
  });

  it("captures exactly 100 paise, then completes a full refund and stock restoration once", async () => {
    const captured = {
      id: gatewayPaymentId,
      order_id: gatewayOrderId,
      amount: 100,
      currency: "INR",
      status: "captured",
    };
    const refund = {
      id: gatewayRefundId,
      payment_id: gatewayPaymentId,
      amount: 100,
      status: "pending",
    };
    const paymentUrl = `https://api.razorpay.com/v1/payments/${gatewayPaymentId}`;
    global.fetch = jest.fn(async (url, options) => {
      if (url === "https://api.razorpay.com/v1/orders") {
        expect(options.method).toBe("POST");
        expect(JSON.parse(options.body)).toMatchObject({ amount: 100, currency: "INR" });
        return Response.json({ id: gatewayOrderId, amount: 100, currency: "INR" });
      }
      if (url === paymentUrl) return Response.json(captured);
      if (url === `${paymentUrl}/refund`) {
        expect(JSON.parse(options.body)).toMatchObject({ amount: 100, speed: "normal" });
        expect(options.headers["X-Refund-Idempotency"]).toBeTruthy();
        return Response.json(refund);
      }
      throw new Error("Unexpected gateway call");
    });
    const { quoteId } = (await quote("prepaid")).body.data.pricing;
    const order = await payments("orders").send({ addressId, quoteId });
    expect(order.status).toBe(201);
    const { orderId } = order.body.data;
    expect(order.body.data).toMatchObject({
      amount: 100,
      currency: "INR",
      razorpayOrderId: gatewayOrderId,
    });
    expect(await Order.findById(orderId)).toMatchObject({
      subtotal: 1,
      shippingPaise: 0,
      totalPaise: 100,
      shippingOption: { chargePaise: 0 },
    });
    const verify = payments("verify").send({
      razorpay_order_id: gatewayOrderId,
      razorpay_payment_id: gatewayPaymentId,
      razorpay_signature: signRazorpay(gatewayOrderId, gatewayPaymentId),
    });
    const [verified, delivered] = await Promise.all([
      verify,
      webhook("payment.captured", "payment", captured),
    ]);
    expect(verified.body.data.status).toBe("paid");
    expect(delivered.status).toBe(204);
    expect((await ProductVariant.findById(variantA.id)).stock).toBe(9);

    expect((await payments(`orders/${orderId}/cancel`).send()).status).toBe(409);
    expect((await Order.findById(orderId)).payment.status).toBe("refund_pending");
    const processed = { ...refund, status: "processed" };
    for (const response of await Promise.all([
      webhook("refund.processed", "refund", processed),
      webhook("refund.processed", "refund", processed),
    ]))
      expect(response.status).toBe(204);
    expect((await webhook("refund.failed", "refund", { ...refund, status: "failed" })).status).toBe(
      204
    );
    expect((await payments(`orders/${orderId}/cancel`).send()).status).toBe(200);
    expect(await Order.findById(orderId)).toMatchObject({
      orderStatus: "cancelled",
      stockRestored: true,
      payment: { status: "refunded", refundStatus: "processed", refundAmountPaise: 100 },
    });
    expect((await ProductVariant.findById(variantA.id)).stock).toBe(10);
    for (const type of ["sale", "return"])
      expect(await InventoryMovement.countDocuments({ order: orderId, type })).toBe(1);
    expect(global.fetch.mock.calls.filter(([url]) => url.endsWith("/refund"))).toHaveLength(1);
  });

  it("acknowledges unrelated merchant events without mutating Fibio or creating receipt records", async () => {
    const external = {
      id: "pay_external_fixture",
      order_id: "order_external_fixture",
      amount: 100,
      currency: "INR",
      status: "captured",
    };
    global.fetch = jest.fn(async (url) => {
      if (url.endsWith("/orders"))
        return Response.json({ id: gatewayOrderId, amount: 100, currency: "INR" });
      if (url.endsWith(`/payments/${external.id}`)) return Response.json(external);
      throw new Error("Unexpected gateway call");
    });
    const { orderId } = (await payments("orders").send({ addressId })).body.data;
    const original = await Order.findById(orderId).lean();
    const events = [
      ["payment.failed", "payment", { ...external, status: "failed" }],
      ["payment.captured", "payment", external],
      ["order.paid", "payment", external],
      [
        "refund.processed",
        "refund",
        { id: "rfnd_external_fixture", payment_id: external.id, amount: 100, status: "processed" },
      ],
    ];
    for (const args of events) expect((await webhook(...args)).status).toBe(204);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(
      (await webhook("payment.captured", "payment", { ...external, order_id: gatewayOrderId }))
        .status
    ).toBe(204);
    await payments("reconcile").send({
      razorpayOrderId: gatewayOrderId,
      razorpayPaymentId: external.id,
    });
    expect(await Order.findById(orderId).lean()).toEqual(original);
    expect(await mongoose.connection.collection("paymentWebhookReceipts").countDocuments()).toBe(0);
    expect(await InventoryMovement.countDocuments({ order: orderId })).toBe(0);
  });
});

describe("Checkout Idempotency, Receipt Uniqueness & Capture Guarantees", () => {
  it("requires the customer to review a changed price before opening Razorpay", async () => {
    const quote = await request(app)
      .post("/api/customers/payments/quote")
      .set("Cookie", customerCookies)
      .send({ addressId });
    expect(quote.status).toBe(200);
    await ProductVariant.findByIdAndUpdate(variantA._id, { salePrice: 900 });
    global.fetch = jest.fn();
    const response = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId, quoteId: quote.body.data.pricing.quoteId, total: 1 });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("QUOTE_CHANGED");
    expect(global.fetch).not.toHaveBeenCalled();
    expect(await Order.countDocuments()).toBe(0);
  });

  it("rejects a quoted address after an edit with the same pincode and shipping charge", async () => {
    const getQuote = () =>
      request(app)
        .post("/api/customers/payments/quote")
        .set("Cookie", customerCookies)
        .send({ addressId });
    const first = await getQuote();
    expect(first.status).toBe(200);
    expect(first.body.data.shippingAddress.line1).toBe("42 Market Road");

    customerProfile.addresses[0].line1 = "17 Market Road";
    await customerProfile.save();
    const current = await getQuote();
    expect(current.body.data.shippingAddress.line1).toBe("17 Market Road");
    expect(current.body.data.pricing.totalPaise).toBe(first.body.data.pricing.totalPaise);

    global.fetch = jest.fn();
    const response = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId, quoteId: first.body.data.pricing.quoteId });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("QUOTE_CHANGED");
    expect(global.fetch).not.toHaveBeenCalled();
    expect(await Order.countDocuments()).toBe(0);
  });

  it("finalizes a captured webhook once and preserves cart items added while paying", async () => {
    const razorpayOrderId = "order_webhook_test";
    const paymentId = "pay_webhook_test";
    const previousSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = "test-webhook-signing-secret";
    try {
      global.fetch = jest.fn(async (url, options) => ({
        ok: true,
        json: async () =>
          url.endsWith("/orders")
            ? { id: razorpayOrderId, amount: JSON.parse(options.body).amount, currency: "INR" }
            : {
                id: paymentId,
                order_id: razorpayOrderId,
                amount: 370000,
                currency: "INR",
                status: "captured",
              },
      }));

      const order = await request(app)
        .post("/api/customers/payments/orders")
        .set("Cookie", customerCookies)
        .send({ addressId });
      expect(order.status).toBe(201);
      const add = await request(app)
        .post("/api/customers/cart/items")
        .set("Cookie", customerCookies)
        .send({ variantId: String(variantA._id), quantity: 1 });
      expect(add.status).toBe(200);

      const event = JSON.stringify({
        event: "payment.captured",
        payload: { payment: { entity: { id: paymentId, order_id: razorpayOrderId } } },
      });
      const signature = crypto
        .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
        .update(event)
        .digest("hex");
      for (const expectedStatus of [400, 204, 204]) {
        const webhook = await request(app)
          .post("/api/webhooks/razorpay")
          .set("Content-Type", "application/json")
          .set("X-Razorpay-Signature", expectedStatus === 400 ? "invalid" : signature)
          .send(event);
        expect(webhook.status).toBe(expectedStatus);
      }
      const delayedFailure = JSON.stringify({
        event: "payment.failed",
        payload: { payment: { entity: { id: "pay_old", order_id: razorpayOrderId } } },
      });
      expect(
        (
          await request(app)
            .post("/api/webhooks/razorpay")
            .set("Content-Type", "application/json")
            .set(
              "X-Razorpay-Signature",
              crypto
                .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
                .update(delayedFailure)
                .digest("hex")
            )
            .send(delayedFailure)
        ).status
      ).toBe(204);
      expect(await mongoose.connection.collection("paymentWebhookReceipts").countDocuments()).toBe(
        2
      );
      const completed = await Order.findById(order.body.data.orderId);
      expect(completed.payment.status).toBe("paid");
      expect((await ProductVariant.findById(variantA._id)).stock).toBe(8);
      const cart = await Cart.findOne({ customer: customerProfile._id });
      expect(cart.items).toHaveLength(1);
      expect(cart.items[0].variant.equals(variantA._id)).toBe(true);
      expect(cart.items[0].quantity).toBe(1);
    } finally {
      if (previousSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
      else process.env.RAZORPAY_WEBHOOK_SECRET = previousSecret;
    }
  });
  it("creates only one Order and one Razorpay gateway order on repeated or concurrent idempotency key calls", async () => {
    let razorpayCalls = 0;
    const seenReceipts = [];

    global.fetch = jest.fn(async (url, opts) => {
      if (url === "https://api.razorpay.com/v1/orders") {
        razorpayCalls += 1;
        const body = JSON.parse(opts.body);
        seenReceipts.push(body.receipt);
        await new Promise((r) => setTimeout(r, 40));
        return {
          ok: true,
          json: async () => ({
            id: `order_rzp_${razorpayCalls}`,
            amount: body.amount,
            currency: "INR",
            receipt: body.receipt,
          }),
        };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const idempotencyKey = "idem-checkout-concurrent-001";
    const [res1, res2, res3] = await Promise.all([
      request(app)
        .post("/api/customers/payments/orders")
        .set("Cookie", customerCookies)
        .set("Idempotency-Key", idempotencyKey)
        .send({ addressId }),
      request(app)
        .post("/api/customers/payments/orders")
        .set("Cookie", customerCookies)
        .set("Idempotency-Key", idempotencyKey)
        .send({ addressId }),
      request(app)
        .post("/api/customers/payments/orders")
        .set("Cookie", customerCookies)
        .send({ addressId, idempotencyKey }),
    ]);

    expect([200, 201]).toContain(res1.status);
    expect([200, 201]).toContain(res2.status);
    expect([200, 201]).toContain(res3.status);
    expect(res1.body.data.razorpayOrderId).toBe("order_rzp_1");
    expect(res2.body.data.razorpayOrderId).toBe("order_rzp_1");
    expect(res3.body.data.razorpayOrderId).toBe("order_rzp_1");
    expect(res1.body.data.orderId).toBe(res2.body.data.orderId);
    expect(res1.body.data.orderId).toBe(res3.body.data.orderId);
    expect(razorpayCalls).toBe(1);
    expect(seenReceipts[0].length).toBeGreaterThanOrEqual(20);
    expect(seenReceipts[0].length).toBeLessThanOrEqual(40);

    const dbCount = await Order.countDocuments({ customer: customerProfile._id });
    expect(dbCount).toBe(1);
  });

  it("retries Order.create with a fresh receipt on orderNumber uniqueness collision before calling Razorpay", async () => {
    const receiptsSent = [];
    const origCreate = Order.create.bind(Order);
    let createCalls = 0;

    jest.spyOn(Order, "create").mockImplementation(async (doc) => {
      createCalls += 1;
      if (createCalls === 1) {
        const dupErr = new Error(
          "E11000 duplicate key error collection: orders index: orderNumber_1"
        );
        dupErr.code = 11000;
        dupErr.keyPattern = { orderNumber: 1 };
        throw dupErr;
      }
      return origCreate(doc);
    });

    global.fetch = jest.fn(async (url, opts) => {
      if (url === "https://api.razorpay.com/v1/orders") {
        const body = JSON.parse(opts.body);
        receiptsSent.push(body.receipt);
        return {
          ok: true,
          json: async () => ({ id: "order_rzp_retry_ok", amount: body.amount, currency: "INR" }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const res = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId });

    expect(res.status).toBe(201);
    expect(createCalls).toBe(2);
    expect(receiptsSent).toHaveLength(1);
    expect(res.body.data.razorpayOrderId).toBe("order_rzp_retry_ok");
  });

  it("recovers from legacy unique razorpayOrderId_1 index on orders and stores address.fullName", async () => {
    await mongoose.connection.db
      .collection("orders")
      .createIndex({ razorpayOrderId: 1 }, { name: "razorpayOrderId_1", unique: true });

    await CustomerProfile.updateOne(
      { _id: customerProfile._id, "addresses._id": addressId },
      { $set: { "addresses.$.fullName": "Adnan Buyer" } }
    );

    let callNum = 0;
    global.fetch = jest.fn(async (url, opts) => {
      if (url === "https://api.razorpay.com/v1/orders") {
        callNum += 1;
        const body = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => ({
            id: `order_rzp_legacy_${callNum}`,
            amount: body.amount,
            currency: "INR",
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const firstRes = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId });
    expect(firstRes.status).toBe(201);

    const secondRes = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId });
    expect(secondRes.status).toBe(201);

    const orderDoc = await Order.findById(secondRes.body.data.orderId);
    expect(orderDoc.shippingAddress.fullName).toBe("Adnan Buyer");
  });

  it("cleanupLegacyOrderIndexes ignores concurrent IndexNotFound while continuing and rethrows other errors", async () => {
    const ordersCol = mongoose.connection.db.collection("orders");
    await ordersCol.createIndex({ razorpayOrderId: 1 }, { name: "razorpayOrderId_1" });
    await ordersCol.createIndex({ status: 1 }, { name: "status_1" });

    const origDropIndex = ordersCol.dropIndex.bind(ordersCol);
    const origCollection = mongoose.connection.db.collection.bind(mongoose.connection.db);
    let droppedStatus = false;

    jest.spyOn(mongoose.connection.db, "collection").mockImplementation((name) => {
      const col = origCollection(name);
      if (name !== "orders") return col;
      return new Proxy(col, {
        get(target, prop) {
          if (prop === "dropIndex") {
            return async (indexName) => {
              if (indexName === "razorpayOrderId_1") {
                const err = new Error("index not found with name [razorpayOrderId_1]");
                err.code = 27;
                err.codeName = "IndexNotFound";
                throw err;
              }
              if (indexName === "status_1") {
                droppedStatus = true;
              }
              return origDropIndex(indexName);
            };
          }
          const value = target[prop];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });

    await expect(cleanupLegacyOrderIndexes()).resolves.toBeUndefined();
    expect(droppedStatus).toBe(true);

    jest.restoreAllMocks();
    await ordersCol.dropIndex("razorpayOrderId_1");

    await ordersCol.createIndex({ status: 1 }, { name: "status_1" });
    jest.spyOn(mongoose.connection.db, "collection").mockImplementation((name) => {
      const col = origCollection(name);
      if (name !== "orders") return col;
      return new Proxy(col, {
        get(target, prop) {
          if (prop === "dropIndex") {
            return async () => {
              throw new Error("Simulated dropIndex failure");
            };
          }
          const value = target[prop];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });

    await expect(cleanupLegacyOrderIndexes()).rejects.toThrow("Simulated dropIndex failure");
  });

  it("reuses a failed gateway order and blocks retries while capture is uncertain", async () => {
    const gatewayId = "order_retry_fixture";
    let status = "failed";
    global.fetch = jest.fn(async (url, opts) => ({
      ok: true,
      json: async () =>
        url.endsWith("/orders")
          ? { id: gatewayId, amount: JSON.parse(opts.body).amount, currency: "INR" }
          : url.endsWith("/payments")
            ? { items: [{ id: "pay_retry_fixture", status }] }
            : {
                id: "pay_retry_fixture",
                order_id: gatewayId,
                status,
                amount: 370000,
                currency: "INR",
              },
    }));
    const created = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId });
    const retry = () =>
      request(app)
        .post("/api/customers/payments/orders/" + created.body.data.orderId + "/retry")
        .set("Cookie", customerCookies);
    expect((await retry()).body.data.razorpayOrderId).toBe(gatewayId);
    status = "authorized";
    const uncertain = await retry();
    expect(uncertain.status).toBe(409);
    expect(uncertain.body.code).toBeUndefined();
    status = "captured";
    expect((await retry()).body.data.status).toBe("paid");
    expect((await retry()).body.data.status).toBe("paid");
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(8);
    expect(await Order.countDocuments()).toBe(1);
    await Order.findByIdAndUpdate(created.body.data.orderId, {
      $set: {
        orderStatus: "cancelled",
        "payment.status": "refund_pending",
        "payment.refundStatus": "pending",
      },
    });
    expect((await retry()).body.code).toBeUndefined();
    await Order.findByIdAndUpdate(created.body.data.orderId, {
      $set: { "payment.status": "refunded", "payment.refundStatus": "processed" },
    });
    const closed = await retry();
    expect(closed.status).toBe(409);
    expect(closed.body.code).toBe("PAYMENT_ATTEMPT_CLOSED");
  });
  it("verifyPayment and reconcilePayment refuse to mark authorized (non-captured) payments as paid", async () => {
    const rzpOrderId = "order_auth_only_1";
    const rzpPaymentId = "pay_auth_only_1";

    global.fetch = jest.fn(async (url, opts) => {
      if (url === "https://api.razorpay.com/v1/orders") {
        const body = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => ({ id: rzpOrderId, amount: body.amount, currency: "INR" }),
        };
      }
      if (url === `https://api.razorpay.com/v1/payments/${rzpPaymentId}`) {
        return {
          ok: true,
          json: async () => ({
            id: rzpPaymentId,
            order_id: rzpOrderId,
            status: "authorized",
            currency: "INR",
            amount: (2 * 1000 + 2 * 800 + 100) * 100,
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const createRes = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId });
    expect(createRes.status).toBe(201);

    // 1. verifyPayment receives valid signature, but Razorpay says status: "authorized" (not captured)
    const verifyRes = await request(app)
      .post("/api/customers/payments/verify")
      .set("Cookie", customerCookies)
      .send({
        razorpay_order_id: rzpOrderId,
        razorpay_payment_id: rzpPaymentId,
        razorpay_signature: signRazorpay(rzpOrderId, rzpPaymentId),
      });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.status).toBe("pending");

    let orderInDb = await Order.findById(createRes.body.data.orderId);
    expect(orderInDb.payment.status).toBe("pending");
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(10);

    // 2. reconcilePayment ALSO retains pending for "authorized"
    const reconAuthRes = await request(app)
      .post("/api/customers/payments/reconcile")
      .set("Cookie", customerCookies)
      .send({ razorpayOrderId: rzpOrderId, razorpayPaymentId: rzpPaymentId });

    expect(reconAuthRes.status).toBe(200);
    expect(reconAuthRes.body.data.status).toBe("pending");
    orderInDb = await Order.findById(createRes.body.data.orderId);
    expect(orderInDb.payment.status).toBe("pending");

    // 3. Gateway later confirms "captured" -> reconcile marks paid, deducts stock, records paidAt
    global.fetch = jest.fn(async (url) => {
      if (url === `https://api.razorpay.com/v1/payments/${rzpPaymentId}`) {
        return {
          ok: true,
          json: async () => ({
            id: rzpPaymentId,
            order_id: rzpOrderId,
            status: "captured",
            currency: "INR",
            amount: (2 * 1000 + 2 * 800 + 100) * 100,
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const confirmCapture = () =>
      request(app)
        .post("/api/customers/payments/reconcile")
        .set("Cookie", customerCookies)
        .send({ razorpayOrderId: rzpOrderId, razorpayPaymentId: rzpPaymentId });

    const captured = await Promise.all([confirmCapture(), confirmCapture()]);
    for (const response of captured) {
      expect(response.status).toBe(200);
      expect(response.body.data.status).toBe("paid");
    }
    orderInDb = await Order.findById(createRes.body.data.orderId);
    expect(orderInDb.payment.status).toBe("paid");
    expect(orderInDb.payment.paidAt).toBeTruthy();
    expect(orderInDb.stockDeducted).toBe(true);
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(8);
    expect((await ProductVariant.findById(variantB._id)).stock).toBe(0);
    const ledger = await InventoryMovement.find({ order: orderInDb._id }).sort("previousStock");
    expect(
      ledger.map(({ type, previousStock, newStock }) => ({
        type,
        previousStock,
        newStock,
      }))
    ).toEqual([
      { type: "sale", previousStock: 2, newStock: 0 },
      { type: "sale", previousStock: 10, newStock: 8 },
    ]);
  });

  it("handles post-checkout stock drop without partial stock deduction, records durable refund_pending -> refunded recovery, and surfaces order in getCustomerOrders", async () => {
    const rzpOrderId = "order_stock_drop_1";
    const rzpPaymentId = "pay_stock_drop_1";
    const totalPaise = (2 * 1000 + 2 * 800 + 100) * 100;
    let refundShouldFail = true;
    let lookupShouldFail = false;
    let gatewayRefunds = [];
    let nextRefundId = "rfnd_auto_001";
    const refundKeys = [];
    const refund = { id: "rfnd_auto_001", amount: totalPaise, payment_id: rzpPaymentId };
    const replacement = { ...refund, id: "rfnd_auto_002" };

    global.fetch = jest.fn(async (url, opts) => {
      if (url === "https://api.razorpay.com/v1/orders") {
        return {
          ok: true,
          json: async () => ({ id: rzpOrderId, amount: totalPaise, currency: "INR" }),
        };
      }
      if (url === `https://api.razorpay.com/v1/payments/${rzpPaymentId}`) {
        return {
          ok: true,
          json: async () => ({
            id: rzpPaymentId,
            order_id: rzpOrderId,
            status: "captured",
            currency: "INR",
            amount: totalPaise,
          }),
        };
      }
      if (url === `https://api.razorpay.com/v1/payments/${rzpPaymentId}/refund`) {
        refundKeys.push(opts.headers["X-Refund-Idempotency"]);
        if (refundShouldFail) {
          return { ok: false, status: 502 };
        }
        return { ok: true, json: async () => ({ ...refund, id: nextRefundId, status: "pending" }) };
      }
      if (url === `https://api.razorpay.com/v1/payments/${rzpPaymentId}/refunds`) {
        if (lookupShouldFail) return { ok: false, status: 502 };
        return { ok: true, json: async () => ({ items: gatewayRefunds }) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const createRes = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId });
    expect(createRes.status).toBe(201);

    // Another customer consumes variantB stock before capture completes (variantA still has 10)
    await ProductVariant.updateOne({ _id: variantB._id }, { $set: { stock: 1 } });

    const verifyRes = await request(app)
      .post("/api/customers/payments/verify")
      .set("Cookie", customerCookies)
      .send({
        razorpay_order_id: rzpOrderId,
        razorpay_payment_id: rzpPaymentId,
        razorpay_signature: signRazorpay(rzpOrderId, rzpPaymentId),
      });

    expect(verifyRes.status).toBe(200);
    // Refund API failed transiently -> durable refund_pending recorded, NO partial deduction on variantA!
    expect(verifyRes.body.data.status).toBe("refund_pending");
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(10);
    expect((await ProductVariant.findById(variantB._id)).stock).toBe(1);

    const pendingRecoveryOrder = await Order.findById(createRes.body.data.orderId);
    expect(pendingRecoveryOrder.payment.status).toBe("refund_pending");
    expect(pendingRecoveryOrder.payment.razorpayPaymentId).toBe(rzpPaymentId);
    expect(pendingRecoveryOrder.fulfillmentRecoveryNeeded).toBe(true);
    expect(pendingRecoveryOrder.stockDeducted).toBe(false);

    // Customer CAN see their order in getCustomerOrders (never hidden in pending limbo)
    const customerOrdersBefore = await request(app)
      .get("/api/customers/payments/orders")
      .set("Cookie", customerCookies);
    expect(customerOrdersBefore.status).toBe(200);
    expect(customerOrdersBefore.body.data).toHaveLength(1);
    expect(customerOrdersBefore.body.data[0].payment.status).toBe("refund_pending");

    // Reconciliation retries automatic refund once gateway recovers
    refundShouldFail = false;
    const reconcile = () =>
      request(app)
        .post("/api/customers/payments/reconcile")
        .set("Cookie", customerCookies)
        .send({ razorpayOrderId: rzpOrderId, razorpayPaymentId: rzpPaymentId });
    const pending = await reconcile();
    expect(pending.status).toBe(200);
    expect(pending.body.data.status).toBe("refund_pending");
    expect((await Order.findById(pendingRecoveryOrder._id)).payment.refundStatus).toBe("pending");

    await CustomerProfile.updateOne({ _id: customerProfile._id }, { $set: { isActive: false } });
    const newCheckout = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId });
    expect(newCheckout.status).toBe(403);

    lookupShouldFail = true;
    expect((await reconcile()).body.data.status).toBe("refund_pending");
    let storedPayment = (await Order.findById(pendingRecoveryOrder._id)).payment;
    expect(storedPayment).toMatchObject({ refundId: refund.id, refundStatus: "pending" });
    expect(refundKeys).toHaveLength(2);

    lookupShouldFail = false;
    gatewayRefunds = [{ ...refund, status: "failed" }];
    refundShouldFail = true;
    nextRefundId = replacement.id;
    expect((await reconcile()).body.data.status).toBe("refund_pending");
    storedPayment = (await Order.findById(pendingRecoveryOrder._id)).payment;
    expect(storedPayment.refundAttempt).toBe(1);
    expect(storedPayment.refundId).toBeUndefined();

    refundShouldFail = false;
    expect((await reconcile()).body.data.status).toBe("refund_pending");
    gatewayRefunds.push({ ...replacement, status: "processed" });
    const reconRes = await request(app)
      .patch(`/api/orders/${pendingRecoveryOrder.id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "cancelled" });
    expect(reconRes.status).toBe(200);
    expect(reconRes.body.data.payment.status).toBe("refunded");
    const originalKey = `order-refund-${pendingRecoveryOrder.id}`;
    expect(refundKeys).toEqual([originalKey, originalKey, `${originalKey}-1`, `${originalKey}-1`]);

    const refundedOrder = await Order.findById(createRes.body.data.orderId);
    expect(refundedOrder.payment.status).toBe("refunded");
    expect(refundedOrder.payment.refundId).toBe(replacement.id);
    expect(refundedOrder.payment.refundStatus).toBe("processed");
    expect(refundedOrder.fulfillmentRecoveryNeeded).toBe(false);
    expect(refundedOrder.orderStatus).toBe("cancelled");
  });
});

describe("Admin Orders RBAC, Stats paidAt, Visibility, Lookup & Cancel Refund/Restock", () => {
  const seedPaidOrder = async ({
    orderNumber = "ORD-20261112-ADMIN1",
    paymentStatus = "paid",
    paidAt = new Date(),
    createdAt = new Date(),
    variantBStockAfterSale = 0,
  } = {}) => {
    await ProductVariant.updateOne({ _id: variantA._id }, { $set: { stock: 8 } });
    await ProductVariant.updateOne(
      { _id: variantB._id },
      { $set: { stock: variantBStockAfterSale } }
    );

    const doc = await Order.create({
      orderNumber,
      customer: customerProfile._id,
      items: [
        {
          product: variantA.product,
          variantId: variantA._id,
          name: "Heavyweight Hoodie",
          quantity: 2,
          unitPrice: 1000,
        },
        {
          product: variantB.product,
          variantId: variantB._id,
          name: "Heavyweight Hoodie",
          quantity: 2,
          unitPrice: 800,
        },
      ],
      shippingAddress: {
        fullName: "Test Buyer",
        phone: "+919876500111",
        line1: "42 Market Road",
        city: "Mumbai",
        postalCode: "400001",
      },
      subtotal: 3600,
      shipping: 100,
      total: 3700,
      payment: {
        method: "razorpay",
        status: paymentStatus,
        razorpayOrderId: `rzp_ord_${orderNumber}`,
        razorpayPaymentId: paymentStatus === "paid" ? `pay_${orderNumber}` : undefined,
        paidAt: paymentStatus === "paid" ? paidAt : undefined,
      },
      stockDeducted: paymentStatus === "paid",
    });

    if (createdAt) {
      await mongoose.connection.db
        .collection("orders")
        .updateOne({ _id: doc._id }, { $set: { createdAt } });
    }
    return Order.findById(doc._id);
  };

  const capturedPayment = (order, amountRefunded = 0) =>
    Response.json({
      id: order.payment.razorpayPaymentId,
      order_id: order.payment.razorpayOrderId,
      status: "captured",
      amount: Math.round(order.total * 100),
      amount_refunded: amountRefunded,
      currency: "INR",
    });

  it("reviews prepaid returns after physical receipt and refunds once without cancelling the order", async () => {
    const order = await seedPaidOrder();
    const shipping = (method, path) => {
      const endpoint = request(app)[method]("/api/shipping/" + path);
      return endpoint.set("Authorization", "Bearer " + adminToken);
    };
    const refund = () => shipping("post", order.id + "/rto/refund").send({ confirmed: true });
    expect((await shipping("post", "create").send({ orderId: order.id })).status).toBe(201);
    for (const status of [
      "pickup_scheduled",
      "picked_up",
      "rto_initiated",
      "rto_in_transit",
      "rto_delivered",
    ])
      expect((await shipping("patch", `mock/${order.id}/status`).send({ status })).status).toBe(
        200
      );
    const paymentId = order.payment.razorpayPaymentId;
    const base = "https://api.razorpay.com/v1/payments/" + paymentId;
    let submits = 0;
    global.fetch = jest.fn(async (url) => {
      if (url === base) return capturedPayment(order);
      if (url === base + "/refund") {
        submits++;
        return Response.json({
          id: "rfnd_rto_fixture",
          payment_id: paymentId,
          amount: 370000,
          status: "processed",
        });
      }
      throw new Error("Unexpected gateway request");
    });
    expect((await refund()).status).toBe(409);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(
      (
        await shipping("post", order.id + "/rto/receive").send({
          confirmed: true,
          items: [0, 1].map((index) => ({
            index,
            received: 2,
            restockable: 2,
            damaged: 0,
            missing: 0,
          })),
        })
      ).status
    ).toBe(200);
    expect(global.fetch).not.toHaveBeenCalled();
    expect((await refund()).body.data).toEqual({ status: "processed" });
    expect((await refund()).body.data).toEqual({ status: "processed" });
    expect(submits).toBe(1);
    expect(await Order.findById(order.id)).toMatchObject({
      orderStatus: "shipped",
      stockRestored: true,
      payment: { refundStatus: "processed", status: "refunded" },
    });
  });

  it("returns the persisted refund status when another writer finishes the return refund claim", async () => {
    const order = await seedPaidOrder();
    await Shipment.create({
      _id: order.id,
      mode: "mock",
      provider: "mock",
      status: "return_received",
      returnReceipt: { at: new Date() },
    });
    const paymentId = order.payment.razorpayPaymentId;
    const base = "https://api.razorpay.com/v1/payments/" + paymentId;
    global.fetch = jest.fn(async (url) => {
      if (url === base) return capturedPayment(order);
      if (url !== base + "/refund") throw new Error("Unexpected gateway request");
      await Order.updateOne(
        { _id: order.id },
        {
          $set: {
            "payment.refundStatus": "processed",
            "payment.status": "refunded",
            "payment.refundClaimedAt": null,
            "payment.refundId": "rfnd_claim_race",
          },
        }
      );
      return Response.json({
        id: "rfnd_claim_race",
        payment_id: paymentId,
        amount: 370000,
        status: "pending",
      });
    });
    const result = await request(app)
      .post("/api/shipping/" + order.id + "/rto/refund")
      .set("Authorization", "Bearer " + adminToken)
      .send({ confirmed: true });
    expect(result.body.data).toEqual({ status: "processed" });
    expect((await Order.findById(order.id)).payment.status).toBe("refunded");
  });

  it("resumes a confirmed prepaid cancellation with a restarted worker without issuing a second refund", async () => {
    const order = await seedPaidOrder();
    await Order.updateOne({ _id: order._id }, { $set: { shippingMode: "mock" } });
    const shipping = (method, path) => {
      const endpoint = request(app)[method]("/api/shipping/" + path);
      return endpoint.set("Authorization", "Bearer " + adminToken);
    };
    expect((await shipping("post", "create").send({ orderId: order.id })).status).toBe(201);
    expect(
      (
        await shipping("patch", `mock/${order.id}/status`).send({
          cancelOutcome: "pending",
        })
      ).status
    ).toBe(200);
    const cancel = () =>
      request(app)
        .post("/api/orders/" + order.id + "/cancel")
        .set("Authorization", "Bearer " + adminToken);
    expect((await cancel()).status).toBe(409);
    const paymentId = order.payment.razorpayPaymentId;
    const base = "https://api.razorpay.com/v1/payments/" + paymentId;
    const refund = {
      id: "rfnd_cancel_fixture",
      payment_id: paymentId,
      amount: 370000,
      status: "pending",
    };
    let submits = 0;
    global.fetch = jest.fn(async (url) => {
      if (url === base) return capturedPayment(order);
      if (url === base + "/refunds") return Response.json({ items: [refund] });
      if (url === base + "/refund") {
        submits++;
        return Response.json(refund);
      }
      throw new Error("Unexpected gateway request");
    });
    expect(
      (
        await shipping("patch", `mock/${order.id}/status`).send({
          status: "cancelled",
        })
      ).status
    ).toBe(200);
    expect((await Order.findById(order.id)).payment.status).toBe("refund_pending");
    expect((await ProductVariant.findById(variantA.id)).stock).toBe(8);
    refund.status = "processed";
    await Promise.all([syncDueCancellations(), syncDueCancellations()]);
    expect((await Order.findById(order.id)).orderStatus).toBe("cancelled");
    expect(
      await InventoryMovement.countDocuments({
        order: order.id,
        type: "return",
      })
    ).toBe(2);
    expect(submits).toBe(1);
  });

  it("replays an early refund webhook and finishes stock restoration once", async () => {
    const order = await seedPaidOrder();
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = "fixture-refund-secret";
    const entity = {
      id: "rfnd_fixture",
      payment_id: order.payment.razorpayPaymentId,
      amount: Math.round(order.total * 100),
      status: "processed",
    };
    const payload = JSON.stringify({ event: "refund.processed", payload: { refund: { entity } } });
    const post = () =>
      request(app)
        .post("/api/webhooks/razorpay")
        .set("Content-Type", "application/json")
        .set(
          "X-Razorpay-Signature",
          crypto
            .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
            .update(payload)
            .digest("hex")
        )
        .send(payload);
    try {
      await Order.updateOne(
        { _id: order._id },
        {
          $set: {
            "payment.refundStatus": "pending",
            "payment.status": "refund_pending",
          },
        }
      );
      expect((await post()).status).toBe(503);
      await Order.updateOne({ _id: order._id }, { $set: { "payment.refundId": entity.id } });
      for (let i = 0; i < 2; i++) expect((await post()).status).toBe(204);
      const cancelled = await request(app)
        .post("/api/customers/payments/orders/" + order._id + "/cancel")
        .set("Cookie", customerCookies);
      expect(cancelled.body.data?.orderStatus).toBe("cancelled");
      expect((await ProductVariant.findById(variantA._id)).stock).toBe(10);
      expect((await Order.findById(order._id)).payment.status).toBe("refunded");
    } finally {
      if (secret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
      else process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    }
  });
  it("clears stale fulfillment recovery on a processed return refund replay without cancelling the order", async () => {
    const order = await seedPaidOrder();
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = "fixture-refund-secret";
    const entity = {
      id: "rfnd_return_fixture",
      payment_id: order.payment.razorpayPaymentId,
      amount: Math.round(order.total * 100),
      status: "processed",
    };
    const payload = JSON.stringify({
      event: "refund.processed",
      payload: { refund: { entity } },
    });
    const signature = crypto
      .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(payload)
      .digest("hex");
    const replay = () =>
      request(app)
        .post("/api/webhooks/razorpay")
        .set("Content-Type", "application/json")
        .set("X-Razorpay-Signature", signature)
        .send(payload);
    try {
      await Order.updateOne(
        { _id: order.id },
        {
          $set: {
            orderStatus: "shipped",
            returnRefundApprovedAt: new Date(),
            fulfillmentRecoveryNeeded: true,
            "payment.refundId": entity.id,
            "payment.refundStatus": "processed",
            "payment.status": "refunded",
          },
        }
      );
      for (const response of await Promise.all([replay(), replay()]))
        expect(response.status).toBe(204);
      expect(await Order.findById(order.id)).toMatchObject({
        orderStatus: "shipped",
        fulfillmentRecoveryNeeded: false,
        stockRestored: false,
      });
      expect(
        await InventoryMovement.countDocuments({
          order: order.id,
          type: "return",
        })
      ).toBe(0);
    } finally {
      if (secret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
      else process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    }
  });

  it("restricts PATCH status and seen mutations to admin/super_admin while allowing staff reads", async () => {
    const order = await seedPaidOrder();

    // Staff CAN read stats, list, detail
    expect(
      (await request(app).get("/api/orders/stats").set("Authorization", `Bearer ${staffToken}`))
        .status
    ).toBe(200);
    expect(
      (await request(app).get("/api/orders").set("Authorization", `Bearer ${staffToken}`)).status
    ).toBe(200);
    expect(
      (
        await request(app)
          .get(`/api/orders/${order._id}`)
          .set("Authorization", `Bearer ${staffToken}`)
      ).status
    ).toBe(200);

    // Staff CANNOT mutate status or seen
    const statusRes = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set("Authorization", `Bearer ${staffToken}`)
      .send({ orderStatus: "packed" });
    expect(statusRes.status).toBe(403);

    const seenRes = await request(app)
      .patch(`/api/orders/${order._id}/seen`)
      .set("Authorization", `Bearer ${staffToken}`);
    expect(seenRes.status).toBe(403);

    // Admin CAN update non-cancel status and mark seen
    const adminSeenRes = await request(app)
      .patch(`/api/orders/${order._id}/seen`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(adminSeenRes.status).toBe(200);
    expect(adminSeenRes.body.data.adminSeen).toBe(true);

    const adminPackRes = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "packed" });
    expect(adminPackRes.status).toBe(200);
    expect(adminPackRes.body.data.orderStatus).toBe("packed");
  });

  it("uses payment.paidAt instead of createdAt for todayRevenue and todayCount", async () => {
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    // Created yesterday, paid today -> SHOULD count today
    await seedPaidOrder({
      orderNumber: "ORD-PAID-TODAY-1",
      createdAt: yesterday,
      paidAt: now,
    });
    // Created today, paid yesterday -> SHOULD NOT count today
    await seedPaidOrder({
      orderNumber: "ORD-PAID-YDAY-2",
      createdAt: now,
      paidAt: yesterday,
    });

    const statsRes = await request(app)
      .get("/api/orders/stats")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(statsRes.status).toBe(200);
    expect(statsRes.body.data.todayCount).toBe(1);
    expect(statsRes.body.data.todayRevenue).toBe(3700);
  });

  it("allows inspecting pending and failed orders in detail lookup while blocking fulfillment updates on unpaid orders", async () => {
    const pendingOrder = await seedPaidOrder({
      orderNumber: "ORD-PEND-1",
      paymentStatus: "pending",
    });
    const failedOrder = await seedPaidOrder({ orderNumber: "ORD-FAIL-1", paymentStatus: "failed" });

    // Listed when filtered by paymentStatus
    const listPending = await request(app)
      .get("/api/orders?paymentStatus=pending")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(listPending.status).toBe(200);
    expect(listPending.body.data.some((o) => o._id === pendingOrder._id.toString())).toBe(true);

    // Detail & invoice lookup succeeds for both pending and failed orders
    const detailPending = await request(app)
      .get(`/api/orders/${pendingOrder._id}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(detailPending.status).toBe(200);
    expect(detailPending.body.data.payment.status).toBe("pending");

    const detailFailed = await request(app)
      .get(`/api/orders/${failedOrder._id}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(detailFailed.status).toBe(200);
    expect(detailFailed.body.data.payment.status).toBe("failed");

    // Fulfillment status updates remain restricted for unpaid orders
    const updatePending = await request(app)
      .patch(`/api/orders/${pendingOrder._id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "packed" });
    expect(updatePending.status).toBe(409);
  });

  it("resolves customer details via customerUser.id projection even when id differs from Mongo _id", async () => {
    const customAuthId = "custom_auth_string_id_999";
    await mongoose.connection.db.collection("customerUser").insertOne({
      _id: new mongoose.Types.ObjectId(),
      id: customAuthId,
      name: "Projected Buyer",
      email: "projected@example.com",
      phoneNumberVerified: true,
      phoneNumber: "+919900011222",
    });

    const customProfile = await CustomerProfile.create({ authUserId: customAuthId });
    const order = await Order.create({
      orderNumber: "ORD-PROJ-1",
      customer: customProfile._id,
      items: [
        {
          product: variantA.product,
          variantId: variantA._id,
          name: "Hoodie",
          quantity: 1,
          unitPrice: 1000,
        },
      ],
      shippingAddress: { line1: "1 St", city: "Pune", postalCode: "411001" },
      subtotal: 1000,
      shipping: 100,
      total: 1100,
      payment: {
        method: "razorpay",
        status: "paid",
        razorpayPaymentId: "pay_proj_1",
        paidAt: new Date(),
      },
    });

    const detailRes = await request(app)
      .get(`/api/orders/${order._id}`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.customer.name).toBe("Projected Buyer");
    expect(detailRes.body.data.customer.email).toBe("projected@example.com");
    expect(detailRes.body.data.customer.phone).toBe("+919900011222");
  });

  it("blocks paid-order cancellation if refund fails or stock restoration fails, and completes both cleanly on success without double refunding", async () => {
    const order = await seedPaidOrder({ orderNumber: "ORD-CANCEL-1" });
    const payId = order.payment.razorpayPaymentId;

    // 1. Refund gateway fails -> cancellation MUST fail; status and stock stay unchanged
    global.fetch = jest.fn(async (url) => {
      if (url === `https://api.razorpay.com/v1/payments/${payId}`) return capturedPayment(order);
      if (url === `https://api.razorpay.com/v1/payments/${payId}/refund`) {
        return { ok: false, status: 502 };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const failRefundRes = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "cancelled" });

    expect(failRefundRes.status).toBe(502);
    let current = await Order.findById(order._id);
    expect(current.orderStatus).toBe("placed");
    expect(current.payment.status).toBe("refund_pending");
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(8);

    // 2. Refund succeeds, but variantB was deleted causing stock restoration to fail ->
    //    transaction aborts (variantA NOT partially restored!), orderStatus STILL NOT cancelled, refundId preserved!
    await ProductVariant.deleteOne({ _id: variantB._id });
    let refundCalls = 0;
    global.fetch = jest.fn(async (url) => {
      if (url === `https://api.razorpay.com/v1/payments/${payId}`) return capturedPayment(order);
      if (url === `https://api.razorpay.com/v1/payments/${payId}/refunds`) {
        return { ok: true, json: async () => ({ items: [] }) };
      }
      if (url === `https://api.razorpay.com/v1/payments/${payId}`) return capturedPayment(order);
      if (url === `https://api.razorpay.com/v1/payments/${payId}/refund`) {
        refundCalls += 1;
        return {
          ok: true,
          json: async () => ({
            id: "rfnd_cancel_1",
            status: "processed",
            payment_id: payId,
            amount: order.total * 100,
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const failRestockRes = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "cancelled" });

    expect(failRestockRes.status).toBe(404);
    expect(refundCalls).toBe(1);
    current = await Order.findById(order._id);
    expect(current.orderStatus).toBe("placed");
    expect(current.payment.status).toBe("refunded");
    expect(current.payment.refundId).toBe("rfnd_cancel_1");
    expect(current.payment.refundStatus).toBe("processed");
    // variantA must NOT have been partially restored due to transaction abort
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(8);

    // Successfully refunded order MUST be blocked from advancing to fulfillment
    const packAfterRefundRes = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "packed" });
    expect(packAfterRefundRes.status).toBe(409);

    // 3. Recreate missing variant with original pre-restock _id and retry cancellation ->
    //    does NOT call Razorpay refund a second time; restores stock via adjustStock & marks cancelled + refunded!
    await ProductVariant.create({
      _id: variantB._id,
      product: variantB.product,
      sku: "HOODIE-NVY-M",
      price: 800,
      stock: 0,
      isActive: true,
    });

    const retryCancelRes = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "cancelled" });

    expect(retryCancelRes.status).toBe(200);
    expect(refundCalls).toBe(1); // No duplicate refund!
    expect(retryCancelRes.body.data.orderStatus).toBe("cancelled");
    expect(retryCancelRes.body.data.payment.status).toBe("refunded");
    expect(retryCancelRes.body.data.stockRestored).toBe(true);

    expect((await ProductVariant.findById(variantA._id)).stock).toBe(10);
    expect((await ProductVariant.findById(variantB._id)).stock).toBe(2);

    const movements = await InventoryMovement.find({
      reason: `Order cancelled: ${order.orderNumber}`,
    });
    expect(movements).toHaveLength(2);
    expect(movements.every((m) => m.type === "return")).toBe(true);
  });

  it("keeps a known refund pending through lookup errors and supports operator reconciliation after a failed replacement", async () => {
    const order = await seedPaidOrder({ orderNumber: "ORD-LOOKUP-FAIL" });
    const paymentId = order.payment.razorpayPaymentId;
    const baseUrl = `https://api.razorpay.com/v1/payments/${paymentId}`;
    const original = { id: "rfnd_original", payment_id: paymentId, amount: order.total * 100 };
    const replacement = { ...original, id: "rfnd_replacement" };
    let refunds = null;
    const refundKeys = [];
    global.fetch = jest.fn(async (url, options) => {
      if (url === baseUrl) return capturedPayment(order);
      if (url === `${baseUrl}/refund`) {
        refundKeys.push(options.headers["X-Refund-Idempotency"]);
        return refundKeys.length === 1
          ? { ok: true, json: async () => ({ ...original, status: "pending" }) }
          : { ok: true, json: async () => ({ ...replacement, status: "failed" }) };
      }
      if (url === `${baseUrl}/refunds` && refunds) {
        return { ok: true, json: async () => ({ items: refunds }) };
      }
      return { ok: false, status: 502 };
    });

    const updateStatus = (orderStatus) =>
      request(app)
        .patch(`/api/orders/${order.id}/status`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ orderStatus });

    expect((await updateStatus("cancelled")).status).toBe(409);
    expect((await updateStatus("cancelled")).status).toBe(502);
    const pending = await Order.findById(order.id);
    expect(pending.payment).toMatchObject({
      status: "refund_pending",
      refundStatus: "pending",
      refundId: original.id,
      refundClaimedAt: null,
    });
    expect(pending.payment.refundError).toBeTruthy();
    expect((await updateStatus("packed")).status).toBe(409);
    expect((await ProductVariant.findById(variantA.id)).stock).toBe(8);

    refunds = [{ ...original, status: "failed" }];
    expect((await updateStatus("cancelled")).status).toBe(409);
    refunds.push({ ...replacement, status: "failed" });
    expect((await updateStatus("cancelled")).status).toBe(409);
    expect((await Order.findById(order.id)).payment).toMatchObject({
      status: "refund_pending",
      refundStatus: "failed",
      refundId: replacement.id,
      refundAttempt: 1,
    });
    const originalKey = `order-refund-${order.id}`;
    expect(refundKeys).toEqual([originalKey, `${originalKey}-1`]);

    const manualRefund = { ...original, id: "rfnd_operator", status: "processed" };
    refunds.push(manualRefund);
    expect((await updateStatus("cancelled")).status).toBe(200);
    const cancelled = await Order.findById(order.id);
    expect(cancelled.orderStatus).toBe("cancelled");
    expect(cancelled.payment).toMatchObject({ status: "refunded", refundId: manualRefund.id });
    expect((await ProductVariant.findById(variantA.id)).stock).toBe(10);
    expect(refundKeys).toHaveLength(2);
  });

  it("reclaims stale pending refund claims only after lease expires and reconciles existing Razorpay refunds without duplicating them", async () => {
    const order = await seedPaidOrder({ orderNumber: "ORD-LEASE-1" });
    const payId = order.payment.razorpayPaymentId;

    // Fresh pending claim must reject concurrent cancel with 409
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          "payment.refundStatus": "pending",
          "payment.refundClaimedAt": new Date(),
        },
      }
    );
    const freshRes = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "cancelled" });
    expect(freshRes.status).toBe(409);

    // Also block fulfillment while refund is in progress
    const freshPackRes = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "packed" });
    expect(freshPackRes.status).toBe(409);

    // Expire lease and mock Razorpay returning an existing processed refund
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          "payment.refundClaimedAt": new Date(Date.now() - 10 * 60 * 1000),
        },
      }
    );

    let refundCreateCalls = 0;
    global.fetch = jest.fn(async (url) => {
      if (url === `https://api.razorpay.com/v1/payments/${payId}/refunds`) {
        return {
          ok: true,
          json: async () => ({
            items: [
              {
                id: "rfnd_existing_lease",
                status: "processed",
                payment_id: payId,
                amount: order.total * 100,
              },
            ],
          }),
        };
      }
      if (url === `https://api.razorpay.com/v1/payments/${payId}/refund`) {
        refundCreateCalls += 1;
        return { ok: true, json: async () => ({ id: "rfnd_dup" }) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const reclaimedRes = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "cancelled" });

    expect(reclaimedRes.status).toBe(200);
    expect(refundCreateCalls).toBe(0);
    expect(reclaimedRes.body.data.payment.refundId).toBe("rfnd_existing_lease");
    expect(reclaimedRes.body.data.payment.status).toBe("refunded");
    expect(reclaimedRes.body.data.orderStatus).toBe("cancelled");
  });

  it("refunds a booked prepaid order only after carrier cancellation and preserves ambiguous refund identity", async () => {
    const order = await seedPaidOrder({ orderNumber: "ORD-BOOKED-REFUND" });
    const booking = await request(app)
      .post("/api/shipping/create")
      .set("Authorization", "Bearer " + adminToken)
      .send({ orderId: order.id });
    expect(booking.status).toBe(201);
    const cancel = () =>
      request(app)
        .post(`/api/orders/${order.id}/cancel`)
        .set("Authorization", "Bearer " + adminToken);
    const paymentId = order.payment.razorpayPaymentId;
    const baseUrl = "https://api.razorpay.com/v1/payments/" + paymentId;
    const refund = {
      id: "refund_ambiguous",
      payment_id: paymentId,
      amount: 370000,
      status: "pending",
      created_at: 1800000000,
    };
    const attempts = [];
    global.fetch = jest.fn(async (url, options) => {
      if (url === baseUrl) return capturedPayment(order);
      if (url === baseUrl + "/refunds") return Response.json({ items: [refund] });
      if (url === baseUrl + "/refund") {
        expect((await Shipment.findById(order.id)).status).toBe("cancelled");
        attempts.push(options.headers["X-Refund-Idempotency"]);
        throw Object.assign(new Error("Gateway response timed out"), { name: "AbortError" });
      }
      throw new Error("Unexpected gateway request");
    });
    expect((await cancel()).status).toBe(504);
    expect((await cancel()).status).toBe(409);
    expect((await Order.findById(order.id)).payment).toMatchObject({
      refundId: refund.id,
      refundPaymentId: paymentId,
      refundAmountPaise: 370000,
      refundStatus: "pending",
    });
    expect((await ProductVariant.findById(variantA.id)).stock).toBe(8);
    refund.status = "processed";
    expect((await cancel()).status).toBe(200);
    expect((await cancel()).status).toBe(200);
    expect(attempts).toHaveLength(1);
    expect(await InventoryMovement.countDocuments({ order: order.id, type: "return" })).toBe(2);
  });

  it("refuses a refund exceeding the remaining captured balance", async () => {
    const order = await seedPaidOrder();
    global.fetch = jest.fn(async () => capturedPayment(order, 10000));
    const result = await request(app)
      .post(`/api/orders/${order.id}/cancel`)
      .set("Authorization", "Bearer " + adminToken);
    expect(result.status).toBe(409);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(await InventoryMovement.countDocuments({ order: order.id, type: "return" })).toBe(0);
  });

  it("returns 504 on Razorpay timeouts and holds fulfillment until the gateway can be reconciled", async () => {
    const order = await seedPaidOrder({ orderNumber: "ORD-TIMEOUT-1" });
    global.fetch = jest.fn(async () => {
      const abortErr = new Error("The operation was aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    });

    const timeoutRes = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "cancelled" });

    expect(timeoutRes.status).toBe(504);
    const updated = await Order.findById(order._id);
    expect(updated.payment).toMatchObject({
      status: "refund_pending",
      refundStatus: "pending",
      refundClaimedAt: null,
    });
    expect(updated.orderStatus).toBe("placed");
    const fulfillment = await request(app)
      .patch(`/api/orders/${order._id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ orderStatus: "packed" });
    expect(fulfillment.status).toBe(409);
  });
});

describe("Shipping and COD checkout", () => {
  const publicCall = (pincode) =>
    request(app).post("/api/shipping/serviceability").send({ pincode });
  const rates = (paymentMethod) =>
    request(app)
      .post("/api/shipping/rates")
      .set("Cookie", customerCookies)
      .send({ addressId, paymentMethod });
  const admin = (method, path) => {
    const endpoint = request(app)[method]("/api/shipping/" + path);
    return endpoint.set("Authorization", "Bearer " + adminToken);
  };
  async function checkout() {
    await CustomerProfile.updateOne(
      { "addresses._id": addressId },
      { $set: { "addresses.$.fullName": "Test Recipient" } }
    );
    const r = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId, paymentMethod: "cod" });
    expect(r.status).toBe(201);
    return r.body.data.orderId;
  }
  async function booked() {
    const id = await checkout();
    expect((await admin("post", "create").send({ orderId: id })).status).toBe(201);
    return id;
  }
  const mockStatus = (id, status, extra = {}) =>
    admin("patch", `mock/${id}/status`).send({ status, ...extra });
  async function reachDelivery(id) {
    for (const status of ["pickup_scheduled", "picked_up", "in_transit", "out_for_delivery"])
      expect((await mockStatus(id, status)).status).toBe(200);
  }
  const attemptFor = async (id) => String((await Shipment.findById(id)).activeNdr);
  const reattempt = (attemptId = String(new mongoose.Types.ObjectId())) => ({
    attemptId,
    reattemptDate: indiaDateTime(new Date(Date.now() + 86400_000)).slice(0, 10),
    reattemptTime: "15:00:00",
    phone: "+919876500111",
    address: "42 Market Road, Mumbai 400001",
    addressType: "home",
  });
  const rto = { confirmed: true, reason: "Customer refused delivery" };

  it("deduplicates repeated failed scans, approves a single reattempt and follows tracking to delivery", async () => {
    const id = await booked();
    await reachDelivery(id);
    const original = await Order.findById(id).lean();
    const at = new Date(Date.now() + 1000).toISOString();
    const event = {
      status: "delivery_failed",
      providerStatus: "Undelivered",
      at,
      reason: "Incorrect address",
      attempt: 1,
    };
    const carrier = jest.spyOn(mockProvider, "trackShipment").mockResolvedValue({
      status: "delivery_failed",
      providerStatus: "Undelivered",
      history: [event, event],
    });
    const path = id + "/ndr/reattempt";
    expect(
      (
        await request(app)
          .post("/api/shipping/" + path)
          .send(reattempt())
      ).status
    ).toBe(401);
    expect((await admin("post", path).send(reattempt())).status).toBe(409);
    await trackShipment(id);
    await trackShipment(id);
    expect(await Ndr.countDocuments({ order: id })).toBe(1);
    const attemptId = await attemptFor(id);
    for (const invalid of [
      { phone: "02012345678" },
      { address: " " },
      { reattemptDate: "2000-01-01" },
    ])
      expect(
        (
          await admin("post", path).send({
            ...reattempt(attemptId),
            ...invalid,
          })
        ).status
      ).toBe(400);
    const action = jest.spyOn(mockProvider, "requestReattempt");
    const results = await Promise.all([
      admin("post", path).send(reattempt(attemptId)),
      admin("post", path).send(reattempt(attemptId)),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(action).toHaveBeenCalledTimes(1);
    expect(await Shipment.findById(id)).toMatchObject({
      status: "delivery_failed",
      resolutionStatus: "reattempt_accepted",
    });
    expect((await admin("post", id + "/ndr/rto").send({ ...rto, attemptId })).status).toBe(409);
    expect((await Order.findById(id).lean()).shippingAddress).toEqual(original.shippingAddress);
    const again = {
      status: "out_for_delivery",
      at: new Date(Date.parse(at) + 1000).toISOString(),
    };
    const done = {
      status: "delivered",
      at: new Date(Date.parse(at) + 2000).toISOString(),
    };
    carrier.mockResolvedValue({
      status: "delivered",
      history: [done, again, event],
    });
    expect(await trackShipment(id)).toMatchObject({ status: "delivered" });
    expect(await Ndr.findOne({ order: id })).toMatchObject({
      status: "resolved",
    });
  });

  it("keeps timed-out actions for review and records a second attempt before RTO", async () => {
    const id = await booked();
    await reachDelivery(id);
    expect(
      (
        await mockStatus(id, "delivery_failed", {
          reason: "Customer unavailable",
          ndrFault: "timeout",
        })
      ).status
    ).toBe(200);
    const firstAttempt = await attemptFor(id);
    expect((await admin("post", id + "/ndr/reattempt").send(reattempt(firstAttempt))).status).toBe(
      504
    );
    expect((await admin("post", id + "/ndr/reattempt").send(reattempt(firstAttempt))).status).toBe(
      409
    );
    expect((await admin("get", "ndr?status=review")).body.data.records).toHaveLength(1);
    expect((await mockStatus(id, "out_for_delivery", { ndrFault: null })).status).toBe(200);
    expect(
      (
        await mockStatus(id, "delivery_failed", {
          reason: "Customer refused delivery",
        })
      ).status
    ).toBe(200);
    expect(await Ndr.countDocuments({ order: id })).toBe(2);
    const attemptId = await attemptFor(id);
    const returnCall = jest.spyOn(mockProvider, "requestRto");
    expect(
      (
        await admin("post", id + "/ndr/rto").send({
          ...rto,
          attemptId: firstAttempt,
        })
      ).status
    ).toBe(409);
    expect(returnCall).not.toHaveBeenCalled();
    expect(
      (
        await admin("post", id + "/ndr/rto").send({
          ...rto,
          attemptId,
          confirmed: false,
        })
      ).status
    ).toBe(400);
    expect((await admin("post", id + "/ndr/rto").send({ ...rto, attemptId })).status).toBe(200);
    expect((await Shipment.findById(id)).status).toBe("delivery_failed");
    expect((await admin("post", id + "/ndr/reattempt").send(reattempt(attemptId))).status).toBe(
      409
    );
    for (const status of ["rto_initiated", "rto_in_transit", "rto_delivered"]) {
      expect((await mockStatus(id, status)).status).toBe(200);
      expect(await InventoryMovement.countDocuments({ order: id, type: "return" })).toBe(0);
    }
    const body = {
      confirmed: true,
      items: [
        { index: 0, received: 2, restockable: 1, damaged: 1, missing: 0 },
        { index: 1, received: 0, restockable: 0, damaged: 0, missing: 2 },
      ],
    };
    const receipt = () => admin("post", id + "/rto/receive").send(body);
    for (const response of await Promise.all([receipt(), receipt()]))
      expect(response.status).toBe(200);
    expect((await receipt()).status).toBe(200);
    expect(await InventoryMovement.countDocuments({ order: id, type: "return" })).toBe(1);
    expect((await ProductVariant.findById(variantA.id)).stock).toBe(9);
    expect((await Order.findById(id)).payment).toMatchObject({
      status: "pending",
      refundStatus: "none",
    });
    expect((await admin("post", id + "/rto/refund").send({ confirmed: true })).status).toBe(409);
    const customer = await request(app)
      .get("/api/customers/payments/orders/" + id)
      .set("Cookie", customerCookies);
    expect(customer.body.data).toMatchObject({
      shipmentStatus: "return_received",
      codPaymentDue: false,
    });
    expect(JSON.stringify(customer.body)).not.toContain("Customer refused delivery");
  });

  it("records an exact settled NDR claim and reopens the attempt without another carrier request", async () => {
    const id = await booked();
    await reachDelivery(id);
    await mockStatus(id, "delivery_failed", { ndrFault: "timeout" });
    const attemptId = await attemptFor(id);
    const carrier = jest.spyOn(mockProvider, "requestReattempt");
    const submit = () => admin("post", id + "/ndr/reattempt").send(reattempt(attemptId));
    expect((await submit()).status).toBe(504);
    const { action } = await Ndr.findById(attemptId);
    const reconcile = (fields) =>
      admin("post", id + "/ndr/reconcile").send({
        attemptId,
        claimId: action.claimId,
        requestedAt: action.requestedAt,
        outcome: "not_applied",
        note: "Carrier confirmed no action in case 42",
        ...fields,
      });
    expect((await reconcile()).status).toBe(409);
    const requestedAt = new Date(Date.now() - 10 * 60_000);
    await Ndr.updateOne({ _id: attemptId }, { $set: { "action.requestedAt": requestedAt } });
    expect((await reconcile()).status).toBe(409);
    expect((await reconcile({ requestedAt })).status).toBe(200);
    expect((await reconcile({ requestedAt })).status).toBe(409);
    expect(carrier).toHaveBeenCalledTimes(1);
    expect(await Ndr.findById(attemptId).lean()).toMatchObject({
      status: "open",
      action: {
        outcome: "not_applied",
        verification: { note: "Carrier confirmed no action in case 42" },
      },
    });
    await admin("patch", "mock/" + id + "/status").send({ ndrFault: null });
    expect((await submit()).status).toBe(200);
    expect((await Ndr.findById(attemptId)).priorActions).toHaveLength(1);
    expect(carrier).toHaveBeenCalledTimes(2);
  });

  it("reconciles remittance details without equating delivery, settlement and collection", async () => {
    const id = await booked();
    await reachDelivery(id);
    await mockStatus(id, "delivered");
    const date = indiaDateTime().slice(0, 10);
    const sync = () => admin("post", "remittances/sync").send({ date });
    const details = () => admin("get", "remittances/details?date=" + date);
    expect((await admin("get", "remittances/pending")).body.data.records).toHaveLength(1);
    expect(
      (
        await request(app)
          .post("/api/shipping/remittances/sync")
          .set("Authorization", "Bearer " + staffToken)
          .send({ date })
      ).status
    ).toBe(403);
    expect((await sync()).status).toBe(200);
    expect((await details()).body.data.records).toEqual([]);
    expect(
      (
        await admin("patch", `mock/${id}/status`).send({
          collection: "collected",
        })
      ).status
    ).toBe(200);
    expect((await sync()).status).toBe(200);
    expect((await details()).body.data.records[0].reconciliation.status).toBe("reconciled");
    const auditCount = await RemittanceAudit.countDocuments();
    expect((await sync()).status).toBe(200);
    expect(await RemittanceAudit.countDocuments()).toBe(auditCount);
    for (const [scenario, issue] of [
      ["deductions", null],
      ["mismatch", "reported_amount_differs_from_expected_cod"],
      ["partial", "reported_amount_differs_from_expected_cod"],
      ["duplicate", "duplicate_awb_entry"],
      ["wrong_reference", "order_reference_mismatch"],
      ["unknown", "unknown_awb"],
      ["multiple", "multiple_summaries"],
    ]) {
      expect((await admin("patch", "mock/remittances").send({ date, scenario })).status).toBe(200);
      expect((await sync()).status).toBe(200);
      const records = (await details()).body.data.records;
      const issues = records.flatMap((row) => row.reconciliation.issues);
      if (issue) expect(issues).toContain(issue);
      else expect(issues).toEqual([]);
    }
    expect((await admin("get", "remittances?date=" + date)).body.data.records).toHaveLength(2);
    const setScenario = (scenario) => admin("patch", "mock/remittances").send({ date, scenario });
    await setScenario("mismatch");
    await sync();
    const stale = (await details()).body.data.records[0];
    await setScenario("partial");
    await sync();
    const current = (await details()).body.data.records[0];
    expect(current._id).toBe(stale._id);
    expect(current.evidenceVersion).not.toBe(stale.evidenceVersion);
    const review = (row) =>
      admin("post", "remittances/review").send({
        id: row._id,
        evidenceVersion: row.evidenceVersion,
        note: "Checked with carrier",
      });
    expect((await review(stale)).status).toBe(409);
    expect((await details()).body.data.records[0].reconciliation.review).toBeUndefined();
    expect((await review(current)).status).toBe(200);
    await setScenario("matching");
    await sync();
    expect((await details()).body.data.records[0].reconciliation.status).toBe("reconciled");
    expect((await admin("get", "remittances?date=" + date)).body.data.records).toHaveLength(1);
    expect(
      await Remittance.countDocuments({
        date,
        type: "summary",
        superseded: true,
      })
    ).toBe(1);
    expect(
      await RemittanceAudit.exists({
        record: current._id,
        "previous.reconciliation.review.note": "Checked with carrier",
      })
    ).toBeTruthy();
    await setScenario("missing");
    await sync();
    expect((await details()).body.data.records).toEqual([]);
    expect(
      await Remittance.countDocuments({
        date,
        type: "detail",
        superseded: true,
      })
    ).toBe(2);
    expect((await admin("get", "remittances/pending")).body.data.records).toHaveLength(1);
    await Remittance.create({
      mode: "production",
      provider: "ithink",
      date,
      type: "summary",
      key: "PROD",
    });
    expect(
      (await admin("get", "remittances?date=" + date)).body.data.records.every(
        (row) => row.mode === "mock"
      )
    ).toBe(true);
  });

  it("paginates mock remittances within the requested India calendar date", async () => {
    const id = await booked();
    const order = await Order.findById(id).lean();
    const date = "2026-12-15";
    const collectedAtMidnight = new Date("2026-12-14T18:30:00.000Z");
    const fixtures = Array.from({ length: 104 }, (_, index) => {
      const _id = new mongoose.Types.ObjectId();
      return {
        order: { ...order, _id, orderNumber: "COD-DATE-" + index },
        shipment: {
          _id,
          mode: "mock",
          provider: "mock",
          status: "delivered",
          awb: "DATE-" + index,
          codCollection:
            index < 51
              ? { status: "collected", remittanceDate: "2026-12-14" }
              : { status: "collected", at: collectedAtMidnight },
        },
      };
    });
    fixtures.at(-1).shipment.codCollection.at = new Date("2026-12-15T18:30:00.000Z");
    fixtures.at(-2).shipment.codCollection = {
      status: "collected",
      remittanceDate: date,
    };
    await Order.insertMany(fixtures.map((entry) => entry.order));
    await Shipment.insertMany(fixtures.map((entry) => entry.shipment));
    const details = await mockRemittanceDetails(date);
    expect(details).toHaveLength(52);
    expect(details[0].awb).toBe("DATE-51");
    expect(details.at(-1).awb).toBe("DATE-102");
    expect(await mockRemittances(date)).toMatchObject([
      { codGeneratedPaise: 52 * order.totalPaise },
    ]);
  });

  it("keeps fetching an older settlement with only a partial set of detail rows", async () => {
    const id = await booked();
    await reachDelivery(id);
    await mockStatus(id, "delivered");
    const shipment = await Shipment.findById(id).lean();
    const date = indiaDateTime(new Date(Date.now() - 3 * 86400_000)).slice(0, 10);
    const amountPaise = (await Order.findById(id)).totalPaise;
    await Shipment.updateOne(
      { _id: id },
      { $set: { codCollection: { status: "collected", amountPaise } } }
    );
    const summary = jest.spyOn(mockProvider, "getRemittances").mockResolvedValue([
      {
        remittanceId: "partial-settlement",
        codGeneratedPaise: amountPaise * 2,
      },
    ]);
    jest.spyOn(mockProvider, "getRemittanceDetails").mockResolvedValue([
      {
        awb: shipment.awb,
        orderReference: shipment.bookingReference,
        amountPaise,
      },
    ]);
    expect((await admin("post", "remittances/sync").send({ date })).status).toBe(200);
    const detail = await Remittance.findOne({ date, type: "detail" }).lean();
    expect(detail.reconciliation.status).toBe("reconciled");
    await RemittanceDay.updateOne({ _id: "mock:" + date }, { $set: { nextSyncAt: new Date(0) } });
    summary.mockClear();
    await syncDueRemittances();
    expect(summary).toHaveBeenCalledWith(date);
  });

  it("does not reconcile or restore stock when pickup wins a pending cancellation", async () => {
    const id = await booked();
    await mockStatus(id, "pickup_scheduled", { cancelOutcome: "pending" });
    const cancel = () =>
      request(app)
        .post("/api/orders/" + id + "/cancel")
        .set("Authorization", "Bearer " + adminToken);
    expect((await cancel()).status).toBe(409);
    expect((await mockStatus(id, "picked_up")).status).toBe(200);
    expect((await mockStatus(id, "cancelled")).status).toBe(409);
    expect(await Shipment.findById(id)).toMatchObject({
      status: "picked_up",
      cancellationPending: false,
    });
    expect(
      (await admin("get", "ndr?status=review")).body.data.records[0].cancellationConflict
    ).toMatch(/pickup/);
    expect(await InventoryMovement.countDocuments({ order: id, type: "return" })).toBe(0);
  });

  it("retains cancelled booking history after delayed shipment-only confirmation and flags its AWB remittance", async () => {
    const id = await booked();
    const original = await Shipment.findById(id).lean();
    await admin("patch", `mock/${id}/status`).send({
      cancelOutcome: "pending",
    });
    expect((await admin("post", id + "/cancel")).status).toBe(202);
    expect((await mockStatus(id, "cancelled")).status).toBe(200);
    expect((await mockStatus(id, "cancelled")).status).toBe(200);
    expect(await Order.findById(id)).toMatchObject({
      orderStatus: "placed",
      stockRestored: false,
    });
    expect(await InventoryMovement.countDocuments({ order: id, type: "return" })).toBe(0);
    expect((await admin("post", "create").send({ orderId: id })).status).toBe(201);
    expect((await Shipment.findById(id)).awb).not.toEqual(original.awb);
    await reachDelivery(id);
    await mockStatus(id, "delivered");
    const date = indiaDateTime().slice(0, 10);
    jest.spyOn(mockProvider, "getRemittances").mockResolvedValue([{ remittanceId: "historical" }]);
    jest.spyOn(mockProvider, "getRemittanceDetails").mockResolvedValue([
      {
        awb: original.awb,
        orderReference: original.bookingReference,
        amountPaise: 100,
        deliveredAt: null,
      },
    ]);
    expect((await admin("post", "remittances/sync").send({ date })).status).toBe(200);
    const response = await admin("get", "remittances/details?date=" + date);
    expect(response.body.data.records[0].reconciliation).toMatchObject({
      orderId: id,
      historical: true,
      status: "disputed",
      bookingReference: original.bookingReference,
      issues: ["booking_not_delivered"],
    });
  });
  it("validates the saved recipient before calculating a checkout quote or creating a payment", async () => {
    await CustomerProfile.updateOne(
      { "addresses._id": addressId },
      { $set: { "addresses.$.phone": "02012345678" } }
    );
    global.fetch = jest.fn();
    for (const [path, body] of [
      ["quote", { addressId }],
      ["orders", { addressId }],
      ["orders", { addressId, paymentMethod: "cod" }],
    ]) {
      const response = await request(app)
        .post("/api/customers/payments/" + path)
        .set("Cookie", customerCookies)
        .send(body);
      expect(response.status).toBe(422);
      expect(response.body.code).toBe("INCOMPLETE_DELIVERY_ADDRESS");
    }
    expect(global.fetch).not.toHaveBeenCalled();
    expect(await Order.countDocuments()).toBe(0);
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(10);
  });
  it("normalizes and snapshots the selected address at checkout", async () => {
    await CustomerProfile.updateOne(
      { "addresses._id": addressId },
      {
        $set: {
          "addresses.$.phone": "98765-00111",
          "addresses.$.country": "IN",
          "addresses.$.line2": "Flat 8",
        },
      }
    );
    const orderId = await checkout();
    await CustomerProfile.updateOne(
      { "addresses._id": addressId },
      { $set: { "addresses.$.line2": "Flat 10" } }
    );
    const order = await Order.findById(orderId).lean();
    expect(order.shippingAddress).toMatchObject({
      fullName: "Test Recipient",
      line2: "Flat 8",
      phone: "+919876500111",
      country: "India",
    });
    expect((await admin("post", "create").send({ orderId })).status).toBe(201);
  });
  it("returns both payment eligibility flags and blocks an ineligible submission", async () => {
    const quote = (paymentMethod) =>
      request(app)
        .post("/api/customers/payments/quote")
        .set("Cookie", customerCookies)
        .send({ addressId, paymentMethod });
    for (const [postalCode, eligibility] of [
      ["400001", { prepaid: true, cod: true }],
      ["888888", { prepaid: true, cod: false }],
      ["999999", { prepaid: false, cod: false }],
    ]) {
      await CustomerProfile.updateOne(
        { "addresses._id": addressId },
        { $set: { "addresses.$.postalCode": postalCode } }
      );
      const response = await quote("cod");
      expect(response.status).toBe(200);
      expect(response.body.data.eligibility).toEqual(eligibility);
      expect(Boolean(response.body.data.delivery)).toBe(eligibility.cod);
      if (!eligibility.cod) {
        const order = await request(app)
          .post("/api/customers/payments/orders")
          .set("Cookie", customerCookies)
          .send({ addressId, paymentMethod: "cod" });
        expect(order.status).toBe(422);
      }
    }
    expect(await Order.countDocuments()).toBe(0);
  });

  it("keeps alternative payment eligibility when one method has no carrier rate", async () => {
    const ratesForMethod = mockProvider.getShippingRates.bind(mockProvider);
    jest
      .spyOn(mockProvider, "getShippingRates")
      .mockImplementation((input) =>
        input.method === "prepaid" ? Promise.resolve([]) : ratesForMethod(input)
      );
    const quote = (paymentMethod) =>
      request(app)
        .post("/api/customers/payments/quote")
        .set("Cookie", customerCookies)
        .send({ addressId, paymentMethod });
    const prepaid = await quote("prepaid");
    expect(prepaid.status).toBe(200);
    expect(prepaid.body.data).toMatchObject({
      eligibility: { prepaid: true, cod: true },
      deliveryError: { code: "NO_ELIGIBLE_COURIER" },
      pricing: { canCheckout: false },
    });
    expect(prepaid.body.data.delivery).toBeUndefined();
    expect((await quote("cod")).body.data.pricing.canCheckout).toBe(true);
    const order = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId, paymentMethod: "prepaid", quoteId: prepaid.body.data.pricing.quoteId });
    expect(order.status).toBe(422);
    expect(await Order.countDocuments()).toBe(0);
  });

  it("enforces conflicting payment policies for guests and customer checkout", async () => {
    const { category, brand } = await Product.findById(variantA.product).lean();
    const other = await Product.create({
      name: "COD-only case",
      slug: "cod-only-case",
      category,
      brand,
      status: "active",
      paymentPolicy: "cod_only",
    });
    await ProductVariant.updateOne({ _id: variantB._id }, { product: other._id });
    await Product.updateOne({ _id: variantA.product }, { paymentPolicy: "prepaid_only" });
    const items = [variantA, variantB].map(({ id }) => ({ variantId: id, quantity: 1 }));
    const guest = await request(app).post("/api/customers/cart/quote").send({ items });
    expect(guest.body.data).toMatchObject({
      eligibility: { prepaid: false, cod: false },
      pricing: { canCheckout: false },
    });
    expect(guest.body.data.eligibilityReasons.cod.products[0].id).toBe(String(variantA.product));
    const select = (paymentMethod, variantId) =>
      request(app)
        .post("/api/customers/payments/orders")
        .set("Cookie", customerCookies)
        .send({ addressId, paymentMethod, variantId, quantity: 1 });
    expect((await select("cod", variantA.id)).body.code).toBe("PRODUCT_PAYMENT_RESTRICTED");
    expect((await select("prepaid", variantB.id)).body.code).toBe("PRODUCT_PAYMENT_RESTRICTED");
    expect(await Order.countDocuments()).toBe(0);
  });

  it("waives carriage only when every item is free and retains the COD surcharge and carrier quote", async () => {
    const { category, brand } = await Product.findById(variantA.product).lean();
    const other = await Product.create({
      name: "Standard case",
      slug: "standard-case",
      category,
      brand,
      status: "active",
    });
    await ProductVariant.updateOne({ _id: variantB._id }, { product: other._id });
    await Product.updateOne({ _id: variantA.product }, { shippingPolicy: "free" });
    const quote = (selection = {}) =>
      request(app)
        .post("/api/customers/payments/quote")
        .set("Cookie", customerCookies)
        .send({ addressId, paymentMethod: "cod", ...selection });
    const onlyFree = await quote({ variantId: variantA.id, quantity: 1 });
    expect(onlyFree.body.data.pricing).toMatchObject({
      shippingPaise: 0,
      codFeePaise: 3000,
      canCheckout: true,
    });
    expect(onlyFree.body.data.delivery.options[0].carrierChargePaise).toBeGreaterThan(3000);
    const mixed = await quote();
    expect(mixed.body.data.pricing.shippingPaise).toBeGreaterThan(0);
    await CustomerProfile.updateOne(
      { "addresses._id": addressId },
      { $set: { "addresses.$.postalCode": "999999" } }
    );
    expect(
      (await quote({ variantId: variantA.id, quantity: 1 })).body.data.pricing.canCheckout
    ).toBe(false);
  });

  it("checks pincodes and quotes prepaid and COD from stored cart data", async () => {
    expect((await publicCall("01234")).status).toBe(400);
    expect((await publicCall("999999")).body.data.serviceable).toBe(false);
    expect((await publicCall("888888")).body.data.cod).toBe(false);
    expect((await publicCall("400001")).body.data.prepaid).toBe(true);
    const prepaid = (await rates("prepaid")).body.data;
    expect(prepaid.options).toHaveLength(2);
    expect(prepaid.parcel).toMatchObject({ sample: true, weightKg: 0.8, heightCm: 8 });
    expect((await rates("cod")).body.data.options[0].chargePaise).toBeGreaterThan(
      prepaid.options[0].chargePaise
    );
  });
  it("lets admins complete older paid orders without allowing carrier-managed transitions", async () => {
    const id = await checkout();
    const status = (orderStatus) =>
      request(app)
        .patch("/api/orders/" + id + "/status")
        .set("Authorization", "Bearer " + adminToken)
        .send({ orderStatus });
    await Order.findByIdAndUpdate(id, { $set: { "payment.status": "paid" } });
    expect((await status("shipped")).status).toBe(409);
    await Order.findByIdAndUpdate(id, {
      $unset: { shippingMode: 1 },
      $set: { shippingCancellationRequested: true },
    });
    expect((await status("shipped")).status).toBe(409);
    await Order.findByIdAndUpdate(id, { $unset: { shippingCancellationRequested: 1 } });
    expect((await status("shipped")).body.data.orderStatus).toBe("shipped");
    await Shipment.create({ _id: id, mode: "staging", status: "processing" });
    expect((await status("delivered")).status).toBe(409);
    await Shipment.deleteOne({ _id: id });
    expect((await status("delivered")).body.data.orderStatus).toBe("delivered");
  });

  it("recovers a delivered AWB with the carrier scan time or observation time", async () => {
    const id = await checkout();
    const order = await Order.findById(id);
    await Order.updateOne({ _id: id }, { $set: { shippingBookingActive: true } });
    await Shipment.create({ _id: id, mode: "mock", status: "processing" });

    const awb = "RECOVERED-AWB";
    jest.spyOn(mockProvider, "getDetails").mockResolvedValue({ awb, providerStatus: "Created" });
    const carrier = jest.spyOn(mockProvider, "trackShipment").mockResolvedValue({
      orderReference: "another-order",
      status: "delivered",
      providerStatus: "Delivered",
      history: [],
    });
    expect((await admin("get", id + "/awb")).status).toBe(409);
    expect((await Shipment.findById(id)).awb).toBeUndefined();

    const deliveryScan = "2026-12-22T12:00:00Z";
    carrier.mockResolvedValue({
      orderReference: order.orderNumber,
      status: "delivered",
      providerStatus: "Delivered",
      history: [{ status: "delivered", providerStatus: "Delivered", at: deliveryScan }],
    });
    const recoveries = await Promise.all([admin("get", id + "/awb"), admin("get", id + "/awb")]);
    for (const recovered of recoveries) {
      expect(recovered.status).toBe(200);
      expect(recovered.body.data).toMatchObject({
        awb,
        status: "delivered",
        providerStatus: "Delivered",
      });
    }
    expect(await Shipment.findById(id)).toMatchObject({
      status: "delivered",
      deliveredAt: new Date(deliveryScan),
    });
    expect((await Order.findById(id)).orderStatus).toBe("delivered");

    await Shipment.updateOne({ _id: id }, { $unset: { deliveredAt: 1 } });
    carrier.mockResolvedValue({ status: "delivered", providerStatus: "Delivered", history: [] });
    const observed = Date.now();
    await trackShipment(id);
    expect((await Shipment.findById(id)).deliveredAt.getTime()).toBeGreaterThanOrEqual(observed);
  });

  it("clears only the verified carrier rejection with a lost local acknowledgement", async () => {
    const id = await checkout();
    expect((await admin("post", "create").send({ orderId: id })).status).toBe(201);
    const { awb } = await Shipment.findById(id);
    const requestedAt = new Date(Date.now() - 120_000);
    await Shipment.updateOne(
      { _id: id },
      { $set: { cancellationPending: true, cancellationRequestedAt: requestedAt } }
    );
    const carrier = jest.spyOn(mockProvider, "trackShipment").mockResolvedValue({
      status: "created",
      providerStatus: "Created",
      history: [],
      cancellationRejected: true,
    });
    expect(await trackShipment(id)).toMatchObject({
      cancellationPending: true,
    });
    await expect(
      reconcileShipmentCancellation(id, awb, {
        rejectedAt: new Date(requestedAt.getTime() - 1).toISOString(),
      })
    ).rejects.toMatchObject({ statusCode: 409 });
    carrier.mockResolvedValue({
      status: "created",
      providerStatus: "Created",
      history: [],
    });
    await expect(
      reconcileShipmentCancellation(id, awb, {
        rejectedAt: requestedAt.toISOString(),
      })
    ).rejects.toMatchObject({ statusCode: 409 });
    carrier.mockResolvedValue({
      status: "created",
      providerStatus: "Created",
      history: [],
      cancellationRejected: true,
    });
    await reconcileShipmentCancellation(id, awb, {
      rejectedAt: requestedAt.toISOString(),
    });
    expect((await Shipment.findById(id)).cancellationPending).toBe(false);
    expect((await Order.findById(id)).shippingBookingActive).toBe(true);
  });

  it("books exactly once, restricts access, and delivers through the mock lifecycle", async () => {
    const orderId = await checkout();
    const getStats = () =>
      request(app)
        .get("/api/orders/stats")
        .set("Authorization", "Bearer " + adminToken);
    expect((await getStats()).body.data).toMatchObject({
      newCount: 1,
      pendingCount: 1,
      todayCount: 0,
      todayRevenue: 0,
    });
    const create = () => admin("post", "create").send({ orderId });
    expect((await request(app).post("/api/shipping/create").send({ orderId })).status).toBe(401);
    expect(
      (
        await request(app)
          .post("/api/shipping/create")
          .set("Authorization", "Bearer " + staffToken)
          .send({ orderId })
      ).status
    ).toBe(403);
    const booked = await Promise.all([create(), create()]);
    expect(booked.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await create()).status).toBe(409);
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(8);
    const label = await admin("get", orderId + "/label");
    expect(label.body.data.content).toContain("MOCK SHIPPING LABEL");
    const invoice = () =>
      request(app)
        .get("/api/shipping/" + orderId + "/invoice?download=1")
        .set("Cookie", customerCookies);
    expect((await invoice()).text).toContain("MOCK SAMPLE INVOICE");
    const manifest = await admin("get", orderId + "/manifest?download=1");
    expect(manifest.text).toContain("MOCK SAMPLE MANIFEST");
    const awb = (await admin("get", orderId + "/awb")).body.data.awb;
    expect(awb).toBeTruthy();
    expect((await admin("get", orderId + "/details")).body.data.awb).toBe(awb);
    expect((await admin("post", orderId + "/sync")).body.data.history).toHaveLength(1);
    expect(
      (
        await request(app)
          .get("/api/shipping/" + orderId + "/manifest")
          .set("Cookie", customerCookies)
      ).status
    ).toBe(401);
    const track = () =>
      request(app)
        .get("/api/shipping/" + orderId + "/track")
        .set("Cookie", customerCookies);
    expect((await track()).body.data.status).toBe("created");
    const patch = (body) => admin("patch", "mock/" + orderId + "/status").send(body);
    expect((await patch({ status: "delivered" })).status).toBe(409);
    await patch({ fault: "timeout" });
    expect((await track()).body.data.stale).toBe(true);
    const customerDetail = () =>
      request(app)
        .get("/api/customers/payments/orders/" + orderId)
        .set("Cookie", customerCookies);
    const adminDetail = () =>
      request(app)
        .get("/api/orders/" + orderId)
        .set("Authorization", "Bearer " + adminToken);
    expect((await adminDetail()).body.data.orderStatus).toBe("packed");
    expect(
      (
        await request(app)
          .patch(`/api/orders/${orderId}/status`)
          .set("Authorization", "Bearer " + adminToken)
          .send({ orderStatus: "delivered" })
      ).status
    ).toBe(409);
    for (const [status, orderStatus] of [
      ["pickup_scheduled", "packed"],
      ["picked_up", "shipped"],
      ["in_transit", "shipped"],
      ["out_for_delivery", "out_for_delivery"],
      ["delivered", "delivered"],
    ]) {
      expect((await patch({ status, fault: null })).body.data.status).toBe(status);
      expect((await Order.findById(orderId)).orderStatus).toBe(orderStatus);
      expect((await adminDetail()).body.data.orderStatus).toBe(orderStatus);
      expect((await customerDetail()).body.data.orderStatus).toBe(orderStatus);
      if (status === "out_for_delivery") {
        expect((await getStats()).body.data).toMatchObject({ pendingCount: 1, todayRevenue: 0 });
      }
      if (status === "picked_up")
        expect(
          (
            await request(app)
              .post(`/api/customers/payments/orders/${orderId}/cancel`)
              .set("Cookie", customerCookies)
          ).status
        ).toBe(409);
    }
    expect((await patch({ status: "delivered" })).status).toBe(409);
    expect((await Order.findById(orderId)).payment.status).toBe("pending");
    expect(
      (
        await request(app)
          .post(`/api/orders/${orderId}/cancel`)
          .set("Authorization", "Bearer " + adminToken)
      ).status
    ).toBe(409);
    expect((await track()).body.data.history).toHaveLength(6);
    expect((await track()).body.data.history).toHaveLength(6);
    expect((await admin("post", orderId + "/cancel")).status).toBe(409);
    await Order.updateOne({ _id: orderId }, { $set: { customer: new mongoose.Types.ObjectId() } });
    expect((await track()).status).toBe(404);
    expect((await invoice()).status).toBe(404);
    expect(
      (
        await request(app)
          .post("/api/shipping/rates")
          .set("Cookie", customerCookies)
          .send({ orderId })
      ).status
    ).toBe(404);
  });
  it("cancels an owned COD order and restores booked inventory once", async () => {
    global.fetch = jest.fn();
    const id = await checkout();
    expect((await admin("post", "create").send({ orderId: id })).status).toBe(201);
    for (let i = 0; i < 2; i++) {
      const result = await request(app)
        .post("/api/customers/payments/orders/" + id + "/cancel")
        .set("Cookie", customerCookies);
      expect(result.body.data?.orderStatus).toBe("cancelled");
    }
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(10);
    expect((await Order.findById(id)).payment.status).toBe("pending");
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it("restores unbooked COD stock once under concurrent customer and admin cancellation", async () => {
    global.fetch = jest.fn();
    await Cart.updateOne(
      { customer: customerProfile.id },
      { $pull: { items: { variant: variantB.id } } }
    );
    const id = await checkout();
    const path = `/api/orders/${id}/cancel`;
    expect(
      (
        await request(app)
          .post(path)
          .set("Authorization", "Bearer " + staffToken)
      ).status
    ).toBe(403);
    const results = await Promise.all([
      request(app)
        .post(path)
        .set("Authorization", "Bearer " + adminToken),
      request(app)
        .post(`/api/customers/payments/orders/${id}/cancel`)
        .set("Cookie", customerCookies),
    ]);
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    expect(await Shipment.findById(id)).toBeNull();
    expect(await InventoryMovement.countDocuments({ order: id, type: "return" })).toBe(1);
    expect((await ProductVariant.findById(variantA.id)).stock).toBe(10);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("reconciles duplicate and stale carrier scans through manual sync and the scheduler entry point", async () => {
    const id = await checkout();
    expect((await admin("post", "create").send({ orderId: id })).status).toBe(201);
    const event = {
      status: "in_transit",
      providerStatus: "In Transit",
      at: "2026-12-22T12:00:00Z",
    };
    const carrier = jest.spyOn(mockProvider, "trackShipment").mockResolvedValue({
      status: "in_transit",
      providerStatus: "In Transit",
      history: [event, event],
    });
    await syncDueShipments();
    expect((await Shipment.findById(id)).history).toHaveLength(2);
    expect(carrier).toHaveBeenCalledTimes(1);
    await syncDueShipments();
    expect(carrier).toHaveBeenCalledTimes(1);
    expect((await admin("post", id + "/sync")).body.data.history).toHaveLength(2);
    expect((await Order.findById(id)).orderStatus).toBe("shipped");
    for (const status of ["unknown", "pickup_scheduled", "cancelled"]) {
      carrier.mockResolvedValue({ status, providerStatus: status, history: [event] });
      expect(await trackShipment(id)).toMatchObject({ status: "in_transit" });
    }
    expect((await Shipment.findById(id)).history).toHaveLength(2);
    expect((await Order.findById(id)).orderStatus).toBe("shipped");
  });

  it("keeps inventory reserved during provider failure and pending carrier cancellation", async () => {
    await Cart.updateOne(
      { customer: customerProfile.id },
      { $pull: { items: { variant: variantB.id } } }
    );
    const id = await checkout();
    expect((await admin("post", "create").send({ orderId: id })).status).toBe(201);
    const cancel = () =>
      request(app)
        .post(`/api/orders/${id}/cancel`)
        .set("Authorization", "Bearer " + adminToken);
    await admin("patch", `mock/${id}/status`).send({ fault: "failure" });
    expect((await cancel()).status).toBe(502);
    await admin("patch", `mock/${id}/status`).send({ fault: null });
    const providerCancel = jest
      .spyOn(mockProvider, "cancelShipment")
      .mockResolvedValue({ confirmed: false });
    expect((await cancel()).status).toBe(409);
    expect((await cancel()).status).toBe(409);
    expect(providerCancel).toHaveBeenCalledTimes(1);
    const pending = await Shipment.findById(id);
    expect(pending.cancellationPending).toBe(true);
    expect(pending.cancellationRequestedAt).toBeInstanceOf(Date);
    expect(pending.cancellationAcceptedAt.getTime()).toBeGreaterThanOrEqual(
      pending.cancellationRequestedAt.getTime()
    );
    expect((await ProductVariant.findById(variantA.id)).stock).toBe(8);
    expect((await Order.findById(id)).orderStatus).toBe("packed");
    jest
      .spyOn(mockProvider, "trackShipment")
      .mockResolvedValue({ status: "cancelled", providerStatus: "cancelled", history: [] });
    expect((await admin("post", id + "/sync")).body.data.status).toBe("cancelled");
    expect((await Order.findById(id)).orderStatus).toBe("cancelled");
    expect((await admin("post", "create").send({ orderId: id })).status).toBe(409);
    expect((await cancel()).status).toBe(200);
    expect(await InventoryMovement.countDocuments({ order: id, type: "return" })).toBe(1);
  });

  it("separates and snapshots product discount, weight pricing and the COD fee", async () => {
    await Cart.updateOne(
      { customer: customerProfile.id },
      {
        $set: { items: [{ variant: variantA.id, quantity: 1 }] },
      }
    );
    await ProductVariant.updateOne(
      { _id: variantA.id },
      {
        $set: {
          price: 749,
          salePrice: 599,
          weight: { value: 1.2, unit: "kg" },
        },
      }
    );
    const quote = (paymentMethod) =>
      request(app)
        .post("/api/customers/payments/quote")
        .set("Cookie", customerCookies)
        .send({ addressId, paymentMethod });
    const [cod, prepaid] = await Promise.all([quote("cod"), quote("prepaid")]);
    expect(cod.body.data?.pricing).toMatchObject({
      listSubtotalPaise: 74900,
      discountPaise: 15000,
      shippingPaise: 12500,
      codFeePaise: 3000,
      totalPaise: 75400,
    });
    expect(prepaid.body.data?.pricing).toMatchObject({
      shippingPaise: 12500,
      codFeePaise: 0,
      totalPaise: 72400,
    });
    const id = await checkout();
    await ProductVariant.updateOne({ _id: variantA.id }, { $set: { price: 999, salePrice: 899 } });
    expect(await Order.findById(id)).toMatchObject({
      total: 754,
      shipping: 155,
      productDiscountPaise: 15000,
      shippingPaise: 12500,
      codFeePaise: 3000,
    });
  });

  it("rejects a stale address quote even when both pincodes cost the same", async () => {
    const quote = await request(app)
      .post("/api/customers/payments/quote")
      .set("Cookie", customerCookies)
      .send({ addressId, paymentMethod: "cod" });
    await CustomerProfile.updateOne(
      { "addresses._id": addressId },
      { $set: { "addresses.$.postalCode": "400002" } }
    );
    const result = await request(app)
      .post("/api/customers/payments/orders")
      .set("Cookie", customerCookies)
      .send({ addressId, paymentMethod: "cod", quoteId: quote.body.data.pricing.quoteId });
    expect(result.body.code).toBe("QUOTE_CHANGED");
    expect(await Order.countDocuments()).toBe(0);
  });
  it("reads quantities from the current cart and rejects empty carts and absent addresses", async () => {
    const initial = (await rates("prepaid")).body.data;
    await Cart.updateOne({ customer: customerProfile._id }, { $set: { "items.0.quantity": 3 } });
    expect((await rates("prepaid")).body.data.parcel.weightKg).toBeGreaterThan(
      initial.parcel.weightKg
    );
    await Cart.updateOne({ customer: customerProfile._id }, { $set: { items: [] } });
    expect((await rates("prepaid")).status).toBe(422);
    await CustomerProfile.updateOne({ _id: customerProfile._id }, { $set: { addresses: [] } });
    expect((await rates("prepaid")).status).toBe(404);
  });
  it("retries confirmed mock rejection and cancels without refunding or restocking", async () => {
    const orderId = await checkout();
    expect((await admin("post", "create").send({ orderId, fault: "failure" })).status).toBe(502);
    expect((await admin("post", "create").send({ orderId })).status).toBe(201);
    for (let i = 0; i < 2; i++)
      expect((await admin("post", orderId + "/cancel")).body.data.status).toBe("cancelled");
    const order = await Order.findById(orderId);
    expect(order.payment.status).toBe("pending");
    expect(order.orderStatus).toBe("placed");
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(8);
  });

  it("rebooks only after confirmed cancellation and ignores a late update from the original AWB", async () => {
    global.fetch = jest.fn();
    const id = await checkout();
    const book = () => admin("post", "create").send({ orderId: id });
    const initial = await book();
    expect(initial.status).toBe(201);
    const original = await Shipment.findById(id);
    let release, started;
    const tracking = new Promise((resolve) => {
      release = resolve;
    });
    const carrierStarted = new Promise((resolve) => {
      started = resolve;
    });
    jest.spyOn(mockProvider, "trackShipment").mockImplementationOnce(() => {
      started();
      return tracking;
    });
    const oldUpdate = trackShipment(id);
    await carrierStarted;
    try {
      expect((await book()).status).toBe(409);
      expect((await admin("post", id + "/cancel")).body.data.status).toBe("cancelled");
      const responses = await Promise.all([book(), book()]);
      expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
    } finally {
      release({
        status: "delivered",
        history: [{ status: "delivered", at: "2026-12-22T12:00:00Z" }],
      });
      await oldUpdate;
    }
    const latest = await Shipment.findById(id).lean();
    expect(latest).toMatchObject({ status: "created", cancellationPending: false });
    expect(latest.awb).not.toEqual(original.awb);
    expect(latest.bookingReference).toBe(original.bookingReference + "-R1");
    expect(latest.providerReference).toBe(latest.bookingReference);
    expect(latest.history.map(({ status }) => status)).toEqual(["created"]);
    expect(latest.previousBookings[0]).toMatchObject({
      awb: original.awb,
      providerReference: original.providerReference,
      status: "cancelled",
      history: expect.arrayContaining([expect.objectContaining({ status: "cancelled" })]),
    });
    expect(await Order.findById(id)).toMatchObject({
      orderStatus: "packed",
      shippingBookingActive: true,
      payment: { status: "pending" },
    });
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(8);
    expect(await InventoryMovement.countDocuments({ order: id, type: "return" })).toBe(0);
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it("consumes a COD cart once when two checkouts arrive together", async () => {
    await ProductVariant.updateMany({}, { $set: { stock: 10 } });
    const place = () =>
      request(app)
        .post("/api/customers/payments/orders")
        .set("Cookie", customerCookies)
        .send({ addressId, paymentMethod: "cod" });
    const responses = await Promise.all([place(), place()]);
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await Order.countDocuments()).toBe(1);
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(8);
  });
  it("holds ambiguous bookings until AWB recovery and rejects cancelled and unpaid orders", async () => {
    const orderId = await checkout();
    await Order.updateOne({ _id: orderId }, { $set: { orderStatus: "cancelled" } });
    const create = (extra = {}) => admin("post", "create").send({ orderId, ...extra });
    expect((await create()).status).toBe(409);
    await Order.updateOne(
      { _id: orderId },
      { $set: { orderStatus: "placed", "payment.method": "razorpay" } }
    );
    expect((await create()).status).toBe(409);
    await Order.updateOne({ _id: orderId }, { $set: { "payment.method": "cod" } });
    expect((await create({ fault: "timeout" })).status).toBe(504);
    expect((await admin("get", orderId + "/invoice")).status).toBe(409);
    expect((await admin("get", orderId + "/awb")).status).toBe(409);
    expect((await create()).status).toBe(409);
    expect((await admin("get", orderId + "/track")).body.data).toMatchObject({
      status: "processing",
      stale: true,
    });
    jest.spyOn(mockProvider, "getDetails").mockResolvedValue({
      awb: "RECOVERED-AWB",
      courier: "Mock Surface",
    });
    const pending = await Shipment.findById(orderId);
    jest.spyOn(mockProvider, "trackShipment").mockResolvedValue({
      orderReference: pending.bookingReference,
      status: "created",
      providerStatus: "Created",
      history: [],
    });
    expect((await admin("get", orderId + "/awb")).status).toBe(200);
    expect(await Shipment.findById(orderId)).toMatchObject({
      status: "created",
      awb: "RECOVERED-AWB",
      history: [],
    });
    expect((await create()).status).toBe(409);
    expect((await ProductVariant.findById(variantA._id)).stock).toBe(8);
  });
});
