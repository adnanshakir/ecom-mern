import mongoose from "mongoose";
import { logger } from "../config/logger.js";
import { config } from "../config/config.js";
import CustomerProfile from "../models/customer/customer.model.js";
import ApiError from "../utils/apiError.js";
import { addressStates } from "../utils/indianStates.js";

export function identityVariants(id) {
  const canonical = String(id ?? "");
  return mongoose.isObjectIdOrHexString(canonical)
    ? [canonical, new mongoose.Types.ObjectId(canonical)]
    : [canonical];
}

export async function ensureCustomerProfileIndex() {
  // This is a database-enforced guard even when Mongoose autoIndex is disabled.
  // MongoDB checks existing conflicts before enabling the index.
  try {
    await CustomerProfile.collection.createIndex({ authUserId: 1 }, { unique: true });
  } catch {
    throw new Error(
      "Customer profile identity index could not be verified. Run the customer identity audit."
    );
  }
}

export async function resolveCustomerProfile(id) {
  const authUserId = String(id ?? "");
  if (!authUserId) throw new ApiError(401, "Missing customer session identity");
  const variants = identityVariants(authUserId);
  const find = async () =>
    (
      await CustomerProfile.collection
        .find({ authUserId: { $in: variants } })
        .limit(2)
        .toArray()
    ).map((record) => CustomerProfile.hydrate(record));
  const [profile, duplicate] = await find();
  if (duplicate)
    throw new ApiError(
      409,
      "Customer profile needs identity reconciliation",
      "CUSTOMER_IDENTITY_CONFLICT"
    );
  if (profile) {
    logger.debug("auth.profile_retrieved");
    return profile;
  }

  try {
    const now = new Date();
    const created = await CustomerProfile.findOneAndUpdate(
      { authUserId },
      { $setOnInsert: { authUserId, createdAt: now, updatedAt: now } },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true, timestamps: false }
    );
    logger.debug("auth.profile_created_or_retrieved");
    return created;
  } catch (error) {
    if (error.code !== 11000) throw error;
    const [winner, conflicting] = await find();
    if (conflicting)
      throw new ApiError(
        409,
        "Customer profile needs identity reconciliation",
        "CUSTOMER_IDENTITY_CONFLICT"
      );
    if (!winner) throw error;
    return winner;
  }
}

export async function writeCustomerName(authUserId, name, session) {
  const variants = identityVariants(authUserId);
  const users = mongoose.connection.db.collection("customerUser");
  const matched = await users
    .find({ $or: [{ _id: { $in: variants } }, { id: { $in: variants } }] }, { session })
    .project({ _id: 1 })
    .limit(2)
    .toArray();
  if (matched.length !== 1)
    throw new ApiError(
      409,
      "Customer name needs identity reconciliation",
      "CUSTOMER_IDENTITY_CONFLICT"
    );
  await users.updateOne(
    { _id: matched[0]._id },
    { $set: { name, updatedAt: new Date() } },
    { session }
  );
}

const realName = (value) => (typeof value === "string" && /\p{L}/u.test(value) ? value.trim() : "");
const publicEmail = (value) =>
  typeof value === "string" && !/@customer\.local$/i.test(value.trim()) ? value.trim() : "";

export const customerDisplayName = (user, profile) =>
  (/^(?:guest(?: user)?|anonymous|my account)$/i.test(user?.name?.trim() ?? "") ||
  (/^customer$/i.test(user?.name?.trim() ?? "") && /@customer\.local$/i.test(user?.email ?? ""))
    ? ""
    : realName(user?.name)) || realName(profile?.fullName);

export function customerView(user, profile) {
  const phoneNumberVerified = user?.phoneNumberVerified === true;
  return {
    id: String(user?.id ?? profile?.authUserId ?? ""),
    profileId: profile?._id ? String(profile._id) : undefined,
    isActive: profile?.isActive !== false,
    name: customerDisplayName(user, profile),
    email: publicEmail(profile?.contactEmail ?? user?.email),
    accountEmail: publicEmail(user?.emailVerified === true ? user.email : user?.accountEmail),
    canVerifyAccountEmail: config.logDevelopmentOtp,
    phoneNumber: phoneNumberVerified ? user.phoneNumber || "" : "",
    phoneNumberVerified,
    addresses: profile?.addresses ?? [],
    addressStates,
    addressVersion: profile?.__v ?? 0,
    createdAt: user?.createdAt ?? profile?.createdAt,
    updatedAt: profile?.updatedAt ?? user?.updatedAt,
    image: user?.image ?? null,
  };
}
