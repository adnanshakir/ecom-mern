import request from "supertest";
import app from "../app.js";
import User from "../models/admin/user.model.js";
import Category from "../models/admin/category.model.js";
import Brand from "../models/admin/brand.model.js";
import Product from "../models/admin/product.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import ActivityLog from "../models/admin/activityLog.model.js";
import { logActivity } from "../utils/activityLogger.js";
import { connectTestDB, closeTestDB, clearTestDB } from "./setup.js";

let adminToken;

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
});

describe("GET /api/dashboard/stats", () => {
  it("returns zero counts when nothing exists", async () => {
    const res = await request(app)
      .get("/api/dashboard/stats")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.totalProducts).toBe(0);
    expect(res.body.data.totalCategories).toBe(0);
    expect(res.body.data.totalBrands).toBe(0);
  });

  it("reflects real counts and flags low stock items", async () => {
    const category = await Category.create({ name: "Clothing", slug: "clothing" });
    const brand = await Brand.create({ name: "Nike", slug: "nike" });

    await request(app)
      .post("/api/products")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        name: "Low Stock Item",
        description: "Item with low stock threshold for dashboard stats.",
        category: category._id.toString(),
        brand: brand._id.toString(),
        variants: [{ sku: "LOW-001", price: 10, stock: 3 }],
      });

    const res = await request(app)
      .get("/api/dashboard/stats")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.body.data.totalProducts).toBe(1);
    expect(res.body.data.lowStock.count).toBe(1);
    expect(res.body.data.lowStock.items[0].sku).toBe("LOW-001");
  });

  it("logs and returns the create-brand activity", async () => {
    await request(app)
      .post("/api/brands")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "Adidas" });

    const res = await request(app)
      .get("/api/dashboard/stats")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.body.data.latestActivity.length).toBeGreaterThan(0);
    expect(res.body.data.latestActivity[0].description).toMatch(/Created brand/);
  });

  it("returns a bounded, populated low-stock preview with the full count", async () => {
    const category = await Category.create({ name: "Preview category", slug: "preview-category" });
    const brand = await Brand.create({ name: "Preview brand", slug: "preview-brand" });
    const product = await Product.create({
      name: "Preview product",
      slug: "preview-product",
      category: category.id,
      brand: brand.id,
    });
    await ProductVariant.insertMany(
      Array.from({ length: 300 }, (_, index) => ({
        product: product.id,
        sku: `PREVIEW-${index}`,
        price: 100,
        stock: index % 10,
        lowStockThreshold: 10,
      }))
    );
    await ProductVariant.create({
      product: product.id,
      sku: "INACTIVE",
      price: 100,
      stock: 0,
      isActive: false,
    });
    const read = (query) =>
      request(app).get(`/api/dashboard/stats${query}`).set("Authorization", `Bearer ${adminToken}`);
    const full = await read("");
    const preview = await read("?lowStockPreview=1");
    expect(full.status).toBe(200);
    expect(preview.status).toBe(200);
    expect(full.body.data.lowStock.items).toHaveLength(300);
    expect(preview.body.data.lowStock.count).toBe(300);
    expect(
      preview.body.data.lowStock.items.map(({ stock, product }) => [stock, product.name])
    ).toEqual(Array.from({ length: 5 }, () => [0, "Preview product"]));
    expect(Buffer.byteLength(preview.text)).toBeLessThan(Buffer.byteLength(full.text));
    console.info(
      `Dashboard response bytes: full ${Buffer.byteLength(full.text)}, preview ${Buffer.byteLength(preview.text)}`
    );
  });

  it("returns empty recentImports and null csvImportStatus when none exist", async () => {
    const res = await request(app)
      .get("/api/dashboard/stats")
      .set("Authorization", `Bearer ${adminToken}`);

    // field is 'recentImports' in the controller response (not 'recentUploads')
    expect(res.body.data.recentImports).toEqual([]);
    expect(res.body.data.csvImportStatus).toBeNull();
  });

  it("redacts sensitive details in new activity records and the legacy dashboard projection", async () => {
    const user = await User.findOne({ email: "admin@test.com" });
    const event = { userId: user.id, action: "update", resource: "User", resourceId: user.id };
    await logActivity({ ...event, description: "Updated user new@example.com" });
    const stored = await ActivityLog.findOne();
    expect(stored.description).toBe("Updated user [REDACTED EMAIL]");

    const legacy = await ActivityLog.create({
      user: user.id,
      action: event.action,
      resource: event.resource,
      resourceId: event.resourceId,
      description: "Updated user legacy@example.com",
    });
    const res = await request(app)
      .get("/api/dashboard/stats")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.latestActivity.find(({ _id }) => _id === legacy.id).description).toBe(
      "Updated user [REDACTED EMAIL]"
    );
    expect((await ActivityLog.findById(legacy.id)).description).toBe(legacy.description);
  });
});
