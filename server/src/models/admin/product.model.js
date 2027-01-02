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
    draftSku: String,
    shippingDefaults: { weight: weightSchema, dimensionsCm: dimensionsSchema },
    shippingPolicy: { type: String, enum: ["standard", "free"] },
    images: [
      {
        url: { type: String, required: true },
        fileId: { type: String, default: null },
        source: { type: String, enum: ["imagekit", "external"], default: "imagekit" },
        altText: { type: String, default: "" },
        position: { type: Number, default: 0 },
      },
    ],
    attributeGalleries: [
      {
        _id: false,
        name: String,
        value: String,
        images: [{ _id: false, url: String, fileId: String, altText: String }],
      },
    ],
    optionTypes: [
      {
        name: { type: String, required: true, trim: true },
        values: { type: [String], required: true },
      },
    ],
    variantDefaults: {
      price: Number,
      salePrice: Number,
      costPrice: Number,
      openingStock: Number,
      lowStockThreshold: Number,
      minPurchaseQuantity: Number,
      maxPurchaseQuantity: Number,
    },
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
