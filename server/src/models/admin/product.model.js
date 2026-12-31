import mongoose from "mongoose";
import { dimensionsSchema, weightSchema } from "./productVariant.model.js";

const productSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Product name is required"],
      trim: true,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    description: {
      type: String,
      trim: true,
      default: "",
    },
    keyFeatures: {
      type: String,
      trim: true,
      default: "",
    },
    productDimensions: {
      type: String,
      trim: true,
      default: "",
    },
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
      required() {
        return this.status === "active";
      },
    },
    brand: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Brand",
      required() {
        return this.status === "active";
      },
    },
    status: {
      type: String,
      enum: ["draft", "active", "archived"],
      default: "draft",
    },
    featured: {
      type: Boolean,
      default: false,
    },
    canonicalSlugLocked: Boolean,
    shippingDefaults: { weight: weightSchema, dimensionsCm: dimensionsSchema },
    paymentPolicy: { type: String, enum: ["all", "prepaid_only", "cod_only"] },
    shippingPolicy: { type: String, enum: ["standard", "free"] },
    returnPolicy: mongoose.Schema.Types.Mixed,
    images: [
      {
        url: { type: String, required: true },
        fileId: { type: String, default: null },
        source: { type: String, enum: ["imagekit", "external"], default: "imagekit" },
        altText: { type: String, default: "" },
        position: { type: Number, default: 0 },
      },
    ],
    optionTypes: [
      {
        name: { type: String, required: true, trim: true },
        values: { type: [String], required: true },
      },
    ],
    seo: {
      metaTitle: { type: String, trim: true, default: "" },
      metaDescription: { type: String, trim: true, default: "" },
      keywords: { type: [String], default: [] },
    },
  },
  { timestamps: true }
);

productSchema.index({ status: 1, createdAt: -1 });
productSchema.index({ category: 1, status: 1 });
productSchema.index({ brand: 1, status: 1 });
productSchema.index({ createdAt: -1, _id: 1 });

const Product = mongoose.model("Product", productSchema);
export default Product;
