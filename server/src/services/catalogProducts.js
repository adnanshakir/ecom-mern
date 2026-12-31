import { descriptionText } from "../utils/productDescription.js";
import mongoose from "mongoose";
import ProductVariant from "../models/admin/productVariant.model.js";
import Category from "../models/admin/category.model.js";
import Brand from "../models/admin/brand.model.js";
import ApiError from "../utils/apiError.js";
import { escapeRegex } from "../utils/escapeRegex.js";
import { adjustStock } from "../utils/inventory.js";
import { shippingReadiness } from "./catalogShipping.js";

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

export function assertPublishable(product, variants) {
  if (!descriptionText(product.description) || !product.category || !product.brand) {
    throw new ApiError(
      400,
      "Publishing requires a description, category and brand",
      "PRODUCT_INCOMPLETE"
    );
  }
  if (!variants.some((variant) => variant.isActive !== false && Number.isFinite(variant.price))) {
    throw new ApiError(
      400,
      "Publishing requires at least one sellable variant",
      "PRODUCT_INCOMPLETE"
    );
  }
}

async function availableSku(sku, id, session) {
  const duplicate = (candidate) =>
    ProductVariant.exists({
      _id: { $ne: id },
      sku: { $regex: `^${escapeRegex(candidate)}$`, $options: "i" },
    }).session(session);
  if (sku) {
    const normalized = normalizeSku(sku);
    if (await duplicate(normalized))
      throw new ApiError(400, `Duplicate SKU: ${normalized}`, "DUPLICATE_SKU");
    return normalized;
  }
  const base = `FB-${String(id).toUpperCase()}`;
  let generated = base;
  for (let suffix = 2; await duplicate(generated); suffix++) generated = `${base}-${suffix}`;
  return generated;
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
  const [variant] = await ProductVariant.create([{ ...fields, _id: id, product, sku, stock: 0 }], {
    session,
  });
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
    changes.sku = await availableSku(changes.sku, existing._id, session);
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
  data.shippingReadiness = {
    ready: active.length > 0 && active.every((variant) => variant.shippingReadiness.ready),
  };
  return data;
}
