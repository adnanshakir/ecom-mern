import crypto from "crypto";
import mongoose from "mongoose";
import Cart from "../../models/customer/cart.model.js";
import Order from "../../models/customer/order.model.js";
import ProductVariant from "../../models/admin/productVariant.model.js";
import InventoryMovement from "../../models/admin/inventoryMovement.model.js";
import ApiError from "../../utils/apiError.js";
import { cleanupLegacyOrderIndexes } from "../../config/db.js";
import {
  createRazorpayOrder,
  createRazorpayRefund,
  fetchRazorpayPayment,
  getMatchingRazorpayRefund,
} from "../../utils/razorpay.js";

const SHIPPING = 100;
const MAX_RECEIPT_ATTEMPTS = 5;
const REFUND_CLAIM_LEASE_MS = 120_000;
const FINALIZED_PAYMENT_STATUSES = ["paid", "refund_pending", "refunded"];
const validGatewayId = (value) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 128;

class InsufficientStockAtCaptureError extends Error {
  constructor(message = "Insufficient stock to fulfill captured order") {
    super(message);
    this.name = "InsufficientStockAtCaptureError";
  }
}

const getOrderNumber = () =>
  `ORD-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;

const getCustomerName = (customer) => customer?.name || customer?.fullName || "";

const buildGatewayResponse = (order, razorpayOrder = null) => ({
  orderId: order._id,
  keyId: process.env.RAZORPAY_KEY_ID,
  amount: razorpayOrder?.amount ?? Math.round(order.total * 100),
  currency: razorpayOrder?.currency || order.payment?.currency || "INR",
  razorpayOrderId: razorpayOrder?.id || order.payment?.razorpayOrderId,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitForIdempotentOrder = async (customerId, idempotencyKey) => {
  for (let attempt = 0; attempt < 15; attempt++) {
    const existing = await Order.findOne({ customer: customerId, idempotencyKey });
    if (!existing) return null;
    if (
      existing.payment?.razorpayOrderId ||
      FINALIZED_PAYMENT_STATUSES.includes(existing.payment?.status)
    ) {
      return existing;
    }
    await sleep(100);
  }
  const latest = await Order.findOne({ customer: customerId, idempotencyKey });
  if (latest && !latest.payment?.razorpayOrderId) {
    throw new ApiError(409, "Checkout is already in progress. Please retry in a moment.");
  }
  return latest;
};

const getCheckoutItems = async (customerId, checkoutItem) => {
  const ids = checkoutItem
    ? [{ variant: checkoutItem.variantId, quantity: checkoutItem.quantity }]
    : (await Cart.findOne({ customer: customerId }))?.items || [];
  if (!ids.length) throw new ApiError(400, "Your cart is empty");

  const items = [];
  for (const requested of ids) {
    if (!mongoose.isObjectIdOrHexString(requested.variant))
      throw new ApiError(400, "Invalid product variant");
    const variant = await ProductVariant.findById(requested.variant).populate(
      "product",
      "name images status"
    );
    if (!variant?.isActive || variant.product?.status !== "active")
      throw new ApiError(400, "A product in your cart is no longer available");
    if (
      !Number.isInteger(requested.quantity) ||
      requested.quantity < 1 ||
      requested.quantity > variant.stock
    ) {
      throw new ApiError(400, `${variant.product?.name || "Product"} has insufficient stock`);
    }
    const unitPrice = variant.salePrice ?? variant.price;
    items.push({
      product: variant.product?._id,
      variantId: variant._id,
      name: variant.product?.name || "Item",
      image: variant.images?.[0]?.url || variant.product?.images?.[0]?.url || "",
      variant: variant.options?.map((option) => `${option.name}: ${option.value}`).join(", ") || "",
      quantity: requested.quantity,
      unitPrice,
    });
  }
  return items;
};

/**
 * Attempt automatic Razorpay refund for a captured payment that could not be fulfilled
 * due to post-checkout stock changes. Persists outcome durably so failed refund calls
 * remain in `refund_pending` and can be retried via reconciliation.
 */
const recoverRefundForOrder = async (order, reason = "insufficient_stock_after_payment") => {
  if (!order?.payment?.razorpayPaymentId) return order;
  if (order.payment?.status === "refunded" && order.payment?.refundStatus === "processed") {
    return order;
  }

  // Atomically claim eligible refund_pending order before calling Razorpay
  const claimedAt = new Date();
  const claimed = await Order.findOneAndUpdate(
    {
      _id: order._id,
      "payment.status": "refund_pending",
      $or: [
        { "payment.refundStatus": { $in: ["none", "pending", "failed", null] } },
        {
          "payment.refundStatus": "processing",
          "payment.refundClaimedAt": {
            $lte: new Date(claimedAt.getTime() - REFUND_CLAIM_LEASE_MS),
          },
        },
      ],
    },
    {
      $set: {
        "payment.refundStatus": "processing",
        "payment.refundClaimedAt": claimedAt,
      },
    },
    { returnDocument: "after" }
  );
  if (!claimed) {
    return (await Order.findById(order._id)) || order;
  }

  try {
    const paymentId = claimed.payment.razorpayPaymentId;
    const amount = Math.round(claimed.total * 100);
    const refund = claimed.payment.refundId
      ? await getMatchingRazorpayRefund(paymentId, amount, claimed.payment.refundId)
      : await createRazorpayRefund(paymentId, amount, {
          orderId: String(claimed._id),
          orderNumber: claimed.orderNumber,
          reason,
        });
    const processed = refund.status === "processed";
    const updated = await Order.findOneAndUpdate(
      {
        _id: claimed._id,
        "payment.status": "refund_pending",
        "payment.refundStatus": "processing",
        "payment.refundClaimedAt": claimedAt,
      },
      {
        $set: {
          "payment.status": processed ? "refunded" : "refund_pending",
          "payment.refundId": refund.id,
          "payment.refundStatus": refund.status,
          "payment.refundedAt": processed ? new Date() : null,
          "payment.refundError": "",
          "payment.refundClaimedAt": null,
          orderStatus: "cancelled",
          fulfillmentRecoveryNeeded: !processed,
        },
      },
      { returnDocument: "after" }
    );
    return updated || (await Order.findById(claimed._id)) || claimed;
  } catch (refundError) {
    const updated = await Order.findOneAndUpdate(
      {
        _id: claimed._id,
        "payment.status": "refund_pending",
        "payment.refundStatus": "processing",
        "payment.refundClaimedAt": claimedAt,
      },
      {
        $set: {
          "payment.refundStatus": "failed",
          "payment.refundError": refundError.message || "Refund initiation failed",
          "payment.refundClaimedAt": null,
          fulfillmentRecoveryNeeded: true,
        },
      },
      { returnDocument: "after" }
    );
    return updated || (await Order.findById(claimed._id)) || claimed;
  }
};

/**
 * Mark an order as paid after capture confirmation and deduct variant stock atomically.
 * Note: Stock is NOT reserved when creating the checkout order, so if stock drops before
 * payment capture completes, the stock transaction aborts cleanly without partial deductions,
 * the captured payment is durably recorded (never left `pending`), and automatic refund/recovery runs.
 */
const markOrderPaid = async (order, paymentId, paidAt = new Date()) => {
  if (order.payment?.status === "paid") return order;
  if (order.payment?.status === "refund_pending") {
    return recoverRefundForOrder(order);
  }
  if (order.payment?.status === "refunded") return order;

  try {
    const completed = await mongoose.connection.transaction(async (session) => {
      const current = await Order.findById(order._id).session(session);
      if (!current) throw new ApiError(404, "Payment order not found");
      if (FINALIZED_PAYMENT_STATUSES.includes(current.payment.status)) return current;

      const movements = [];
      for (const item of current.items) {
        const previous = await ProductVariant.findOneAndUpdate(
          { _id: item.variantId, isActive: true, stock: { $gte: item.quantity } },
          { $inc: { stock: -item.quantity } },
          { session, returnDocument: "before" }
        );
        if (!previous) {
          throw new InsufficientStockAtCaptureError(
            `Insufficient stock for ${item.name || "item"} when completing captured payment`
          );
        }
        movements.push({
          variant: previous._id,
          product: previous.product,
          type: "sale",
          quantityChange: -item.quantity,
          previousStock: previous.stock,
          newStock: previous.stock - item.quantity,
          reason: `Payment captured for ${current.orderNumber}`,
          order: current._id,
        });
      }
      await InventoryMovement.insertMany(movements, { session });

      current.payment.status = "paid";
      current.payment.razorpayPaymentId = paymentId;
      current.payment.paidAt = paidAt;
      current.stockDeducted = true;
      current.fulfillmentRecoveryNeeded = false;
      await current.save({ session });
      return current;
    });
    return completed.payment.status === "refund_pending"
      ? recoverRefundForOrder(completed)
      : completed;
  } catch (error) {
    if (error instanceof InsufficientStockAtCaptureError) {
      const recorded = await Order.findOneAndUpdate(
        { _id: order._id, "payment.status": { $nin: FINALIZED_PAYMENT_STATUSES } },
        {
          $set: {
            "payment.status": "refund_pending",
            "payment.razorpayPaymentId": paymentId,
            "payment.paidAt": paidAt,
            "payment.refundStatus": "pending",
            orderStatus: "cancelled",
            stockDeducted: false,
            fulfillmentRecoveryNeeded: true,
            fulfillmentFailureReason: error.message,
          },
        },
        { returnDocument: "after" }
      );
      const target = recorded || (await Order.findById(order._id));
      if (target?.payment?.status === "refund_pending") {
        return recoverRefundForOrder(target);
      }
      return target;
    }
    throw error;
  }
};

export const createPaymentOrder = async (req, res, next) => {
  try {
    const rawKey = req.get("Idempotency-Key") ?? req.body?.idempotencyKey;
    let idempotencyKey;
    if (rawKey !== undefined && rawKey !== null) {
      if (typeof rawKey !== "string" || !rawKey.trim() || rawKey.trim().length > 128) {
        throw new ApiError(400, "Invalid idempotency key");
      }
      idempotencyKey = rawKey.trim();
    }

    if (idempotencyKey) {
      const existing = await waitForIdempotentOrder(req.customerProfile._id, idempotencyKey);
      if (existing) {
        if (FINALIZED_PAYMENT_STATUSES.includes(existing.payment?.status)) {
          throw new ApiError(409, "Payment has already been completed for this checkout");
        }
        return res.status(200).json({
          success: true,
          data: buildGatewayResponse(existing),
        });
      }
    }

    const { addressId, variantId, quantity } = req.body || {};
    const address = typeof addressId === "string" && req.customerProfile.addresses.id(addressId);
    if (!address) throw new ApiError(400, "Delivery address not found");
    const items = await getCheckoutItems(
      req.customerProfile._id,
      variantId === undefined ? null : { variantId, quantity }
    );
    const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);

    let order = null;
    for (let attempt = 0; attempt < MAX_RECEIPT_ATTEMPTS; attempt++) {
      try {
        order = await Order.create({
          orderNumber: getOrderNumber(),
          ...(idempotencyKey ? { idempotencyKey } : {}),
          customer: req.customerProfile._id,
          items,
          shippingAddress: {
            ...address.toObject(),
            fullName: address.fullName?.trim() || getCustomerName(req.customer),
          },
          subtotal,
          shipping: SHIPPING,
          total: subtotal + SHIPPING,
          payment: { method: "razorpay", status: "pending", currency: "INR" },
          stockDeducted: false,
        });
        break;
      } catch (err) {
        if (err?.code === 11000) {
          const dupKeys = Object.keys(err?.keyPattern || {});
          const isLegacyRazorpayIndexConflict =
            dupKeys.includes("razorpayOrderId") ||
            String(err?.message).includes("index: razorpayOrderId_1");
          if (isLegacyRazorpayIndexConflict) {
            await cleanupLegacyOrderIndexes();
            continue;
          }

          const isIdempotencyConflict =
            Boolean(idempotencyKey) &&
            (dupKeys.includes("idempotencyKey") || String(err?.message).includes("idempotencyKey"));
          if (isIdempotencyConflict) {
            const existing = await waitForIdempotentOrder(req.customerProfile._id, idempotencyKey);
            if (existing) {
              if (FINALIZED_PAYMENT_STATUSES.includes(existing.payment?.status)) {
                throw new ApiError(409, "Payment has already been completed for this checkout");
              }
              return res.status(200).json({
                success: true,
                data: buildGatewayResponse(existing),
              });
            }
            continue;
          }

          const isReceiptConflict =
            dupKeys.includes("orderNumber") || String(err?.message).includes("orderNumber");
          if (isReceiptConflict) {
            continue;
          }
        }
        throw err;
      }
    }

    if (!order) {
      throw new ApiError(500, "Unable to generate a unique order number. Please try again.");
    }

    try {
      const razorpayOrder = await createRazorpayOrder(
        Math.round(order.total * 100),
        order.orderNumber
      );
      order.payment.razorpayOrderId = razorpayOrder.id;
      if (razorpayOrder.currency) order.payment.currency = razorpayOrder.currency;
      await order.save();
      res.status(201).json({
        success: true,
        data: buildGatewayResponse(order, razorpayOrder),
      });
    } catch (error) {
      await Order.deleteOne({ _id: order._id, "payment.razorpayOrderId": { $exists: false } });
      throw error;
    }
  } catch (error) {
    next(error);
  }
};

const evaluateCapturedPayment = async (order, razorpayOrderId, paymentId) => {
  const payment = await fetchRazorpayPayment(paymentId);
  const expectedAmount = Math.round(order.total * 100);

  if (
    payment?.id !== paymentId ||
    payment.order_id !== razorpayOrderId ||
    payment.amount !== expectedAmount ||
    payment.currency !== (order.payment.currency || "INR")
  ) {
    return { gatewayState: "mismatch", payment };
  }

  if (payment.status === "failed") {
    return { gatewayState: "failed", payment };
  }

  if (payment.status !== "captured") {
    return { gatewayState: "pending", payment };
  }

  const paidAt = payment.captured_at ? new Date(payment.captured_at * 1000) : new Date();
  return { gatewayState: "captured", payment, paidAt };
};

export const verifyPayment = async (req, res, next) => {
  try {
    const {
      razorpay_order_id: razorpayOrderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature,
    } = req.body || {};
    if (!validGatewayId(razorpayOrderId) || !validGatewayId(paymentId)) {
      throw new ApiError(400, "Payment verification details are required");
    }

    const order = await Order.findOne({
      customer: req.customerProfile._id,
      "payment.razorpayOrderId": razorpayOrderId,
    });
    if (!order) throw new ApiError(404, "Payment order not found");

    if (order.payment.status === "paid" || order.payment.status === "refunded") {
      return res.json({
        success: true,
        data: { status: order.payment.status, orderId: order._id },
      });
    }
    if (order.payment.status === "refund_pending") {
      const recovered = await recoverRefundForOrder(order);
      return res.json({
        success: true,
        data: { status: recovered.payment.status, orderId: recovered._id },
      });
    }

    const secret = process.env.RAZORPAY_KEY_SECRET;
    if (!secret) throw new ApiError(503, "Payment gateway is not configured");
    if (typeof signature !== "string" || !/^[0-9a-f]{64}$/i.test(signature)) {
      throw new ApiError(400, "Invalid payment signature");
    }
    const expected = crypto
      .createHmac("sha256", secret)
      .update(`${order.payment.razorpayOrderId}|${paymentId}`)
      .digest("hex");
    const expectedBuffer = Buffer.from(expected, "hex");
    const actualBuffer = Buffer.from(signature, "hex");
    if (
      expectedBuffer.length !== actualBuffer.length ||
      !crypto.timingSafeEqual(expectedBuffer, actualBuffer)
    ) {
      throw new ApiError(400, "Invalid payment signature");
    }

    const { gatewayState, paidAt } = await evaluateCapturedPayment(
      order,
      razorpayOrderId,
      paymentId
    );
    if (gatewayState === "mismatch") {
      throw new ApiError(400, "Payment details do not match order");
    }
    if (gatewayState === "failed") {
      await Order.updateOne(
        { _id: order._id, "payment.status": { $nin: FINALIZED_PAYMENT_STATUSES } },
        { $set: { "payment.status": "failed", "payment.razorpayPaymentId": paymentId } }
      );
      return res.json({ success: true, data: { status: "failed", orderId: order._id } });
    }
    if (gatewayState !== "captured") {
      await Order.updateOne(
        { _id: order._id, "payment.status": { $nin: FINALIZED_PAYMENT_STATUSES } },
        { $set: { "payment.status": "pending", "payment.razorpayPaymentId": paymentId } }
      );
      return res.json({ success: true, data: { status: "pending", orderId: order._id } });
    }

    const completed = await markOrderPaid(order, paymentId, paidAt);
    return res.json({
      success: true,
      data: {
        status: completed.payment.status,
        orderId: completed._id,
        ...(completed.payment.refundId ? { refundId: completed.payment.refundId } : {}),
      },
      ...(completed.payment.status === "refunded"
        ? { message: "Item went out of stock after checkout; your payment has been refunded." }
        : completed.payment.status === "refund_pending"
          ? { message: "Item went out of stock after checkout; refund initiation is in progress." }
          : {}),
    });
  } catch (error) {
    next(error);
  }
};

export const reconcilePayment = async (req, res, next) => {
  try {
    const { razorpayOrderId, razorpayPaymentId } = req.body || {};
    if (!validGatewayId(razorpayOrderId) || !validGatewayId(razorpayPaymentId)) {
      throw new ApiError(400, "Payment reconciliation details are required");
    }

    const order = await Order.findOne({
      customer: req.customerProfile._id,
      "payment.razorpayOrderId": razorpayOrderId,
    });
    if (!order) throw new ApiError(404, "Payment order not found");

    if (order.payment.status === "paid" || order.payment.status === "refunded") {
      return res.json({
        success: true,
        data: { status: order.payment.status, orderId: order._id },
      });
    }
    if (order.payment.status === "refund_pending") {
      const recovered = await recoverRefundForOrder(order);
      return res.json({
        success: true,
        data: { status: recovered.payment.status, orderId: recovered._id },
      });
    }

    const { gatewayState, paidAt } = await evaluateCapturedPayment(
      order,
      razorpayOrderId,
      razorpayPaymentId
    );
    if (gatewayState === "mismatch" || gatewayState === "failed") {
      if (gatewayState === "failed") {
        await Order.updateOne(
          { _id: order._id, "payment.status": { $nin: FINALIZED_PAYMENT_STATUSES } },
          { $set: { "payment.status": "failed", "payment.razorpayPaymentId": razorpayPaymentId } }
        );
      }
      return res.json({ success: true, data: { status: "failed", orderId: order._id } });
    }
    if (gatewayState !== "captured") {
      await Order.updateOne(
        { _id: order._id, "payment.status": { $nin: FINALIZED_PAYMENT_STATUSES } },
        { $set: { "payment.status": "pending", "payment.razorpayPaymentId": razorpayPaymentId } }
      );
      return res.json({ success: true, data: { status: "pending", orderId: order._id } });
    }

    const completed = await markOrderPaid(order, razorpayPaymentId, paidAt);
    return res.json({
      success: true,
      data: {
        status: completed.payment.status,
        orderId: completed._id,
        ...(completed.payment.refundId ? { refundId: completed.payment.refundId } : {}),
      },
      ...(completed.payment.status === "refunded"
        ? { message: "Item went out of stock after checkout; your payment has been refunded." }
        : completed.payment.status === "refund_pending"
          ? { message: "Item went out of stock after checkout; refund initiation is in progress." }
          : {}),
    });
  } catch (error) {
    next(error);
  }
};

export const getCustomerOrders = async (req, res, next) => {
  try {
    const orders = await Order.find({
      customer: req.customerProfile._id,
      "payment.status": { $in: FINALIZED_PAYMENT_STATUSES },
    }).sort({ createdAt: -1 });
    res.json({ success: true, data: orders });
  } catch (error) {
    next(error);
  }
};
