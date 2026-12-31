import { logger } from "../../config/logger.js";
import ProductVariant from "../../models/admin/productVariant.model.js";
import Product from "../../models/admin/product.model.js";
import ApiError from "../../utils/apiError.js";
import mongoose from "mongoose";
import { addCatalogVariant, editCatalogVariant } from "../../services/catalogProducts.js";
import notificationTriggers, {
  notifyRestock,
  getEffectiveVariantPrice,
} from "../../services/notificationTriggers.js";

// ---------------- ADD a variant to an existing product ----------------
export const createVariant = async (req, res, next) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const product = await Product.findByIdAndUpdate(
      req.params.productId,
      { $inc: { __v: 1 } },
      { session, new: true }
    );
    if (!product) throw new ApiError(404, "Product not found");
    const variantsBefore = await ProductVariant.find({ product: product._id }).session(session);
    const totalStockBefore = variantsBefore.reduce((sum, v) => sum + (v.stock || 0), 0);
    const variant = await addCatalogVariant(product._id, req.body, {
      session,
      userId: req.user.id,
      reason: "Initial stock on variant creation",
      siblings: variantsBefore,
    });

    await session.commitTransaction();
    session.endSession();

    try {
      const variantsAfter = await ProductVariant.find({ product: req.params.productId });
      const totalStockAfter = variantsAfter.reduce((sum, v) => sum + (v.stock || 0), 0);
      if (totalStockBefore <= 0 && totalStockAfter > 0) {
        const product = await Product.findById(req.params.productId);
        if (product)
          notifyRestock(product).catch((error) => logger.error("operation.failed", { error }));
      }
    } catch (notifyErr) {
      logger.error("operation.error", {
        details: ["Variant restock notification error:", notifyErr],
      });
    }

    const populated = await ProductVariant.findById(variant._id);
    res.status(201).json({ success: true, data: populated });
  } catch (err) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
    session.endSession();
    next(err);
  }
};

// ---------------- GET all variants for a product ----------------
export const getVariantsByProduct = async (req, res, next) => {
  try {
    const variants = await ProductVariant.find({ product: req.params.productId });
    res.status(200).json({ success: true, data: variants });
  } catch (err) {
    next(err);
  }
};

// ---------------- GET one variant ----------------
export const getVariantById = async (req, res, next) => {
  try {
    const variant = await ProductVariant.findOne({
      _id: req.params.id,
      product: req.params.productId,
    });
    if (!variant) throw new ApiError(404, "Variant not found");

    res.status(200).json({ success: true, data: variant });
  } catch (err) {
    next(err);
  }
};

// Serialize changes to sellability on the parent, even when two admins edit different SKUs.
async function guardRemoval(productId, variantId, session) {
  const product = await Product.findByIdAndUpdate(
    productId,
    { $inc: { __v: 1 } },
    { session }
  ).select("status");
  if (!product) throw new ApiError(404, "Product not found");
  if (
    product.status === "active" &&
    !(await ProductVariant.exists({
      product: productId,
      _id: { $ne: variantId },
      isActive: true,
      price: { $type: "number" },
    }).session(session))
  ) {
    throw new ApiError(400, "An active product requires a sellable variant", "PRODUCT_INCOMPLETE");
  }
}

// ---------------- UPDATE a variant ----------------
export const updateVariant = async (req, res, next) => {
  try {
    const { variant, oldPrice } = await mongoose.connection.transaction(async (session) => {
      const siblings = await ProductVariant.find({ product: req.params.productId }).session(
        session
      );
      const existing = siblings.find((variant) => variant._id.equals(req.params.id));
      if (!existing) throw new ApiError(404, "Variant not found");
      if (req.body.isActive === false && existing.isActive) {
        await guardRemoval(existing.product, existing._id, session);
      }
      const oldPrice = getEffectiveVariantPrice(existing);
      const variant = await editCatalogVariant(existing, { ...req.body }, { session, siblings });
      return { variant, oldPrice };
    });

    const newPrice = getEffectiveVariantPrice(variant);
    if (oldPrice > 0 && newPrice <= oldPrice * 0.95) {
      Product.findById(variant.product)
        .lean()
        .then((product) => {
          if (product) {
            return notificationTriggers.notifyPriceDrop(product, oldPrice, newPrice, variant._id);
          }
        })
        .catch((error) => logger.error("operation.failed", { error }));
    }

    res.status(200).json({ success: true, data: variant });
  } catch (err) {
    next(err);
  }
};

// ---------------- DELETE a variant ----------------
export const deleteVariant = async (req, res, next) => {
  try {
    await mongoose.connection.transaction(async (session) => {
      const variant = await ProductVariant.findOne({
        _id: req.params.id,
        product: req.params.productId,
      }).session(session);
      if (!variant) throw new ApiError(404, "Variant not found");
      await guardRemoval(variant.product, variant._id, session);
      if (
        (await ProductVariant.countDocuments({ product: variant.product }).session(session)) === 1
      ) {
        throw new ApiError(
          400,
          "Cannot delete the only variant of a product. Delete the product instead."
        );
      }
      await variant.deleteOne({ session });
    });

    res.status(200).json({ success: true, message: "Variant deleted" });
  } catch (err) {
    next(err);
  }
};
