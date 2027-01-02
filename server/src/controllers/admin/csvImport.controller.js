import { logger } from "../../config/logger.js";
import mongoose from "mongoose";
import Product from "../../models/admin/product.model.js";
import ProductVariant from "../../models/admin/productVariant.model.js";
import ImportJob from "../../models/admin/importJob.model.js";
import {
  findOrCreateCategoryPath,
  findOrCreateBrand,
  groupRowsByProduct,
  mapGroupToProduct,
  HEADER_CANDIDATES,
} from "../../utils/csvMapper.js";
import { generateUniqueSlug } from "../../utils/slugify.js";
import { logActivity } from "../../utils/activityLogger.js";
import { parseCsvBuffer } from "../../utils/csvParser.js";
import ApiError from "../../utils/apiError.js";
import { adjustStock } from "../../utils/inventory.js";
import InventoryMovement from "../../models/admin/inventoryMovement.model.js";
import {
  addCatalogVariant,
  assertVariantValues,
  catalogSkuCounts,
} from "../../services/catalogProducts.js";
import {
  nestedCreateVariantSchema,
  updateProductSchema,
} from "../../validations/admin/product.validation.js";
import {
  catalogCsvHeaders,
  catalogExamples,
  csvCell,
  productCsvLine,
} from "../../utils/catalogCsv.js";
import Category from "../../models/admin/category.model.js";
import imagekit from "../../utils/imagekit.js";
import { notifyRestock } from "../../services/notificationTriggers.js";
import { config } from "../../config/config.js";

const MAX_IMPORT_IMAGE_SIZE = 5 * 1024 * 1024;

export const downloadCatalogTemplate = (req, res) => {
  const header = catalogCsvHeaders.map(csvCell).join(",") + "\r\n";
  res
    .attachment("fibio-product-template.csv")
    .type("text/csv")
    .send(header + (req.query.blank === "1" ? "" : catalogExamples.map(productCsvLine).join("")));
};

export const exportCatalog = async (req, res) => {
  const selected = req.method === "POST" ? req.body?.ids : undefined;
  if (
    req.method === "POST" &&
    (!Array.isArray(selected) ||
      !selected.length ||
      !selected.every((id) => typeof id === "string" && mongoose.isObjectIdOrHexString(id)))
  )
    throw new ApiError(400, "Select valid products for export");
  const categories = new Map(
    (await Category.find().select("name parent").lean()).map((category) => [
      String(category._id),
      category,
    ])
  );
  res.attachment("fibio-product-catalog.csv").type("text/csv");
  res.write(catalogCsvHeaders.map(csvCell).join(",") + "\r\n");
  for await (const product of Product.aggregate([
    ...(selected
      ? [{ $match: { _id: { $in: selected.map((id) => new mongoose.Types.ObjectId(id)) } } }]
      : []),
    { $sort: { slug: 1 } },
    {
      $lookup: {
        from: "brands",
        localField: "brand",
        foreignField: "_id",
        as: "brand",
        pipeline: [{ $project: { name: 1 } }],
      },
    },
    { $set: { brand: { $first: "$brand" } } },
    {
      $lookup: {
        from: ProductVariant.collection.name,
        localField: "_id",
        foreignField: "product",
        as: "variants",
        pipeline: [{ $sort: { sku: 1 } }],
      },
    },
  ]).cursor()) {
    const names = [];
    const seen = new Set();
    let categoryId = String(product.category);
    while (categories.has(categoryId) && !seen.has(categoryId)) {
      seen.add(categoryId);
      const category = categories.get(categoryId);
      names.unshift(category.name);
      categoryId = String(category.parent);
    }
    const defaults = product.shippingDefaults;
    const variants = product.variants;
    for (const [index, variant] of (variants.length ? variants : [{}]).entries()) {
      if (res.destroyed) return;
      const options = Object.fromEntries(
        (variant.options ?? []).flatMap(({ name, value }, offset) => [
          [`Option${offset + 1} name`, name],
          [`Option${offset + 1} value`, value],
        ])
      );
      const writable = res.write(
        productCsvLine({
          ...(index === 0 && {
            Title: product.name,
            Description: product.description,
            Vendor: product.brand?.name,
            "Product category": names.join(" > "),
            "Shipping policy": product.shippingPolicy ?? "standard",
            "Key features": product.keyFeatures,
            "Product dimensions": product.productDimensions,
            "SEO Title": product.seo?.metaTitle,
            "SEO Description": product.seo?.metaDescription,
            "SEO Keywords": product.seo?.keywords?.join(", "),
            "Shared packed weight": defaults?.weight?.value,
            "Shared weight unit": defaults?.weight?.unit,
            "Shared length (cm)": defaults?.dimensionsCm?.length,
            "Shared width (cm)": defaults?.dimensionsCm?.width,
            "Shared height (cm)": defaults?.dimensionsCm?.height,
            "Product gallery": JSON.stringify((product.images ?? []).map((img) => img.url)),
            "Attribute galleries": JSON.stringify(
              (product.attributeGalleries ?? []).map(({ name, value, images }) => ({
                name,
                value,
                images: images.map(({ url, altText }) => ({ url, altText })),
              }))
            ),
            "Product Image URL": product.images?.[0]?.url,
            "Catalog status": product.status,
            Featured: product.featured,
          }),
          "URL handle": product.slug,
          SKU: variant.sku,
          Barcode: variant.barcode,
          ...options,
          MRP: variant.price,
          "Selling price": variant.salePrice,
          "Cost price": variant.costPrice,
          "Inventory quantity": variant.stock,
          "Minimum quantity": variant.minPurchaseQuantity,
          "Maximum quantity": variant.maxPurchaseQuantity,
          "Low-stock threshold": variant.lowStockThreshold,
          "HSN code": variant.hsnCode,
          "GST rate (%)": variant.gstRate,
          "Variant active": variant.isActive,
          "Variant gallery": JSON.stringify((variant.images ?? []).map((img) => img.url)),
          "Variant Image URL": variant.images?.[0]?.url,
          "Packed weight": variant.weight?.value,
          "Packed weight unit": variant.weight?.unit,
          "Packed length (cm)": variant.dimensionsCm?.length,
          "Packed width (cm)": variant.dimensionsCm?.width,
          "Packed height (cm)": variant.dimensionsCm?.height,
        })
      );
      if (!writable && !res.destroyed)
        await new Promise((resolve) => {
          const resume = () => {
            res.off("drain", resume);
            res.off("close", resume);
            resolve();
          };
          res.once("drain", resume);
          res.once("close", resume);
        });
    }
  }
  res.end();
};

async function prepareImportImage(rawUrl, errors, label = "Image") {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    errors.push(`${label} skipped because its URL is invalid`);
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    errors.push(`${label} skipped because its URL must use HTTPS without credentials`);
    return null;
  }
  if (!config.csvImageOrigins.includes(url.origin)) {
    return { url: url.href, fileId: null, source: "external" };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url.href, { signal: controller.signal, redirect: "error" });
    const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const extension = new Map([
      ["image/jpeg", "jpg"],
      ["image/png", "png"],
      ["image/webp", "webp"],
      ["image/gif", "gif"],
    ]).get(contentType);
    if (
      !response.ok ||
      !response.body ||
      !extension ||
      Number(response.headers.get("content-length")) > MAX_IMPORT_IMAGE_SIZE
    ) {
      throw new Error("Unsupported image response");
    }

    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_IMPORT_IMAGE_SIZE) throw new Error("Image exceeds the size limit");
      chunks.push(chunk);
    }
    clearTimeout(timeoutId);
    const result = await imagekit.upload({
      file: Buffer.concat(chunks, size).toString("base64"),
      fileName: `imported-image.${extension}`,
      folder: "/ecommerce-admin/products",
    });
    return { url: result.url, fileId: result.fileId, source: "imagekit" };
  } catch {
    errors.push(
      `${label} at ${url.origin}${url.pathname} could not be re-uploaded to ImageKit, stored as an external link instead`
    );
    return { url: url.href, fileId: null, source: "external" };
  } finally {
    clearTimeout(timeoutId);
    controller.abort();
  }
}

export const previewCsvImport = async (req, res, next) => {
  try {
    if (!req.file) throw new ApiError(400, "No CSV file provided");

    const rows = parseCsvBuffer(req.file.buffer);
    if (rows.length === 0) throw new ApiError(400, "CSV file is empty");

    const actualColumns = Object.keys(rows[0]);
    const requiredFieldGroups = [
      { label: "Title / Product Name", candidates: HEADER_CANDIDATES.title },
      { label: "URL handle / Slug", candidates: HEADER_CANDIDATES.handle },
      { label: "SKU", candidates: HEADER_CANDIDATES.sku },
      {
        label: "Price",
        candidates: [
          ...HEADER_CANDIDATES.price,
          ...HEADER_CANDIDATES.compareAtPrice,
          ...HEADER_CANDIDATES.mrp,
        ],
      },
    ];

    const missingGroups = requiredFieldGroups.filter(
      (group) =>
        !group.candidates.some((candidate) =>
          actualColumns.some((col) => col.trim().toLowerCase() === candidate.trim().toLowerCase())
        )
    );

    if (missingGroups.length > 0) {
      const missingLabels = missingGroups.map((g) => g.label);
      throw new ApiError(400, `Missing required columns: ${missingLabels.join(", ")}`);
    }

    if (rows.length > 1000)
      throw new ApiError(400, "Split the import into files of at most 1000 rows");
    const groups = groupRowsByProduct(rows);
    const mappedProducts = await Promise.all(groups.map(mapGroupToProduct));

    const skuCounts = new Map();
    for (const { variants } of mappedProducts) {
      for (const { sku } of variants) if (sku) skuCounts.set(sku, (skuCounts.get(sku) ?? 0) + 1);
    }
    const existingSkus = await catalogSkuCounts([...skuCounts.keys()]);
    const groupedRows = new Set(
      groups.flatMap((group) => group.variantRows.map((row) => row.__rowNumber))
    );
    const ungrouped = rows.flatMap((_, index) => (groupedRows.has(index + 2) ? [] : [index + 2]));
    for (const rowNumber of ungrouped)
      mappedProducts.push({ valid: false, errors: ["Row " + rowNumber + ": missing URL handle"] });
    for (const product of mappedProducts) {
      if (!product.variants) continue;
      for (const variant of product.variants) {
        if (existingSkus.has(variant.sku))
          variant.errors.push(
            "SKU already exists. Use the product editor to update existing variants."
          );
        if ((skuCounts.get(variant.sku) ?? 0) > 1)
          variant.errors.push("Duplicate SKU in this file");
        if (variant.errors.length) variant.valid = product.valid = false;
      }
      if (product.variants.length > 100) {
        product.valid = false;
        product.errors.push("A product may have at most 100 variants");
      }
    }

    const validCount = mappedProducts.filter((p) => p.valid).length;
    const invalidCount = mappedProducts.length - validCount;

    res.status(200).json({
      success: true,
      data: {
        totalRows: rows.length,
        validRows: mappedProducts.reduce((n, p) => n + (p.valid ? p.variants.length : 0), 0),
        duplicateRows: mappedProducts
          .flatMap((p) => p.variants ?? [])
          .filter((v) => v.errors.some((e) => /duplicate sku|sku already exists/i.test(e))).length,
        warnings: mappedProducts.reduce(
          (count, product) =>
            count +
            (product.warnings?.length ?? 0) +
            (product.variants ?? []).reduce((n, v) => n + v.warnings.length, 0),
          0
        ),
        totalProducts: mappedProducts.length,
        validCount,
        invalidCount,
        products: mappedProducts,
      },
    });
  } catch (err) {
    next(err);
  }
};

export const confirmCsvImport = async (req, res, next) => {
  const { fileName, products } = req.body;

  if (
    !Array.isArray(products) ||
    products.length === 0 ||
    products.length > 1000 ||
    products.some((item) => !item || typeof item !== "object")
  ) {
    return next(new ApiError(400, "No products provided for import"));
  }

  const errors = [];
  for (const item of products.filter((entry) => entry.valid)) {
    if (!Array.isArray(item.variants) || !item.variants.length || item.variants.length > 100) {
      throw new ApiError(400, "An import item must have between 1 and 100 variants");
    }
    const product = updateProductSchema.safeParse({
      name: item.product?.name,
      featured: item.product?.featured,
      description: item.product?.description,
      seo: item.product?.seo,
      optionTypes: item.product?.optionTypes,
      keyFeatures: item.product?.keyFeatures,
      productDimensions: item.product?.productDimensions,
      shippingDefaults: item.product?.shippingDefaults,
      shippingPolicy: item.product?.shippingPolicy,
      attributeGalleries: item.product?.attributeGalleries,
    });
    if (!product.success || !product.data.name)
      throw new ApiError(400, "Invalid product information in import confirmation");
    item.catalogFields = product.data;
    item.variants = item.variants.map((variant, index) => {
      const parsed = nestedCreateVariantSchema.safeParse(variant);
      if (!parsed.success || !parsed.data.sku) {
        const message = parsed.success
          ? "SKU is required"
          : parsed.error.issues.map((issue) => issue.message).join(", ");
        throw new ApiError(
          400,
          "Variant " + (index + 1) + " for " + product.data.name + ": " + message
        );
      }
      assertVariantValues(parsed.data);
      if (
        variant.imageUrls != null &&
        (!Array.isArray(variant.imageUrls) ||
          variant.imageUrls.length > 4 ||
          variant.imageUrls.some((url) => typeof url !== "string"))
      )
        throw new ApiError(400, "Invalid variant gallery");
      return {
        ...parsed.data,
        imageUrls: variant.imageUrls,
        image: typeof variant.image === "string" ? variant.image : null,
      };
    });
    if (
      item.product.images != null &&
      (!Array.isArray(item.product.images) ||
        item.product.images.some((image) => !image || typeof image.url !== "string"))
    ) {
      throw new ApiError(400, "Invalid image list for " + product.data.name);
    }
  }

  // PHASE 1: Pre-process image uploads outside of DB transaction
  // (Prevents keeping MongoDB transaction open during long external network operations)
  const preparedItems = await Promise.all(
    products.map(async (item) => {
      if (!item.valid || !item.product?.name || !item.variants?.length) {
        return { item, preparedProductImages: [], preparedVariantImagesList: [] };
      }

      // Process product images in parallel
      const resolvedProductImages = await Promise.all(
        (item.product.images || []).map(async (img) => {
          if (!img.url) return null;
          const image = await prepareImportImage(img.url, errors);
          return image && { ...image, position: img.position || 0, altText: img.altText || "" };
        })
      );

      // Process variant images in parallel
      const resolvedVariantImagesList = await Promise.all(
        (item.variants || []).map(async (v) => {
          const urls = v.imageUrls ?? (v.image ? [v.image] : []);
          const images = await Promise.all(urls.map((url) => prepareImportImage(url, errors)));
          return images.filter(Boolean).map(({ url, fileId }) => ({ url, fileId }));
        })
      );
      const preparedGalleries = await Promise.all(
        (item.catalogFields.attributeGalleries ?? []).map(async ({ name, value, images }) => ({
          name,
          value,
          images: (
            await Promise.all(
              images.map(async ({ url, altText }) => {
                const image = await prepareImportImage(url, errors, value + " image");
                return image && { ...image, altText };
              })
            )
          ).filter(Boolean),
        }))
      );

      // Process category image if present
      const preparedCategoryImage = item.product?.categoryImage
        ? await prepareImportImage(item.product.categoryImage, errors, "Category image")
        : null;

      return {
        item,
        preparedProductImages: resolvedProductImages.filter(Boolean),
        preparedVariantImagesList: resolvedVariantImagesList,
        preparedCategoryImage,
        preparedGalleries: preparedGalleries.filter(({ images }) => images.length),
      };
    })
  );

  // PHASE 2: Perform DB writes inside MongoDB transaction (completes in <1 sec)
  const session = await mongoose.startSession();
  session.startTransaction();

  const createdProductIds = [];
  const createdVariantIds = [];
  const createdCategoryIds = [];
  const createdBrandIds = [];
  let successCount = 0;
  let importJob;

  try {
    for (const prepared of preparedItems) {
      const {
        item,
        preparedProductImages,
        preparedVariantImagesList,
        preparedCategoryImage,
        preparedGalleries,
      } = prepared;

      if (!item.valid) {
        errors.push(`Skipped "${item.product?.name || item.handle}": marked invalid`);
        continue;
      }
      if (!item.product?.name || !item.variants?.length) {
        errors.push(`Skipped "${item.handle}": missing name or variants`);
        continue;
      }

      const { categoryId, notice: categoryNotice } = await findOrCreateCategoryPath(
        item.product.categoryPath?.map((p) => p.name).join(">"),
        session,
        createdCategoryIds,
        preparedCategoryImage
      );
      if (categoryNotice) {
        errors.push(categoryNotice);
      }

      const brandId = await findOrCreateBrand(item.product.brandName, session, createdBrandIds);

      if (!categoryId || !brandId) {
        errors.push(`Skipped "${item.product.name}": could not resolve category/brand`);
        continue;
      }

      const slug = await generateUniqueSlug(
        Product,
        typeof item.handle === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.handle)
          ? item.handle
          : item.product.name,
        session
      );

      const [product] = await Product.create(
        [
          {
            ...item.catalogFields,
            slug,
            images: preparedProductImages,
            attributeGalleries: preparedGalleries,
            optionTypes: item.product.optionTypes || [],
            category: categoryId,
            brand: brandId,
            seo: item.product.seo || {},
            status: "draft", // imported products start as draft for admin review
          },
        ],
        { session }
      );
      createdProductIds.push(product._id);

      const siblings = [];
      for (const [index, variant] of item.variants.entries()) {
        const fields = { ...variant };
        delete fields.image;
        delete fields.imageUrls;
        const saved = await addCatalogVariant(
          product._id,
          { ...fields, images: preparedVariantImagesList[index] },
          {
            session,
            userId: req.user.id,
            reason: "Initial stock from CSV import: " + (fileName || "unnamed"),
            siblings,
          }
        );
        siblings.push(saved);
        createdVariantIds.push(saved._id);
      }

      successCount++;
    }

    [importJob] = await ImportJob.create(
      [
        {
          user: req.user.id,
          fileName: fileName || "unnamed-import.csv",
          status: "completed",
          totalRows: products.length,
          totalProducts: products.length,
          successCount,
          skippedCount: products.length - successCount,
          createdProductIds,
          createdVariantIds,
          createdCategoryIds,
          createdBrandIds,
          importErrors: errors,
        },
      ],
      { session }
    );
    await session.commitTransaction();
  } catch (err) {
    await session.abortTransaction();
    session.endSession();
    return next(err);
  }
  session.endSession();

  try {
    for (const productId of createdProductIds) {
      const variants = await ProductVariant.find({ product: productId });
      const totalStock = variants.reduce((sum, v) => sum + (v.stock || 0), 0);
      if (totalStock > 0) {
        const product = await Product.findById(productId);
        if (product)
          notifyRestock(product).catch((error) => logger.error("operation.failed", { error }));
      }
    }
  } catch (notifyErr) {
    logger.error("operation.error", {
      details: ["CSV import restock notification error:", notifyErr],
    });
  }

  await logActivity({
    userId: req.user.id,
    action: "create",
    resource: "ImportJob",
    resourceId: importJob._id,
    description: `CSV import: ${successCount}/${products.length} products imported from ${importJob.fileName}`,
  });

  res.status(201).json({
    success: true,
    data: {
      importJobId: importJob._id,
      successCount,
      skippedCount: importJob.skippedCount,
      errors,
    },
  });
};

export const rollbackCsvImport = async (req, res) => {
  const { id } = req.params;
  const importJob = await mongoose.connection.transaction(async (session) => {
    const job = await ImportJob.findById(id).session(session);
    if (!job) throw new ApiError(404, "Import job not found");
    if (job.status !== "completed")
      throw new ApiError(400, "Only a completed import can be rolled back");
    const changed = await InventoryMovement.exists({
      product: { $in: job.createdProductIds },
      $or: [{ type: { $ne: "initial" } }, { createdAt: { $gt: job.createdAt } }],
    }).session(session);
    const editedProducts = await Product.exists({
      _id: { $in: job.createdProductIds },
      $or: [{ status: { $ne: "draft" } }, { updatedAt: { $gt: job.createdAt } }],
    }).session(session);
    const variants = await ProductVariant.find({ product: { $in: job.createdProductIds } }).session(
      session
    );
    if (
      changed ||
      editedProducts ||
      variants.some(
        (variant) =>
          !job.createdVariantIds.some((createdId) => createdId.equals(variant._id)) ||
          variant.updatedAt > job.createdAt
      )
    ) {
      throw new ApiError(
        409,
        "An imported product or its inventory changed. Review the catalog and stock history before archiving.",
        "IMPORT_CHANGED"
      );
    }
    const opening = await InventoryMovement.aggregate([
      { $match: { variant: { $in: job.createdVariantIds }, type: "initial" } },
      { $group: { _id: "$variant", count: { $sum: "$quantityChange" } } },
    ]).session(session);
    const openingByVariant = new Map(opening.map(({ _id, count }) => [String(_id), count]));
    for (const variant of variants) {
      if (variant.stock !== (openingByVariant.get(String(variant._id)) ?? 0)) {
        throw new ApiError(
          409,
          "Imported stock differs from the opening ledger. Review reconciliation first.",
          "IMPORT_CHANGED"
        );
      }
      if (variant.stock > 0)
        await adjustStock({
          variantId: variant._id,
          type: "correction",
          quantity: -variant.stock,
          userId: req.user.id,
          reason: "Reverse CSV opening stock",
          reference: String(job._id),
          session,
        });
    }
    await ProductVariant.updateMany(
      { _id: { $in: job.createdVariantIds } },
      { isActive: false },
      { session }
    );
    await Product.updateMany(
      { _id: { $in: job.createdProductIds } },
      { status: "archived" },
      { session }
    );
    job.status = "rolled_back";
    return job.save({ session });
  });

  await logActivity({
    userId: req.user.id,
    action: "update",
    resource: "ImportJob",
    resourceId: importJob._id,
    description: "Archived CSV import: " + importJob.fileName,
  });
  res.json({
    success: true,
    message: "Archived the imported products and reversed their opening stock",
  });
};

export const getImportJobs = async (req, res, next) => {
  try {
    const { page = 1, limit = 20, status } = req.query;

    const filter = { user: req.user.id };
    if (status) filter.status = status;

    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const skip = (Number(page) - 1) * safeLimit;

    const [jobs, total] = await Promise.all([
      ImportJob.find(filter)
        .select("fileName status successCount skippedCount totalProducts createdAt")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(safeLimit),
      ImportJob.countDocuments(filter),
    ]);

    res.status(200).json({
      success: true,
      data: jobs,
      pagination: {
        total,
        page: Number(page),
        pages: Math.ceil(total / safeLimit),
      },
    });
  } catch (err) {
    next(err);
  }
};

export const getImportJobById = async (req, res, next) => {
  try {
    const importJob = await ImportJob.findOne({
      _id: req.params.id,
      user: req.user.id, // scope to owning user
    }).select("-createdProductIds -createdVariantIds -createdCategoryIds -createdBrandIds");

    if (!importJob) throw new ApiError(404, "Import job not found");

    res.status(200).json({
      success: true,
      data: importJob,
    });
  } catch (err) {
    next(err);
  }
};
