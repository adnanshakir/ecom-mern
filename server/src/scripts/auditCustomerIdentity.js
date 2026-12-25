import mongoose from "mongoose";
import { pathToFileURL } from "node:url";
import { createHmac, randomBytes } from "node:crypto";
import {
  isCanonicalIndianPhoneNumber,
  normalizePhoneNumber,
  storedIndianPhoneVariants,
} from "../utils/phoneUtils.js";

const collections = [
  "customerAccount",
  "customerSession",
  "customerUser",
  "customerVerification",
  "rateLimit",
  "customerprofiles",
  "customerrefreshtokens",
  "customers",
  "users",
  "refreshtokens",
];
const profileReferences = [
  "carts",
  "orders",
  "wishlists",
  "reviews",
  "devicetokens",
  "notificationlogs",
];
const validId = (id) =>
  (typeof id === "string" && Boolean(id.trim())) || id?._bsontype === "ObjectId";

export async function auditCustomerIdentity(db, auditSalt = randomBytes(32)) {
  const present = new Set(
    (await db.listCollections({}, { nameOnly: true }).toArray()).map(({ name }) => name)
  );
  const count = (name) => (present.has(name) ? db.collection(name).countDocuments() : 0);
  const counts = Object.fromEntries(
    await Promise.all(collections.map(async (name) => [name, await count(name)]))
  );
  const redact = (value) =>
    createHmac("sha256", auditSalt).update(String(value)).digest("hex").slice(0, 12);
  const users = new Map();
  const ambiguousAuthIds = new Set();
  const seenPhones = new Set();
  const duplicatePhones = new Set();
  const phoneFormats = { canonical: 0, compactLegacy: 0, other: 0, canonicalConflicts: 0 };
  const needsPhone = [];
  for await (const user of db
    .collection("customerUser")
    .find({}, { projection: { id: 1, phoneNumber: 1, email: 1, emailVerified: 1 } })) {
    for (const id of new Set([user._id, user.id].filter(validId).map(String))) {
      if (users.has(id) && users.get(id) !== String(user._id)) ambiguousAuthIds.add(id);
      users.set(id, String(user._id));
    }
    const canonical = normalizePhoneNumber(user.phoneNumber);
    const compatible =
      isCanonicalIndianPhoneNumber(canonical) &&
      storedIndianPhoneVariants(canonical).includes(user.phoneNumber);
    if (compatible) {
      if (user.phoneNumber === canonical) phoneFormats.canonical++;
      else phoneFormats.compactLegacy++;
    } else {
      const missingPhone = user.phoneNumber == null || user.phoneNumber === "";
      if (user.phoneNumber != null) phoneFormats.other++;
      const email = typeof user.email === "string" ? user.email.trim() : "";
      const hasRealEmail =
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !/@customer\.local$/i.test(email);
      needsPhone.push({
        userId: String(user._id),
        phone: missingPhone ? "missing" : "unsupported",
        email: hasRealEmail ? (user.emailVerified === true ? "verified" : "unverified") : "missing",
      });
    }
    if (isCanonicalIndianPhoneNumber(canonical)) {
      if (seenPhones.has(canonical)) duplicatePhones.add(canonical);
      seenPhones.add(canonical);
    }
  }
  phoneFormats.canonicalConflicts = duplicatePhones.size;

  const profiles = new Map();
  const byAuthId = new Map();
  const matchedUsers = new Set();
  const missingAuthRefs = [];
  const orphanProfiles = [];
  let bsonAuthRefs = 0;
  for await (const profile of db
    .collection("customerprofiles")
    .find({}, { projection: { authUserId: 1 } })) {
    const id = String(profile._id);
    const raw = profile.authUserId;
    if (raw?._bsontype === "ObjectId") bsonAuthRefs++;
    const auth = validId(raw) ? String(raw) : null;
    profiles.set(id, auth);
    if (!auth) {
      missingAuthRefs.push(id);
      continue;
    }
    const matches = byAuthId.get(auth) ?? [];
    matches.push(id);
    byAuthId.set(auth, matches);
    if (!users.has(auth)) orphanProfiles.push(id);
    else if (!ambiguousAuthIds.has(auth)) matchedUsers.add(users.get(auth));
  }

  const brokenReferences = {};
  for (const name of profileReferences) {
    let missing = 0;
    let inconsistentReviewIdentity = 0;
    for await (const item of db
      .collection(name)
      .find({}, { projection: { customer: 1, customerAuthUserId: 1 } })) {
      const profileId = String(item.customer);
      if (!profiles.has(profileId)) missing++;
      else if (name === "reviews" && profiles.get(profileId) !== String(item.customerAuthUserId))
        inconsistentReviewIdentity++;
    }
    brokenReferences[name] = {
      missingProfile: missing,
      ...(name === "reviews" && { inconsistentReviewIdentity }),
    };
  }

  const duplicates = [...byAuthId].filter(([, rows]) => rows.length > 1);
  const indexList = present.has("customerprofiles")
    ? await db.collection("customerprofiles").indexes()
    : [];
  return {
    mode: "dry-run",
    collections: Object.fromEntries(
      collections.map((name) => [name, { exists: present.has(name), count: counts[name] }])
    ),
    uniqueProfileIdentityIndex: indexList.some(
      (index) =>
        index.unique &&
        Object.keys(index.key).length === 1 &&
        index.key.authUserId === 1 &&
        !index.partialFilterExpression &&
        !index.sparse
    ),
    duplicateProfileGroups: duplicates.length,
    missingAuthenticationReferences: missingAuthRefs.length,
    orphanProfiles: orphanProfiles.length,
    authenticationUsersWithoutProfiles: counts.customerUser - matchedUsers.size,
    bsonObjectIdProfileReferences: bsonAuthRefs,
    ambiguousAuthAliases: ambiguousAuthIds.size,
    phoneFormats,
    phoneEnrollment: {
      accounts: needsPhone.length,
      missingPhone: needsPhone.filter(({ phone }) => phone === "missing").length,
      unsupportedPhone: needsPhone.filter(({ phone }) => phone === "unsupported").length,
      verifiedEmail: needsPhone.filter(({ email }) => email === "verified").length,
      unverifiedEmail: needsPhone.filter(({ email }) => email === "unverified").length,
      noRealEmail: needsPhone.filter(({ email }) => email === "missing").length,
      linkedProfile: needsPhone.filter(({ userId }) => matchedUsers.has(userId)).length,
    },
    brokenReferences,
    potentiallyObsoleteCollections: ["customers", "customerrefreshtokens"].filter((name) =>
      present.has(name)
    ),
    samples: {
      duplicateGroups: duplicates.slice(0, 10).map(([, rows]) => rows.map(redact)),
      missingAuthenticationReferences: missingAuthRefs.slice(0, 10).map(redact),
      orphanProfiles: orphanProfiles.slice(0, 10).map(redact),
      ambiguousAuthAliases: [...ambiguousAuthIds].slice(0, 10).map(redact),
      needsPhoneEnrollment: needsPhone.slice(0, 10).map(({ userId, phone, email }) => ({
        reference: redact(userId),
        phone,
        email,
      })),
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3 || process.argv[2] !== "--dry-run") {
    console.error("Usage: node --env-file=.env src/scripts/auditCustomerIdentity.js --dry-run");
    process.exitCode = 1;
  } else {
    const uri = process.env.CUSTOMER_AUDIT_MONGO_URI || process.env.MONGO_URI;
    let client;
    try {
      if (!uri) throw new Error("Missing database connection");
      client = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
      await client.connect();
      console.log(JSON.stringify(await auditCustomerIdentity(client.db()), null, 2));
    } catch (error) {
      console.error("Read-only customer identity audit failed", {
        type: error.name,
        code: error.code,
      });
      process.exitCode = 1;
    } finally {
      await client?.close();
    }
  }
}
