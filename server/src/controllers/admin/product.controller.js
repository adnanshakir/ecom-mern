import { logger } from "../../config/logger.js";
import Product from "../../models/admin/product.model.js";
import ProductVariant from "../../models/admin/productVariant.model.js";
import ApiError from "../../utils/apiError.js";
import { generateUniqueSlug, slugify } from "../../utils/slugify.js";
import { escapeRegex } from "../../utils/escapeRegex.js";
import { logActivity } from "../../utils/activityLogger.js";
import {
  addCatalogVariant,
  assertPublishable,
  editCatalogVariant,
  validateReferences,
  withShippingReadiness,
} from "../../services/catalogProducts.js";
import {
  getEffectiveVariantPrice,
  notifyPriceDrop,
  notifyRestock,
} from "../../services/notificationTriggers.js";
import mongoose from "mongoose";
import { catalogReadinessReport } from "../../services/catalogReadiness.js";
import { updateProductSchema } from "../../validations/admin/product.validation.js";

export const getCatalogReadiness = async (req, res) => {
  res.json({ success: true, data: await catalogReadinessReport() });
};

// ---------------- CREATE ----------------
// expects: { ...productFields, variants: [{ sku, price, stock, ... }, ...] }
export const createProduct = async (req, res, next) => {
  let product, finalVariants;
  try {
    const { variants, simpleVariant, ...productData } = req.body;
    const requestedVariants = variants ?? (simpleVariant ? [simpleVariant] : []);
    if (productData.status === "active") assertPublishable(productData, requestedVariants);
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

// ---------------- GET ALL (with filters + population) ----------------
export const getProducts = async (req, res, next) => {
  try {
    const { category, brand, status, featured, search, page = 1, limit = 20 } = req.query;

    const filter = {};
    if (category) {
      if (mongoose.Types.ObjectId.isValid(category)) {
        filter.category = category;
      } else {
        return res.status(200).json({
          success: true,
          data: [],
          pagination: { total: 0, page: Number(page), pages: 0 },
        });
      }
    }

    if (brand) {
      if (mongoose.Types.ObjectId.isValid(brand)) {
        filter.brand = brand;
      } else {
        return res.status(200).json({
          success: true,
          data: [],
          pagination: { total: 0, page: Number(page), pages: 0 },
        });
      }
    }

    if (status) filter.status = status;
    if (featured !== undefined) filter.featured = featured === "true";
    if (typeof search === "string" && search)
      filter.name = { $regex: escapeRegex(search.slice(0, 200)), $options: "i" };
    if (req.query.shipping === "missing") {
      const readiness = await catalogReadinessReport(filter);
      filter._id = {
        $in: readiness.products
          .filter((product) => !product.ready)
          .map((product) => product.productId),
      };
    }

    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 20, 1), 100);
    const safePage = Math.min(100000, Math.max(1, Number.parseInt(page, 10) || 1));
    const skip = (safePage - 1) * safeLimit;

    const [products, total] = await Promise.all([
      Product.find(filter)
        .populate("category", "name slug")
        .populate("brand", "name slug")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(safeLimit),
      Product.countDocuments(filter),
    ]);

    const productIds = products.map((p) => p._id);
    const allVariants = await ProductVariant.find({ product: { $in: productIds } });

    const variantMap = {};
    for (const v of allVariants) {
      const key = v.product.toString();
      if (!variantMap[key]) variantMap[key] = [];
      variantMap[key].push(v);
    }

    const data = products.map((p) => withShippingReadiness(p, variantMap[p._id.toString()] || []));

    res.status(200).json({
      success: true,
      data,
      pagination: {
        total,
        page: safePage,
        pages: Math.ceil(total / safeLimit),
      },
    });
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

    res.status(200).json({
      success: true,
      data: withShippingReadiness(product, variants),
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
        ? await Product.findByIdAndUpdate(req.params.id, { $inc: { __v: 1 } }, { session, new: true })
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
      const { shippingDefaults, ...fields } = updates;
      product.set(fields);
      if (shippingDefaults === null) product.set("shippingDefaults", undefined);
      else if (shippingDefaults) {
        for (const [field, measurement] of Object.entries(shippingDefaults)) {
          product.set(`shippingDefaults.${field}`, measurement ?? undefined);
        }
      }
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
      if (product.status === "active") {
        if (!wasActive || ["description", "category", "brand"].some((key) => key in updates)) {
          assertPublishable(product, variants);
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
export const deleteProduct = async (req, res, next) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  let product;

  try {
    product = await Product.findById(req.params.id).session(session);
    if (!product) throw new ApiError(404, "Product not found");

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
    const { ids, updates } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new ApiError(400, "No product IDs provided");
    }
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
      ["paymentPolicy", "shippingPolicy", "shippingDefaults"]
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

    const result = await mongoose.connection.transaction(async (session) => {
      if (allowedUpdates.status === "active") {
        const products = await Product.find({
          _id: { $in: ids },
          status: { $ne: "active" },
        }).session(session);
        for (const product of products) {
          const variants = await ProductVariant.find({ product: product._id }).session(session);
          assertPublishable(product, variants);
        }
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
      return Product.updateMany({ _id: { $in: ids } }, { $set: set, $unset: unset }, { session });
    });

    await logActivity({
      userId: req.user.id,
      action: "update",
      resource: "Product",
      description: `Bulk updated ${result.modifiedCount} products: ${JSON.stringify(allowedUpdates)}`,
    });

    res.status(200).json({
      success: true,
      message: `Updated ${result.modifiedCount} product(s)`,
      modifiedCount: result.modifiedCount,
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
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new ApiError(400, "No product IDs provided");
    }

    await ProductVariant.deleteMany({ product: { $in: ids } }, { session });
    const result = await Product.deleteMany({ _id: { $in: ids } }, { session });

    await session.commitTransaction();

    await logActivity({
      userId: req.user.id,
      action: "delete",
      resource: "Product",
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
