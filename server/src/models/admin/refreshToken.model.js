import mongoose from "mongoose";

export const REFRESH_GRACE_MS = 10_000;

const refreshTokenSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    token: {
      type: String,
      required: true,
      unique: true,
    },
    sessionId: mongoose.Schema.Types.ObjectId,
    expiresAt: {
      type: Date,
      required: true,
    },
    revoked: {
      type: Boolean,
      default: false,
    },
    revokedReason: {
      type: String,
      enum: ["rotated", "replaced", "logout"],
    },
    revokedAt: {
      type: Date,
    },
    rotationPending: Boolean,
    replacedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RefreshToken",
    },
  },
  // Disable background autoIndex so ensureRefreshTokenIndexes can deduplicate
  // active tokens per user before building the unique partial index.
  { timestamps: true, autoIndex: false }
);

// Mongo auto-deletes the document once expiresAt passes — no cleanup job needed
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
// DB-level guarantee: at most one active session per user
refreshTokenSchema.index(
  { user: 1 },
  { unique: true, partialFilterExpression: { revoked: false } }
);

const RefreshToken = mongoose.model("RefreshToken", refreshTokenSchema);

/**
 * Revoke duplicate active tokens per user, keeping only the newest token
 * deterministically before building the unique partial index.
 */
export const cleanupDuplicateActiveTokens = async () => {
  const duplicates = await RefreshToken.aggregate([
    { $match: { revoked: false } },
    { $sort: { createdAt: -1, _id: -1 } },
    {
      $group: {
        _id: "$user",
        tokenIds: { $push: "$_id" },
        count: { $sum: 1 },
      },
    },
    { $match: { count: { $gt: 1 } } },
  ]);

  const idsToRevoke = duplicates.flatMap((group) => group.tokenIds.slice(1));
  if (idsToRevoke.length === 0) return 0;

  const result = await RefreshToken.updateMany(
    { _id: { $in: idsToRevoke }, revoked: false },
    { $set: { revoked: true, revokedReason: "replaced", revokedAt: new Date() } }
  );
  return result.modifiedCount ?? idsToRevoke.length;
};

/**
 * Verify that the single-session unique partial index exists in MongoDB;
 * throws so startup fails if the DB-level guarantee is absent.
 */
export const assertSingleSessionIndex = async () => {
  let indexes = [];
  try {
    indexes = await RefreshToken.collection.indexes();
  } catch (err) {
    if (err?.code !== 26 && err?.codeName !== "NamespaceNotFound") {
      throw err;
    }
  }

  const hasIndex = indexes.some(
    (idx) =>
      idx.unique === true &&
      idx.key &&
      Object.keys(idx.key).length === 1 &&
      idx.key.user === 1 &&
      idx.partialFilterExpression?.revoked === false
  );

  if (!hasIndex) {
    throw new Error(
      "Missing required unique partial index on RefreshToken ({ user: 1 }, partialFilterExpression: { revoked: false })."
    );
  }
};

export const ensureRefreshTokenIndexes = async () => {
  await cleanupDuplicateActiveTokens();
  await RefreshToken.syncIndexes();
  await assertSingleSessionIndex();
};

export default RefreshToken;
