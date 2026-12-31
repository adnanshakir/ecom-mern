import request from "supertest";
import app from "../app.js";
import User from "../models/admin/user.model.js";
import { connectTestDB, closeTestDB, clearTestDB } from "./setup.js";

let adminToken;
const slide = (name, order, isActive = true) => ({
  name,
  image: { url: `https://ik.imagekit.io/test/${name}.webp` },
  href: "/category/all",
  order,
  isActive,
});

const save = (key, data) =>
  request(app)
    .put(`/api/banners/${key}`)
    .set("Authorization", `Bearer ${adminToken}`)
    .send(data);
const readAdmin = () =>
  request(app).get("/api/banners").set("Authorization", `Bearer ${adminToken}`);
const readPublic = () => request(app).get("/api/public/banners");

beforeAll(async () => {
  await connectTestDB();
});

afterEach(clearTestDB);
afterAll(closeTestDB);

beforeEach(async () => {
  await User.create({
    name: "Admin",
    email: "admin@test.com",
    password: "Test1234!",
    role: "admin",
  });
  const login = await request(app)
    .post("/api/auth/login")
    .send({ email: "admin@test.com", password: "Test1234!" });
  expect(login.status).toBe(200);
  adminToken = login.body.data.accessToken;
});

it("keeps bundled defaults for slots that have never been configured", async () => {
  const res = await readPublic();
  expect(res.status).toBe(200);
  expect(res.body.data.hero.slides).toHaveLength(3);
  expect(res.body.data.budget.slides).toHaveLength(4);
  expect(res.body.data.bottom.isActive).toBe(true);
});

it("hides a disabled bottom banner without losing its custom content", async () => {
  const image = {
    url: "https://ik.imagekit.io/test/real-bottom.webp",
    fileId: "real-bottom",
  };
  expect(
    (await save("bottom", { title: "Real promotion", image, isActive: false }))
      .status,
  ).toBe(200);
  expect((await readPublic()).body.data.bottom).toEqual({
    key: "bottom",
    isActive: false,
  });
  expect((await readAdmin()).body.data.bottom).toMatchObject({
    title: "Real promotion",
    image,
    isActive: false,
  });
  expect((await save("bottom", { isActive: true })).status).toBe(200);
  expect((await readPublic()).body.data.bottom).toMatchObject({
    title: "Real promotion",
    image,
    isActive: true,
  });
});

it.each(["hero", "budget"])(
  "hides and restores the %s slot, preserving its slides",
  async (key) => {
    const slides = [
      slide("second", 2),
      slide("hidden", 3, false),
      slide("first", 1),
    ];
    expect((await save(key, { slides, isActive: false })).status).toBe(200);
    expect((await readPublic()).body.data[key]).toEqual({
      key,
      isActive: false,
      slides: [],
    });
    const admin = (await readAdmin()).body.data[key];
    expect(admin.isActive).toBe(false);
    expect(admin.slides.map((item) => item.name)).toEqual([
      "first",
      "second",
      "hidden",
    ]);
    // Legacy slide-only updates must not silently enable a disabled section.
    expect((await save(key, { slides: admin.slides })).status).toBe(200);
    expect((await readPublic()).body.data[key]).toEqual({
      key,
      isActive: false,
      slides: [],
    });
    expect(
      (await save(key, { slides: admin.slides, isActive: true })).status,
    ).toBe(200);
    const visible = (await readPublic()).body.data[key];
    expect(visible.isActive).toBe(true);
    expect(visible.slides.map((item) => item.name)).toEqual([
      "first",
      "second",
    ]);
  },
);

it.each(["hero", "budget"])(
  "never restores defaults for saved empty or all-disabled %s slides",
  async (key) => {
    expect((await save(key, { slides: [] })).status).toBe(200);
    expect((await readPublic()).body.data[key].slides).toEqual([]);
    expect((await readAdmin()).body.data[key].slides).toEqual([]);
    expect(
      (await save(key, { slides: [slide("hidden", 1, false)] })).status,
    ).toBe(200);
    expect((await readPublic()).body.data[key].slides).toEqual([]);
    expect((await readAdmin()).body.data[key].slides).toHaveLength(1);
  },
);
