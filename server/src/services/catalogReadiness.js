import Product from "../models/admin/product.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import { normalizeSku } from "./catalogProducts.js";
import { shippingReadiness } from "./catalogShipping.js";

export async function catalogReadinessReport(filter = {}) {
  const result = {
    totalProducts: 0,
    totalVariants: 0,
    missingWeight: 0,
    missingDimensions: 0,
    invalidMeasurements: 0,
    missingSku: 0,
    duplicateSku: 0,
    missingHsn: 0,
    missingGstRate: 0,
    productsReady: 0,
    productsRequiringCorrection: 0,
    products: [],
  };
  const skuGroups = new Map();
  const ids = [];
  async function processBatch() {
    const products = new Map(ids.map((product) => [String(product._id), product]));
    const entries = new Map(
      ids.map((product) => [
        String(product._id),
        {
          productId: String(product._id),
          name: product.name,
          status: product.status,
          variants: [],
        },
      ])
    );
    const cursor = ProductVariant.find({ product: { $in: ids.map(({ _id }) => _id) } })
      .select("product sku hsnCode gstRate weight dimensionsCm isActive")
      .lean()
      .cursor();
    for await (const variant of cursor) {
      result.totalVariants++;
      const productId = String(variant.product);
      const { reasons } = shippingReadiness(variant, products.get(productId));
      result.missingWeight += Number(reasons.includes("MISSING_WEIGHT"));
      result.missingDimensions += Number(reasons.includes("MISSING_DIMENSIONS"));
      result.invalidMeasurements += Number(reasons.some((reason) => reason.startsWith("INVALID_")));
      result.missingHsn += Number(!variant.hsnCode?.trim());
      result.missingGstRate += Number(variant.gstRate == null);
      const detail = {
        variantId: String(variant._id),
        sku: variant.sku,
        active: variant.isActive !== false,
        reasons,
      };
      const sku = normalizeSku(variant.sku);
      if (!sku) {
        result.missingSku++;
        reasons.push("MISSING_SKU");
      } else {
        if (!skuGroups.has(sku)) skuGroups.set(sku, []);
        skuGroups.get(sku).push(detail);
      }
      entries.get(productId).variants.push(detail);
    }
    result.products.push(...entries.values());
    ids.length = 0;
  }
  for await (const product of Product.find(filter)
    .select("name status shippingDefaults")
    .lean()
    .cursor()) {
    ids.push(product);
    if (ids.length === 100) await processBatch();
  }
  if (ids.length) await processBatch();
  const counts = new Map();
  if (Object.keys(filter).length && skuGroups.size) {
    // Count only matches in the report, but check uniqueness across the entire catalog.
    for await (const row of ProductVariant.find().select("sku").lean().cursor()) {
      const sku = normalizeSku(row.sku);
      if (skuGroups.has(sku)) counts.set(sku, (counts.get(sku) ?? 0) + 1);
    }
  }
  for (const [sku, group] of skuGroups) {
    if ((counts.get(sku) ?? group.length) < 2) continue;
    result.duplicateSku += group.length;
    for (const detail of group) detail.reasons.push("DUPLICATE_SKU");
  }
  result.totalProducts = result.products.length;
  for (const product of result.products) {
    const active = product.variants.filter((variant) => variant.active);
    product.ready = active.length > 0 && active.every((variant) => variant.reasons.length === 0);
    result.productsReady += Number(product.ready);
  }
  result.productsRequiringCorrection = result.totalProducts - result.productsReady;
  return result;
}
