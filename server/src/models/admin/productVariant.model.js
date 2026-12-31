import mongoose from "mongoose";
import { KG_PER_UNIT, PARCEL_LIMITS, packedWeightKg } from "../../services/catalogShipping.js";

const dimension = {
  type: Number,
  required: true,
  min: Number.MIN_VALUE,
  max: PARCEL_LIMITS.dimensionCm,
};
export const dimensionsSchema = new mongoose.Schema(
  { length: dimension, width: dimension, height: dimension },
  { _id: false }
);
export const weightSchema = new mongoose.Schema(
  {
    value: {
      type: Number,
      required: true,
      min: Number.MIN_VALUE,
      validate(value) {
        return packedWeightKg({ value, unit: this.unit }) <= PARCEL_LIMITS.weightKg;
      },
    },
    unit: { type: String, enum: Object.keys(KG_PER_UNIT), default: "g", required: true },
  },
  { _id: false }
);

const productVariantSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    sku: {
      type: String,
      required: [true, "SKU is required"],
      unique: true,
      trim: true,
    },
    barcode: {
      type: String,
      trim: true,
    },
    options: [
      {
        name: { type: String, required: true }, // e.g. "Size", "Color", "Format"
        value: { type: String, required: true }, // e.g. "Medium", "Red", "PDF"
      },
    ],
    price: {
      type: Number,
      required: [true, "Price is required"],
      min: 0,
    },
    salePrice: {
      type: Number,
      min: 0,
    },
    costPrice: {
      type: Number,
      min: 0,
    },
    stock: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    dimensionsCm: dimensionsSchema,
    hsnCode: String,
    weight: weightSchema,
    gstRate: { type: Number, min: 0, max: 100 },
    lowStockThreshold: { type: Number, min: 0 },
    minPurchaseQuantity: { type: Number, min: 1 },
    maxPurchaseQuantity: { type: Number, min: 1 },
    images: {
      type: [
        {
          url: { type: String, required: true },
          fileId: { type: String },
        },
      ],
      default: [],
      validate: {
        validator: (arr) => arr.length <= 4,
        message: "A variant can have at most 4 images",
      },
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

productVariantSchema.index({ product: 1 });
productVariantSchema.index({ price: 1 });

const ProductVariant = mongoose.model("ProductVariant", productVariantSchema);
export default ProductVariant;
