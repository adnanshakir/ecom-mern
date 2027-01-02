import { descriptionText } from "../utils/productDescription.js";
import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import ProductVariant from "../models/admin/productVariant.model.js";
import Category from "../models/admin/category.model.js";
import Brand from "../models/admin/brand.model.js";
import ApiError from "../utils/apiError.js";
import { escapeRegex } from "../utils/escapeRegex.js";
import { adjustStock } from "../utils/inventory.js";
import { shippingReadiness } from "./catalogShipping.js";
import { productGallery, resolveVariantImages } from "./catalogImages.js";

export const normalizeSku = (value) => value?.trim().toUpperCase();
export const combinationKey = (options) =>
  JSON.stringify(
    (options ?? [])
      .map(({ name, value }) => [name.trim().toLowerCase(), value.trim().toLowerCase()])
      .sort()
  );

export async function validateReferences({ category, brand }, session) {
  if (category && !(await Category.exists({ _id: category }).session(session)))
    throw new ApiError(400, "Category not found");
  if (brand && !(await Brand.exists({ _id: brand }).session(session)))
    throw new ApiError(400, "Brand not found");
}

export async function resolvePublicationReferences(products, session) {
  const references = {};
  for (const [field, model] of [
    ["category", Category],
    ["brand", Brand],
  ]) {
    const ids = [...new Set(products.map((product) => product[field]?.toString()).filter(Boolean))];
    const matches = ids.length
      ? await model
          .find({ _id: { $in: ids } })
          .select("_id")
          .lean()
          .session(session)
      : [];
    references[field] = new Set(matches.map(({ _id }) => _id.toString()));
  }
  return references;
}

const skuPattern = (sku) => new RegExp(`^\\s*${escapeRegex(sku)}\\s*$`, "i");

export async function catalogSkuCounts(skus, session = null) {
  const unique = [...new Set(skus.map(normalizeSku).filter(Boolean))];
  const counts = new Map();
  for (let index = 0; index < unique.length; index += 500) {
    const matches = await ProductVariant.find({
      sku: { $in: unique.slice(index, index + 500).map(skuPattern) },
    })
      .select("sku -_id")
      .lean()
      .session(session);
    for (const { sku } of matches) {
      const key = normalizeSku(sku);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

const shippingIssues = {
  MISSING_WEIGHT: { field: "weight", message: "Enter the packed weight." },
  INVALID_WEIGHT: {
    field: "weight",
    message: "Enter a packed weight above zero and at most 10 kg.",
  },
  MISSING_DIMENSIONS: {
    field: "dimensionsCm",
    message: "Enter the packed length, width and height.",
  },
  INVALID_DIMENSIONS: {
    field: "dimensionsCm",
    message: "Enter all three packed dimensions above zero and at most 1,000 cm each.",
  },
};

export function publicationReadiness(
  product,
  variants,
  { skuCounts, references, generateSku = false } = {}
) {
  const issues = [];
  if (!descriptionText(product.description))
    issues.push({ field: "description", message: "Add a description." });
  if (!product.category) issues.push({ field: "category", message: "Select a category." });
  else if (references && !references.category.has(String(product.category)))
    issues.push({ field: "category", message: "Select an existing category." });
  if (!product.brand) issues.push({ field: "brand", message: "Select a brand." });
  else if (references && !references.brand.has(String(product.brand)))
    issues.push({ field: "brand", message: "Select an existing brand." });
  if (!variants.some((variant) => variant.isActive !== false)) {
    issues.push({ field: "variants", message: "Add or enable at least one variant." });
  }
  const noGallery =
    !product.images?.length &&
    !variants.some(
      (variant) => variant.isActive !== false && resolveVariantImages(product, variant).length
    );
  if (noGallery) issues.push({ field: "images", message: "Add a product image." });

  const variantIssues = variants.flatMap((variant) => {
    if (variant.isActive === false) return [];
    const problems = shippingReadiness(variant, product).reasons.map(
      (reason) => shippingIssues[reason]
    );
    const warnings = [];
    if (!noGallery && !resolveVariantImages(product, variant).length)
      problems.push({
        field: "images",
        message: "Upload an image for this variant or add a product image.",
      });
    const sku = normalizeSku(variant.sku);
    if (!sku && !generateSku) problems.push({ field: "sku", message: "Enter a unique SKU." });
    if (sku && skuCounts?.get(sku) > 1)
      problems.push({ field: "sku", message: "This SKU is already in use. Enter a unique SKU." });
    if (!Number.isFinite(variant.price) || variant.price < 0)
      problems.push({ field: "price", message: "Enter an MRP of zero or more." });
    if (
      variant.salePrice != null &&
      (!Number.isFinite(variant.salePrice) ||
        variant.salePrice < 0 ||
        variant.salePrice > variant.price)
    )
      problems.push({
        field: "salePrice",
        message: "Enter a selling price between zero and the MRP, or leave it blank to use MRP.",
      });
    if (!variant.hsnCode?.trim())
      warnings.push({ field: "hsnCode", message: "Add the applicable HSN code." });
    if (variant.gstRate == null)
      warnings.push({ field: "gstRate", message: "Enter the applicable GST rate." });
    return [
      {
        variantId: variant._id,
        name: variant.options?.map(({ value }) => value).join(" / ") || "Default variant",
        sku: variant.sku,
        issues: problems,
        warnings,
      },
    ];
  });
  return {
    issues,
    variants: variantIssues,
    ready: !issues.length && variantIssues.every((v) => !v.issues.length),
  };
}

export function assertPublishable(product, variants, options) {
  const readiness = publicationReadiness(product, variants, options);
  if (options?.existing) {
    if (
      readiness.issues.every(
        ({ field }) => !["description", "category", "brand", "variants"].includes(field)
      ) &&
      variants.some((v) => v.isActive !== false && Number.isFinite(v.price))
    )
      return;
  } else if (readiness.ready) return;
  const error = new ApiError(
    400,
    "Fix the required fields before publishing.",
    "PRODUCT_INCOMPLETE"
  );
  error.fields = { publication: readiness };
  throw error;
}

async function availableSku(sku, id, session) {
  const duplicate = (candidate) =>
    ProductVariant.exists({
      _id: { $ne: id },
      sku: skuPattern(candidate),
    }).session(session);
  if (sku) {
    const normalized = normalizeSku(sku);
    if (await duplicate(normalized)) {
      const error = new ApiError(400, `Duplicate SKU: ${normalized}`, "DUPLICATE_SKU");
      error.fields = { sku: normalized };
      throw error;
    }
    return normalized;
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = "FB-" + randomBytes(5).toString("hex").toUpperCase();
    if (!(await duplicate(candidate))) return candidate;
  }
  throw new ApiError(409, "Unable to assign a unique SKU. Retry with a new SKU.", "DUPLICATE_SKU");
}

export function assertVariantValues({
  price,
  salePrice,
  minPurchaseQuantity,
  maxPurchaseQuantity,
}) {
  if (salePrice != null && salePrice > price)
    throw new ApiError(400, "Sale price cannot be greater than price");
  if (maxPurchaseQuantity != null && maxPurchaseQuantity < (minPurchaseQuantity ?? 1)) {
    throw new ApiError(400, "Maximum purchase quantity must be at least the minimum");
  }
}

export function assertCombination(options, variants, id) {
  if (!options?.length) return;
  const names = new Set(options.map(({ name }) => name.trim().toLowerCase()));
  if (
    names.size !== options.length ||
    variants.some(
      (variant) =>
        String(variant._id) !== String(id) &&
        variant.isActive !== false &&
        combinationKey(variant.options) === combinationKey(options)
    )
  )
    throw new ApiError(400, "Duplicate variant option combination", "DUPLICATE_COMBINATION");
}

export async function addCatalogVariant(product, data, { session, userId, reason, siblings }) {
  const { stock, ...fields } = data;
  const id = new mongoose.Types.ObjectId();
  assertVariantValues(fields);
  if (fields.isActive !== false) assertCombination(fields.options, siblings, id);
  const sku = await availableSku(fields.sku, id, session);
  const [variant] = await ProductVariant.create(
    [{ lowStockThreshold: 5, minPurchaseQuantity: 1, ...fields, _id: id, product, sku, stock: 0 }],
    {
      session,
    }
  );
  if (stock > 0) {
    const adjusted = await adjustStock({
      variantId: id,
      type: "initial",
      quantity: stock,
      reason,
      userId,
      session,
    });
    return adjusted.variant;
  }
  return variant;
}

export async function editCatalogVariant(existing, changes, { session, siblings }) {
  assertVariantValues({ ...existing.toObject(), ...changes });
  if (
    (changes.isActive ?? existing.isActive) !== false &&
    (changes.options || changes.isActive === true)
  ) {
    assertCombination(changes.options ?? existing.options, siblings, existing._id);
  }
  if (changes.sku && changes.sku !== existing.sku) {
    try {
      changes.sku = await availableSku(changes.sku, existing._id, session);
    } catch (error) {
      if (error.code === "DUPLICATE_SKU") error.fields.variantId = existing._id;
      throw error;
    }
  }
  for (const [key, value] of Object.entries(changes)) {
    existing.set(key, value === null ? undefined : value);
  }
  return existing.save({ session, validateModifiedOnly: true });
}

export function withShippingReadiness(product, variants) {
  const data = product.toObject();
  data.variants = variants.map((variant) => {
    const { ready, reasons } = shippingReadiness(variant, product);
    return { ...variant.toObject(), shippingReadiness: { ready, reasons } };
  });
  const active = data.variants.filter((variant) => variant.isActive !== false);
  data.thumbnail = productGallery(product, active)[0]?.url;
  data.shippingReadiness = {
    ready: active.length > 0 && active.every((variant) => variant.shippingReadiness.ready),
  };
  data.activationIncomplete = !publicationReadiness(product, variants).ready;
  return data;
}
