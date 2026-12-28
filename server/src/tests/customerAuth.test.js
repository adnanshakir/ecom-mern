import { jest, describe, it, expect, beforeAll, afterEach, afterAll } from "@jest/globals";
import express from "express";
import request from "supertest";
import mongoose from "mongoose";
import testApp from "../app.js";
import { createCustomerAuth, getCustomerAuth } from "../config/customerAuth.js";
import User from "../models/admin/user.model.js";
import CustomerProfile from "../models/customer/customer.model.js";
import accountRoutes from "../routes/customer/account.routes.js";
import { errorHandler } from "../middleware/error.middleware.js";
import { loadSmsConfig } from "../services/sms/sms.config.js";
import { auditCustomerIdentity } from "../scripts/auditCustomerIdentity.js";
import {
  connectTestDB,
  closeTestDB,
  clearTestDB,
  elapseSmsCooldown,
  getTestPhoneOtp,
} from "./setup.js";

const msg91TestEnv = {
  SMS_PROVIDER: "msg91",
  MSG91_AUTH_KEY: "fixture-msg91-auth-key",
  MSG91_OTP_TEMPLATE_ID: "fixture-msg91-template-id",
};
const msg91RequestId = "abcdefabcdefabcdefabcdef";
const msg91Acceptance = () => Response.json({ type: "success", request_id: msg91RequestId });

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

const requestPhoneOtp = (phoneNumber) =>
  request(testApp)
    .post("/api/v1/customers/auth/phone-number/send-otp")
    .set("Origin", "http://localhost:3000")
    .send({ phoneNumber });

const verifyPhoneOtp = (phoneNumber, code) =>
  request(testApp)
    .post("/api/v1/customers/auth/phone-number/verify")
    .set("Origin", "http://localhost:3000")
    .send({ phoneNumber, code });

/**
 * Full phone OTP sign-up/sign-in flow via HTTP.
 * Sends OTP then reads the code from the DB and verifies it.
 */
async function phoneSignUp(app, phoneNumber) {
  const sendRes = await request(app)
    .post("/api/v1/customers/auth/phone-number/send-otp")
    .set("Origin", "http://localhost:3000")
    .send({ phoneNumber });

  expect(sendRes.status).toBe(200);

  const code = await getTestPhoneOtp(phoneNumber);
  expect(code).toBeTruthy();

  const verifyRes = await request(app)
    .post("/api/v1/customers/auth/phone-number/verify")
    .set("Origin", "http://localhost:3000")
    .send({ phoneNumber, code });

  return { sendRes, verifyRes, code };
}

// ---------------------------------------------------------------------------
// Sign-up via phone OTP (the only allowed sign-up path)
// ---------------------------------------------------------------------------

describe("Customer Auth - Phone OTP sign-up", () => {
  it("resolves a customer profile once for an authenticated storefront API request", async () => {
    const { verifyRes } = await phoneSignUp(testApp, "+919876500006");
    const lookup = jest.spyOn(CustomerProfile.collection, "find");
    try {
      const response = await request(testApp)
        .get("/api/customers/cart")
        .set("Cookie", verifyRes.headers["set-cookie"]);
      expect(response.status).toBe(200);
      expect(lookup).toHaveBeenCalledTimes(1);
    } finally {
      lookup.mockRestore();
    }
  });
  it("creates a new account on first phone OTP verification", async () => {
    const { verifyRes } = await phoneSignUp(testApp, "+919876543210");

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.user).toBeDefined();
    expect(verifyRes.body.user.phoneNumber).toBe("+919876543210");
    expect(verifyRes.body.user.canVerifyAccountEmail).toBe(false);
  });

  it("signs in an existing account on subsequent phone OTP verification", async () => {
    // First verify = sign-up
    await phoneSignUp(testApp, "+919876543210");

    await elapseSmsCooldown();
    const { verifyRes } = await phoneSignUp(testApp, "+919876543210");

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.user).toBeDefined();
    expect(verifyRes.body.user.phoneNumber).toBe("+919876543210");

    const db = mongoose.connection.db;
    const userCount = await db
      .collection("customerUser")
      .countDocuments({ phoneNumber: "+919876543210" });
    expect(userCount).toBe(1);
  });

  it("signs in an existing account using bare 10-digit number format without throwing user already exists error", async () => {
    // First verify = sign-up using bare 10-digit number
    await phoneSignUp(testApp, "9876543210");

    await elapseSmsCooldown();
    const { verifyRes } = await phoneSignUp(testApp, "9876543210");

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.user).toBeDefined();
    expect(verifyRes.body.user.phoneNumber).toBe("+919876543210");

    const db = mongoose.connection.db;
    const userCount = await db
      .collection("customerUser")
      .countDocuments({ phoneNumber: "+919876543210" });
    expect(userCount).toBe(1);
  });

  it("keeps the same auth user and profile for a compact legacy phone", async () => {
    const canonical = "+919876543210";
    const legacy = "9876543210";
    const { verifyRes: original } = await phoneSignUp(testApp, canonical);
    const db = mongoose.connection.db;
    await db
      .collection("customerUser")
      .updateOne({ phoneNumber: canonical }, { $set: { phoneNumber: legacy } });
    await elapseSmsCooldown();

    expect((await requestPhoneOtp(canonical)).status).toBe(200);
    const otp = await db.collection("customerVerification").findOne({
      identifier: `phone-number-otp-${canonical}`,
    });
    const verified = await verifyPhoneOtp(canonical, otp.value.split(":")[0]);
    expect(verified.status).toBe(200);
    expect(verified.body.user).toMatchObject({
      id: original.body.user.id,
      profileId: original.body.user.profileId,
      phoneNumber: legacy,
      phoneNumberVerified: true,
    });
    expect(await db.collection("customerUser").countDocuments()).toBe(1);
    expect(await CustomerProfile.countDocuments()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Phone number uniqueness (regression)
// ---------------------------------------------------------------------------

describe("Customer Auth - Phone Number Uniqueness Regression Tests", () => {
  it("allows multiple users with different phone numbers", async () => {
    await phoneSignUp(testApp, "+919876543210");
    await phoneSignUp(testApp, "+919876540000");

    const db = mongoose.connection.db;
    const count = await db.collection("customerUser").countDocuments({
      phoneNumber: { $in: ["+919876543210", "+919876540000"] },
    });
    expect(count).toBe(2);
  });

  it("re-throws createIndex failure in createCustomerAuth to prevent initialization without unique index", async () => {
    const { createCustomerAuth } = await import("../config/customerAuth.js");
    const db = mongoose.connection.db;
    const indexError = new Error("Index creation failed due to duplicate keys");

    const spy = jest.spyOn(db, "collection").mockReturnValueOnce({
      createIndex: jest.fn().mockRejectedValueOnce(indexError),
    });

    await expect(createCustomerAuth()).rejects.toThrow(
      "Customer phone uniqueness index could not be verified"
    );

    spy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// Phone number validator — Indian format only
// ---------------------------------------------------------------------------

describe("Customer Auth - Phone number validation (Indian format)", () => {
  const sendOTP = (phone) =>
    request(testApp)
      .post("/api/v1/customers/auth/phone-number/send-otp")
      .set("Origin", "http://localhost:3000")
      .send({ phoneNumber: phone });

  // --- valid formats ---
  it("accepts 10-digit bare number (no country code)", async () => {
    const res = await sendOTP("9876543210");
    expect(res.status).toBe(200);
  });

  it("accepts +91 prefix with 10-digit number", async () => {
    const res = await sendOTP("+919876543210");
    expect(res.status).toBe(200);
  });

  it("accepts 91 prefix (no +) with 10-digit number", async () => {
    const res = await sendOTP("919876543210");
    expect(res.status).toBe(200);
  });

  it("accepts 10-digit number with + prefix (+9876543210)", async () => {
    const res = await sendOTP("+9876543210");
    expect(res.status).toBe(200);
  });

  // --- invalid formats ---
  it("rejects 10-digit number starting with invalid digit (e.g. 1234567890)", async () => {
    const res = await sendOTP("1234567890");
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("rejects a US-format number (+1 country code)", async () => {
    const res = await sendOTP("+15550001111");
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("rejects a number with fewer than 10 digits", async () => {
    const res = await sendOTP("+91987654");
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("rejects a number with more than 10 digits (not +91 form)", async () => {
    const res = await sendOTP("123456789012");
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("rejects an empty string", async () => {
    const res = await sendOTP("");
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("rejects alphabetic content and normalizes formatted Indian numbers", async () => {
    expect((await sendOTP("call9876543210")).status).toBe(400);
    expect((await sendOTP("+91 98765-43210")).status).toBe(200);
    expect(await getTestPhoneOtp("+919876543210")).toMatch(/^\d{6}$/);
  });

  it("normalizes bare 10-digit inputs to canonical E.164 (+91XXXXXXXXXX) upon persistence", async () => {
    const { verifyRes } = await phoneSignUp(testApp, "9876543210");
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.user).toBeDefined();
    expect(verifyRes.body.user.phoneNumber).toBe("+919876543210");

    const db = mongoose.connection.db;
    const userDoc = await db.collection("customerUser").findOne({ phoneNumber: "+919876543210" });
    expect(userDoc).toBeDefined();
    expect(userDoc.phoneNumber).toBe("+919876543210");
  });
});

describe("Customer Auth - phone-only access and account email verification", () => {
  const authPost = (path, body, cookies = []) =>
    request(testApp)
      .post(`/api/v1/customers/auth${path}`)
      .set("Origin", "http://localhost:3000")
      .set("Cookie", cookies)
      .send(body);
  const requestEmailCode = (newEmail, cookies) =>
    authPost("/email-otp/request-email-change", { newEmail }, cookies);
  const verifyEmailCode = (newEmail, otp, cookies) =>
    authPost("/email-otp/change-email", { newEmail, otp }, cookies);

  it("rejects email login even with a valid outstanding OTP for an existing account", async () => {
    const email = "legacy@example.com";
    const otp = "349281";
    const db = mongoose.connection.db;
    await db.collection("customerUser").insertOne({ email, emailVerified: true });
    await db.collection("customerVerification").insertOne({
      identifier: `sign-in-otp-${email}`,
      value: `${otp}:0`,
      expiresAt: new Date(Date.now() + 60_000),
    });

    for (const [path, body] of [
      ["/email-otp/send-verification-otp", { email, type: "sign-in" }],
      ["/email-otp/check-verification-otp", { email, type: "sign-in", otp }],
      ["/email-otp/verify-email", { email, otp }],
      ["/email-otp/request-password-reset", { email }],
      ["/send-verification-email", { email }],
      ["/sign-in/email-otp", { email, otp }],
    ]) {
      const response = await authPost(path, body);
      expect(response.status).toBe(404);
      expect(response.headers["set-cookie"]).toBeUndefined();
    }
    expect(await db.collection("customerUser").countDocuments()).toBe(1);
    expect(await db.collection("customerSession").countDocuments()).toBe(0);
    expect((await request(testApp).get("/api/v1/customers/auth/verify-email")).status).toBe(404);
    expect(
      (await db.collection("customerVerification").findOne({ identifier: `sign-in-otp-${email}` }))
        .value
    ).toBe(`${otp}:0`);
    expect(getCustomerAuth().api.signInEmailOTP).toBeUndefined();
  });

  it("requires a session to request or complete account email verification", async () => {
    const email = "new@example.com";
    expect((await requestEmailCode(email)).status).toBe(401);
    expect((await verifyEmailCode(email, "123456")).status).toBe(401);
    expect(await mongoose.connection.db.collection("customerVerification").countDocuments()).toBe(
      0
    );
  });

  it("adds and replaces a verified account email on the same phone account and session", async () => {
    const phone = "+919876504000";
    const original = (await phoneSignUp(testApp, phone)).verifyRes;
    const cookies = original.headers["set-cookie"];
    const { id, profileId } = original.body.user;
    const db = mongoose.connection.db;
    await CustomerProfile.updateOne({ authUserId: id }, { contactEmail: "contact@example.com" });
    expect((await requestEmailCode("placeholder@customer.local", cookies)).status).toBe(400);

    for (const newEmail of ["first@example.com", "second@example.com"]) {
      expect((await requestEmailCode(newEmail, cookies)).status).toBe(200);
      const identifier = `change-email-otp-${id}:${newEmail}`;
      const verifications = db.collection("customerVerification");
      const challenge = await verifications.findOne({ identifier });
      const code = challenge.value.split(":")[0];
      if (newEmail === "first@example.com") {
        const incorrect = code === "123456" ? "654321" : "123456";
        expect((await verifyEmailCode(newEmail, incorrect, cookies)).status).toBe(400);
        expect(await db.collection("customerUser").findOne({ phoneNumber: phone })).toMatchObject({
          emailVerified: false,
        });
      }
      expect((await verifyEmailCode(newEmail, code, cookies)).status).toBe(200);
      expect(await db.collection("customerUser").findOne({ phoneNumber: phone })).toMatchObject({
        email: newEmail,
        emailVerified: true,
      });
      const session = await request(testApp)
        .get("/api/v1/customers/auth/get-session")
        .set("Cookie", cookies);
      expect(session.body.user).toMatchObject({
        id,
        profileId,
        phoneNumber: phone,
        email: "contact@example.com",
        accountEmail: newEmail,
      });
      expect(await verifications.findOne({ identifier })).toBeNull();
    }
    expect(await db.collection("customerUser").countDocuments()).toBe(1);
    expect(await db.collection("customerSession").countDocuments()).toBe(1);
    expect(await CustomerProfile.countDocuments()).toBe(1);
    const profile = await request(testApp).get("/api/customers/profile").set("Cookie", cookies);
    expect(profile.body.data).toMatchObject({
      email: "contact@example.com",
      accountEmail: "second@example.com",
    });
    const updated = await request(testApp)
      .put("/api/customers/profile")
      .set("Cookie", cookies)
      .send({ email: "new-contact@example.com" });
    expect(updated.body.data).toMatchObject({
      email: "new-contact@example.com",
      accountEmail: "second@example.com",
    });
  });

  it("can enroll a phone on an email-only account with a pre-existing authenticated session", async () => {
    const original = (await phoneSignUp(testApp, "+919876504010")).verifyRes;
    const cookies = original.headers["set-cookie"];
    const { id, profileId } = original.body.user;
    const email = "migrate@example.com";
    const db = mongoose.connection.db;
    await db.collection("customerUser").updateOne(
      { phoneNumber: "+919876504010" },
      {
        $unset: { phoneNumber: "", phoneNumberVerified: "" },
        $set: { email, emailVerified: true },
      }
    );
    const before = await auditCustomerIdentity(db);
    expect(before.phoneEnrollment).toMatchObject({
      accounts: 1,
      missingPhone: 1,
      verifiedEmail: 1,
      linkedProfile: 1,
    });
    expect(JSON.stringify(before)).not.toContain(email);

    const newPhone = "+919876504011";
    expect((await requestPhoneOtp(newPhone)).status).toBe(200);
    const linked = await authPost(
      "/phone-number/verify",
      {
        phoneNumber: newPhone,
        code: await getTestPhoneOtp(newPhone),
        updatePhoneNumber: true,
      },
      cookies
    );
    expect(linked.status).toBe(200);
    expect(linked.body.user).toMatchObject({
      id,
      profileId,
      phoneNumber: newPhone,
      accountEmail: email,
    });

    await elapseSmsCooldown();
    const returning = (await phoneSignUp(testApp, newPhone)).verifyRes;
    expect(returning.body.user).toMatchObject({ id, profileId, accountEmail: email });
    expect(await db.collection("customerUser").countDocuments()).toBe(1);
    expect(await CustomerProfile.countDocuments()).toBe(1);
    expect((await auditCustomerIdentity(db)).phoneEnrollment.accounts).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Customer password-based entry points are disabled at the router.
// ---------------------------------------------------------------------------

describe("Customer Auth - password-based endpoints are disabled", () => {
  it("POST /sign-up/email returns 4xx (email+password disabled)", async () => {
    const res = await request(testApp)
      .post("/api/v1/customers/auth/sign-up/email")
      .set("Origin", "http://localhost:3000")
      .send({
        name: "Ghost",
        email: "ghost@example.com",
        password: "Password123!",
      });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("POST /sign-in/email returns 4xx (email+password disabled)", async () => {
    const res = await request(testApp)
      .post("/api/v1/customers/auth/sign-in/email")
      .set("Origin", "http://localhost:3000")
      .send({ email: "ghost@example.com", password: "Password123!" });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("no new user is created when hitting the disabled /sign-up/email endpoint", async () => {
    await request(testApp)
      .post("/api/v1/customers/auth/sign-up/email")
      .set("Origin", "http://localhost:3000")
      .send({
        name: "Ghost",
        email: "ghost@example.com",
        password: "Password123!",
      });

    const db = mongoose.connection.db;
    const count = await db
      .collection("customerUser")
      .countDocuments({ email: "ghost@example.com" });
    expect(count).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// baseURL validation in production (unchanged)
// ---------------------------------------------------------------------------

describe("Customer Auth - baseURL validation in production", () => {
  const originalEnv = process.env.NODE_ENV;
  const originalSmsProvider = process.env.SMS_PROVIDER;
  const originalBetterAuthUrl = process.env.BETTER_AUTH_URL;
  const originalFrontendUrl = process.env.FRONTEND_URL;
  const originalTrustedOrigins = process.env.TRUSTED_ORIGINS;

  afterEach(async () => {
    process.env.NODE_ENV = originalEnv;
    process.env.SMS_PROVIDER = originalSmsProvider;
    process.env.MSG91_AUTH_KEY = "";
    process.env.MSG91_OTP_TEMPLATE_ID = "";
    process.env.FRONTEND_URL = originalFrontendUrl;
    process.env.TRUSTED_ORIGINS = originalTrustedOrigins;
    if (originalBetterAuthUrl !== undefined) {
      process.env.BETTER_AUTH_URL = originalBetterAuthUrl;
    } else {
      delete process.env.BETTER_AUTH_URL;
    }
    await createCustomerAuth();
  });

  it("throws when BETTER_AUTH_URL is missing in production", async () => {
    const { createCustomerAuth } = await import("../config/customerAuth.js");
    process.env.NODE_ENV = "production";
    delete process.env.BETTER_AUTH_URL;

    await expect(createCustomerAuth()).rejects.toThrow(
      "Missing required environment variable: BETTER_AUTH_URL"
    );
  });

  it("throws when BETTER_AUTH_URL is HTTP in production", async () => {
    const { createCustomerAuth } = await import("../config/customerAuth.js");
    process.env.NODE_ENV = "production";
    process.env.BETTER_AUTH_URL = "http://auth.example.com";

    await expect(createCustomerAuth()).rejects.toThrow(
      "BETTER_AUTH_URL must be a valid public HTTPS origin"
    );
  });

  it("throws when BETTER_AUTH_URL is localhost in production", async () => {
    const { createCustomerAuth } = await import("../config/customerAuth.js");
    process.env.NODE_ENV = "production";
    process.env.BETTER_AUTH_URL = "https://localhost:5000";

    await expect(createCustomerAuth()).rejects.toThrow(
      "BETTER_AUTH_URL must be a valid public HTTPS origin"
    );
  });

  it("allows valid public HTTPS origin in production", async () => {
    const { createCustomerAuth } = await import("../config/customerAuth.js");
    process.env.NODE_ENV = "production";
    process.env.BETTER_AUTH_URL = "https://auth.example.com";
    Object.assign(process.env, msg91TestEnv);
    process.env.FRONTEND_URL = "https://shop.example.com";
    process.env.TRUSTED_ORIGINS = "https://shop.example.com";

    const instance = await createCustomerAuth({ smsFetch: jest.fn() });
    expect(instance).toBeDefined();
    expect(instance.options.baseURL).toBe("https://auth.example.com");
  });
});

// ---------------------------------------------------------------------------
// Attach & verify phone number flow (updatePhoneNumber: true)
// ---------------------------------------------------------------------------

describe("Customer Auth - Attach phone number to authenticated session", () => {
  it("attaches and verifies phone number when updatePhoneNumber: true is passed with a session", async () => {
    const { verifyRes: firstVerifyRes } = await phoneSignUp(testApp, "+919876543210");
    expect(firstVerifyRes.status).toBe(200);
    const cookies = firstVerifyRes.headers["set-cookie"];
    expect(cookies).toBeDefined();

    const newPhone = "+919123456789";
    const sendRes = await request(testApp)
      .post("/api/v1/customers/auth/phone-number/send-otp")
      .set("Origin", "http://localhost:3000")
      .send({ phoneNumber: newPhone });
    expect(sendRes.status).toBe(200);

    const code = await getTestPhoneOtp(newPhone);
    expect(code).toBeTruthy();

    const updateRes = await request(testApp)
      .post("/api/v1/customers/auth/phone-number/verify")
      .set("Origin", "http://localhost:3000")
      .set("Cookie", cookies)
      .send({ phoneNumber: newPhone, code, updatePhoneNumber: true });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.user).toBeDefined();
    expect(updateRes.body.user.id).toBe(firstVerifyRes.body.user.id);
    expect(updateRes.body.user.phoneNumber).toBe(newPhone);
    expect(updateRes.body.user.phoneNumberVerified).toBe(true);

    const db = mongoose.connection.db;
    const userDoc = await db.collection("customerUser").findOne({ phoneNumber: newPhone });
    expect(userDoc).toBeDefined();
    expect(userDoc.phoneNumber).toBe(newPhone);
  });
});

// ---------------------------------------------------------------------------
// Master OTP testing bypass
// ---------------------------------------------------------------------------

describe("Customer Auth - Verification required", () => {
  it("requires a fresh phone challenge for guarded account deletion and consumes it without signing in", async () => {
    const phoneNumber = "+919988776656";
    const { verifyRes } = await phoneSignUp(testApp, phoneNumber);
    expect(verifyRes.status).toBe(200);
    const db = mongoose.connection.db;
    expect(await db.collection("customerSession").countDocuments()).toBe(1);
    await CustomerProfile.updateOne(
      { authUserId: verifyRes.body.user.id },
      { $set: { isActive: false } },
      { upsert: true }
    );

    const deletionApp = express();
    deletionApp.use(express.json());
    deletionApp.use("/api/customers", accountRoutes);
    deletionApp.use(errorHandler);
    const deleteAccount = (otp) =>
      request(deletionApp)
        .delete("/api/customers/me")
        .set("Cookie", verifyRes.headers["set-cookie"])
        .send({ otp });

    expect((await deleteAccount("999999")).status).toBe(401);
    await elapseSmsCooldown();
    const challenge = await request(testApp)
      .post("/api/v1/customers/auth/phone-number/send-otp")
      .set("Origin", "http://localhost:3000")
      .send({ phoneNumber });
    expect(challenge.status).toBe(200);

    const deleted = await deleteAccount(await getTestPhoneOtp(phoneNumber));
    expect(deleted.status).toBe(200);
    expect(
      deleted.headers["set-cookie"].every((cookie) => cookie.includes("Expires=Thu, 01 Jan 1970"))
    ).toBe(true);
    expect(await db.collection("customerUser").findOne({ phoneNumber })).toBeNull();
    expect(await db.collection("customerSession").countDocuments()).toBe(0);
  });

  it("rejects a previously configured master code without a challenge", async () => {
    process.env.ALLOW_MASTER_OTP = "true";
    process.env.MASTER_OTP_CODE = "999999";
    try {
      const response = await request(testApp)
        .post("/api/v1/customers/auth/phone-number/verify")
        .set("Origin", "http://localhost:3000")
        .send({ phoneNumber: "+919988776655", code: "999999" });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe("INVALID_OTP");
      expect(response.headers["set-cookie"]).toBeUndefined();
    } finally {
      delete process.env.ALLOW_MASTER_OTP;
      delete process.env.MASTER_OTP_CODE;
    }
  });
});

describe("Customer Auth - Atomic Failed OTP Attempts & Attempt Limits", () => {
  it("accepts a fresh phone challenge exactly once when verification requests overlap", async () => {
    const phoneNumber = "+919876549998";
    const origin = "http://localhost:3000";
    const sent = await request(testApp)
      .post("/api/v1/customers/auth/phone-number/send-otp")
      .set("Origin", origin)
      .send({ phoneNumber });
    expect(sent.status).toBe(200);
    const code = await getTestPhoneOtp(phoneNumber);
    expect(code).toBeTruthy();

    const verify = () =>
      request(testApp)
        .post("/api/v1/customers/auth/phone-number/verify")
        .set("Origin", origin)
        .send({ phoneNumber, code });
    const results = await Promise.all([verify(), verify()]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 400]);
    expect(await mongoose.connection.db.collection("customerSession").countDocuments()).toBe(1);
  });

  it("enforces the five-attempt limit and rejects a valid code after lockout", async () => {
    const testPhone = "+919876549999";

    // Request OTP
    const sendRes = await request(testApp)
      .post("/api/v1/customers/auth/phone-number/send-otp")
      .set("Origin", "http://localhost:3000")
      .send({ phoneNumber: testPhone });

    expect(sendRes.status).toBe(200);

    const validCode = await getTestPhoneOtp(testPhone);
    expect(validCode).toBeTruthy();

    const invalidCode = validCode === "123456" ? "654321" : "123456";

    const verify = (code) =>
      request(testApp)
        .post("/api/v1/customers/auth/phone-number/verify")
        .set("Origin", "http://localhost:3000")
        .send({ phoneNumber: testPhone, code });
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await verify(invalidCode)).status).toBe(400);
    }
    expect((await verify(validCode)).status).toBe(403);
  });

  it("rejects an expired OTP", async () => {
    const testPhone = "+919876548888";
    const sendRes = await request(testApp)
      .post("/api/v1/customers/auth/phone-number/send-otp")
      .set("Origin", "http://localhost:3000")
      .send({ phoneNumber: testPhone });
    expect(sendRes.status).toBe(200);

    const code = await getTestPhoneOtp(testPhone);
    expect(code).toBeTruthy();

    const db = mongoose.connection.db;
    const expired = await db
      .collection("customerSmsLimits")
      .updateOne(
        { "challenge.codeHash": { $exists: true } },
        { $set: { "challenge.expiresAt": new Date(Date.now() - 1000) } }
      );
    expect(expired.modifiedCount).toBe(1);

    const verifyRes = await request(testApp)
      .post("/api/v1/customers/auth/phone-number/verify")
      .set("Origin", "http://localhost:3000")
      .send({ phoneNumber: testPhone, code });

    expect(verifyRes.status).toBeGreaterThanOrEqual(400);
    expect(verifyRes.headers["set-cookie"]).toBeUndefined();
  });
});

describe("Customer Auth - OTP logging, wrong codes, sign-out and admin isolation", () => {
  it("issues a test OTP without logging it", async () => {
    const logSpy = jest.spyOn(console, "info").mockImplementation(() => {});
    try {
      const res = await request(testApp)
        .post("/api/v1/customers/auth/phone-number/send-otp")
        .set("Origin", "http://localhost:3000")
        .send({ phoneNumber: "+919876500001" });

      expect(res.status).toBe(200);
      expect(JSON.stringify(logSpy.mock.calls)).not.toContain(
        await getTestPhoneOtp("+919876500001")
      );
    } finally {
      logSpy.mockRestore();
    }
  });

  it("rejects wrong OTP and sets no session cookie", async () => {
    const phone = "+919876500002";
    const sendRes = await request(testApp)
      .post("/api/v1/customers/auth/phone-number/send-otp")
      .set("Origin", "http://localhost:3000")
      .send({ phoneNumber: phone });
    expect(sendRes.status).toBe(200);

    const realCode = await getTestPhoneOtp(phone);
    expect(realCode).toBeTruthy();
    const wrongCode = realCode === "111111" ? "222222" : "111111";

    const verifyRes = await request(testApp)
      .post("/api/v1/customers/auth/phone-number/verify")
      .set("Origin", "http://localhost:3000")
      .send({ phoneNumber: phone, code: wrongCode });

    expect(verifyRes.status).toBeGreaterThanOrEqual(400);
    expect(verifyRes.headers["set-cookie"]).toBeUndefined();
  });

  it("get-session returns customer with valid cookie, and returns null after sign-out", async () => {
    const { verifyRes } = await phoneSignUp(testApp, "+919876500003");
    expect(verifyRes.status).toBe(200);
    const cookies = verifyRes.headers["set-cookie"];
    expect(cookies).toBeDefined();

    const sessionRes = await request(testApp)
      .get("/api/v1/customers/auth/get-session")
      .set("Cookie", cookies);
    expect(sessionRes.status).toBe(200);
    expect(sessionRes.body.user).toBeDefined();
    expect(sessionRes.body.user.phoneNumber).toBe("+919876500003");

    const signOutRes = await request(testApp)
      .post("/api/v1/customers/auth/sign-out")
      .set("Origin", "http://localhost:3000")
      .set("Cookie", cookies);
    expect(signOutRes.status).toBe(200);

    const afterSignOut = await request(testApp)
      .get("/api/v1/customers/auth/get-session")
      .set("Cookie", cookies);
    expect(afterSignOut.status).toBe(200);
    expect(afterSignOut.body).toBeNull();
  });

  it("enforces protected customer route 401 and cross-auth isolation between customer and admin", async () => {
    // Unauthenticated customer-protected route -> 401
    const unauthCustomer = await request(testApp).get("/api/customers/profile");
    expect(unauthCustomer.status).toBe(401);

    const custPhone = "+919876500004";
    const { verifyRes } = await phoneSignUp(testApp, custPhone);
    expect(verifyRes.status).toBe(200);
    const custCookies = verifyRes.headers["set-cookie"];
    expect(custCookies).toBeDefined();

    // Create and log in an admin user
    await User.create({
      name: "Isolation Admin",
      email: "isolation-admin@test.com",
      password: "Test1234!",
      role: "super_admin",
    });
    const adminLogin = await request(testApp)
      .post("/api/auth/login")
      .send({ email: "isolation-admin@test.com", password: "Test1234!" });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.body.data.accessToken;

    // Customer session cannot access admin route
    const custToAdmin = await request(testApp).get("/api/users/me").set("Cookie", custCookies);
    expect(custToAdmin.status).toBe(401);

    // Admin accessToken cannot access customer-protected route
    const adminToCust = await request(testApp)
      .get("/api/customers/profile")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(adminToCust.status).toBe(401);
  });
});

describe("Customer Auth - SMS limits", () => {
  const phoneNumber = "+919876500100";

  it("returns resend delays based on MongoDB time when the API clock differs", async () => {
    const systemNow = Date.now;
    const apiClock = jest.spyOn(Date, "now").mockImplementation(() => systemNow() + 600_000);
    try {
      const sent = await requestPhoneOtp(phoneNumber);
      expect(sent.status).toBe(200);
      const resendAfter = Number(sent.headers["x-otp-resend-after"]);
      expect(resendAfter).toBeGreaterThan(0);
      expect(resendAfter).toBeLessThanOrEqual(60);

      const limited = await requestPhoneOtp(phoneNumber);
      expect(limited.status).toBe(429);
      const retryAfter = Number(limited.headers["retry-after"]);
      expect(retryAfter).toBeGreaterThan(1);
      expect(retryAfter).toBeLessThanOrEqual(resendAfter);
    } finally {
      apiClock.mockRestore();
    }
  });

  it("blocks concurrent resends, keeps the original code valid and allows a resend after cooldown", async () => {
    const results = await Promise.all([
      requestPhoneOtp(phoneNumber),
      requestPhoneOtp("9876500100"),
      requestPhoneOtp("+91 98765-00100"),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 429, 429]);
    expect(
      Number(results.find(({ status }) => status === 429).headers["retry-after"])
    ).toBeGreaterThan(0);
    const code = await getTestPhoneOtp(phoneNumber);
    expect(code).toMatch(/^\d{6}$/);
    expect((await requestPhoneOtp(phoneNumber)).status).toBe(429);
    expect(await getTestPhoneOtp(phoneNumber)).toBe(code);
    expect((await verifyPhoneOtp(phoneNumber, code)).status).toBe(200);
    expect((await verifyPhoneOtp(phoneNumber, code)).body.code).toBe("INVALID_OTP");

    await elapseSmsCooldown();
    expect((await requestPhoneOtp(phoneNumber)).status).toBe(200);
  });

  it("caps SMS sends per phone after successive cooldowns", async () => {
    for (let sent = 0; sent < 5; sent++) {
      expect((await requestPhoneOtp(phoneNumber)).status).toBe(200);
      await elapseSmsCooldown();
    }
    expect((await requestPhoneOtp("9876500100")).status).toBe(429);
    expect((await requestPhoneOtp("9876500101")).status).toBe(200);
  });

  it("caps verification requests per phone across normalized aliases", async () => {
    for (let attempt = 0; attempt < 25; attempt++) {
      expect((await verifyPhoneOtp(phoneNumber, "123456")).status).toBe(400);
    }
    expect((await verifyPhoneOtp("9876500100", "123456")).status).toBe(429);
    expect((await verifyPhoneOtp("9876500101", "123456")).status).toBe(400);
  });

  it("shares the IP send limit across auth instances and ignores caller-supplied IP headers", async () => {
    const send = (index) =>
      requestPhoneOtp(`98765002${String(index).padStart(2, "0")}`).set(
        "X-Storefront-Client-IP",
        `192.0.2.${index + 1}`
      );
    for (let index = 0; index < 10; index++) {
      expect((await send(index)).status).toBe(200);
    }
    await createCustomerAuth();
    const limited = await send(10);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers["x-retry-after"])).toBeGreaterThan(60);
    expect(limited.headers["retry-after"]).toBe(limited.headers["x-retry-after"]);
  });

  it("limits repeated verification requests across different numbers from one IP", async () => {
    for (let index = 0; index < 30; index++) {
      expect(
        (await verifyPhoneOtp(`98765003${String(index).padStart(2, "0")}`, "123456")).status
      ).toBe(400);
    }
    const limited = await verifyPhoneOtp("9876500330", "123456");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers["x-retry-after"])).toBeGreaterThan(0);
  });
});

describe("Customer Auth - SMS providers", () => {
  const phoneNumber = "+919876500300";

  async function withSmsSettings(settings, callback, smsFetch) {
    const previous = Object.fromEntries(
      Object.keys(settings).map((key) => [key, process.env[key]])
    );
    try {
      Object.assign(process.env, settings);
      await createCustomerAuth({ smsFetch });
      await callback();
    } finally {
      Object.assign(process.env, previous);
      await createCustomerAuth();
    }
  }

  it("requires an explicit provider and rejects mock mode or OTP logging in production", () => {
    expect(() => loadSmsConfig({}, "test")).toThrow(/SMS_PROVIDER/);
    expect(() => loadSmsConfig({ SMS_PROVIDER: "other" }, "test")).toThrow(/SMS_PROVIDER/);
    expect(() => loadSmsConfig({ SMS_PROVIDER: "mock" }, "production")).toThrow(/forbidden/);
    expect(() =>
      loadSmsConfig({ SMS_PROVIDER: "msg91", SMS_MOCK_LOG_OTP: "true" }, "production")
    ).toThrow(/requires the mock provider in development/);
  });

  it("delivers the real Better Auth code to the masked local terminal only", async () => {
    const info = jest.spyOn(console, "info").mockImplementation(() => {});
    try {
      await withSmsSettings(
        { NODE_ENV: "development", SMS_MOCK_LOG_OTP: "true", LOG_DEVELOPMENT_OTP: "true" },
        async () => {
          const response = await requestPhoneOtp(phoneNumber);
          expect(response.status).toBe(200);
          expect(response.body).toEqual({ message: "code sent" });
          const code = await getTestPhoneOtp(phoneNumber);
          expect(code).toMatch(/^\d{6}$/);
          expect(info).toHaveBeenCalledWith(`[Local SMS to ***0300] ${code}`);
          const challenge = await mongoose.connection.db
            .collection("customerVerification")
            .findOne({
              identifier: `phone-number-otp-${phoneNumber}`,
            });
          expect(challenge.expiresAt.getTime() - challenge.createdAt.getTime()).toBeGreaterThan(
            299_000
          );
          expect(challenge.expiresAt.getTime() - challenge.createdAt.getTime()).toBeLessThanOrEqual(
            300_000
          );
          expect((await verifyPhoneOtp(phoneNumber, code)).body.user.canVerifyAccountEmail).toBe(
            true
          );
        }
      );
    } finally {
      info.mockRestore();
    }
  });

  it("requires an injected MSG91 transport in tests", async () => {
    await expect(withSmsSettings(msg91TestEnv, jest.fn())).rejects.toThrow(/stubbed SMS transport/);
    expect(await getTestPhoneOtp(phoneNumber)).toBeUndefined();
  });

  it("consumes only the exact phone code accepted by the SMS provider", async () => {
    const transport = jest.fn(async () => msg91Acceptance());
    await withSmsSettings(
      msg91TestEnv,
      async () => {
        expect((await requestPhoneOtp(phoneNumber)).status).toBe(200);
        const acceptedCode = transport.mock.calls[0][0].searchParams.get("otp");
        const otherCode = acceptedCode === "123456" ? "654321" : "123456";
        await mongoose.connection.db
          .collection("customerVerification")
          .updateOne(
            { identifier: `phone-number-otp-${phoneNumber}` },
            { $set: { value: `${otherCode}:0` } }
          );
        expect((await verifyPhoneOtp(phoneNumber, otherCode)).status).toBe(400);
        expect(await mongoose.connection.db.collection("customerSession").countDocuments()).toBe(0);
        expect((await verifyPhoneOtp(phoneNumber, acceptedCode)).status).toBe(200);
      },
      transport
    );
  });

  it("signs up and signs back in on the same profile using codes passed to MSG91", async () => {
    const transport = jest.fn(async () => msg91Acceptance());
    const sentCode = () => transport.mock.calls.at(-1)[0].searchParams.get("otp");
    const start = () => requestPhoneOtp(phoneNumber);
    await withSmsSettings(
      msg91TestEnv,
      async () => {
        const sent = await start();
        expect(sent.status).toBe(200);
        expect(sent.body).toEqual({ message: "code sent" });
        expect(Number(sent.headers["x-otp-resend-after"])).toBeGreaterThan(0);
        expect(sent.headers["access-control-expose-headers"]).toContain("X-OTP-Resend-After");
        const code = sentCode();
        expect(code).toBe(await getTestPhoneOtp(phoneNumber));
        await createCustomerAuth({ smsFetch: transport });
        const denied = await start();
        expect(denied.status).toBe(429);
        const wait = Number(denied.headers["retry-after"]);
        expect(wait).toBeGreaterThan(0);
        expect(wait).toBeLessThanOrEqual(60);
        expect(denied.headers["x-retry-after"]).toBeUndefined();
        expect(transport).toHaveBeenCalledTimes(1);
        expect(
          (await verifyPhoneOtp(phoneNumber, code === "123456" ? "654321" : "123456")).status
        ).toBe(400);
        const signedUp = await verifyPhoneOtp(phoneNumber, code);
        expect(signedUp.status).toBe(200);
        const cookies = signedUp.headers["set-cookie"];
        expect(cookies.some((cookie) => cookie.includes("HttpOnly"))).toBe(true);
        expect(signedUp.body.user).toMatchObject({ phoneNumber, phoneNumberVerified: true });
        expect((await verifyPhoneOtp(phoneNumber, code)).status).toBe(400);
        expect(
          (
            await request(testApp)
              .post("/api/v1/customers/auth/sign-out")
              .set("Cookie", cookies)
              .set("Origin", "http://localhost:3000")
          ).status
        ).toBe(200);

        await elapseSmsCooldown();
        expect((await start()).status).toBe(200);
        const returned = await verifyPhoneOtp(phoneNumber, sentCode());
        expect(returned.status).toBe(200);
        expect(returned.body.user).toMatchObject({
          id: signedUp.body.user.id,
          profileId: signedUp.body.user.profileId,
        });
        expect(await mongoose.connection.db.collection("customerUser").countDocuments()).toBe(1);
        expect(await CustomerProfile.countDocuments()).toBe(1);
      },
      transport
    );
  });

  it("blocks verification during a send, rejects failed codes and recovers after cooldown", async () => {
    let rejectDelivery;
    let notifyRequest;
    const started = new Promise((resolve) => {
      notifyRequest = resolve;
    });
    const transport = jest
      .fn()
      .mockImplementationOnce(
        (url) =>
          new Promise((resolve) => {
            rejectDelivery = () =>
              resolve(Response.json({ type: "error", code: 301, message: "Insufficient balance" }));
            notifyRequest(url.searchParams.get("otp"));
          })
      )
      .mockImplementation(async () => msg91Acceptance());
    await withSmsSettings(
      msg91TestEnv,
      async () => {
        const first = requestPhoneOtp(phoneNumber).then((response) => response);
        const code = await Promise.race([
          started,
          first.then(() => {
            throw new Error("SMS request did not reach transport");
          }),
        ]);
        try {
          expect((await requestPhoneOtp(phoneNumber)).status).toBe(429);
          const pending = await verifyPhoneOtp(phoneNumber, code);
          expect(pending.status).toBe(400);
          expect(pending.headers["set-cookie"]).toBeUndefined();
        } finally {
          rejectDelivery();
        }
        const failed = await first;
        expect(failed.status).toBe(503);
        expect(failed.body.code).toBe("SMS_UNAVAILABLE");
        expect(failed.text).not.toContain("Insufficient balance");
        expect(Number(failed.headers["retry-after"])).toBeGreaterThan(0);
        expect(await getTestPhoneOtp(phoneNumber)).toBeUndefined();
        expect((await verifyPhoneOtp(phoneNumber, code)).status).toBe(400);
        expect(transport).toHaveBeenCalledTimes(1);
        expect(await mongoose.connection.db.collection("customerSession").countDocuments()).toBe(0);
        await elapseSmsCooldown();
        expect((await requestPhoneOtp(phoneNumber)).status).toBe(200);
        const replacement = transport.mock.calls[1][0].searchParams.get("otp");
        expect((await verifyPhoneOtp(phoneNumber, replacement)).status).toBe(200);
      },
      transport
    );
  });

  it("keeps production response and log fields free of SMS credentials and contents", async () => {
    const settings = {
      ...msg91TestEnv,
      NODE_ENV: "production",
      BETTER_AUTH_URL: "https://auth.example.com",
      FRONTEND_URL: "https://shop.example.com",
      TRUSTED_ORIGINS: "https://shop.example.com",
    };
    const info = jest.spyOn(console, "info").mockImplementation(() => {});
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    const transport = jest
      .fn()
      .mockImplementationOnce(async () => msg91Acceptance())
      .mockImplementationOnce(async (url, options) =>
        Response.json({
          type: "error",
          code: 207,
          message: `${options.headers.authkey} ${url.href}`,
        })
      );
    const send = (phoneNumber) =>
      request(testApp)
        .post("/api/v1/customers/auth/phone-number/send-otp")
        .set("Origin", settings.FRONTEND_URL)
        .send({ phoneNumber });
    try {
      await withSmsSettings(
        settings,
        async () => {
          const sent = await send(phoneNumber);
          const failed = await send("+919876500301");
          expect(sent.status).toBe(200);
          expect(sent.body).toEqual({ message: "code sent" });
          expect(failed.status).toBe(503);
          expect(failed.headers["set-cookie"]).toBeUndefined();
          // Successful provider requests are debug-only in production.
          expect(JSON.stringify(info.mock.calls)).not.toContain("sms.provider_accepted");
          expect(errors).toHaveBeenCalledWith(expect.stringContaining('"category":"credentials"'));
          const output = JSON.stringify([
            info.mock.calls,
            errors.mock.calls,
            sent.body,
            failed.body,
          ]);
          for (const [url] of transport.mock.calls) {
            expect(output).not.toContain(url.href);
            expect(output).not.toContain(url.searchParams.get("mobile"));
            expect(output).not.toContain(url.searchParams.get("otp"));
          }
          expect(output).not.toContain(settings.MSG91_AUTH_KEY);
          expect(output).not.toContain(settings.MSG91_OTP_TEMPLATE_ID);
        },
        transport
      );
    } finally {
      info.mockRestore();
      errors.mockRestore();
    }
  });

  it("consumes the challenge and returns a generic error if delivery fails after issuance", async () => {
    const info = jest.spyOn(console, "info").mockImplementation((line) => {
      if (line.startsWith("[Local SMS")) throw new Error("delivery failure details");
    });
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      await withSmsSettings({ NODE_ENV: "development", SMS_MOCK_LOG_OTP: "true" }, async () => {
        const result = await requestPhoneOtp(phoneNumber);
        expect(result.status).toBe(503);
        expect(result.body.code).toBe("SMS_UNAVAILABLE");
        expect(result.text).not.toContain("delivery failure details");
        expect(await getTestPhoneOtp(phoneNumber)).toBeUndefined();
        expect(errors).toHaveBeenCalledWith(expect.stringContaining('"category":"internal"'));
      });
    } finally {
      info.mockRestore();
      errors.mockRestore();
    }
  });
});
