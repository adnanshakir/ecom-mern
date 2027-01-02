import request from "supertest";
import mongoose from "mongoose";
import app from "../app.js";
import User from "../models/admin/user.model.js";
import Category from "../models/admin/category.model.js";
import Brand from "../models/admin/brand.model.js";
import Product from "../models/admin/product.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import { connectTestDB, closeTestDB, clearTestDB } from "./setup.js";

let adminToken;
let categoryId;
let brandId;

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
  categoryId = category._id.toString();
  brandId = brand._id.toString();
});

describe("POST /api/products", () => {
  it("saves an incomplete draft and publishes it with a generated-SKU default variant", async () => {
    const headers = { Authorization: `Bearer ${adminToken}` };
    const created = await request(app)
      .post("/api/products")
      .set(headers)
      .send({ name: "Draft pouch" });
    expect(created.status).toBe(201);
    const product = created.body.data;
    expect(product.variants).toEqual([]);
    expect((await request(app).get(`/api/public/products/${product.slug}`)).status).toBe(404);
    const edit = (payload) =>
      request(app).put(`/api/products/${product._id}`).set(headers).send(payload);
    expect((await edit({ status: "active" })).status).toBe(400);
    const published = await edit({
      status: "active",
      description: "Cotton pouch",
      images: [{ url: "https://example.com/pouch.png" }],
      category: categoryId,
      brand: brandId,
      shippingDefaults: {
        weight: { value: 8, unit: "oz" },
        dimensionsCm: { length: 20, width: 15, height: 4 },
      },
      variantChanges: { create: [{ price: 99.5, salePrice: 89.25, costPrice: 30, stock: 3 }] },
    });
    expect(published.status).toBe(200);
    const [variant] = published.body.data.variants;
    expect(variant).toMatchObject({
      sku: expect.stringMatching(/^FB-/),
      stock: 3,
      shippingReadiness: { ready: true },
    });
    const duplicate = await request(app)
      .post("/api/products")
      .set(headers)
      .send({
        name: "Another pouch",
        simpleVariant: { price: 20, sku: variant.sku.toLowerCase() },
      });
    expect(duplicate.body.code).toBe("DUPLICATE_SKU");
    const publicProduct = (await request(app).get(`/api/public/products/${product.slug}`)).body
      .data;
    expect(publicProduct.variants[0]).not.toHaveProperty("costPrice");
    expect(publicProduct.variants[0]).not.toHaveProperty("shippingReadiness");
    expect((await edit({ status: "archived" })).status).toBe(200);
    expect((await request(app).get(`/api/public/products/${product.slug}`)).status).toBe(404);
  });

  it("preserves edited variants and stock while rejecting invalid prices and duplicate combinations", async () => {
    const headers = { Authorization: `Bearer ${adminToken}` };
    const small = [{ name: "Size", value: "Small" }];
    const created = await request(app)
      .post("/api/products")
      .set(headers)
      .send({
        name: "Storage case",
        variants: [
          { price: 299, stock: 4, options: small },
          { price: 349, options: [{ name: "Size", value: "Large" }] },
        ],
      });
    expect(created.status).toBe(201);
    const product = created.body.data;
    const [variant] = product.variants;
    const edit = (payload) =>
      request(app).put(`/api/products/${product._id}`).set(headers).send(payload);
    expect(
      (
        await edit({
          variantChanges: { create: [{ price: 25, options: [{ name: "size", value: "small" }] }] },
        })
      ).body.code
    ).toBe("DUPLICATE_COMBINATION");
    expect(
      (
        await edit({
          variantChanges: { update: [{ id: variant._id, changes: { salePrice: 300 } }] },
        })
      ).status
    ).toBe(400);
    const edited = await edit({
      variantChanges: {
        update: [{ id: variant._id.toUpperCase(), changes: { salePrice: 249.99, stock: 1000 } }],
      },
    });
    expect(edited.status).toBe(200);
    expect(edited.body.data.variants).toContainEqual(
      expect.objectContaining({ _id: variant._id, sku: variant.sku, stock: 4, salePrice: 249.99 })
    );
    const detail = await request(app).get(`/api/products/${product._id}`).set(headers);
    expect(detail.body.data.publication).toMatchObject({
      ready: false,
      variants: expect.arrayContaining([
        expect.objectContaining({
          variantId: variant._id,
          issues: expect.arrayContaining([
            { field: "weight", message: "Enter the packed weight." },
            { field: "dimensionsCm", message: "Enter the packed length, width and height." },
          ]),
        }),
      ]),
    });
  });

  it("creates a product with one variant", async () => {
    const res = await request(app)
      .post("/api/products")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        name: "Red Cap",
        description: "Classic red baseball cap made from 100% cotton.",
        category: categoryId,
        brand: brandId,
        variants: [{ sku: "CAP-RED-001", price: 499, stock: 20 }],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.variants).toHaveLength(1);
  });

  it("rejects a product with zero variants", async () => {
    const res = await request(app)
      .post("/api/products")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "Red Cap", category: categoryId, brand: brandId, variants: [] });

    expect(res.status).toBe(400);
  });

  it("rolls back the product if variant creation fails", async () => {
    // TODO: force a variant insert failure (e.g. duplicate SKU across two
    // variants in the same request) and confirm no Product document
    // was left behind afterward — this is the transaction test
  });
});

it("previews all activation failures and revalidates the ready selection before writing", async () => {
  const headers = { Authorization: `Bearer ${adminToken}` };
  const shippingDefaults = {
    weight: { value: 200, unit: "g" },
    dimensionsCm: { length: 10, width: 12, height: 3 },
  };
  const fields = {
    description: "Cotton pouch",
    category: categoryId,
    brand: brandId,
    images: [{ url: "https://example.com/pouch.png" }],
  };
  async function draft(name, extra = {}) {
    const response = await request(app)
      .post("/api/products")
      .set(headers)
      .send({ name, ...extra });
    expect(response.status).toBe(201);
    return response.body.data._id;
  }
  const ready = await draft("Ready pouch", {
    ...fields,
    shippingDefaults,
    variants: [
      { sku: "READY", price: 20 },
      { sku: "INACTIVE", price: 15, isActive: false },
    ],
  });
  const incomplete = await draft("Unpacked pouch", {
    ...fields,
    variants: [{ sku: "UNPACKED", price: 15, options: [{ name: "Size", value: "Large" }] }],
  });
  const empty = await draft("Empty pouch");
  const ids = [ready, incomplete, empty];
  const preview = () =>
    request(app).post("/api/products/bulk/preview-activation").set(headers).send({ ids });
  const activate = (selection) =>
    request(app)
      .patch("/api/products/bulk")
      .set(headers)
      .send({
        ids: selection,
        updates: { status: "active" },
      });
  const summary = (await preview()).body.data;
  expect(summary.readyIds).toEqual([ready]);
  expect(summary.incomplete).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: incomplete,
        name: "Unpacked pouch",
        variants: [
          expect.objectContaining({
            variantId: expect.any(String),
            sku: "UNPACKED",
            name: "Large",
            issues: expect.arrayContaining([
              expect.objectContaining({ field: "weight" }),
              expect.objectContaining({ field: "dimensionsCm" }),
            ]),
          }),
        ],
      }),
      expect.objectContaining({
        id: empty,
        issues: expect.arrayContaining(
          ["description", "category", "brand", "variants", "images"].map((field) =>
            expect.objectContaining({ field })
          )
        ),
      }),
    ])
  );
  expect((await activate(ids)).body.fields.activation.incomplete).toHaveLength(2);
  expect(await Product.countDocuments({ status: "active" })).toBe(0);

  // A legacy SKU collision appears after the preview, including case and spaces.
  const collision = await ProductVariant.collection.insertOne({
    product: new mongoose.Types.ObjectId(empty),
    sku: " ready ",
  });
  const stale = await activate(summary.readyIds);
  expect(stale.status).toBe(409);
  expect(stale.body.fields.activation.incomplete[0].variants[0].issues).toEqual([
    expect.objectContaining({ field: "sku" }),
  ]);
  await ProductVariant.collection.deleteOne({ _id: collision.insertedId });
  expect((await activate(summary.readyIds)).body.modifiedCount).toBe(1);
  expect((await activate(summary.readyIds)).body).toMatchObject({ modifiedCount: 0, skipped: 1 });
  expect((await preview()).body.data.alreadyActive).toBe(1);
  expect(await Product.countDocuments({ status: "draft" })).toBe(2);
});

it("blocks direct publishing with missing measurements without leaving opening stock behind", async () => {
  const headers = { Authorization: `Bearer ${adminToken}` };
  const data = {
    name: "Unmeasured pouch",
    description: "Pouch",
    images: [{ url: "https://example.com/pouch.png" }],
    category: categoryId,
    brand: brandId,
  };
  const variant = { price: 25, stock: 4 };
  const create = (payload) => request(app).post("/api/products").set(headers).send(payload);
  const rejected = await create({ ...data, status: "active", simpleVariant: variant });
  expect(rejected.status).toBe(400);
  expect(rejected.body.fields.publication.variants[0].issues.map(({ field }) => field)).toEqual([
    "weight",
    "dimensionsCm",
  ]);
  expect(await Product.countDocuments({})).toBe(0);
  const draft = await create(data);
  const update = await request(app)
    .put(`/api/products/${draft.body.data._id}`)
    .set(headers)
    .send({
      status: "active",
      variantChanges: { create: [variant] },
    });
  expect(update.status).toBe(400);
  expect(await ProductVariant.countDocuments({})).toBe(0);
  const movements = mongoose.connection.collection("inventorymovements");
  expect(await movements.countDocuments({})).toBe(0);
});

describe("DELETE /api/products/:id", () => {
  it("preserves a product and variants with opening inventory history", async () => {
    const createRes = await request(app)
      .post("/api/products")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        name: "Red Cap",
        description: "Classic red baseball cap made from 100% cotton.",
        category: categoryId,
        brand: brandId,
        variants: [{ sku: "CAP-RED-001", price: 499, stock: 20 }],
      });

    const productId = createRes.body.data._id;

    const response = await request(app)
      .delete(`/api/products/${productId}`)
      .set("Authorization", `Bearer ${adminToken}`);

    const remainingVariants = await ProductVariant.find({ product: productId });
    expect(response.status).toBe(409);
    expect(remainingVariants).toHaveLength(1);
  });
});

it("generates unique short SKUs and resolves override, colour and product photos", async () => {
  const headers = { Authorization: `Bearer ${adminToken}` };
  const photo = (file) => ({ url: `https://example.com/${file}.png` });
  const response = await request(app)
    .post("/api/products")
    .set(headers)
    .send({
      name: "Colour fixture",
      description: "Variant photo fixture",
      category: categoryId,
      brand: brandId,
      status: "active",
      images: [photo("default")],
      attributeGalleries: [{ name: "Colour", value: "Matcha", images: [photo("matcha")] }],
      shippingDefaults: {
        weight: { value: 20, unit: "g" },
        dimensionsCm: { length: 5, width: 5, height: 5 },
      },
      variants: [
        {
          price: 20,
          options: [
            { name: "Colour", value: "Matcha" },
            { name: "Size", value: "S" },
          ],
        },
        {
          price: 30,
          options: [
            { name: "Colour", value: "Matcha" },
            { name: "Size", value: "M" },
          ],
          images: [photo("override")],
        },
        {
          price: 20,
          options: [
            { name: "Colour", value: "Grey" },
            { name: "Size", value: "S" },
          ],
        },
      ],
    });
  expect(response.status).toBe(201);
  const product = response.body.data;
  const skus = product.variants.map((variant) => variant.sku);
  expect(skus.every((sku) => /^FB-[A-F\d]{10}$/.test(sku))).toBe(true);
  expect(new Set(skus).size).toBe(3);
  const customer = (await request(app).get("/api/public/products/" + product.slug)).body.data;
  expect(customer.variants.map((variant) => variant.images[0].url)).toEqual([
    photo("matcha").url,
    photo("override").url,
    photo("default").url,
  ]);
  const updated = await request(app)
    .put("/api/products/" + product._id)
    .set(headers)
    .send({ featured: true });
  expect(updated.body.data.variants.map((variant) => variant.sku)).toEqual(skus);
});

describe("GET /api/public/sitemap/products", () => {
  it("uses cursor pagination without including draft or archived products", async () => {
    const makeProduct = (slug, status) => ({
      name: slug,
      slug,
      category: categoryId,
      brand: brandId,
      status,
    });
    const catalog = Array.from({ length: 1001 }, (_, index) =>
      makeProduct(`active-${index}`, "active")
    );
    await Product.insertMany([
      makeProduct("draft", "draft"),
      ...catalog,
      makeProduct("archive", "archived"),
    ]);

    const first = await request(app).get("/api/public/sitemap/products");
    expect(first.status).toBe(200);
    expect(first.body.data).toHaveLength(1000);
    expect(first.body.nextCursor).toMatch(/^[\da-f]{24}$/);
    expect(first.body.data[0]).toEqual({ slug: "active-0", updatedAt: expect.any(String) });
    const last = await request(app)
      .get("/api/public/sitemap/products")
      .query({ after: first.body.nextCursor });
    expect(last.status).toBe(200);
    expect(last.body).toMatchObject({ data: [{ slug: "active-1000" }], nextCursor: null });
    expect(
      (await request(app).get("/api/public/sitemap/products").query({ after: "invalid" })).status
    ).toBe(400);
  });
});

it("preserves public product and category URLs when their names change", async () => {
  const product = await Product.create({
    name: "Red Cap",
    slug: "red-cap",
    category: categoryId,
    brand: brandId,
    status: "active",
  });
  const headers = { Authorization: `Bearer ${adminToken}` };
  const updatedProduct = await request(app)
    .put(`/api/products/${product._id}`)
    .set(headers)
    .send({ name: "Red Baseball Cap" });
  expect(updatedProduct.status).toBe(200);
  const updatedCategory = await request(app)
    .put(`/api/categories/${categoryId}`)
    .set(headers)
    .send({ name: "Apparel" });
  expect(updatedCategory.status).toBe(200);
  const storefront = await request(app).get("/api/public/products/red-cap");
  expect(storefront.status).toBe(200);
  expect(storefront.body.data).toMatchObject({
    slug: "red-cap",
    name: "Red Baseball Cap",
    category: { slug: "clothing", name: "Apparel" },
  });
});

it("keeps one active variant during concurrent deactivation and nested deletion", async () => {
  const product = await Product.create({
    name: "Cap",
    slug: "cap",
    category: categoryId,
    brand: brandId,
    status: "active",
  });
  const variants = await ProductVariant.create(
    ["CAP-A", "CAP-B"].map((sku) => ({ sku, product: product._id, price: 100, stock: 0 }))
  );
  const headers = { Authorization: `Bearer ${adminToken}` };
  const url = (id) => `/api/products/${product._id}/variants/${id}`;
  const results = await Promise.all(
    variants.map((v) => request(app).put(url(v._id)).set(headers).send({ isActive: false }))
  );
  expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  const active = await ProductVariant.findOne({ product: product._id, isActive: true });
  expect((await request(app).delete(url(active._id)).set(headers)).status).toBe(400);
  expect(await ProductVariant.countDocuments({ product: product._id, isActive: true })).toBe(1);
});
it("freezes combined catalog selections, excludes unchecked products and duplicates without stock", async () => {
  const headers = { Authorization: "Bearer " + adminToken };
  const ids = [];
  for (let i = 0; i < 4; i++) {
    const result = await request(app)
      .post("/api/products")
      .set(headers)
      .send({
        name: "Pen " + i,
        category: categoryId,
        brand: brandId,
        paymentPolicy: "prepaid_only",
        description: "<h2>Metal</h2><p><strong>Blue ink</strong></p>",
        simpleVariant: {
          sku: "PEN-" + i,
          barcode: "123450" + i,
          price: 10 + i,
          stock: i,
          lowStockThreshold: 3,
        },
      });
    expect(result.status).toBe(201);
    ids.push(result.body.data._id);
  }
  const list = (query) => request(app).get("/api/products").query(query).set(headers);
  const range = { brand: brandId, paymentPolicy: "prepaid_only", stock: "low" };
  expect((await list({ ...range, sort: "expensive", limit: 1 })).body.data[0]._id).toBe(ids[2]);
  expect((await list({ search: "1234502" })).body.data[0]._id).toBe(ids[2]);
  const snapshot = (await list({ ...range, selection: "ids" })).body.data;
  expect(snapshot.sort()).toEqual([ids[1], ids[2]].sort());
  const selected = snapshot.filter((id) => id !== ids[2]);
  expect(
    (
      await request(app)
        .patch("/api/products/bulk")
        .set(headers)
        .send({ ids: selected, updates: { status: "archived" } })
    ).body.modifiedCount
  ).toBe(1);
  expect(await Product.countDocuments({ status: "draft" })).toBe(3);
  const preview = (action) =>
    request(app)
      .post("/api/products/bulk/preview-removal")
      .set(headers)
      .send({ ids: snapshot, action });
  expect((await preview("archive")).body).toMatchObject({ ids: [ids[2]], skipped: 1 });
  expect((await preview("delete")).status).toBe(409);
  const stale = await request(app)
    .patch("/api/products/bulk")
    .set(headers)
    .send({ ids: snapshot, updates: { status: "archived" }, requireUnarchived: true });
  expect(stale.status).toBe(409);
  expect(await Product.countDocuments({ status: "draft" })).toBe(3);
  const brand = (await request(app).get("/api/brands?counts=1").set(headers)).body.data[0];
  expect(brand.counts).toMatchObject({ total: 4, active: 0, draft: 3, low: 2, out: 1 });
  const copy = (
    await request(app)
      .post("/api/products/" + ids[2] + "/duplicate")
      .set(headers)
  ).body.data;
  expect(copy).toMatchObject({
    status: "draft",
    description: "<h2>Metal</h2><p><strong>Blue ink</strong></p>",
  });
  expect(copy.variants[0]).toMatchObject({ stock: 0, sku: expect.stringMatching(/^FB-/) });
  expect(copy._id).not.toBe(ids[2]);
});
it("pages a thousand products with active-variant stock and effective-price ordering", async () => {
  const seededAt = performance.now();
  const { insertedIds } = await Product.collection.insertMany(
    Array.from({ length: 1000 }, (_, i) => ({
      name: "Catalog " + i,
      slug: "catalog-" + i,
      status: "draft",
      category: new mongoose.Types.ObjectId(categoryId),
      brand: new mongoose.Types.ObjectId(brandId),
    }))
  );
  await ProductVariant.collection.insertMany(
    Object.values(insertedIds).flatMap((product, i) =>
      [0, 1].map((n) => ({
        product,
        isActive: true,
        sku: "LOAD-" + i + "-" + n,
        price: 1000 - i + n,
        stock: i + n,
        options: [{ name: "Size", value: String(n) }],
      }))
    )
  );
  const headers = { Authorization: "Bearer " + adminToken };
  const started = performance.now();
  const response = await request(app).get("/api/products").set(headers).query({
    stock: "in",
    sort: "cheap",
    type: "variable",
    page: 3,
    limit: 20,
  });
  expect(response.status).toBe(200);
  expect(response.body.pagination.total).toBe(1000);
  expect(response.body.data[0].name).toBe("Catalog 959");
  console.info(
    "Disposable catalog: 1000 products / 2000 variants seeded in " +
      Math.round(started - seededAt) +
      " ms, filtered sorted page in " +
      Math.round(performance.now() - started) +
      " ms"
  );
}, 30000);
