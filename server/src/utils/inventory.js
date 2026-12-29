import InventoryMovement from "../models/admin/inventoryMovement.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import ApiError from "./apiError.js";

// direction: which movement types increase vs decrease stock
const INCREASING_TYPES = ["initial", "restock", "return"];
const DECREASING_TYPES = ["sale", "damage"];
// "correction" can go either way — the caller supplies a signed quantityChange directly

export const adjustStock = async ({
  variantId,
  type,
  quantity,
  reason,
  userId,
  orderId,
  reference,
  requestId,
  requestDetails,
  expectedStock,
  targetStock,
  session,
}) => {
  if (!session?.inTransaction()) throw new Error("Inventory movement requires a transaction");
  const variant = await ProductVariant.findById(variantId).session(session);
  if (!variant) throw new ApiError(404, "Variant not found");
  if (expectedStock !== undefined && variant.stock !== expectedStock) {
    throw new ApiError(
      409,
      "Stock changed since this adjustment was opened. Reload and try again.",
      "STOCK_CHANGED"
    );
  }
  if (!Number.isSafeInteger(targetStock ?? quantity))
    throw new ApiError(400, "Stock requires a whole quantity");

  let quantityChange;
  if (type === "correction") {
    quantityChange = targetStock === undefined ? quantity : targetStock - variant.stock;
  } else if (INCREASING_TYPES.includes(type)) {
    quantityChange = Math.abs(quantity);
  } else if (DECREASING_TYPES.includes(type)) {
    quantityChange = -Math.abs(quantity);
  } else {
    throw new ApiError(400, "Invalid movement type");
  }

  const previousStock = variant.stock;
  const newStock = previousStock + quantityChange;

  if (!Number.isSafeInteger(newStock))
    throw new ApiError(400, "Resulting stock is outside the supported range");
  if (newStock < 0) {
    throw new ApiError(
      400,
      `Insufficient stock: cannot reduce below 0 (current: ${previousStock})`
    );
  }

  variant.stock = newStock;
  await variant.save({ session, validateModifiedOnly: true });

  const [movement] = await InventoryMovement.create(
    [
      {
        variant: variant._id,
        product: variant.product,
        sku: variant.sku,
        type,
        quantityChange,
        previousStock,
        newStock,
        reason,
        reference,
        requestId,
        requestDetails,
        user: userId,
        order: orderId,
      },
    ],
    { session }
  );

  return { variant, movement };
};
