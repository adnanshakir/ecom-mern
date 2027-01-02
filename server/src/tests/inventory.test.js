import request from "supertest";
import app from "../app.js";
import User from "../models/admin/user.model.js";
import Category from "../models/admin/category.model.js";
import Brand from "../models/admin/brand.model.js";
import Product from "../models/admin/product.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import { connectTestDB, closeTestDB, clearTestDB } from "./setup.js";
import { randomUUID } from "node:crypto";

let adminToken;
let variantId;

beforeAll(async () => {
  await connectTestDB();
});

afterEach(async () => {
  await clearTestDB();
});

afterAll(async () => {
  await closeTestDB();
});

beforeEach(async () => {
  await User.create({
    name: "Admin",
    email: "admin@test.com",
    password: "Test1234!",
    role: "admin",
  });

  const loginRes = await request(app)
    .post("/api/auth/login")
    .send({ email: "admin@test.com", password: "Test1234!" });

  adminToken = loginRes.body.data.accessToken;

  const category = await Category.create({ name: "Clothing", slug: "clothing" });
  const brand = await Brand.create({ name: "Nike", slug: "nike" });

  const createRes = await request(app)
    .post("/api/products")
    .set("Authorization", `Bearer ${adminToken}`)
    .send({
      name: "Test Shirt",
      description: "Comfortable cotton shirt for testing.",
      category: category._id.toString(),
      brand: brand._id.toString(),
      variants: [{ sku: "SHIRT-001", price: 20, stock: 10 }],
    });

  variantId = createRes.body.data.variants[0]._id;
});

describe("Product creation sets stock via ledger", () => {
  it("creates an initial movement matching the requested stock", async () => {
    const res = await request(app)
      .get(`/api/inventory/movements/${variantId}`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].type).toBe("initial");
    expect(res.body.data[0].newStock).toBe(10);
  });

  it("variant.stock matches the ledger total", async () => {
    const variant = await ProductVariant.findById(variantId);
    expect(variant.stock).toBe(10);
  });
});

it("adjusts selected stock atomically and replays a batch without extra movements", async () => {
  const first = await ProductVariant.findById(variantId);
  const second = await ProductVariant.create({
    product: first.product,
    sku: "SHIRT-002",
    price: 10,
    stock: 8,
  });
  const headers = { Authorization: `Bearer ${adminToken}` };
  const adjust = (body) =>
    request(app).post("/api/inventory/movements/bulk").set(headers).send(body);
  const payload = {
    requestId: randomUUID(),
    productId: String(first.product),
    reason: "Stock count",
    adjustments: [
      { variantId, expectedStock: 10, targetStock: 12 },
      { variantId: second.id, expectedStock: 8, targetStock: 6 },
    ],
  };
  const stale = {
    ...payload,
    adjustments: [payload.adjustments[0], { ...payload.adjustments[1], expectedStock: 9 }],
  };
  expect((await adjust(stale)).body.code).toBe("STOCK_CHANGED");
  expect(await ProductVariant.findById(variantId)).toMatchObject({ stock: 10 });
  const pair = await Promise.all([adjust(payload), adjust(payload)]);
  expect(pair.map((response) => response.status).sort()).toEqual([200, 201]);
  for (const response of pair)
    expect(response.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          variant: variantId,
          previousStock: 10,
          newStock: 12,
          reason: "Stock count",
        }),
        expect.objectContaining({ variant: second.id, previousStock: 8, newStock: 6 }),
      ])
    );
  expect((await adjust({ ...payload, reason: "Different count" })).status).toBe(409);
  const history = await request(app).get(`/api/inventory/movements/${variantId}`).set(headers);
  expect(history.body.data.filter((movement) => movement.type === "correction")).toHaveLength(1);
});

it("serializes concurrent movements, deduplicates retries, and rejects stale absolute corrections", async () => {
  const headers = { Authorization: `Bearer ${adminToken}` };
  const adjust = (body) =>
    request(app)
      .post("/api/inventory/movements")
      .set(headers)
      .send({ variantId, ...body });
  const receipt = { type: "restock", quantity: 5, requestId: randomUUID(), reference: "PO-101" };
  const responses = await Promise.all([
    adjust(receipt),
    adjust(receipt),
    adjust({ type: "damage", quantity: 2, requestId: randomUUID() }),
  ]);
  expect(responses.map((res) => res.status).sort()).toEqual([200, 201, 201]);
  expect((await adjust({ ...receipt, quantity: 4 })).status).toBe(409);
  expect(
    (
      await adjust({
        type: "correction",
        targetStock: 8,
        expectedStock: 10,
        reason: "Physical count",
      })
    ).body.code
  ).toBe("STOCK_CHANGED");
  expect(
    (
      await adjust({
        type: "correction",
        targetStock: 8,
        expectedStock: 13,
        reason: "Physical count",
      })
    ).body.data.movement.quantityChange
  ).toBe(-5);
  const history = await request(app)
    .get(`/api/inventory/movements/${variantId}`)
    .query({ search: "PO-101" })
    .set(headers);
  expect(history.body.data).toHaveLength(1);
  const overview = await request(app)
    .get("/api/inventory")
    .query({ search: "SHIRT-001", limit: 1 })
    .set(headers);
  expect(overview.body.data).toMatchObject([
    { _id: variantId, stock: 8, sku: "SHIRT-001", lastInventoryUpdate: expect.any(String) },
  ]);
  const reconciliation = await request(app)
    .get(`/api/inventory/reconcile/${variantId}`)
    .set(headers);
  expect(reconciliation.body.data).toMatchObject({
    currentStock: 8,
    computedStock: 8,
    hasDrift: false,
  });
});

describe("POST /api/inventory/movements", () => {
  it("restocks and increases stock", async () => {
    const res = await request(app)
      .post("/api/inventory/movements")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ variantId, type: "restock", quantity: 5, reason: "New shipment" });

    expect(res.status).toBe(201);
    expect(res.body.data.variant.stock).toBe(15);
    expect(res.body.data.movement.quantityChange).toBe(5);
  });

  it("records a sale and decreases stock", async () => {
    const res = await request(app)
      .post("/api/inventory/movements")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ variantId, type: "sale", quantity: 3 });

    expect(res.status).toBe(201);
    expect(res.body.data.variant.stock).toBe(7);
    expect(res.body.data.movement.quantityChange).toBe(-3);
  });

  it("rejects a sale that would take stock below 0", async () => {
    const res = await request(app)
      .post("/api/inventory/movements")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ variantId, type: "sale", quantity: 999 });

    expect(res.status).toBe(400);

    const variant = await ProductVariant.findById(variantId);
    expect(variant.stock).toBe(10); // unchanged
  });

  it("applies a signed correction directly", async () => {
    const res = await request(app)
      .post("/api/inventory/movements")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ variantId, type: "correction", quantity: -4, reason: "Recount discrepancy" });

    expect(res.status).toBe(201);
    expect(res.body.data.variant.stock).toBe(6);
  });

  it("rejects a non-correction movement with a negative or zero quantity", async () => {
    const res = await request(app)
      .post("/api/inventory/movements")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ variantId, type: "restock", quantity: -5 });

    expect(res.status).toBe(400);
  });

  it("rejects with no token", async () => {
    const res = await request(app)
      .post("/api/inventory/movements")
      .send({ variantId, type: "restock", quantity: 5 });

    expect(res.status).toBe(401);
  });
});

describe("GET /api/inventory/reconcile/:variantId", () => {
  it("computed stock matches variant.stock when no drift", async () => {
    await request(app)
      .post("/api/inventory/movements")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ variantId, type: "restock", quantity: 5 });

    const res = await request(app)
      .get(`/api/inventory/reconcile/${variantId}`)
      .set("Authorization", `Bearer ${adminToken}`);

    const variant = await ProductVariant.findById(variantId);
    expect(res.body.data.computedStock).toBe(variant.stock);
  });
});
