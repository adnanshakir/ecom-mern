import mongoose from "mongoose";

const notificationSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 65 },
    body: { type: String, trim: true, maxlength: 240, default: "" },
    type: {
      type: String,
      enum: [
        "sale",
        "flash_sale",
        "tagline",
        "free_shipping",
        "new_arrival",
        "festive",
        "coupon",
        "win_back",
        "custom",
      ],
      default: "custom",
    },
    channel: { type: String, enum: ["web", "app", "both"], default: "both" },
    link: { type: String, default: "" }, // e.g. /product/some-slug or /sale
    imageUrl: { type: String, trim: true, default: "" }, // optional, https only
    autoImage: { type: Boolean, default: true },
    dispatchLock: { type: Boolean, default: false, select: false },
    claimId: { type: String, select: false },
    status: {
      type: String,
      enum: ["scheduled", "sending", "sent", "failed", "cancelled"],
      default: "scheduled",
    },
    scheduledAt: Date,
    sentAt: Date,
    claimExpiresAt: Date,
    tickerDurationHours: { type: Number, default: 24 },
    tickerEndsAt: Date,
    audience: {
      type: { type: String, enum: ["all", "segment"], default: "all" },
      segment: String,
      categoryId: String,
    },
    personalImage: { type: Boolean, default: false },
    stats: {
      targeted: Number,
      withDevice: Number,
      delivered: Number,
      failed: Number,
    },
    result: { ok: Boolean, error: String },
  },
  { timestamps: true }
);
notificationSchema.index({ status: 1, scheduledAt: 1 });
notificationSchema.index({ status: 1, tickerEndsAt: 1 });
notificationSchema.index({ status: 1, claimExpiresAt: 1 });

const Notification = mongoose.model("Notification", notificationSchema);
export default Notification;
export { Notification };
