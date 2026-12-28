import { logger } from "../../config/logger.js";
import ProductVariant from "../../models/admin/productVariant.model.js";
import Product from "../../models/admin/product.model.js";
import ApiError from "../../utils/apiError.js";
import mongoose from "mongoose";
import { adjustStock } from "../../utils/inventory.js";
import notificationTriggers, {
  notifyRestock,
  getEffectiveVariantPrice,
} from "../../services/notificationTriggers.js";

// ---------------- ADD a variant to an existing product ----------------
export const createVariant = async (req, res, next) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { stock, ...variantData } = req.body;

    const variantsBefore = await ProductVariant.find({ product: req.params.productId }).session(
      session
    );
    const totalStockBefore = variantsBefore.reduce((sum, v) => sum + (v.stock || 0), 0);

    const [variant] = await ProductVariant.create(
      [{ ...variantData, product: req.params.productId, stock: 0 }],
      { session }
    );

    if (stock > 0) {
      await adjustStock({
        variantId: variant._id,
        type: "initial",
        quantity: stock,
        reason: "Initial stock on variant creation",
        userId: req.user.id,
        session,
      });
    }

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
    const variant = await ProductVariant.findById(req.params.id);
    if (!variant) throw new ApiError(404, "Variant not found");

    res.status(200).json({ success: true, data: variant });
  } catch (err) {
    next(err);
  }
};

// ---------------- UPDATE a variant ----------------
export const updateVariant = async (req, res, next) => {
  try {
    const existing = await ProductVariant.findById(req.params.id)
      .select("price salePrice product")
      .lean();
    if (!existing) throw new ApiError(404, "Variant not found");

    const oldPrice = getEffectiveVariantPrice(existing);
    const updates = { ...req.body };
    delete updates.product; // enforced at the validation layer too, but double-guarded here
    delete updates.stock; // stock is ledger-only — use POST /inventory/movements instead

    const clearDimensions = updates.dimensionsCm === null;
    if (clearDimensions) delete updates.dimensionsCm;

    const variant = await ProductVariant.findByIdAndUpdate(
      req.params.id,
      {
        $set: updates,
        ...(clearDimensions && { $unset: { dimensionsCm: 1 } }),
      },
      { returnDocument: "after", runValidators: true }
    );
    if (!variant) throw new ApiError(404, "Variant not found");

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
    const variant = await ProductVariant.findById(req.params.id);
    if (!variant) throw new ApiError(404, "Variant not found");

    const variantCount = await ProductVariant.countDocuments({ product: variant.product });
    if (variantCount === 1) {
      throw new ApiError(
        400,
        "Cannot delete the only variant of a product. Delete the product instead."
      );
    }

    await variant.deleteOne();

    res.status(200).json({ success: true, message: "Variant deleted" });
  } catch (err) {
    next(err);
  }
};
