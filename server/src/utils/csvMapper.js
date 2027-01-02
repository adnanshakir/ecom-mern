import {
  nestedCreateVariantSchema,
  updateProductSchema,
} from "../validations/admin/product.validation.js";
import { combinationKey, normalizeSku, publicationReadiness } from "../services/catalogProducts.js";
import Category from "../models/admin/category.model.js";
import Brand from "../models/admin/brand.model.js";
import Product from "../models/admin/product.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import { slugify, generateUniqueSlug } from "./slugify.js";
import { escapeRegex } from "./escapeRegex.js";

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Case-insensitive, whitespace-trimmed findOne by name + optional parent.
 * Uses $regex with ^…$ anchors so "Clothing" and "clothing" and " Clothing "
 * all resolve to the same document.
 */
function findCategoryCI(name, parentId, session) {
  const trimmed = name.trim();
  const pattern = `^${escapeRegex(trimmed)}$`;
  const query = {
    name: { $regex: pattern, $options: "i" },
    parent: parentId,
  };
  return session ? Category.findOne(query).session(session) : Category.findOne(query);
}

function findBrandCI(name, session) {
  const trimmed = name.trim();
  const pattern = `^${escapeRegex(trimmed)}$`;
  const query = { name: { $regex: pattern, $options: "i" } };
  return session ? Brand.findOne(query).session(session) : Brand.findOne(query);
}

// ── Preview-time helpers (read-only — no session, no create) ─────────────────

// resolves "Apparel & Accessories > Clothing > T-Shirts" into a Category chain,
// checking which levels already exist vs would need to be created
const resolveCategoryPath = async (categoryPathString) => {
  if (!categoryPathString) return { exists: false, path: [], missing: [] };

  const levels = categoryPathString.split(">").map((s) => s.trim());
  const path = [];
  const missing = [];
  let parentId = null;

  for (const levelName of levels) {
    // Use case-insensitive match at preview time too so preview and confirm agree
    const existing = await findCategoryCI(levelName, parentId, null);
    if (existing) {
      path.push({ name: levelName, id: existing._id, existing: true });
      parentId = existing._id;
    } else {
      path.push({ name: levelName, id: null, existing: false });
      missing.push(levelName);
      parentId = null; // can't resolve deeper levels if this one doesn't exist yet
    }
  }

  return { path, missing, finalExists: missing.length === 0 };
};

const resolveBrand = async (vendorName) => {
  if (!vendorName) return { existing: false, id: null };
  // Case-insensitive match
  const brand = await findBrandCI(vendorName, null);
  return brand ? { existing: true, id: brand._id } : { existing: false, id: null };
};

// ── Standard Header Candidates (2–4 clean options per field) ───────────────────

export const HEADER_CANDIDATES = {
  handle: ["URL handle", "Handle", "Slug"],
  title: ["Title", "Product Name", "Name"],
  sku: ["SKU", "Variant SKU"],
  barcode: ["Barcode", "Variant Barcode"],
  price: ["Price", "Sale Price", "Discount Price"],
  compareAtPrice: ["Compare-at price", "Compare-at Price", "Regular Price", "Original Price"],
  mrp: ["MRP"],
  sellingPrice: ["Selling price"],
  costPrice: ["Cost per item", "Cost Per Item", "Cost Price", "Cost"],
  stock: ["Inventory quantity", "Stock", "Quantity"],
  vendor: ["Vendor", "Brand"],
  category: ["Product category", "Category"],
  productImage: ["Product Image URL", "Image Src", "Image URL"],
  position: ["Image Position", "Position"],
  altText: ["Image Alt Text", "Alt Text"],
  variantImage: ["Variant Image URL", "Variant Image"],
  categoryImage: ["Category Image URL", "Category Image"],
  weight: ["Weight value (grams)", "Weight"],
  description: ["Description", "Body (HTML)", "Body"],
  seoTitle: ["SEO Title", "Meta Title", "Page Title"],
  seoDescription: ["SEO Description", "Meta Description", "Page Description"],
  seoKeywords: ["SEO Keywords", "Meta Keywords", "Keywords"],
};

const getRowValue = (row, candidateKeys) => {
  if (!row) return "";
  const rowKeys = Object.keys(row);
  for (const candidate of candidateKeys) {
    const candidateLower = candidate.trim().toLowerCase();
    const actualKey = rowKeys.find((k) => k.trim().toLowerCase() === candidateLower);
    if (actualKey && row[actualKey] !== undefined && row[actualKey] !== null) {
      const str = String(row[actualKey]).trim();
      if (str !== "") return str;
    }
  }
  return "";
};

function gallery(row, column, errors) {
  const cell = getRowValue(row, [column]);
  if (!cell) return null;
  try {
    const urls = JSON.parse(cell);
    if (!Array.isArray(urls) || urls.some((value) => typeof value !== "string" || !value.trim()))
      throw new Error();
    if (column === "Variant gallery" && urls.length > 4) throw new Error();
    return [...new Set(urls)];
  } catch {
    errors.push("Row " + row.__rowNumber + ", " + column + " must be a JSON array of image URLs");
    return [];
  }
}

// groups raw CSV rows into { product, variants[] } structures by "URL handle"
export const groupRowsByProduct = (rows) => {
  const groups = new Map();

  for (const [index, record] of rows.entries()) {
    const row = { ...record, __rowNumber: index + 2 };
    const handle = getRowValue(row, HEADER_CANDIDATES.handle);
    if (!handle) continue; // rows without a handle can't be grouped — flagged as an error elsewhere

    if (!groups.has(handle)) {
      groups.set(handle, { parentRow: null, variantRows: [] });
    }

    const group = groups.get(handle);

    // the parent row is the one carrying Title/Name (Shopify leaves it blank on variant-only rows)
    const title = getRowValue(row, HEADER_CANDIDATES.title);
    if (title) {
      group.parentRow ??= row;
    }
    group.variantRows.push(row);
  }

  return Array.from(groups.entries()).map(([handle, group]) => ({ handle, ...group }));
};

// converts one grouped { parentRow, variantRows } into your Product/Variant shape,
// with validation errors attached per field
export const mapGroupToProduct = async (group) => {
  const errors = [];
  const { parentRow, variantRows, handle } = group;

  const title = getRowValue(parentRow, HEADER_CANDIDATES.title);
  const vendorStr = getRowValue(parentRow, HEADER_CANDIDATES.vendor);
  const categoryStr = getRowValue(parentRow, HEADER_CANDIDATES.category);

  if (!parentRow || !title) {
    errors.push(`No parent row (row with Title) found for handle "${handle}"`);
  }

  const category = await resolveCategoryPath(categoryStr);
  const brand = await resolveBrand(vendorStr);

  if (!vendorStr) errors.push("Missing Vendor (Brand)");
  if (!categoryStr) errors.push("Missing Product category");

  // Extract product-level images (supporting 2-4 candidate header options)
  const productImages = [];
  const seenUrls = new Set();

  let categoryImage = null;
  for (const row of variantRows) {
    const imgUrl = getRowValue(row, HEADER_CANDIDATES.categoryImage);
    if (imgUrl) {
      categoryImage = imgUrl;
      break;
    }
  }

  for (const row of variantRows) {
    const urls = gallery(row, "Product gallery", errors);
    if (urls) {
      for (const url of urls)
        if (!seenUrls.has(url)) {
          seenUrls.add(url);
          productImages.push({ url, position: productImages.length, altText: "" });
        }
      continue;
    }
    const src = getRowValue(row, HEADER_CANDIDATES.productImage);
    if (src && !seenUrls.has(src)) {
      seenUrls.add(src);
      const posRaw = getRowValue(row, HEADER_CANDIDATES.position);
      const position = posRaw && !isNaN(Number(posRaw)) ? Number(posRaw) : 0;
      const altText = getRowValue(row, HEADER_CANDIDATES.altText);
      productImages.push({
        url: src,
        position,
        altText,
      });
    }
  }
  productImages.sort((a, b) => a.position - b.position);

  const variants = variantRows.map((row, index) => {
    const field = (label) => getRowValue(row, [label]);
    const numeric = (label) => (field(label) === "" ? undefined : Number(field(label)));
    const variantErrors = [];
    const imageUrls = gallery(row, "Variant gallery", variantErrors);
    const sku = normalizeSku(getRowValue(row, HEADER_CANDIDATES.sku));
    const barcode = getRowValue(row, HEADER_CANDIDATES.barcode) || undefined;
    const rawPrice = getRowValue(row, HEADER_CANDIDATES.price);
    const rawComparePrice = getRowValue(row, HEADER_CANDIDATES.compareAtPrice);
    const rawStock = getRowValue(row, HEADER_CANDIDATES.stock);

    if (!sku) variantErrors.push("Missing SKU");

    // Price extraction logic:
    // In our database model (productVariant.model.js):
    // - `price`: Regular / Original Price (e.g. ₹5,499)
    // - `salePrice`: Discounted / Sale Price (e.g. ₹4,499)
    const numPrice = rawPrice && !isNaN(Number(rawPrice)) ? Number(rawPrice) : null;
    const numCompare =
      rawComparePrice && !isNaN(Number(rawComparePrice)) ? Number(rawComparePrice) : null;

    const mrp = numeric("MRP");
    const sellingPrice = numeric("Selling price");
    if (
      mrp === undefined &&
      sellingPrice === undefined &&
      numPrice === null &&
      numCompare === null
    ) {
      variantErrors.push("Missing or invalid Price");
    }

    let price = 0;
    let salePrice = undefined;

    if (mrp !== undefined || sellingPrice !== undefined) {
      price = mrp;
      salePrice = sellingPrice;
    } else if (numPrice !== null && numCompare !== null) {
      if (numPrice === numCompare) {
        price = numPrice;
        salePrice = undefined;
      } else {
        // Regular/Original price is always the higher price.
        // Discounted/Sale price is the lower price.
        price = Math.max(numPrice, numCompare);
        salePrice = Math.min(numPrice, numCompare);
      }
    } else if (numPrice !== null) {
      price = numPrice;
      salePrice = undefined;
    } else if (numCompare !== null) {
      price = numCompare;
      salePrice = undefined;
    }

    const rawCost = getRowValue(row, HEADER_CANDIDATES.costPrice);
    const costPrice = rawCost ? Number(rawCost) : undefined;
    if ((rawPrice && numPrice === null) || (rawComparePrice && numCompare === null))
      variantErrors.push("Invalid legacy price column");
    const stock = rawStock ? Number(rawStock) : 0;

    const options = [];
    for (let ordinal = 1; ordinal <= 4; ordinal++) {
      const name = field("Option" + ordinal + " name");
      const value = field("Option" + ordinal + " value");
      if (Boolean(name) !== Boolean(value))
        variantErrors.push("Enter both name and value for option " + ordinal);
      if (name && value) options.push({ name, value });
    }
    const rawWeight = field("Packed weight") || getRowValue(row, HEADER_CANDIDATES.weight);
    const dimensionHeaders = [
      ["length", "Packed length (cm)"],
      ["width", "Packed width (cm)"],
      ["height", "Packed height (cm)"],
    ];
    const input = {
      sku,
      barcode,
      price,
      salePrice,
      costPrice,
      stock,
      options,
      hsnCode: field("HSN code") || undefined,
      gstRate: numeric("GST rate (%)"),
      minPurchaseQuantity: numeric("Minimum quantity"),
      maxPurchaseQuantity: numeric("Maximum quantity"),
      lowStockThreshold: numeric("Low-stock threshold"),
      weight: rawWeight
        ? { value: Number(rawWeight), unit: field("Packed weight unit") || "g" }
        : undefined,
      dimensionsCm: dimensionHeaders.some(([, column]) => field(column))
        ? Object.fromEntries(dimensionHeaders.map(([key, column]) => [key, numeric(column)]))
        : undefined,
      ...(field("Variant active") && {
        isActive: field("Variant active").toLowerCase() === "true",
      }),
    };
    if (
      field("Variant active") &&
      !["true", "false"].includes(field("Variant active").toLowerCase())
    )
      variantErrors.push("Variant active must be true or false");
    const validated = nestedCreateVariantSchema.safeParse(input);
    if (!validated.success)
      variantErrors.push(
        ...validated.error.issues.map(({ path, message }) => path.join(".") + ": " + message)
      );
    if (
      input.maxPurchaseQuantity != null &&
      input.maxPurchaseQuantity < (input.minPurchaseQuantity ?? 1)
    )
      variantErrors.push("Maximum quantity must be at least the minimum");
    return {
      ...(validated.success ? validated.data : input),
      rowIndex: index,
      rowNumber: row.__rowNumber,
      imageUrls,
      image: getRowValue(row, HEADER_CANDIDATES.variantImage) || null,
      errors: variantErrors,
      valid: variantErrors.length === 0,
    };
  });

  const combinations = new Set();
  for (const variant of variants.filter(
    (entry) => entry.isActive !== false && entry.options.length
  )) {
    const names = variant.options.map(({ name }) => name.trim().toLowerCase());
    if (new Set(names).size !== names.length) {
      variant.valid = false;
      variant.errors.push("Duplicate option name within a variant");
    }
    const key = combinationKey(variant.options);
    if (combinations.has(key)) {
      variant.valid = false;
      variant.errors.push("Duplicate variant combination");
    }
    combinations.add(key);
  }

  // Derive optionTypes from variant options
  const optionTypesMap = new Map();
  for (const variant of variants) {
    for (const opt of variant.options || []) {
      if (opt.name && opt.value) {
        if (!optionTypesMap.has(opt.name)) {
          optionTypesMap.set(opt.name, new Set());
        }
        optionTypesMap.get(opt.name).add(opt.value);
      }
    }
  }
  const optionTypes = Array.from(optionTypesMap.entries()).map(([name, valuesSet]) => ({
    name,
    values: Array.from(valuesSet),
  }));

  const metaTitle = getRowValue(parentRow, HEADER_CANDIDATES.seoTitle);
  const metaDescription = getRowValue(parentRow, HEADER_CANDIDATES.seoDescription);
  const rawKeywords = getRowValue(parentRow, HEADER_CANDIDATES.seoKeywords);
  const keywords = rawKeywords
    ? rawKeywords
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean)
    : [];

  const shared = (label) => getRowValue(parentRow, [label]);
  const weight = shared("Shared packed weight");
  const size = [
    ["length", "Shared length (cm)"],
    ["width", "Shared width (cm)"],
    ["height", "Shared height (cm)"],
  ];
  const catalogFields = {
    featured: shared("Featured").toLowerCase() === "true",
    keyFeatures: shared("Key features"),
    productDimensions: shared("Product dimensions"),
    shippingPolicy: shared("Shipping policy") || undefined,
    shippingDefaults: {
      weight: weight
        ? { value: Number(weight), unit: shared("Shared weight unit") || "g" }
        : undefined,
      dimensionsCm: size.some(([, label]) => shared(label))
        ? Object.fromEntries(
            size.map(([key, label]) => [key, shared(label) ? Number(shared(label)) : undefined])
          )
        : undefined,
    },
  };
  const galleryText = shared("Attribute galleries");
  if (galleryText) {
    try {
      const parsed = JSON.parse(galleryText);
      const validated = updateProductSchema.shape.attributeGalleries.safeParse(parsed);
      if (!validated.success) throw new Error("Invalid galleries");
      catalogFields.attributeGalleries = validated.data;
    } catch {
      errors.push(
        "Attribute galleries must contain option names, values and between one and four image URLs per option."
      );
    }
  }
  const productData = {
    ...catalogFields,
    name: title,
    description: getRowValue(parentRow, HEADER_CANDIDATES.description),
    images: productImages,
    optionTypes,
    categoryPath: category.path,
    categoryResolved: category.finalExists,
    categoryImage,
    brandName: vendorStr,
    brandResolved: brand.existing,
    brandId: brand.id,
    seo: {
      metaTitle,
      metaDescription,
      keywords,
    },
  };

  const productValidation = updateProductSchema.safeParse(productData);
  if (!productValidation.success)
    errors.push(
      ...productValidation.error.issues.map(({ path, message }) => path.join(".") + ": " + message)
    );
  const allVariantsValid = variants.every((v) => v.valid);
  const publication = publicationReadiness(
    { ...productData, category: category.path, brand: vendorStr },
    variants.map((variant) => ({
      ...variant,
      images: (variant.imageUrls ?? (variant.image ? [variant.image] : [])).map((url) => ({ url })),
    }))
  );
  const checklist = publication.variants.values();
  for (const variant of variants) {
    const entry = variant.isActive === false ? null : checklist.next().value;
    variant.warnings = entry
      ? [
          ...entry.issues.filter(({ field }) =>
            ["weight", "dimensionsCm", "images"].includes(field)
          ),
          ...entry.warnings,
        ].map(({ message }) => message)
      : [];
  }

  return {
    handle,
    product: productData,
    variants,
    errors,
    warnings: publication.issues
      .filter(({ field }) => field !== "category" && field !== "brand")
      .map(({ message }) => message),
    valid: errors.length === 0 && allVariantsValid,
  };
};

// ── Confirm-time helpers (write — session required) ───────────────────────────

/**
 * findOrCreateCategoryPath: like resolveCategoryPath but actually creates
 * missing levels inside a transaction session.
 *
 * Uses case-insensitive, trimmed matching so "Clothing", "clothing", and
 * " Clothing " all resolve to the same existing category document rather than
 * creating a duplicate that would collide on the slug unique index (E11000).
 *
 * Within a MongoDB transaction, findCategoryCI reads the session's own
 * uncommitted writes (read-your-own-writes guarantee), so a category created
 * earlier in this same transaction is always visible to subsequent find calls.
 * E11000 should therefore never be reached for same-CSV duplicates.
 * If a genuine concurrent-import race produces E11000, it propagates to the
 * outer confirmCsvImport catch which correctly aborts + endSession + next(err).
 */
export const findOrCreateCategoryPath = async (
  categoryPathString,
  session,
  createdCategoryIds,
  categoryImage = null
) => {
  if (!categoryPathString) return { categoryId: null, notice: null };

  const levels = categoryPathString.split(">").map((s) => s.trim());
  let parentId = null;
  let finalCategoryId = null;
  let notice = null;

  for (let i = 0; i < levels.length; i++) {
    const levelName = levels[i];
    const isParent = i === 0; // attach category image to the top-level parent category

    // Case-insensitive find — also sees this transaction's own uncommitted writes
    let category = await findCategoryCI(levelName, parentId, session);

    if (!category) {
      // Use generateUniqueSlug with the session so the uniqueness check sees
      // uncommitted writes from this transaction (read-your-own-writes).
      // This prevents E11000 when two categories at different tree positions
      // share the same name (e.g. top-level "Clothing" vs "Apparel > Clothing").
      const slug = await generateUniqueSlug(Category, levelName, session);
      const catDoc = { name: levelName.trim(), slug, parent: parentId };

      if (isParent && categoryImage && categoryImage.url) {
        catDoc.image = categoryImage;
      }

      [category] = await Category.create([catDoc], { session });
      createdCategoryIds.push(category._id);
    } else if (isParent && categoryImage && categoryImage.url) {
      if (!category.image || !category.image.url) {
        // Parent exists but has no image -> update with new image
        category.image = categoryImage;
        await category.save({ session });
        notice = `Updated image for existing top-level category "${category.name}".`;
      } else {
        // Parent exists and already has an image -> keep existing image intact, inform admin
        notice = `Top-level category "${category.name}" already has an image set; new CSV image link was skipped.`;
      }
    }

    parentId = category._id;
    finalCategoryId = category._id;
  }

  return { categoryId: finalCategoryId, notice };
};

/**
 * findOrCreateBrand: case-insensitive find, create if missing.
 * Same transaction read-your-own-writes guarantee applies — no E11000
 * recovery needed. If a genuine concurrent race produces E11000, it
 * propagates to confirmCsvImport's outer catch.
 */
export const findOrCreateBrand = async (vendorName, session, createdBrandIds) => {
  if (!vendorName) return null;

  // Case-insensitive find — also sees this transaction's own uncommitted writes
  let brand = await findBrandCI(vendorName, session);

  if (!brand) {
    const trimmed = vendorName.trim();
    // Use generateUniqueSlug with the session for the same collision-safety reason.
    const slug = await generateUniqueSlug(Brand, trimmed, session);
    [brand] = await Brand.create([{ name: trimmed, slug }], { session });
    createdBrandIds.push(brand._id);
  }

  return brand._id;
};
