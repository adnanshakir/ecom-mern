import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: true,
    },
    bookingReference: String,
    awb: { type: String, required: true },
    provider: String,
    mode: { type: String, required: true },
    scanKey: { type: String, required: true },
    failedAt: Date,
    reason: String,
    providerStatus: String,
    attempt: Number,
    status: { type: String, default: "open" },
    resolvedAt: Date,
    previousAction: mongoose.Schema.Types.Mixed,
    priorActions: [mongoose.Schema.Types.Mixed],
    action: {
      claimId: String,
      kind: String,
      admin: mongoose.Schema.Types.ObjectId,
      requestedAt: Date,
      completedAt: Date,
      input: mongoose.Schema.Types.Mixed,
      outcome: String,
      acknowledgement: String,
      verification: {
        admin: mongoose.Schema.Types.ObjectId,
        note: String,
        at: Date,
      },
    },
  },
  { timestamps: true },
);
schema.index({ mode: 1, provider: 1, awb: 1, scanKey: 1 }, { unique: true });
schema.index({ mode: 1, status: 1, failedAt: -1, _id: -1 });
schema.index({ order: 1, mode: 1, failedAt: -1, _id: -1 });

export default mongoose.model("Ndr", schema);
