import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    mode: String,
    provider: String,
    date: String,
    type: { type: String, enum: ["summary", "detail"] },
    key: String,
    superseded: Boolean,
    evidenceVersion: String,
    reported: mongoose.Schema.Types.Mixed,
    reconciliation: mongoose.Schema.Types.Mixed,
  },
  { timestamps: true },
);
schema.index({ mode: 1, provider: 1, date: 1, type: 1, key: 1 }, { unique: true });
schema.index({ mode: 1, provider: 1, type: 1, key: 1, date: -1 });
schema.index({
  mode: 1,
  provider: 1,
  date: 1,
  type: 1,
  "reconciliation.status": 1,
});

const auditSchema = new mongoose.Schema(
  {
    record: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Remittance",
      index: true,
    },
    mode: String,
    previous: mongoose.Schema.Types.Mixed,
    snapshot: mongoose.Schema.Types.Mixed,
    actor: mongoose.Schema.Types.ObjectId,
  },
  { timestamps: true },
);

const daySchema = new mongoose.Schema(
  {
    _id: String,
    mode: String,
    date: String,
    claimUntil: Date,
    claim: String,
    revision: Number,
    nextSyncAt: Date,
    lastSyncedAt: Date,
    mockScenario: String,
  },
  { timestamps: true },
);
daySchema.index({ mode: 1, nextSyncAt: 1 });

export const RemittanceAudit = mongoose.model("RemittanceAudit", auditSchema);
export const RemittanceDay = mongoose.model("RemittanceDay", daySchema);
export default mongoose.model("Remittance", schema);
