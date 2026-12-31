import mongoose from "mongoose";

const inventoryMovementSchema = new mongoose.Schema(
  {
    variant: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ProductVariant",
      required: true,
    },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    type: {
      type: String,
      enum: ["initial", "restock", "sale", "return", "damage", "correction"],
      required: true,
    },
    quantityChange: {
      type: Number, // signed: positive = stock increased, negative = decreased
      required: true,
    },
    previousStock: {
      type: Number,
      required: true,
    },
    newStock: {
      type: Number,
      required: true,
    },
    reason: {
      type: String,
      trim: true,
    },
    sku: String,
    reference: { type: String, trim: true },
    requestId: String,
    requestDetails: String,
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required() {
        return !["sale", "return"].includes(this.type) || (!this.order && !this.historicalOrderId);
      },
    },
    // Archival text only, deliberately not a live Order reference after an approved dummy reset.
    historicalOrderId: { type: String },
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
    },
  },
  { timestamps: true }
);

inventoryMovementSchema.index({ variant: 1, createdAt: -1, _id: -1 });
inventoryMovementSchema.index(
  { user: 1, requestId: 1 },
  {
    unique: true,
    partialFilterExpression: { requestId: { $type: "string" } },
  }
);

const InventoryMovement = mongoose.model("InventoryMovement", inventoryMovementSchema);
export default InventoryMovement;
