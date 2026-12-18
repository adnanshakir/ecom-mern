import { jest, describe, it, expect, beforeAll, afterEach, afterAll } from "@jest/globals";
import request from "supertest";
import mongoose from "mongoose";
import app from "../app.js";
import { connectTestDB, closeTestDB, clearTestDB, getTestPhoneOtp } from "./setup.js";
import { createCustomerAuth } from "../config/customerAuth.js";
import CustomerProfile from "../models/customer/customer.model.js";
import DeviceToken from "../models/customer/deviceToken.model.js";
beforeAll(async () => {
  await connectTestDB();
  await createCustomerAuth();
});

afterEach(async () => {
  await clearTestDB();
});

afterAll(async () => {
  await closeTestDB();
});

async function loginWithPhone(phoneNumber) {
  await request(app)
    .post("/api/v1/customers/auth/phone-number/send-otp")
    .set("Origin", "http://localhost:3000")
    .send({ phoneNumber });

  const code = await getTestPhoneOtp(phoneNumber);
  const verifyRes = await request(app)
    .post("/api/v1/customers/auth/phone-number/verify")
    .set("Origin", "http://localhost:3000")
    .send({ phoneNumber, code });

  const cookies = verifyRes.headers["set-cookie"];
  return { verifyRes, cookies };
}

describe("Customer Profile Single-Route API (/api/customers/profile)", () => {
  it("GET /api/customers/profile returns 401 when unauthenticated", async () => {
    const res = await request(app).get("/api/customers/profile");
    expect(res.status).toBe(401);
  });

  it("GET /api/customers/profile returns current user profile when authenticated", async () => {
    const { cookies } = await loginWithPhone("+919876543210");

    const res = await request(app).get("/api/customers/profile").set("Cookie", cookies);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.phoneNumber).toBe("+919876543210");
    expect(Array.isArray(res.body.data.addresses)).toBe(true);
  });

  it("GET /api/v1/customers/auth/get-session includes addresses without email verification state", async () => {
    const { cookies } = await loginWithPhone("+919876543210");

    await request(app)
      .put("/api/customers/profile")
      .set("Cookie", cookies)
      .send({
        address: {
          line1: "123 Tech Park",
          city: "Bengaluru",
          state: "Karnataka",
          postalCode: "560001",
          country: "India",
        },
      });

    const sessionRes = await request(app)
      .get("/api/v1/customers/auth/get-session")
      .set("Cookie", cookies);

    expect(sessionRes.status).toBe(200);
    expect(sessionRes.body.user.addresses).toHaveLength(1);
    expect(sessionRes.body.user.addresses[0].line1).toBe("123 Tech Park");
    expect(sessionRes.body.user).not.toHaveProperty("emailVerified");
  });

  it("updates name, contact email, and address without changing the login email", async () => {
    const { verifyRes, cookies } = await loginWithPhone("+919876543210");

    const updatePayload = {
      name: "Adnan Shakir",
      email: "adnan@example.com",
      address: {
        fullName: "Adnan Shakir",
        line1: "123 Tech Park",
        city: "Bengaluru",
        state: "Karnataka",
        postalCode: "560001",
        country: "India",
      },
    };

    const updateRes = await request(app)
      .put("/api/customers/profile")
      .set("Cookie", cookies)
      .send(updatePayload);

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.success).toBe(true);
    expect(updateRes.body.data.name).toBe("Adnan Shakir");
    expect(updateRes.body.data.email).toBe("adnan@example.com");
    expect(updateRes.body.data.addresses.length).toBe(1);
    expect(updateRes.body.data.addresses[0].fullName).toBe("Adnan Shakir");
    expect(updateRes.body.data.addresses[0].line1).toBe("123 Tech Park");
    expect(updateRes.body.data.addresses[0].city).toBe("Bengaluru");

    // Fetch profile again to confirm persistence
    const getRes = await request(app).get("/api/customers/profile").set("Cookie", cookies);

    expect(getRes.status).toBe(200);
    expect(getRes.body.data.name).toBe("Adnan Shakir");
    expect(getRes.body.data.email).toBe("adnan@example.com");
    expect(getRes.body.data.addresses[0].line1).toBe("123 Tech Park");
    const authUser = await mongoose.connection.db.collection("customerUser").findOne({
      phoneNumber: "+919876543210",
    });
    expect(authUser.email).toBe(verifyRes.body.user.email);
  });

  it("rejects an existing session on customer routes after the profile is deactivated", async () => {
    const { verifyRes, cookies } = await loginWithPhone("+919876543210");
    await CustomerProfile.create({ authUserId: verifyRes.body.user.id, isActive: false });

    const res = await request(app).get("/api/customers/profile").set("Cookie", cookies);
    expect(res.status).toBe(403);
  });

  it("preserves device registrations when a former owner unregisters after an account switch", async () => {
    const first = await loginWithPhone("+919876543210");
    const current = await loginWithPhone("+919876543211");
    const token = "local-device-registration";
    const register = (cookies) =>
      request(app).post("/api/customers/devices").set("Cookie", cookies).send({ token });
    expect((await register(first.cookies)).status).toBe(200);
    expect((await register(current.cookies)).status).toBe(200);

    const unregister = (cookies) =>
      request(app).delete("/api/customers/devices").set("Cookie", cookies).send({ token });
    expect((await unregister(first.cookies)).status).toBe(200);
    expect(await DeviceToken.countDocuments({ token })).toBe(1);
    expect((await unregister(current.cookies)).status).toBe(200);
    expect(await DeviceToken.countDocuments({ token })).toBe(0);
  });

  it("PUT /api/customers/profile rejects invalid email format", async () => {
    const { cookies } = await loginWithPhone("+919876543210");

    const updateRes = await request(app)
      .put("/api/customers/profile")
      .set("Cookie", cookies)
      .send({ email: "invalid-email" });

    expect(updateRes.status).toBe(400);
    expect(updateRes.body.success).toBe(false);
    expect(updateRes.body.message).toContain("Please enter a valid email address");
  });

  it("PUT /api/customers/profile replaces and deletes addresses without a version", async () => {
    const { cookies } = await loginWithPhone("+919876543210");
    const address = {
      label: "Office",
      line1: "123 Tech Park",
      city: "Bengaluru",
      state: "Karnataka",
      postalCode: "560001",
      country: "India",
    };

    const saveRes = await request(app)
      .put("/api/customers/profile")
      .set("Cookie", cookies)
      .send({ addresses: [address] });

    expect(saveRes.status).toBe(200);
    const savedProfile = await request(app).get("/api/customers/profile").set("Cookie", cookies);
    expect(savedProfile.body.data.addresses).toHaveLength(1);
    expect(savedProfile.body.data.addresses[0].line1).toBe(address.line1);

    const savedAddress = savedProfile.body.data.addresses[0];
    const editRes = await request(app)
      .put("/api/customers/profile")
      .set("Cookie", cookies)
      .send({ addresses: [{ ...savedAddress, line1: "456 Tech Park" }] });
    expect(editRes.status).toBe(200);
    expect(editRes.body.data.addresses[0]).toMatchObject({
      _id: savedAddress._id,
      line1: "456 Tech Park",
    });

    const oversized = await request(app)
      .put("/api/customers/profile")
      .set("Cookie", cookies)
      .send({ addresses: Array.from({ length: 21 }, () => address) });
    expect(oversized.status).toBe(400);
    expect(oversized.body.message).toContain("20");

    const deleteRes = await request(app)
      .put("/api/customers/profile")
      .set("Cookie", cookies)
      .send({ addresses: [] });

    expect(deleteRes.status).toBe(200);
    const deletedProfile = await request(app).get("/api/customers/profile").set("Cookie", cookies);
    expect(deletedProfile.body.data.addresses).toEqual([]);
  });

  it("PUT /api/customers/profile rejects invalid address entries", async () => {
    const { cookies } = await loginWithPhone("+919876543210");

    const res = await request(app)
      .put("/api/customers/profile")
      .set("Cookie", cookies)
      .send({ addresses: [null] });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain("Each address must be an object");
  });
});
