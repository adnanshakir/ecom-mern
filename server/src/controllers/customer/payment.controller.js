import Shipment from "../../models/shipment.model.js";
import { config } from "../../config/config.js";
import { shipmentView } from "../../services/shipping.js";
import { withShipment } from "../../services/shipmentLifecycle.js";
import { notifyShippingCustomer } from "../../services/shippingNotifications.js";
import { withOrderImages } from "../../services/orderImages.js";
import {
  canRequestOrderCancellation,
  finalizeCancellation,
} from "../../services/orderCancellation.js";
import crypto from "crypto";
import mongoose from "mongoose";
import { effectiveReturnPolicy } from "../../services/returnPolicies.js";
import Cart from "../../models/customer/cart.model.js";
import Order from "../../models/customer/order.model.js";
import ProductVariant from "../../models/admin/productVariant.model.js";
import Product from "../../models/admin/product.model.js";
import InventoryMovement from "../../models/admin/inventoryMovement.model.js";
import ApiError from "../../utils/apiError.js";
import { cleanupLegacyOrderIndexes } from "../../config/db.js";
import {
  createRazorpayOrder,
  fetchRazorpayPayment,
  fetchOrderPayments,
} from "../../utils/razorpay.js";
import {
  REFUND_FAILED_MESSAGE,
  recoverRefundForOrder,
  refundMetadata,
} from "../../services/orderRefund.js";
import { priceCart, priceCustomerCart } from "../../services/cartPricing.js";
import { normalizeShippingAddress } from "../../utils/shippingAddress.js";
import { assertPaymentMethod, paymentEligibility } from "../../services/catalogPolicies.js";
import { checkoutEligibility } from "../../services/shippingQuotes.js";

const MAX_RECEIPT_ATTEMPTS = 5;
const FINALIZED_PAYMENT_STATUSES = ["paid", "refund_pending", "refunded"];
const razorpayOrders = {
  "payment.method": "razorpay",
  // Older orders have no mode snapshot. Their gateway IDs must still match.
  "payment.gatewayMode": { $in: [config.razorpay.mode, null] },
};
const validGatewayId = (value) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 128;
const expectedAmount = (order) => order.totalPaise ?? Math.round(order.total * 100);

class InsufficientStockAtCaptureError extends ApiError {
  constructor(message = "Insufficient stock to fulfill captured order") {
    super(409, message);
    this.name = "InsufficientStockAtCaptureError";
  }
}

const getOrderNumber = () =>
  `ORD-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;

function checkoutAddress(profile, addressId) {
  const saved = profile.addresses.id(addressId);
  if (!saved) throw new ApiError(400, "Delivery address not found");
  return normalizeShippingAddress(saved);
}

const buildGatewayResponse = (order, razorpayOrder = null) => ({
  orderId: order._id,
  keyId: config.razorpay.keyId,
  amount: razorpayOrder?.amount ?? order.totalPaise ?? Math.round(order.total * 100),
  currency: razorpayOrder?.currency || order.payment?.currency || "INR",
  razorpayOrderId: razorpayOrder?.id || order.payment?.razorpayOrderId,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitForIdempotentOrder = async (customerId, idempotencyKey) => {
  for (let attempt = 0; attempt < 15; attempt++) {
    const existing = await Order.findOne({ customer: customerId, idempotencyKey }).select(
      "+paymentTestShippingApplied"
    );
    if (!existing) return null;
    if (
      existing.codConfirmedAt ||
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

const getCheckoutQuote = (profile, { variantId, quantity }, delivery) =>
  variantId ? priceCart([{ variantId, quantity }], delivery) : priceCustomerCart(profile, delivery);

async function checkPendingExemption(order, profile) {
  if (!order.paymentTestShippingApplied) return;
  const address = order.checkoutAddressId && profile.addresses.id(order.checkoutAddressId);
  const quote =
    address &&
    config.paymentTest.enabled &&
    (await priceCustomerCart(profile, {
      address: normalizeShippingAddress(address),
      method: "prepaid",
      includeEligibility: true,
    }));
  if (!quote || quote.pricing.quoteId !== order.quoteId || !quote.pricing.canCheckout) {
    throw new ApiError(
      409,
      "Review your updated checkout before starting a new payment.",
      "QUOTE_CHANGED"
    );
  }
}

async function checkRetryEligibility(order, profile) {
  const products = await Product.find({
    _id: { $in: order.items.map(({ product }) => product).filter(Boolean) },
  })
    .select("name paymentPolicy")
    .lean();
  assertPaymentMethod(paymentEligibility(products), "prepaid");
  if (order.shippingMode && order.shippingAddress?.postalCode) {
    assertPaymentMethod(
      paymentEligibility(products, await checkoutEligibility(order.shippingAddress)),
      "prepaid"
    );
  }
  await checkPendingExemption(order, profile);
}

export const quoteCheckout = async (req, res, next) => {
  try {
    const address = req.body.addressId && checkoutAddress(req.customerProfile, req.body.addressId);
    const { items, pricing, delivery, eligibility, eligibilityReasons, deliveryError } =
      await getCheckoutQuote(
        req.customerProfile,
        req.body,
        address && {
          address,
          method: req.body.paymentMethod || "prepaid",
          includeEligibility: true,
        }
      );
    res.json({
      success: true,
      data: {
        items,
        pricing,
        delivery,
        eligibility,
        eligibilityReasons,
        deliveryError,
        ...(address && { shippingAddress: address }),
      },
    });
  } catch (error) {
    next(error);
  }
};

async function fulfillInventory(current, session) {
  const movements = [];
  for (const item of current.items) {
    if (
      item.product &&
      !(await Product.exists({ _id: item.product, status: "active" }).session(session))
    ) {
      throw new InsufficientStockAtCaptureError("A product is no longer available");
    }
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
      sku: item.sku || previous.sku,
      type: "sale",
      quantityChange: -item.quantity,
      previousStock: previous.stock,
      newStock: previous.stock - item.quantity,
      reason: `Order fulfilled for ${current.orderNumber}`,
      order: current._id,
    });
  }
  await InventoryMovement.insertMany(movements, { session });

  current.stockDeducted = true;
  current.fulfillmentRecoveryNeeded = false;

  const purchasedItems = new Map(
    current.items
      .filter((item) => item.cartItemId)
      .map((item) => [String(item.cartItemId), item.quantity])
  );
  if (purchasedItems.size) {
    const cart = await Cart.findOne({ customer: current.customer }).session(session);
    if (
      current.payment.method === "cod" &&
      [...purchasedItems].some(([id, quantity]) => cart?.items.id(id)?.quantity !== quantity)
    ) {
      throw new ApiError(
        409,
        "Cart changed before COD confirmation. Review the updated cart.",
        "QUOTE_CHANGED"
      );
    }
    if (cart) {
      for (const item of [...cart.items]) {
        const purchased = purchasedItems.get(String(item._id));
        if (!purchased || item.quantity < purchased) continue;
        if (item.quantity === purchased) item.deleteOne();
        else item.quantity -= purchased;
      }
      if (cart.isModified("items")) await cart.save({ session });
    }
  }
}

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

      await fulfillInventory(current, session);
      current.payment.status = "paid";
      current.payment.razorpayPaymentId = paymentId;
      current.payment.paidAt = paidAt;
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
    const { addressId, variantId, quantity, quoteId } = req.body;
    const cod = req.body.paymentMethod === "cod";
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
        if ((existing.payment.method === "cod") !== cod)
          throw new ApiError(409, "Checkout payment method changed");
        if (
          existing.checkoutAddressId &&
          (String(existing.checkoutAddressId) !== addressId ||
            (existing.directVariantId ? String(existing.directVariantId) : undefined) !==
              variantId ||
            (variantId && existing.items[0]?.quantity !== quantity) ||
            (quoteId && existing.quoteId !== quoteId))
        )
          throw new ApiError(409, "Checkout details changed. Start a new payment.");
        if (cod)
          return res.json({
            success: true,
            data: { orderId: existing._id, paymentMethod: "cod", total: existing.total },
          });
        if (FINALIZED_PAYMENT_STATUSES.includes(existing.payment?.status)) {
          throw new ApiError(409, "Payment has already been completed for this checkout");
        }
        await checkRetryEligibility(existing, req.customerProfile);
        return res.status(200).json({
          success: true,
          data: buildGatewayResponse(existing),
        });
      }
    }

    const address = checkoutAddress(req.customerProfile, addressId);
    const quote = await getCheckoutQuote(
      req.customerProfile,
      { variantId, quantity },
      { address, method: cod ? "cod" : "prepaid" }
    );
    assertPaymentMethod({ reasons: quote.eligibilityReasons }, cod ? "cod" : "prepaid");
    if (quoteId && quoteId !== quote.pricing.quoteId) {
      throw new ApiError(
        409,
        "Prices, availability, or the delivery address changed. Review your updated checkout.",
        "QUOTE_CHANGED"
      );
    }
    if (!quote.items.length) throw new ApiError(400, "Your cart is empty");
    if (!quote.pricing.canCheckout)
      throw new ApiError(400, "Some items are unavailable in the requested quantities");
    const items = quote.items.map((item) => ({
      cartItemId: item._id,
      product: item.variant.product._id,
      variantId: item.variantId,
      name: item.variant.product.name,
      sku: item.variant.sku,
      hsnCode: item.variant.hsnCode,
      gstRate: item.variant.gstRate,
      image: item.variant.images[0]?.url || item.variant.product.images[0]?.url || "",
      variant: item.variant.options?.map(({ name, value }) => `${name}: ${value}`).join(", ") || "",
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      unitPricePaise: Math.round(item.unitPrice * 100),
      returnPolicy: effectiveReturnPolicy(item.variant.product.returnPolicy),
    }));
    const { subtotal, shipping, total, totalPaise } = quote.pricing;
    if (!Number.isSafeInteger(totalPaise) || totalPaise < 100) {
      throw new ApiError(400, "Checkout amount is outside the supported payment range");
    }

    let order = null;
    for (let attempt = 0; attempt < MAX_RECEIPT_ATTEMPTS; attempt++) {
      try {
        const orderData = {
          orderNumber: getOrderNumber(),
          ...(idempotencyKey ? { idempotencyKey } : {}),
          checkoutAddressId: addressId,
          directVariantId: variantId,
          quoteId: quote.pricing.quoteId,
          paymentTestShippingApplied: quote.paymentTestShippingApplied,
          customer: req.customerProfile._id,
          items,
          shippingAddress: address,
          subtotal,
          shipping,
          shippingPaise: quote.pricing.shippingPaise,
          codFeePaise: quote.pricing.codFeePaise,
          listSubtotalPaise: quote.pricing.listSubtotalPaise,
          productDiscountPaise: quote.pricing.discountPaise,
          totalPaise,
          total,
          codConfirmedAt: cod ? new Date() : undefined,
          shippingMode: config.shipping.mode,
          shippingPackage: quote.delivery.parcel,
          shippingOption: quote.delivery.options[0],
          payment: {
            method: cod ? "cod" : "razorpay",
            gatewayMode: cod ? undefined : config.razorpay.mode,
            status: "pending",
            currency: "INR",
          },
          stockDeducted: false,
        };
        if (cod) {
          order = await mongoose.connection.transaction(async (session) => {
            const [current] = await Order.create([orderData], { session });
            await fulfillInventory(current, session);
            await current.save({ session });
            return current;
          });
          return res.status(201).json({
            success: true,
            data: { orderId: order._id, paymentMethod: "cod", total: order.total },
          });
        }
        order = await Order.create(orderData);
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
              if (
                (existing.payment.method === "cod") !== cod ||
                existing.quoteId !== quote.pricing.quoteId ||
                String(existing.checkoutAddressId) !== addressId ||
                String(existing.directVariantId || "") !== (variantId || "")
              ) {
                throw new ApiError(409, "Checkout details changed. Start a new payment.");
              }
              if (cod)
                return res.json({
                  success: true,
                  data: { orderId: existing._id, paymentMethod: "cod", total: existing.total },
                });
              if (FINALIZED_PAYMENT_STATUSES.includes(existing.payment?.status)) {
                throw new ApiError(409, "Payment has already been completed for this checkout");
              }
              await checkRetryEligibility(existing, req.customerProfile);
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
      const razorpayOrder = await createRazorpayOrder(totalPaise, order.orderNumber);
      if (
        !validGatewayId(razorpayOrder?.id) ||
        razorpayOrder.amount !== totalPaise ||
        razorpayOrder.currency !== "INR"
      ) {
        throw new ApiError(502, "Payment gateway returned an unexpected order");
      }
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

const paymentMatchesOrder = (order, payment) =>
  payment?.order_id === order.payment.razorpayOrderId &&
  payment.amount === expectedAmount(order) &&
  payment.currency === (order.payment.currency || "INR");

const evaluateCapturedPayment = async (order, paymentId) => {
  const payment = await fetchRazorpayPayment(paymentId);
  if (payment?.id !== paymentId || !paymentMatchesOrder(order, payment)) {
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

async function recordUncapturedPayment(order, paymentId, status) {
  const result = await Order.updateOne(
    { _id: order._id, "payment.status": { $nin: FINALIZED_PAYMENT_STATUSES } },
    {
      $set: {
        "payment.status": status,
        "payment.razorpayPaymentId": paymentId,
      },
    }
  );
  if (result.matchedCount) return status;
  const latest = await Order.findById(order._id).select("payment.status").lean();
  return latest?.payment?.status ?? status;
}

function assertFinalizedPaymentMatches(order, paymentId) {
  if (
    FINALIZED_PAYMENT_STATUSES.includes(order.payment.status) &&
    order.payment.razorpayPaymentId !== paymentId
  ) {
    throw new ApiError(400, "Payment details do not match order");
  }
}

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
      ...razorpayOrders,
      customer: req.customerProfile._id,
      "payment.razorpayOrderId": razorpayOrderId,
    });
    if (!order) throw new ApiError(404, "Payment order not found");

    const secret = config.razorpay.keySecret;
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

    assertFinalizedPaymentMatches(order, paymentId);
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

    const { gatewayState, paidAt } = await evaluateCapturedPayment(order, paymentId);
    if (gatewayState === "mismatch") {
      throw new ApiError(400, "Payment details do not match order");
    }
    if (gatewayState !== "captured") {
      const status = await recordUncapturedPayment(order, paymentId, gatewayState);
      return res.json({ success: true, data: { status, orderId: order._id } });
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
      ...razorpayOrders,
      customer: req.customerProfile._id,
      "payment.razorpayOrderId": razorpayOrderId,
    });
    if (!order) throw new ApiError(404, "Payment order not found");
    assertFinalizedPaymentMatches(order, razorpayPaymentId);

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

    const { gatewayState, paidAt } = await evaluateCapturedPayment(order, razorpayPaymentId);
    if (gatewayState === "mismatch")
      return res.json({ success: true, data: { status: "failed", orderId: order._id } });
    if (gatewayState !== "captured") {
      const status = await recordUncapturedPayment(order, razorpayPaymentId, gatewayState);
      return res.json({ success: true, data: { status, orderId: order._id } });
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

const publicOrderFields =
  "orderNumber items.product items.variantId items.sku items.name items.variant items.image items.quantity items.unitPrice shippingAddress subtotal shipping shippingPaise codFeePaise listSubtotalPaise productDiscountPaise discount tax total totalPaise payment.method payment.status payment.currency payment.paidAt payment.refundStatus payment.refundAmountPaise payment.refundedAt codConfirmedAt orderStatus shippingCancellationRequested shippingOption.estimatedDelivery createdAt";
export async function retryPayment(req, res) {
  const order = await Order.findOne({
    _id: req.params.id,
    customer: req.customerProfile._id,
  }).select("+paymentTestShippingApplied");
  if (!order) throw new ApiError(404, "Order not found");
  if (
    order.payment.method !== "razorpay" ||
    (order.payment.gatewayMode && order.payment.gatewayMode !== config.razorpay.mode)
  )
    throw new ApiError(409, "This payment cannot be retried");

  const { status, refundStatus } = order.payment;
  if (status === "refunded" || refundStatus === "processed")
    throw new ApiError(
      409,
      "This order was refunded. Start a new checkout.",
      "PAYMENT_ATTEMPT_CLOSED"
    );
  if (
    status === "refund_pending" ||
    ["pending", "processing"].includes(refundStatus) ||
    (order.orderStatus === "cancelled" && status === "paid")
  )
    throw new ApiError(409, "Payment confirmation pending");
  if (order.orderStatus === "cancelled")
    throw new ApiError(
      409,
      "This order was cancelled. Start a new checkout.",
      "PAYMENT_ATTEMPT_CLOSED"
    );
  if (!order.payment.razorpayOrderId || !["pending", "failed", "paid"].includes(status))
    throw new ApiError(409, "This payment cannot be retried");
  if (order.payment.status === "paid") return res.json({ success: true, data: { status: "paid" } });
  const attempts = await fetchOrderPayments(order.payment.razorpayOrderId);
  if (!Array.isArray(attempts?.items))
    throw new ApiError(502, "Could not confirm payment attempts");
  const captured = attempts.items.find((p) => p.status === "captured");
  if (captured) {
    const { gatewayState, paidAt } = await evaluateCapturedPayment(order, captured.id);
    if (gatewayState !== "captured") throw new ApiError(409, "Payment confirmation pending");
    const completed = await markOrderPaid(order, captured.id, paidAt);
    return res.json({ success: true, data: { status: completed.payment.status } });
  }
  if (attempts.items.some((p) => p.status !== "failed"))
    throw new ApiError(409, "Payment confirmation pending");
  await checkRetryEligibility(order, req.customerProfile);
  return res.json({ success: true, data: buildGatewayResponse(order) });
}
export async function customerOrderDetail(req, res) {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) throw new ApiError(404, "Order not found");
  const order = await Order.findOne({ _id: req.params.id, customer: req.customerProfile._id })
    .select(publicOrderFields)
    .lean();
  if (!order) throw new ApiError(404, "Order not found");
  const [shipment, [enriched]] = await Promise.all([
    Shipment.findOne({ _id: order._id, mode: config.shipping.mode }).lean(),
    withOrderImages([order]),
  ]);
  res.json({
    success: true,
    data: {
      ...withShipment(enriched, shipment),
      cancellationEligible: canRequestOrderCancellation(order, shipment),
      postDeliveryReturns: config.returns.enabled && order.orderStatus === "delivered",
      shipment: shipment ? shipmentView(shipment, false, false) : null,
    },
  });
}
export const getCustomerOrders = async (req, res, next) => {
  try {
    const orders = await Order.find({
      customer: req.customerProfile._id,
      $or: [
        { "payment.status": { $in: FINALIZED_PAYMENT_STATUSES } },
        { codConfirmedAt: { $type: "date" } },
        ...(req.query.includeAttempts === "1"
          ? [
              {
                "payment.razorpayOrderId": { $type: "string" },
                "payment.status": { $in: ["failed", "pending"] },
              },
            ]
          : []),
      ],
    })
      .sort({ createdAt: -1 })
      .select(publicOrderFields)
      .lean();
    const [shipments, enriched] = await Promise.all([
      Shipment.find({
        _id: { $in: orders.map((o) => o._id) },
        mode: config.shipping.mode,
      })
        .select("status resolutionStatus codCollection.status cancellationConflict")
        .lean(),
      withOrderImages(orders),
    ]);
    const byId = new Map(shipments.map((shipment) => [String(shipment._id), shipment]));
    const data = enriched.map((order) => ({
      ...withShipment(order, byId.get(String(order._id))),
      shippingStatus: byId.get(String(order._id))?.status || "pending",
      postDeliveryReturns: config.returns.enabled && order.orderStatus === "delivered",
      items: order.items.map((item) => ({
        ...item,
        lineTotal: Math.round(item.unitPrice * item.quantity * 100) / 100,
      })),
    }));
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const handleRazorpayWebhook = async (req, res, next) => {
  try {
    const { webhookSecret } = config.razorpay;
    if (!webhookSecret) throw new ApiError(503, "Webhook is unavailable");
    const signature = req.get("X-Razorpay-Signature");
    if (!Buffer.isBuffer(req.body) || !/^[a-f\d]{64}$/i.test(signature ?? "")) {
      throw new ApiError(400, "Invalid webhook signature");
    }
    const expected = crypto.createHmac("sha256", webhookSecret).update(req.body).digest();
    if (!crypto.timingSafeEqual(expected, Buffer.from(signature, "hex"))) {
      throw new ApiError(400, "Invalid webhook signature");
    }
    let event;
    try {
      event = JSON.parse(req.body.toString("utf8"));
    } catch {
      throw new ApiError(400, "Invalid webhook body");
    }
    if (!event || typeof event !== "object") throw new ApiError(400, "Invalid webhook body");
    const receipt = crypto
      .createHash("sha256")
      .update(req.get("x-razorpay-event-id") || req.body)
      .digest("hex");
    const receipts = mongoose.connection.collection("paymentWebhookReceipts");
    if (await receipts.findOne({ _id: receipt })) return res.sendStatus(204);
    if (["payment.failed", "payment.captured", "order.paid"].includes(event.event)) {
      const payment = event.payload?.payment?.entity;
      const eventOrderId = event.payload?.order?.entity?.id;
      if (
        !validGatewayId(payment?.order_id) ||
        !validGatewayId(payment.id) ||
        (eventOrderId && eventOrderId !== payment.order_id)
      )
        return res.sendStatus(204);

      const order = await Order.findOne({
        ...razorpayOrders,
        "payment.razorpayOrderId": payment.order_id,
      });
      if (!order) return res.sendStatus(204);
      if (!FINALIZED_PAYMENT_STATUSES.includes(order.payment.status)) {
        if (event.event === "payment.failed") {
          if (payment.status !== "failed" || !paymentMatchesOrder(order, payment))
            return res.sendStatus(204);
          await recordUncapturedPayment(order, payment.id, "failed");
        } else {
          const { gatewayState, paidAt } = await evaluateCapturedPayment(order, payment.id);
          if (gatewayState === "mismatch") return res.sendStatus(204);
          if (gatewayState !== "captured")
            throw new ApiError(502, "Capture could not be confirmed");
          await markOrderPaid(order, payment.id, paidAt);
        }
      }
    } else if (["refund.processed", "refund.failed"].includes(event.event)) {
      const refund = event.payload?.refund?.entity;
      if (
        !validGatewayId(refund?.id) ||
        !validGatewayId(refund.payment_id) ||
        event.event !== "refund." + refund.status
      )
        return res.sendStatus(204);
      const order = await Order.findOne({
        ...razorpayOrders,
        "payment.razorpayPaymentId": refund.payment_id,
        "payment.paidAt": { $type: "date" },
      });
      if (!order || refund.amount !== expectedAmount(order)) return res.sendStatus(204);
      if (!order.payment.refundId && ["processing", "pending"].includes(order.payment.refundStatus))
        throw new ApiError(503, "Refund reference is being recorded");

      if (order.payment.refundId !== refund.id) return res.sendStatus(204);
      const processed = refund.status === "processed";
      const updated = await Order.updateOne(
        {
          _id: order._id,
          "payment.refundId": refund.id,
          "payment.refundStatus": { $ne: "processed" },
        },
        {
          $set: {
            ...refundMetadata(refund),
            "payment.refundStatus": refund.status,
            "payment.refundError": processed ? "" : REFUND_FAILED_MESSAGE,
            ...(processed && {
              "payment.status": "refunded",
              "payment.refundedAt": new Date(),
              "payment.refundClaimedAt": null,
              fulfillmentRecoveryNeeded:
                !order.returnRefundApprovedAt && order.orderStatus !== "cancelled",
            }),
          },
        }
      );
      if (processed && order.returnRefundApprovedAt) {
        if (updated.modifiedCount) {
          notifyShippingCustomer(order, "refund_completed");
        } else {
          const recovered = await Order.updateOne(
            {
              _id: order._id,
              returnRefundApprovedAt: { $type: "date" },
              "payment.refundId": refund.id,
              "payment.razorpayPaymentId": refund.payment_id,
              "payment.refundStatus": "processed",
              "payment.status": "refunded",
              fulfillmentRecoveryNeeded: true,
            },
            { $set: { fulfillmentRecoveryNeeded: false } }
          );
          if (recovered.modifiedCount) notifyShippingCustomer(order, "refund_completed");
        }
      } else if (processed && order.orderStatus !== "cancelled")
        await finalizeCancellation(order._id);
    } else {
      return res.sendStatus(204);
    }
    await receipts
      .updateOne({ _id: receipt }, { $setOnInsert: { receivedAt: new Date() } }, { upsert: true })
      .catch((error) => {
        if (error.code !== 11000) throw error;
      });
    res.sendStatus(204);
  } catch (error) {
    next(error);
  }
};
