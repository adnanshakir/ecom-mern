import { jest, describe, it, expect, beforeAll, afterEach, afterAll } from "@jest/globals";
import request from "supertest";
import mongoose from "mongoose";
import app from "../app.js";
import {
  connectTestDB,
  closeTestDB,
  clearTestDB,
  elapseSmsCooldown,
  getTestPhoneOtp,
} from "./setup.js";
import { createCustomerAuth } from "../config/customerAuth.js";
import CustomerProfile from "../models/customer/customer.model.js";
import {
  auditCustomerIdentity,
  normalizeCustomerProfileKeys,
} from "../scripts/auditCustomerIdentity.js";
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
  const sent = await request(app)
    .post("/api/v1/customers/auth/phone-number/send-otp")
    .set("Origin", "http://localhost:3000")
    .send({ phoneNumber });
  expect(sent.status).toBe(200);

  const code = await getTestPhoneOtp(phoneNumber);
  const verifyRes = await request(app)
    .post("/api/v1/customers/auth/phone-number/verify")
    .set("Origin", "http://localhost:3000")
    .send({ phoneNumber, code });

  const cookies = verifyRes.headers["set-cookie"];
  return { verifyRes, cookies };
}

describe("Customer Profile Single-Route API (/api/customers/profile)", () => {
  const recipient = {
    type: "work",
    fullName: "ज़ोया",
    phone: "+91 87654-32100",
    line1: "Row 4 / Flat 27, Bldg. (East) #12",
    city: "Bengaluru",
    state: "karnataka",
    postalCode: "560001",
  };

  it("initializes an unnamed account only on a successful new address and preserves the verified phone", async () => {
    const { cookies } = await loginWithPhone("+919876543210");
    const update = (addresses) =>
      request(app).put("/api/customers/profile").set("Cookie", cookies).send({ addresses });
    for (const [key, value] of [
      ["fullName", "Recipient 2"],
      ["fullName", "' - ."],
      ["city", "New 26723892"],
      ["state", "geoi%$#%"],
      ["line1", "# / (.*)"],
      ["line1", "\tMarket Road"],
      ["phone", "+91 87654321000"],
      ["postalCode", "023456"],
    ]) {
      const invalid = await update([{ ...recipient, [key]: value }]);
      expect(invalid.status).toBe(400);
      expect(invalid.body.fields[key]).toBeTruthy();
    }
    expect((await CustomerProfile.findOne()).fullName).toBeUndefined();
    const success = await update([recipient]);
    expect(success.body.data).toMatchObject({
      name: recipient.fullName,
      phoneNumber: "+919876543210",
      addresses: [{ state: "Karnataka", phone: "+918765432100", fullName: recipient.fullName }],
    });
    const [saved] = success.body.data.addresses;
    const edited = await update([{ ...saved, fullName: "O’Neill-J.", state: "Orissa" }]);
    expect(edited.body.data).toMatchObject({
      name: recipient.fullName,
      phoneNumber: "+919876543210",
      addresses: [{ _id: saved._id, fullName: "O’Neill-J.", state: "Odisha" }],
    });
  });

  it("protects the first profile name from competing address submissions and later recipients", async () => {
    const { cookies } = await loginWithPhone("+919876543210");
    const update = (body) =>
      request(app).put("/api/customers/profile").set("Cookie", cookies).send(body);
    const outcomes = await Promise.all([
      update({ addresses: [recipient], addressVersion: 0 }),
      update({ addresses: [{ ...recipient, fullName: "Second Recipient" }], addressVersion: 0 }),
    ]);
    expect(outcomes.map(({ status }) => status).sort()).toEqual([200, 409]);
    const saved = outcomes.find(({ status }) => status === 200).body.data;
    const next = await update({
      addresses: [...saved.addresses, { ...recipient, fullName: "Alternate Recipient" }],
      addressVersion: saved.addressVersion,
    });
    expect(next.body.data.name).toBe(saved.name);
    expect(next.body.data.addresses.at(-1).fullName).toBe("Alternate Recipient");
  });

  it("preserves a genuine historical authentication name when a delivery recipient differs", async () => {
    const { cookies } = await loginWithPhone("+919876543210");
    await mongoose.connection.db
      .collection("customerUser")
      .updateOne({ phoneNumber: "+919876543210" }, { $set: { name: "Historical Account Holder" } });
    const response = await request(app)
      .put("/api/customers/profile")
      .set("Cookie", cookies)
      .send({ addresses: [recipient] });
    expect(response.status).toBe(200);
    expect(response.body.data.name).toBe("Historical Account Holder");
    expect((await CustomerProfile.findOne()).fullName).toBeUndefined();
  });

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
          fullName: "Test Recipient",
          phone: "9876543210",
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
    const { cookies } = await loginWithPhone("+919876543210");

    const updatePayload = {
      name: "Adnan Shakir",
      email: "adnan@example.com",
      address: {
        fullName: "Adnan Shakir",
        phone: "+91 98765 43210",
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
    expect(authUser.email).toMatch(/@customer\.local$/);
    expect(authUser.name).toBe("Adnan Shakir");
  });

  it("rejects an existing session on customer routes after the profile is deactivated", async () => {
    const { verifyRes, cookies } = await loginWithPhone("+919876543210");
    await CustomerProfile.updateOne(
      { authUserId: verifyRes.body.user.id },
      { $set: { isActive: false } }
    );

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
    expect(updateRes.body.message).toContain("Invalid email address");
  });

  it("PUT /api/customers/profile replaces and deletes addresses without a version", async () => {
    const { cookies } = await loginWithPhone("+919876543210");
    const address = {
      label: "Office",
      fullName: "Test Recipient",
      phone: "9876543210",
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
    expect(res.body.code).toBe("PROFILE_VALIDATION");
  });
  it("initializes one profile across concurrent reads and preserves it at returning login", async () => {
    const first = await loginWithPhone("+919876543210");
    const authUserId = first.verifyRes.body.user.id;
    expect(first.verifyRes.body.user).toMatchObject({
      name: "",
      email: "",
      phoneNumberVerified: true,
    });
    expect(await CustomerProfile.countDocuments({ authUserId })).toBe(1);
    // Exercise lazy initialization for an older authentication identity.
    await CustomerProfile.deleteOne({ authUserId });
    const paths = ["/api/customers/profile", "/api/v1/customers/auth/get-session"];
    const requests = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        request(app)
          .get(paths[index % paths.length])
          .set("Cookie", first.cookies)
      )
    );
    expect(requests.every(({ status }) => status === 200)).toBe(true);
    const [profile] = await CustomerProfile.find({ authUserId });
    expect(await CustomerProfile.countDocuments({ authUserId })).toBe(1);
    await elapseSmsCooldown();
    const returning = await loginWithPhone("+919876543210");
    expect(returning.verifyRes.body.user.profileId).toBe(String(profile._id));
  });

  it("keeps alternate recipients separate and rejects invalid or foreign addresses", async () => {
    const first = await loginWithPhone("+919876543210");
    const second = await loginWithPhone("+919876543211");
    const update = (cookies, body) =>
      request(app).put("/api/customers/profile").set("Cookie", cookies).send(body);
    const address = {
      type: "work",
      fullName: "ज़ोया सेन",
      phone: "+91 87654-32100",
      line1: "Suite #2 / West",
      city: "New Delhi",
      state: "Delhi",
      postalCode: "888888",
    };
    const saved = await update(first.cookies, {
      name: "Test Holder",
      addresses: [address],
      addressVersion: 0,
    });
    expect(saved.status).toBe(200);
    const result = saved.body.data;
    expect(result).toMatchObject({
      name: "Test Holder",
      phoneNumber: "+919876543210",
      addressVersion: 1,
    });
    expect(result.addresses[0]).toMatchObject({
      type: "work",
      label: "Work",
      fullName: address.fullName,
      phone: "+918765432100",
    });

    const uppercase = { ...result.addresses[0], _id: result.addresses[0]._id.toUpperCase() };
    expect((await update(second.cookies, { addresses: [uppercase] })).status).toBe(400);
    const own = await update(first.cookies, {
      addresses: [uppercase],
      addressVersion: result.addressVersion,
    });
    expect(own.status).toBe(200);
    expect(own.body.data.addresses[0]._id).toBe(result.addresses[0]._id);
    expect((await update(first.cookies, { addresses: [], addressVersion: 0 })).status).toBe(409);
    for (const [field, value] of [
      ["phone", "98765432100"],
      ["phone", "987654321x"],
      ["phone", "98765#43210"],
      ["postalCode", "1234567"],
      ["postalCode", "012345"],
      ["postalCode", "1.2345"],
      ["fullName", "   "],
      ["line1", ""],
      ["type", "warehouse"],
    ]) {
      const response = await update(second.cookies, {
        addresses: [{ ...address, [field]: value }],
      });
      expect(response.status).toBe(400);
      expect(response.body.fields).toHaveProperty(field);
    }
  });

  it("normalizes unambiguous profile keys in place and refuses profiles with duplicate auth aliases", async () => {
    const db = mongoose.connection.db;
    const userId = new mongoose.Types.ObjectId();
    const profileId = new mongoose.Types.ObjectId();
    const canonical = "customer-alias-fixture";
    await db.collection("customerUser").insertOne({ _id: userId, id: canonical });
    await CustomerProfile.collection.insertOne({
      _id: profileId,
      authUserId: userId,
      addresses: [],
    });
    const duplicate = await CustomerProfile.collection.insertOne({ authUserId: canonical });
    expect((await auditCustomerIdentity(db)).duplicateProfileGroups).toBe(1);
    const client = mongoose.connection.getClient();
    await expect(normalizeCustomerProfileKeys(db, client)).rejects.toThrow("duplicate");
    await CustomerProfile.collection.deleteOne({ _id: duplicate.insertedId });
    await db
      .collection("reviews")
      .insertOne({ customer: profileId, customerAuthUserId: String(userId) });
    await expect(normalizeCustomerProfileKeys(db, client)).resolves.toMatchObject({
      normalizedProfiles: 1,
    });
    expect(await CustomerProfile.collection.findOne({ _id: profileId })).toMatchObject({
      authUserId: canonical,
    });
    expect(await db.collection("reviews").findOne({ customer: profileId })).toMatchObject({
      customerAuthUserId: canonical,
    });
    await expect(normalizeCustomerProfileKeys(db, client)).resolves.toMatchObject({
      normalizedProfiles: 0,
    });
  });

  it("reuses a profile with a BSON ObjectId authentication reference and reports ambiguous profiles", async () => {
    const { verifyRes, cookies } = await loginWithPhone("+919876543210");
    const authUserId = verifyRes.body.user.id;
    const profileId = new mongoose.Types.ObjectId(verifyRes.body.user.profileId);
    await CustomerProfile.collection.updateOne(
      { _id: profileId },
      {
        $set: { authUserId: new mongoose.Types.ObjectId(authUserId) },
      }
    );
    const load = () => request(app).get("/api/customers/profile").set("Cookie", cookies);
    expect((await load()).body.data.profileId).toBe(String(profileId));
    await CustomerProfile.create({ authUserId });
    const report = await auditCustomerIdentity(mongoose.connection.db, Buffer.from("fixture-salt"));
    expect(report).toMatchObject({
      duplicateProfileGroups: 1,
      bsonObjectIdProfileReferences: 1,
      uniqueProfileIdentityIndex: true,
    });
    expect(JSON.stringify(report)).not.toContain(authUserId);
    expect((await load()).status).toBe(409);
  });
});
