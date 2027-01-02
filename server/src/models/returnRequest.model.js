import mongoose from "mongoose";

const { ObjectId, Mixed } = mongoose.Schema.Types;
const schema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    order: { type: ObjectId, ref: "Order", required: true },
    orderNumber: String,
    customer: { type: ObjectId, ref: "CustomerProfile", required: true },
    customerSearch: [String],
    scope: { type: String, enum: ["order"] },
    items: [Mixed],
    itemIndex: Number,
    item: Mixed,
    quantity: { type: Number, required: true },
    type: { type: String, required: true },
    reason: String,
    description: String,
    evidence: { type: [String], select: false },
    replacement: Mixed,
    pickupAddress: Mixed,
    deliveryAt: Date,
    eligibility: Mixed,
    pricing: Mixed,
    reverse: Mixed,
    refund: Mixed,
    status: { type: String, required: true },
    holdsUnits: { type: Boolean, default: true },
    received: { type: Number, default: 0 },
    inspected: { type: Number, default: 0 },
    sellable: { type: Number, default: 0 },
    inspections: [Mixed],
    audit: [Mixed],
    notes: [Mixed],
    submissionKey: String,
  },
  { timestamps: true, optimisticConcurrency: true }
);
schema.index({ order: 1, itemIndex: 1, holdsUnits: 1 });
schema.index({ customer: 1, createdAt: -1 });
schema.index({ status: 1, createdAt: -1 });
schema.index({ order: 1, submissionKey: 1 }, { unique: true });

export default mongoose.model("ReturnRequest", schema);
