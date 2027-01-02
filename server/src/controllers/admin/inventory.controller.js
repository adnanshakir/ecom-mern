import { logger } from "../../config/logger.js";
import mongoose from "mongoose";
import { adjustStock } from "../../utils/inventory.js";
import InventoryMovement from "../../models/admin/inventoryMovement.model.js";
import ProductVariant from "../../models/admin/productVariant.model.js";
import Product from "../../models/admin/product.model.js";
import ApiError from "../../utils/apiError.js";
import { escapeRegex } from "../../utils/escapeRegex.js";
import { notifyRestock } from "../../services/notificationTriggers.js";
import { inventoryOverview } from "../../services/inventoryOverview.js";
import { csvCell } from "../../utils/catalogCsv.js";
import { once } from "node:events";

export const listInventory = async (req, res) => {
  res.json({ success: true, ...(await inventoryOverview(req.query)) });
};

export const exportInventory = async (req, res) => {
  const cursor = await inventoryOverview(req.query, { exportCsv: true });
  res.attachment("fibio-inventory.csv").type("text/csv");
  res.write(
    "Product,Variant,SKU,Available stock,Low-stock threshold,Active,Last inventory update\r\n"
  );
  try {
    for await (const row of cursor) {
      if (res.destroyed) break;
      const fields = [
        row.product.name,
        row.options?.map(({ value }) => value).join(" / "),
        row.sku,
        row.stock,
        row.threshold,
        row.active,
        row.lastInventoryUpdate?.toISOString(),
      ];
      if (!res.write(fields.map(csvCell).join(",") + "\r\n")) {
        const controller = new AbortController();
        const onClose = () => controller.abort();
        res.once("close", onClose);
        try {
          await once(res, "drain", { signal: controller.signal });
        } catch (error) {
          if (error.name !== "AbortError") throw error;
        } finally {
          res.off("close", onClose);
        }
      }
    }
    res.end();
  } finally {
    await cursor.close();
  }
};

export const createMovement = async (req, res) => {
  const { requestId, ...adjustment } = req.body;
  const userId = req.user.id;
  const requestDetails = requestId ? JSON.stringify(adjustment) : undefined;
  const replay = async (session) => {
    if (!requestId) return null;
    const movement = await InventoryMovement.findOne({ user: userId, requestId }).session(session);
    if (!movement) return null;
    if (movement.requestDetails !== requestDetails) {
      throw new ApiError(
        409,
        "This adjustment reference was already used for different details",
        "ADJUSTMENT_CONFLICT"
      );
    }
    return {
      movement,
      variant: await ProductVariant.findById(movement.variant).session(session),
      replayed: true,
    };
  };
  let result;
  try {
    result = await mongoose.connection.transaction(async (session) => {
      const prior = await replay(session);
      if (prior) return prior;
      const result = await adjustStock({
        ...adjustment,
        userId,
        requestId,
        requestDetails,
        session,
      });
      const { variant, movement } = result;
      const productRestocked =
        movement.previousStock === 0 &&
        movement.newStock > 0 &&
        !(await ProductVariant.exists({
          product: variant.product,
          _id: { $ne: variant._id },
          stock: { $gt: 0 },
        }).session(session));
      return { ...result, productRestocked };
    });
  } catch (error) {
    if (error.code !== 11000 || !requestId) throw error;
    result = await replay(null);
    if (!result) throw error;
  }
  const { variant, movement, replayed, productRestocked } = result;
  if (productRestocked) {
    Product.findById(variant.product)
      .then((product) => product && notifyRestock(product))
      .catch((error) => logger.error("operation.failed", { error }));
  }
  if (!replayed) logger.info("inventory.adjusted");
  res.status(replayed ? 200 : 201).json({ success: true, data: { variant, movement } });
};

export async function createBulkMovements(req, res) {
  const { requestId, productId, reason } = req.body;
  const adjustments = req.body.adjustments
    .map((row) => ({ ...row, variantId: row.variantId.toLowerCase() }))
    .sort((first, second) => first.variantId.localeCompare(second.variantId));
  const requestDetails = JSON.stringify({
    productId: productId.toLowerCase(),
    reason,
    adjustments,
  });
  const user = req.user.id;
  const requestIds = adjustments.map((_, index) => (index ? requestId + ":" + index : requestId));
  async function replay(session) {
    const first = await InventoryMovement.findOne({ user, requestId }).session(session);
    if (!first) return null;
    if (first.requestDetails !== requestDetails)
      throw new ApiError(
        409,
        "This adjustment reference was already used for different details",
        "ADJUSTMENT_CONFLICT"
      );
    const movements = await InventoryMovement.find({
      user,
      requestId: { $in: requestIds },
    }).session(session);
    return { movements, replayed: true };
  }
  let result;
  try {
    result = await mongoose.connection.transaction(async (session) => {
      const previous = await replay(session);
      if (previous) return previous;
      const ids = adjustments.map((row) => row.variantId);
      if (
        (await ProductVariant.countDocuments({ product: productId, _id: { $in: ids } }).session(
          session
        )) !== ids.length
      )
        throw new ApiError(400, "Every variant must belong to the specified product");
      const hadStock = await ProductVariant.exists({
        product: productId,
        stock: { $gt: 0 },
      }).session(session);
      const movements = [];
      for (const [index, adjustment] of adjustments.entries()) {
        const { movement } = await adjustStock({
          ...adjustment,
          type: "correction",
          reason,
          userId: user,
          requestId: requestIds[index],
          ...(index === 0 && { requestDetails }),
          session,
        });
        movements.push(movement);
      }
      return {
        movements,
        restocked: !hadStock && movements.some((movement) => movement.newStock > 0),
      };
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    result = await replay(null);
    if (!result) throw error;
  }
  if (result.restocked) {
    Product.findById(productId)
      .then((product) => product && notifyRestock(product))
      .catch((error) => logger.error("operation.failed", { error }));
  }
  res.status(result.replayed ? 200 : 201).json({
    success: true,
    data: result.movements.map(({ _id, variant, previousStock, newStock, reason }) => ({
      _id,
      variant,
      previousStock,
      newStock,
      reason,
    })),
  });
}

export const getMovementsByVariant = async (req, res, next) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 20, 1), 100);
    const safePage = Math.min(100000, Math.max(1, Number.parseInt(page, 10) || 1));
    const skip = (safePage - 1) * safeLimit;

    const filter = { variant: req.params.variantId };
    if (typeof req.query.type === "string" && req.query.type) filter.type = req.query.type;
    if (typeof req.query.search === "string" && req.query.search.trim()) {
      const expression = new RegExp(escapeRegex(req.query.search.trim().slice(0, 100)), "i");
      filter.$or = [
        { reason: expression },
        { reference: expression },
        { historicalOrderId: expression },
        { sku: expression },
      ];
    }
    const [movements, total] = await Promise.all([
      InventoryMovement.find(filter)
        .select("-requestDetails -requestId")
        .populate("user", "name role")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(safeLimit),
      InventoryMovement.countDocuments(filter),
    ]);

    res.status(200).json({
      success: true,
      data: movements,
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

export const reconcileStock = async (req, res, next) => {
  // recomputes a variant's stock by summing its full movement history —
  // used to detect/fix drift if variant.stock and the ledger ever disagree
  try {
    const { variantId } = req.params;

    const variant = await ProductVariant.findById(variantId).select("stock sku");
    if (!variant) throw new ApiError(404, "Variant not found");

    const result = await InventoryMovement.aggregate([
      { $match: { variant: new mongoose.Types.ObjectId(variantId) } },
      { $group: { _id: null, total: { $sum: "$quantityChange" } } },
    ]);

    const computedStock = result[0]?.total || 0;
    const currentStock = variant.stock;

    res.status(200).json({
      success: true,
      data: {
        variantId,
        sku: variant.sku,
        currentStock, // what variant.stock field actually holds
        computedStock, // what the movement ledger sums to
        hasDrift: currentStock !== computedStock,
      },
    });
  } catch (err) {
    next(err);
  }
};
