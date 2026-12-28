import { runtimeEnv } from "../config/env.js";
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

async function authAliasIndex(db, inspectUser) {
  const aliases = new Map();
  const ambiguous = new Set();
  const projection = inspectUser
    ? { id: 1, phoneNumber: 1, email: 1, emailVerified: 1 }
    : { id: 1 };
  for await (const user of db.collection("customerUser").find({}, { projection })) {
    const id = String(user._id);
    const owner = {
      key: (user._id?._bsontype ?? typeof user._id) + ":" + id,
      canonical: validId(user.id) ? String(user.id) : id,
    };
    for (const alias of new Set([id, owner.canonical])) {
      if (aliases.has(alias) && aliases.get(alias).key !== owner.key) ambiguous.add(alias);
      aliases.set(alias, owner);
    }
    inspectUser?.(user, owner.key);
  }
  return { aliases, ambiguous };
}

export async function normalizeCustomerProfileKeys(db, client) {
  const { aliases, ambiguous } = await authAliasIndex(db);
  if (ambiguous.size) throw new Error("Resolve ambiguous customer authentication aliases first.");
  const collection = db.collection("customerprofiles");
  const matched = new Map();
  for await (const profile of collection.find({}, { projection: { authUserId: 1 } })) {
    const owner = validId(profile.authUserId) && aliases.get(String(profile.authUserId));
    if (!owner) continue;
    if (matched.has(owner.key))
      throw new Error("Resolve duplicate customer profiles before normalizing keys.");
    matched.set(owner.key, { profile, owner });
  }

  let normalized = 0;
  for (const { profile, owner } of matched.values()) {
    const raw = profile.authUserId;
    if (raw === owner.canonical) continue;
    await client.withSession((session) =>
      session.withTransaction(async () => {
        const result = await collection.updateOne(
          { _id: profile._id, authUserId: raw },
          { $set: { authUserId: owner.canonical } },
          { session }
        );
        if (!result.modifiedCount)
          throw new Error("A customer profile changed during normalization.");
        const alias = String(raw);
        if (alias !== owner.canonical) {
          await db
            .collection("reviews")
            .updateMany(
              { customer: profile._id, customerAuthUserId: alias },
              { $set: { customerAuthUserId: owner.canonical } },
              { session }
            );
          await db
            .collection("reviewimages")
            .updateMany({ owner: alias }, { $set: { owner: owner.canonical } }, { session });
        }
      })
    );
    normalized++;
  }
  return { mode: "normalize-profile-keys", normalizedProfiles: normalized };
}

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
  const seenPhones = new Set();
  const duplicatePhones = new Set();
  const phoneFormats = { canonical: 0, compactLegacy: 0, other: 0, canonicalConflicts: 0 };
  const needsPhone = [];
  const { aliases: users, ambiguous: ambiguousAuthIds } = await authAliasIndex(
    db,
    (user, ownerKey) => {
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
          ownerKey,
          phone: missingPhone ? "missing" : "unsupported",
          email: hasRealEmail
            ? user.emailVerified === true
              ? "verified"
              : "unverified"
            : "missing",
        });
      }
      if (isCanonicalIndianPhoneNumber(canonical)) {
        if (seenPhones.has(canonical)) duplicatePhones.add(canonical);
        seenPhones.add(canonical);
      }
    }
  );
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
    const matchedUser = !ambiguousAuthIds.has(auth) && users.get(auth)?.key;
    const key = matchedUser ? "user:" + matchedUser : "reference:" + auth;
    const matches = byAuthId.get(key) ?? [];
    matches.push(id);
    byAuthId.set(key, matches);
    if (!users.has(auth)) orphanProfiles.push(id);
    else if (matchedUser) matchedUsers.add(matchedUser);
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
      linkedProfile: needsPhone.filter(({ ownerKey }) => matchedUsers.has(ownerKey)).length,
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
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !["--dry-run", "--normalize-profile-keys"].includes(mode)) {
    console.error(
      "Usage: node --env-file=.env src/scripts/auditCustomerIdentity.js --dry-run | --normalize-profile-keys"
    );
    process.exitCode = 1;
  } else {
    const uri = runtimeEnv.CUSTOMER_AUDIT_MONGO_URI || runtimeEnv.MONGO_URI;
    let client;
    try {
      if (!uri) throw new Error("Missing database connection");
      client = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
      await client.connect();
      const result =
        mode === "--dry-run"
          ? await auditCustomerIdentity(client.db())
          : await normalizeCustomerProfileKeys(client.db(), client);
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error("Customer identity command failed", {
        type: error.name,
        code: error.code,
      });
      process.exitCode = 1;
    } finally {
      await client?.close();
    }
  }
}
