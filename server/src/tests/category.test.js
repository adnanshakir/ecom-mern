import Product from "../models/admin/product.model.js";
import request from "supertest";
import app from "../app.js";
import User from "../models/admin/user.model.js";
import Category from "../models/admin/category.model.js";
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

describe("POST /api/categories", () => {
  it("creates a top-level category", async () => {
    const res = await request(app)
      .post("/api/categories")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "Clothing" });

    expect(res.status).toBe(201);
    expect(res.body.data.parent).toBeNull();
  });

  it("creates a nested category with a valid parent", async () => {
    const parent = await Category.create({ name: "Clothing", slug: "clothing" });

    const res = await request(app)
      .post("/api/categories")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "T-Shirts", parent: parent._id.toString() });

    expect(res.status).toBe(201);
    expect(res.body.data.parent).toBe(parent._id.toString());
  });

  it("creates a category with an image payload", async () => {
    const res = await request(app)
      .post("/api/categories")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        name: "Jewellery",
        image: {
          url: "https://ik.imagekit.io/test/jewellery.jpg",
          fileId: "jewellery_123",
        },
      });

    expect(res.status).toBe(201);
    expect(res.body.data.image).toEqual({
      url: "https://ik.imagekit.io/test/jewellery.jpg",
      fileId: "jewellery_123",
    });
  });

  it("rejects a non-existent parent id", async () => {
    const res = await request(app)
      .post("/api/categories")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "T-Shirts", parent: "64b000000000000000000000" });

    expect(res.status).toBe(400);
  });
});

describe("PUT /api/categories/:id", () => {
  it("updates a category name and image", async () => {
    const category = await Category.create({ name: "Footwear", slug: "footwear" });

    const res = await request(app)
      .put(`/api/categories/${category._id}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        name: "Footwear & Shoes",
        image: {
          url: "https://ik.imagekit.io/test/shoes.jpg",
          fileId: "shoes_456",
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe("Footwear & Shoes");
    expect(res.body.data.image).toEqual({
      url: "https://ik.imagekit.io/test/shoes.jpg",
      fileId: "shoes_456",
    });
  });
});

describe("DELETE /api/categories/:id", () => {
  it("blocks deletion when the category has children", async () => {
    const parent = await Category.create({ name: "Clothing", slug: "clothing" });
    await Category.create({ name: "T-Shirts", slug: "t-shirts", parent: parent._id });

    const res = await request(app)
      .delete(`/api/categories/${parent._id}`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(400);
  });
});
it("blocks moving a category below its grandchild", async () => {
  const root = await Category.create({ name: "Root", slug: "root" });
  const child = await Category.create({ name: "Child", slug: "child", parent: root._id });
  const leaf = await Category.create({ name: "Leaf", slug: "leaf", parent: child._id });
  const res = await request(app)
    .put("/api/categories/" + root.id)
    .set("Authorization", "Bearer " + adminToken)
    .send({ parent: leaf.id });
  expect(res.status).toBe(400);
  expect((await Category.findById(root.id)).parent).toBeNull();
});

it("links direct and descendant counts to the corresponding catalog scope", async () => {
  const root = await Category.create({ name: "Office", slug: "office" });
  const leaf = await Category.create({ name: "Pens", slug: "pens", parent: root._id });
  await Product.create([
    { name: "Pen", slug: "pen", category: leaf._id },
    { name: "Desk", slug: "desk", category: root._id },
    { name: "Other", slug: "other" },
  ]);
  const headers = { Authorization: "Bearer " + adminToken };
  const categories = (await request(app).get("/api/categories?counts=1").set(headers)).body.data;
  expect(categories.find((c) => c._id === root.id).counts).toMatchObject({
    total: 1,
    includingChildren: 2,
  });
  expect(
    (await request(app).get("/api/products").query({ categoryTree: root.id }).set(headers)).body
      .pagination.total
  ).toBe(2);
  const uppercase = await request(app)
    .get("/api/products")
    .query({ categoryTree: root.id.toUpperCase() })
    .set(headers);
  expect(uppercase.body.pagination.total).toBe(2);
  expect(
    (await request(app).get("/api/products").query({ category: root.id }).set(headers)).body
      .pagination.total
  ).toBe(1);
});
