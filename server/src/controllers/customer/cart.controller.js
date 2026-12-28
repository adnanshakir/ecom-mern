import Cart from "../../models/customer/cart.model.js";
import ProductVariant from "../../models/admin/productVariant.model.js";
import ApiError from "../../utils/apiError.js";
import { MAX_CART_MERGE_ITEMS } from "../../validations/customer/cart.validation.js";
import { priceCart } from "../../services/cartPricing.js";

// Shared populate chain — used by every cart endpoint that returns the populated cart.
const populateCart = async (cartId) => {
  const cart = await Cart.findById(cartId).select("items __v").lean();
  return { _id: cartId, revision: cart?.__v ?? 0, ...(await priceCart(cart?.items ?? [])) };
};

export const quoteGuestCart = async (req, res, next) => {
  try {
    res.json({ success: true, data: await priceCart(req.body.items) });
  } catch (error) {
    next(error);
  }
};

const findCartVariant = (variantId) =>
  ProductVariant.findById(variantId)
    .select("isActive stock sku product")
    .populate("product", "name status");

// ---------------- GET /api/customers/cart ----------------
export const getCart = async (req, res, next) => {
  try {
    const cart = await findOrCreateCustomerCart(req.customerProfile._id);
    res.status(200).json({ success: true, data: await populateCart(cart._id) });
  } catch (err) {
    next(err);
  }
};

// ---------------- POST /api/customers/cart/items ----------------
export const addToCart = async (req, res, next) => {
  try {
    const { variantId, quantity } = req.body;

    const variant = await findCartVariant(variantId);
    if (!variant) throw new ApiError(404, "Variant not found");
    if (!variant.isActive || variant.product?.status !== "active")
      throw new ApiError(400, "This variant is no longer available");

    for (let attempt = 0; attempt < MAX_CART_WRITE_ATTEMPTS; attempt++) {
      const cart = await findOrCreateCustomerCart(req.customerProfile._id);
      const item = cart.items.find((entry) => entry.variant.equals(variant._id));
      const desired = (item?.quantity ?? 0) + quantity;
      const clamped = Math.min(desired, Math.floor(variant.stock), 1_000_000);
      if (!item && clamped > 0 && cart.items.length >= MAX_CART_MERGE_ITEMS) {
        throw new ApiError(400, "Your cart is full");
      }
      if (item && clamped > 0) item.quantity = clamped;
      else if (item) item.deleteOne();
      else if (clamped > 0) cart.items.push({ variant: variant._id, quantity: clamped });

      try {
        await cart.save();
      } catch (error) {
        if (error.name === "VersionError") continue;
        throw error;
      }
      const message = `Only ${variant.stock} in stock — quantity adjusted to ${clamped}.`;
      return res.status(200).json({
        success: true,
        data: await populateCart(cart._id),
        ...(clamped < desired && { message }),
      });
    }
    throw new ApiError(409, "Cart was modified concurrently; please retry");
  } catch (err) {
    next(err);
  }
};

// ---------------- PUT /api/customers/cart/items/:variantId ----------------
export const updateCartItem = async (req, res, next) => {
  try {
    const { variantId } = req.params;
    const { quantity } = req.body;

    const cart = await Cart.findOne({ customer: req.customerProfile._id });
    if (!cart) throw new ApiError(404, "Cart not found");

    const itemIndex = cart.items.findIndex((item) => item.variant.toString() === variantId);
    if (itemIndex === -1) throw new ApiError(404, "Item not in cart");

    // If quantity <= 0, remove the item instead of setting zero/negative
    if (quantity <= 0) {
      cart.items.splice(itemIndex, 1);
      await cart.save();
      const populated = await populateCart(cart._id);
      return res.status(200).json({ success: true, data: populated });
    }

    const variant = await findCartVariant(variantId);
    if (!variant) throw new ApiError(404, "Variant not found");
    if (!variant.isActive || variant.product?.status !== "active")
      throw new ApiError(400, "This variant is no longer available");

    let message = null;
    const clamped = Math.min(quantity, Math.floor(variant.stock));
    if (clamped < quantity) {
      message = `Only ${variant.stock} in stock — quantity adjusted to ${clamped}.`;
    }

    if (clamped === 0) cart.items.splice(itemIndex, 1);
    else cart.items[itemIndex].quantity = clamped;
    await cart.save();

    const populated = await populateCart(cart._id);

    res.status(200).json({
      success: true,
      data: populated,
      ...(message && { message }),
    });
  } catch (err) {
    next(err);
  }
};

// ---------------- DELETE /api/customers/cart/items/:variantId ----------------
export const removeCartItem = async (req, res, next) => {
  try {
    const { variantId } = req.params;

    const cart = await Cart.findOne({ customer: req.customerProfile._id });
    if (!cart) throw new ApiError(404, "Cart not found");

    cart.items = cart.items.filter((item) => item.variant.toString() !== variantId);
    await cart.save();

    const populated = await populateCart(cart._id);

    res.status(200).json({ success: true, data: populated });
  } catch (err) {
    next(err);
  }
};

// ---------------- DELETE /api/customers/cart ----------------
export const clearCart = async (req, res, next) => {
  try {
    const cart = await Cart.findOne({ customer: req.customerProfile._id });
    if (!cart) throw new ApiError(404, "Cart not found");

    cart.items = [];
    await cart.save();

    res.status(200).json({ success: true, data: await populateCart(cart._id) });
  } catch (err) {
    next(err);
  }
};

const MAX_CART_WRITE_ATTEMPTS = 5;

const findOrCreateCustomerCart = async (customerId, projection = "") => {
  const cart = await Cart.findOne({ customer: customerId }).select(projection);
  if (cart) return cart;
  try {
    await Cart.create({ customer: customerId, items: [] });
  } catch (err) {
    if (err?.code !== 11000) throw err;
  }
  return Cart.findOne({ customer: customerId }).select(projection);
};

const computeMergedCartState = async (baseItems, incomingItems) => {
  const nextItems = baseItems.map((ci) => ({
    _id: ci._id,
    variant: ci.variant,
    quantity: ci.quantity,
  }));
  const skippedItems = [];

  if (!Array.isArray(incomingItems) || incomingItems.length === 0) {
    return { nextItems, skippedItems };
  }

  for (const item of incomingItems) {
    if (!item?.variantId) continue;
    const requestedQuantity = Math.max(1, Number(item.quantity) || 1);
    const variant = await findCartVariant(item.variantId);
    if (
      !variant ||
      !variant.isActive ||
      variant.product?.status !== "active" ||
      variant.stock <= 0
    ) {
      skippedItems.push({
        variantId: item.variantId.toString(),
        sku: variant?.isActive && variant.product?.status === "active" ? variant.sku : "",
        productName: variant?.product?.status === "active" ? variant.product.name : "",
        requestedQuantity,
        reason: !variant
          ? "not_found"
          : !variant.isActive || variant.product?.status !== "active"
            ? "inactive"
            : "out_of_stock",
      });
      continue;
    }

    const existingItem = nextItems.find(
      (ci) => ci.variant.toString() === item.variantId.toString()
    );

    if (existingItem) {
      const desired = existingItem.quantity + requestedQuantity;
      existingItem.quantity = Math.min(desired, Math.floor(variant.stock), 1_000_000);
    } else {
      if (nextItems.length >= MAX_CART_MERGE_ITEMS)
        throw new ApiError(409, "Your cart is full", "CART_MERGE_CAPACITY");
      const clamped = Math.min(requestedQuantity, Math.floor(variant.stock));
      if (clamped > 0) {
        nextItems.push({ variant: item.variantId, quantity: clamped });
      }
    }
  }

  return { nextItems, skippedItems };
};

// ---------------- POST /api/customers/cart/merge ----------------
// Merges guest cart items (from localStorage) into the customer's authenticated cart
export const mergeCart = async (req, res, next) => {
  try {
    const { items = [], batchId } = req.body;
    let cart = await findOrCreateCustomerCart(req.customerProfile._id, "+processedMergeBatches");
    let finalSkippedItems = [];

    for (let attempt = 0; attempt < MAX_CART_WRITE_ATTEMPTS; attempt += 1) {
      if (batchId) {
        const recorded = cart.processedMergeBatches?.find((b) => b.batchId === batchId);
        if (recorded) {
          finalSkippedItems = recorded.skippedItems || [];
          break;
        }
      }

      const { nextItems, skippedItems } = await computeMergedCartState(cart.items, items);

      // Nothing to change and no batchId to record
      if (items.length === 0 && !batchId) {
        finalSkippedItems = skippedItems;
        break;
      }

      const filter = {
        _id: cart._id,
        __v: cart.__v,
        ...(batchId ? { "processedMergeBatches.batchId": { $ne: batchId } } : {}),
      };

      const update = {
        $set: { items: nextItems },
        $inc: { __v: 1 },
        ...(batchId
          ? {
              $push: {
                processedMergeBatches: {
                  $each: [{ batchId, skippedItems }],
                  $slice: -50,
                },
              },
            }
          : {}),
      };

      const updated = await Cart.findOneAndUpdate(filter, update, { returnDocument: "after" });
      if (updated) {
        finalSkippedItems = skippedItems;
        break;
      }

      // Reload after concurrent modification or duplicate batchId race
      cart = await Cart.findById(cart._id).select("+processedMergeBatches");
      if (!cart) {
        cart = await findOrCreateCustomerCart(req.customerProfile._id, "+processedMergeBatches");
      }

      if (attempt === MAX_CART_WRITE_ATTEMPTS - 1) {
        if (batchId) {
          const recorded = cart.processedMergeBatches?.find((b) => b.batchId === batchId);
          if (recorded) {
            finalSkippedItems = recorded.skippedItems || [];
            break;
          }
        }
        throw new ApiError(409, "Cart was modified concurrently during merge; please retry");
      }
    }

    const populated = await populateCart(cart._id);
    const dataObj = populated?.toObject ? populated.toObject() : populated;

    res.status(200).json({
      success: true,
      data: {
        ...dataObj,
        skippedItems: finalSkippedItems,
      },
      skippedItems: finalSkippedItems,
    });
  } catch (err) {
    next(err);
  }
};
