import mongoose from "mongoose";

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
  },
  { timestamps: true }
);

// Mongo auto-deletes the document once expiresAt passes — no cleanup job needed
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
// DB-level guarantee: at most one active session per user
refreshTokenSchema.index(
  { user: 1 },
  { unique: true, partialFilterExpression: { revoked: false } }
);

const RefreshToken = mongoose.model("RefreshToken", refreshTokenSchema);
export default RefreshToken;
