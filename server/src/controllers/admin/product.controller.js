import { logger } from "../../config/logger.js";
import Product from "../../models/admin/product.model.js";
import ProductVariant from "../../models/admin/productVariant.model.js";
import ApiError from "../../utils/apiError.js";
import { generateUniqueSlug, slugify } from "../../utils/slugify.js";
import { queryCatalog } from "../../services/adminCatalog.js";
import Order from "../../models/customer/order.model.js";
import InventoryMovement from "../../models/admin/inventoryMovement.model.js";
import { logActivity } from "../../utils/activityLogger.js";
import {
  addCatalogVariant,
  assertPublishable,
  catalogSkuCounts,
  editCatalogVariant,
  publicationReadiness,
  resolvePublicationReferences,
  validateReferences,
  withShippingReadiness,
} from "../../services/catalogProducts.js";
import {
  getEffectiveVariantPrice,
  notifyPriceDrop,
  notifyRestock,
} from "../../services/notificationTriggers.js";
import mongoose from "mongoose";
import { updateProductSchema } from "../../validations/admin/product.validation.js";

// ---------------- CREATE ----------------
// expects: { ...productFields, variants: [{ sku, price, stock, ... }, ...] }
export const createProduct = async (req, res, next) => {
  let product, finalVariants;
  try {
    const { variants, simpleVariant, ...productData } = req.body;
    const requestedVariants = variants ?? (simpleVariant ? [simpleVariant] : []);
    if (productData.status === "active")
      assertPublishable(productData, requestedVariants, { generateSku: true });
    await mongoose.connection.transaction(async (session) => {
      await validateReferences(productData, session);
      const id = new mongoose.Types.ObjectId();
      const slug =
        productData.slug ??
        (await generateUniqueSlug(Product, slugify(productData.name) || `product-${id}`, session));
      [product] = await Product.create(
        [
          {
            ...productData,
            _id: id,
            slug,
            canonicalSlugLocked: productData.status === "active" || undefined,
          },
        ],
        { session }
      );
      finalVariants = [];
      for (const variant of requestedVariants) {
        finalVariants.push(
          await addCatalogVariant(product._id, variant, {
            session,
            userId: req.user.id,
            reason: "Initial stock on product creation",
            siblings: finalVariants,
          })
        );
      }
    });
  } catch (err) {
    return next(err);
  }

  await logActivity({
    userId: req.user.id,
    action: "create",
    resource: "Product",
    resourceId: product._id,
    description: `Created product: ${product.name} (${finalVariants.length} variant${finalVariants.length > 1 ? "s" : ""})`,
  });

  const totalStock = finalVariants.reduce((sum, v) => sum + (v.stock || 0), 0);
  if (totalStock > 0) {
    notifyRestock(product).catch((error) => logger.error("operation.failed", { error }));
  }

  res.status(201).json({
    success: true,
    data: withShippingReadiness(product, finalVariants),
  });
};

export async function duplicateProduct(req, res) {
  const data = await mongoose.connection.transaction(async (session) => {
    const source = await Product.findById(req.params.id).lean().session(session);
    if (!source) throw new ApiError(404, "Product not found");
    const name = (source.name.slice(0, 193) + " (copy)").trim();
    const fields = Object.fromEntries(
      [
        "description",
        "category",
        "brand",
        "images",
        "attributeGalleries",
        "keyFeatures",
        "productDimensions",
        "shippingDefaults",
        "shippingPolicy",
        "optionTypes",
        "variantDefaults",
        "seo",
      ]
        .filter((k) => source[k] != null)
        .map((k) => [k, source[k]])
    );
    const [product] = await Product.create(
      [
        {
          ...fields,
          name,
          slug: await generateUniqueSlug(Product, slugify(name), session),
          status: "draft",
        },
      ],
      { session }
    );
    const copies = [];
    for (const variant of await ProductVariant.find({ product: source._id })
      .lean()
      .session(session)) {
      const fields = Object.fromEntries(
        [
          "price",
          "salePrice",
          "costPrice",
          "options",
          "images",
          "weight",
          "dimensionsCm",
          "hsnCode",
          "gstRate",
          "isActive",
          "minPurchaseQuantity",
          "maxPurchaseQuantity",
          "lowStockThreshold",
        ]
          .filter((k) => variant[k] != null)
          .map((k) => [k, variant[k]])
      );
      copies.push(
        await addCatalogVariant(product._id, fields, {
          session,
          userId: req.user.id,
          siblings: copies,
        })
      );
    }
    return withShippingReadiness(product, copies);
  });
  await logActivity({
    userId: req.user.id,
    action: "create",
    resource: "Product",
    resourceId: data._id,
    description: "Duplicated product as draft",
  });
  res.status(201).json({ success: true, data });
}

// ---------------- GET ALL (with filters + population) ----------------
export const getProducts = async (req, res, next) => {
  try {
    if (req.query.selection === "ids") {
      return res.json({ success: true, data: await queryCatalog(req.query, true) });
    }
    res.json({ success: true, ...(await queryCatalog(req.query)) });
  } catch (err) {
    next(err);
  }
};

// ---------------- GET ONE (with its variants) ----------------
export const getProductById = async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id)
      .populate("category", "name slug")
      .populate("brand", "name slug");

    if (!product) throw new ApiError(404, "Product not found");

    const variants = await ProductVariant.find({ product: product._id });
    const skuCounts = await catalogSkuCounts(variants.filter((v) => v.isActive).map((v) => v.sku));
    res.status(200).json({
      success: true,
      data: {
        ...withShippingReadiness(product, variants),
        publication: publicationReadiness(product, variants, { skuCounts }),
      },
    });
  } catch (err) {
    next(err);
  }
};

// ---------------- UPDATE ----------------
export const updateProduct = async (req, res, next) => {
  try {
    const { variantChanges, ...updates } = req.body;
    delete updates.variants;
    const result = await mongoose.connection.transaction(async (session) => {
      // Serialize sibling changes with other edits and CSV rollback on this parent.
      const product = variantChanges
        ? await Product.findByIdAndUpdate(
            req.params.id,
            { $inc: { __v: 1 } },
            { session, new: true }
          )
        : await Product.findById(req.params.id).session(session);
      if (!product) throw new ApiError(404, "Product not found");
      if (
        updates.slug &&
        updates.slug !== product.slug &&
        (product.status !== "draft" || product.canonicalSlugLocked)
      ) {
        throw new ApiError(400, "A published or archived product's canonical URL cannot change");
      }
      await validateReferences(updates, session);
      const wasActive = product.status === "active";
      applyProductUpdates(product, updates);
      if (wasActive || product.status === "active") product.canonicalSlugLocked = true;
      const variants = await ProductVariant.find({ product: product._id }).session(session);
      const hadStock = variants.some((variant) => variant.stock > 0);
      const drops = [];
      const changedIds = new Set();
      for (const { id, changes } of variantChanges?.update ?? []) {
        const existing = variants.find((variant) => variant._id.equals(id));
        if (!existing) throw new ApiError(404, "Variant not found for this product");
        if (changedIds.has(String(existing._id)))
          throw new ApiError(400, "A variant can only be updated once per request");
        changedIds.add(String(existing._id));
        const oldPrice = getEffectiveVariantPrice(existing);
        await editCatalogVariant(existing, changes, { session, siblings: variants });
        const newPrice = getEffectiveVariantPrice(existing);
        if (oldPrice > 0 && newPrice <= oldPrice * 0.95) {
          drops.push({ oldPrice, newPrice, variantId: existing._id });
        }
      }
      for (const variant of variantChanges?.create ?? []) {
        variants.push(
          await addCatalogVariant(product._id, variant, {
            session,
            userId: req.user.id,
            reason: "Initial stock on variant creation",
            siblings: variants,
          })
        );
      }
      if (variants.length && product.draftSku) product.set("draftSku", undefined);
      if (product.status === "active") {
        if (!wasActive) {
          const skuCounts = await catalogSkuCounts(
            variants.filter((v) => v.isActive).map((v) => v.sku),
            session
          );
          assertPublishable(product, variants, { skuCounts });
          await validateReferences(product, session);
        } else if (["description", "category", "brand"].some((key) => key in updates)) {
          assertPublishable(product, variants, { existing: true });
        } else if (
          variantChanges &&
          !variants.some((variant) => variant.isActive && Number.isFinite(variant.price))
        ) {
          throw new ApiError(
            400,
            "An active product requires a sellable variant",
            "PRODUCT_INCOMPLETE"
          );
        }
      }
      await product.save({ session, validateModifiedOnly: true });
      const restocked = !hadStock && variants.some((variant) => variant.stock > 0);
      return { product, variants, drops, restocked };
    });

    const { product, variants, drops, restocked } = result;
    const logFailure = (error) => logger.error("operation.failed", { error });
    if (restocked) notifyRestock(product).catch(logFailure);
    for (const { oldPrice, newPrice, variantId } of drops) {
      notifyPriceDrop(product, oldPrice, newPrice, variantId).catch(logFailure);
    }

    await logActivity({
      userId: req.user.id,
      action: "update",
      resource: "Product",
      resourceId: product._id,
      description: `Updated product: ${product.name}`,
    });

    res.status(200).json({ success: true, data: withShippingReadiness(product, variants) });
  } catch (err) {
    next(err);
  }
};

// ---------------- DELETE (product + all its variants) ----------------
function validateIds(ids) {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.some((id) => typeof id !== "string" || !mongoose.isObjectIdOrHexString(id))
  ) {
    throw new ApiError(400, "A selection of valid product IDs is required");
  }
}

async function protectHistory(ids, session) {
  if (
    (await Order.exists({ "items.product": { $in: ids } }).session(session)) ||
    (await InventoryMovement.exists({ product: { $in: ids } }).session(session))
  ) {
    throw new ApiError(409, "Products with orders or inventory history must be archived.");
  }
}
export async function previewRemoval(req, res) {
  const { ids, action } = req.body;
  validateIds(ids);
  if (!["archive", "delete"].includes(action)) throw new ApiError(400, "Invalid removal action");
  const products = await Product.find({ _id: { $in: ids } })
    .select("status")
    .lean();
  if (products.length !== new Set(ids).size)
    throw new ApiError(409, "Selection changed. Refresh the catalog before retrying.");
  if (action === "delete") await protectHistory(ids, null);
  const eligible = products.filter((p) => action === "delete" || p.status !== "archived");
  res.json({
    success: true,
    ids: eligible.map((p) => p._id),
    skipped: products.length - eligible.length,
  });
}

function applyProductUpdates(product, { shippingDefaults, ...fields }) {
  product.set(fields);
  if (shippingDefaults === null) product.set("shippingDefaults", undefined);
  for (const [field, measurement] of Object.entries(shippingDefaults ?? {}))
    product.set(`shippingDefaults.${field}`, measurement ?? undefined);
}

async function activationSummary(ids, updates, session = null) {
  const products = await Product.find({ _id: { $in: ids } }).session(session);
  const candidates = products.filter((product) => product.status !== "active");
  for (const product of candidates) applyProductUpdates(product, updates);
  const references = await resolvePublicationReferences(candidates, session);
  const variants = await ProductVariant.find({
    product: { $in: candidates.map((product) => product._id) },
  }).session(session);
  const groups = Map.groupBy(variants, (variant) => String(variant.product));
  const skuCounts = await catalogSkuCounts(
    variants.filter((v) => v.isActive).map((v) => v.sku),
    session
  );
  const readyIds = [];
  const incomplete = [];
  for (const product of candidates) {
    const { ready, issues, variants } = publicationReadiness(
      product,
      groups.get(String(product._id)) ?? [],
      { skuCounts, references }
    );
    if (ready) readyIds.push(product._id);
    else incomplete.push({ id: product._id, name: product.name, issues, variants });
  }
  const foundIds = new Set(products.map((product) => String(product._id)));
  const missingIds = ids.filter((id) => !foundIds.has(id));
  return { readyIds, incomplete, alreadyActive: products.length - candidates.length, missingIds };
}

export async function previewActivation(req, res) {
  const { ids } = req.body;
  validateIds(ids);
  const selected = [...new Set(ids.map((id) => id.toLowerCase()))];
  res.json({ success: true, data: await activationSummary(selected, {}) });
}
export const deleteProduct = async (req, res, next) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  let product;

  try {
    product = await Product.findById(req.params.id).session(session);
    if (!product) throw new ApiError(404, "Product not found");

    await protectHistory([product._id], session);
    await ProductVariant.deleteMany({ product: product._id }, { session });
    await Product.deleteOne({ _id: product._id }, { session });

    await session.commitTransaction();
  } catch (err) {
    await session.abortTransaction();
    return next(err);
  } finally {
    session.endSession();
  }

  await logActivity({
    userId: req.user.id,
    action: "delete",
    resource: "Product",
    resourceId: product._id,
    description: `Deleted product: ${product.name}`,
  });

  res.status(200).json({
    success: true,
    message: "Product and its variants deleted",
  });
};

// ---------------- BULK UPDATE (status, featured) ----------------
export const bulkUpdateProducts = async (req, res, next) => {
  try {
    const { ids: requestedIds, updates } = req.body;
    validateIds(requestedIds);
    const ids = [...new Set(requestedIds.map((id) => id.toLowerCase()))];
    if (!updates || typeof updates !== "object") {
      throw new ApiError(400, "No updates provided");
    }

    const allowedUpdates = {};
    if (updates.status && ["draft", "active", "archived"].includes(updates.status)) {
      allowedUpdates.status = updates.status;
    }
    if (typeof updates.featured === "boolean") {
      allowedUpdates.featured = updates.featured;
    }
    const policies = Object.fromEntries(
      ["shippingPolicy", "shippingDefaults", "brand", "category"]
        .filter((field) => Object.hasOwn(updates, field))
        .map((field) => [field, updates[field]])
    );
    const validated = updateProductSchema.safeParse(policies);
    if (!validated.success)
      throw new ApiError(400, validated.error.issues.map(({ message }) => message).join(", "));
    Object.assign(allowedUpdates, validated.data);

    if (Object.keys(allowedUpdates).length === 0) {
      throw new ApiError(400, "No valid update fields provided");
    }

    const activationOnly =
      allowedUpdates.status === "active" && Object.keys(allowedUpdates).length === 1;
    const result = await mongoose.connection.transaction(async (session) => {
      let targetIds = ids;
      if (
        ["category", "brand"].some(
          (key) => Object.hasOwn(allowedUpdates, key) && !allowedUpdates[key]
        )
      )
        throw new ApiError(400, "Select a valid category or brand");
      if (
        allowedUpdates.status !== "active" &&
        (await Product.countDocuments({ _id: { $in: ids } }).session(session)) !== ids.length
      )
        throw new ApiError(409, "Selection changed. Refresh the catalog before retrying.");
      if (
        req.body.requireUnarchived &&
        allowedUpdates.status === "archived" &&
        (await Product.exists({ _id: { $in: ids }, status: "archived" }).session(session))
      )
        throw new ApiError(409, "The archive count changed. Review the selection again.");
      await validateReferences(allowedUpdates, session);
      if (allowedUpdates.status === "active") {
        const activation = await activationSummary(ids, allowedUpdates, session);
        if (activation.incomplete.length || activation.missingIds.length) {
          const error = new ApiError(
            409,
            "Review the activation issues and try again.",
            "PRODUCT_INCOMPLETE"
          );
          error.fields = { activation };
          throw error;
        }
        if (activationOnly) targetIds = activation.readyIds;
        allowedUpdates.canonicalSlugLocked = true;
      } else if (allowedUpdates.status) {
        await Product.updateMany(
          { _id: { $in: ids }, status: "active" },
          { canonicalSlugLocked: true },
          { session }
        );
      }
      const { shippingDefaults, ...fields } = allowedUpdates;
      const set = { ...fields };
      const unset = {};
      if (shippingDefaults === null) unset.shippingDefaults = 1;
      for (const [field, measurement] of Object.entries(shippingDefaults ?? {})) {
        if (measurement == null) unset[`shippingDefaults.${field}`] = 1;
        else set[`shippingDefaults.${field}`] = measurement;
      }
      return Product.updateMany(
        { _id: { $in: targetIds } },
        { $set: set, $unset: unset },
        { session }
      );
    });

    await logActivity({
      userId: req.user.id,
      action: "update",
      resource: "Product",
      resourceId: ids[0],
      resourceIds: ids,
      description: `Bulk updated ${result.modifiedCount} products: ${JSON.stringify(allowedUpdates)}`,
    });

    res.status(200).json({
      success: true,
      message: `Updated ${result.modifiedCount} product(s)`,
      modifiedCount: result.modifiedCount,
      skipped: ids.length - result.modifiedCount,
      failed: 0,
    });
  } catch (err) {
    next(err);
  }
};

// ---------------- BULK DELETE (products + their variants) ----------------
export const bulkDeleteProducts = async (req, res, next) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { ids } = req.body;
    validateIds(ids);

    if (
      (await Product.countDocuments({ _id: { $in: ids } }).session(session)) !== new Set(ids).size
    )
      throw new ApiError(409, "Selection changed. Refresh the catalog before retrying.");
    await protectHistory(ids, session);
    await ProductVariant.deleteMany({ product: { $in: ids } }, { session });
    const result = await Product.deleteMany({ _id: { $in: ids } }, { session });

    await session.commitTransaction();

    await logActivity({
      userId: req.user.id,
      action: "delete",
      resource: "Product",
      resourceId: ids[0],
      resourceIds: [...new Set(ids)],
      description: `Bulk deleted ${result.deletedCount} products and their variants`,
    });

    res.status(200).json({
      success: true,
      message: `Deleted ${result.deletedCount} product(s)`,
      deletedCount: result.deletedCount,
    });
  } catch (err) {
    await session.abortTransaction();
    return next(err);
  } finally {
    session.endSession();
  }
};
