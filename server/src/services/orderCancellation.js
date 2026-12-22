import mongoose from "mongoose";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import ApiError from "../utils/apiError.js";
import { adjustStock } from "../utils/inventory.js";
import { notifyShippingCustomer } from "./shippingNotifications.js";
import { config } from "../config/config.js";
import { cancelShipment } from "./shipping.js";
import { beforePickup } from "./shipmentLifecycle.js";
import {
  recoverRefundForOrder,
  REFUND_FAILED_MESSAGE,
  refundMetadata,
  resolveOrderRefund,
} from "./orderRefund.js";

const REFUND_CLAIM_LEASE_MS = Number(process.env.REFUND_CLAIM_LEASE_MS) || 120_000;

const refundClaimFilter = (orderId, claimedAt) => ({
  _id: orderId,
  "payment.refundStatus": "pending",
  "payment.refundClaimedAt": claimedAt,
});

const recordRefund = async (order, refund, claimedAt) => {
  const processed = refund.status === "processed";
  const refundedAt = processed ? new Date() : null;
  const result = await Order.updateOne(refundClaimFilter(order._id, claimedAt), {
    $set: {
      "payment.status": processed ? "refunded" : "refund_pending",
      ...refundMetadata(refund),
      "payment.refundStatus": refund.status,
      "payment.refundedAt": refundedAt,
      "payment.refundError": refund.status === "failed" ? REFUND_FAILED_MESSAGE : "",
      "payment.refundClaimedAt": null,
      fulfillmentRecoveryNeeded: true,
    },
  });
  if (!result.matchedCount)
    throw new ApiError(409, "Refund is being reconciled by another request");
  if (refund.status === "failed") throw new ApiError(409, REFUND_FAILED_MESSAGE);
  if (!processed) {
    throw new ApiError(409, "Refund is pending at the payment gateway; retry once settled");
  }
};

const cancelPaidOrderWithRefundAndRestock = async (orderId, userId) => {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - REFUND_CLAIM_LEASE_MS);
  const claimUpdate = {
    $set: { "payment.refundStatus": "pending", "payment.refundClaimedAt": now },
  };

  // Atomically claim a fresh order or reclaim a stale pending refund claim after lease expiration
  let order = await Order.findOneAndUpdate(
    {
      _id: orderId,
      "payment.status": { $in: ["paid", "refund_pending"] },
      orderStatus: { $in: ["placed", "packed"] },
      shippingBookingActive: { $ne: true },
      "payment.refundStatus": { $in: ["none", "failed", null] },
    },
    claimUpdate,
    { returnDocument: "after" }
  );

  let reclaimedStaleClaim = false;
  if (!order) {
    order = await Order.findOneAndUpdate(
      {
        _id: orderId,
        "payment.status": { $in: ["paid", "refund_pending"] },
        orderStatus: { $in: ["placed", "packed"] },
        shippingBookingActive: { $ne: true },
        "payment.refundStatus": "pending",
        $or: [
          { "payment.refundClaimedAt": { $lte: staleBefore } },
          { "payment.refundClaimedAt": null },
          { "payment.refundClaimedAt": { $exists: false } },
        ],
      },
      claimUpdate,
      { returnDocument: "after" }
    );
    reclaimedStaleClaim = Boolean(order);
  }

  // Also allow retrying stock restoration if a prior attempt already completed the refund
  if (!order) {
    order = await Order.findOne({
      _id: orderId,
      orderStatus: { $in: ["placed", "packed"] },
      shippingBookingActive: { $ne: true },
      "payment.status": { $in: ["paid", "refund_pending", "refunded"] },
      "payment.refundStatus": "processed",
    });
  }

  if (!order) {
    const existing = await Order.findById(orderId);
    if (!existing || !["paid", "refunded", "refund_pending"].includes(existing.payment?.status)) {
      throw new ApiError(404, "Order not found");
    }
    if (existing.shippingBookingActive)
      throw new ApiError(409, "Cancel or reconcile the shipment before cancelling the order");
    if (existing.orderStatus === "cancelled") return existing;
    throw new ApiError(409, "Order cancellation is already in progress");
  }

  // Step 1: Ensure payment refund completes before allowing cancellation
  if (order.payment.refundStatus !== "processed") {
    const paymentId = order.payment.razorpayPaymentId;
    try {
      if (!paymentId)
        throw new ApiError(400, "Cannot cancel paid order without a payment reference for refund");
      const refund = await resolveOrderRefund(
        order,
        refundClaimFilter(order._id, now),
        "admin_order_cancelled",
        reclaimedStaleClaim || Boolean(order.payment.refundError || order.payment.refundAttempt)
      );
      await recordRefund(order, refund, now);
    } catch (refundError) {
      // A gateway request can succeed even if the response is lost. Hold fulfillment until reconciliation.
      const pending =
        Boolean(paymentId || order.payment.refundId) || order.payment.status === "refund_pending";
      await Order.updateOne(refundClaimFilter(order._id, now), {
        $set: {
          ...(pending && { "payment.status": "refund_pending" }),
          "payment.refundStatus": pending ? "pending" : "failed",
          "payment.refundError": refundError.message || "Refund failed",
          "payment.refundClaimedAt": null,
        },
      });
      throw refundError;
    }
  }

  return finalizeCancellation(orderId, userId);
};

export async function finalizeCancellation(orderId, userId) {
  const { order, completed } = await mongoose.connection.transaction(async (session) => {
    const order = await Order.findById(orderId).session(session);
    if (!order) throw new ApiError(404, "Order not found");
    if (order.orderStatus === "cancelled") return { order };
    if (order.shippingBookingActive || !["placed", "packed"].includes(order.orderStatus))
      throw new ApiError(409, "Reconcile fulfillment before cancelling this order");
    const cod = order.payment.method === "cod" && order.codConfirmedAt;
    if (!cod && order.payment.refundStatus !== "processed")
      throw new ApiError(409, "The captured payment refund must be confirmed first");
    if (order.stockDeducted && !order.stockRestored) {
      const quantities = new Map();
      for (const item of order.items) {
        if (!item.variantId)
          throw new ApiError(
            400,
            `Cannot restore stock for item ${item.name}: missing variant reference`
          );
        const id = String(item.variantId);
        quantities.set(id, (quantities.get(id) ?? 0) + item.quantity);
      }
      for (const [variantId, quantity] of quantities) {
        await adjustStock({
          variantId,
          type: "return",
          quantity,
          reason: cod ? "COD order cancelled" : `Order cancelled: ${order.orderNumber}`,
          orderId,
          userId,
          session,
        });
      }
      order.stockRestored = true;
    }
    order.orderStatus = "cancelled";
    order.shippingCancellationRequested = undefined;
    order.shippingCancellationNextAt = undefined;
    order.fulfillmentRecoveryNeeded = false;
    if (!cod) {
      order.payment.status = "refunded";
      order.payment.refundError = "";
      order.payment.refundClaimedAt = null;
    }
    return { order: await order.save({ session }), completed: true };
  });
  if (completed) notifyShippingCustomer(order, "cancellation_completed");
  return order;
}

export async function resumeOrderCancellation(orderId) {
  const order = await Order.findOne({ _id: orderId, shippingCancellationRequested: true });
  if (!order || order.shippingBookingActive || !["placed", "packed"].includes(order.orderStatus))
    return null;
  const mode = order.shippingCancellationMode || order.shippingMode;
  if (mode && mode !== config.shipping.mode) return null;
  const shipment = await Shipment.findById(orderId);
  if (
    shipment &&
    (shipment.mode !== config.shipping.mode || !["failed", "cancelled"].includes(shipment.status))
  )
    return null;
  return order.payment.method === "cod" && order.codConfirmedAt
    ? finalizeCancellation(orderId, order.shippingCancellationAdmin)
    : cancelPaidOrderWithRefundAndRestock(orderId, order.shippingCancellationAdmin);
}

export function canRequestOrderCancellation(order, shipment) {
  const { payment } = order;
  if (order.orderStatus === "cancelled")
    return payment.method === "razorpay" && payment.status === "refund_pending";
  return (
    ["placed", "packed"].includes(order.orderStatus) &&
    (!shipment ||
      beforePickup(shipment.status) ||
      ["failed", "cancelled"].includes(shipment.status)) &&
    (payment.method === "cod"
      ? Boolean(order.codConfirmedAt)
      : payment.method === "razorpay" &&
        Boolean(payment.paidAt) &&
        ["paid", "refund_pending", "refunded"].includes(payment.status))
  );
}

export async function cancelOrder(orderId, userId, customer) {
  if (!mongoose.isObjectIdOrHexString(orderId)) throw new ApiError(400, "Invalid order id");
  const current = await Order.findOne({ _id: orderId, ...(customer && { customer }) });
  if (!current) throw new ApiError(404, "Order not found");
  if (current.orderStatus === "cancelled") {
    if (current.payment.status !== "refund_pending") return current;
    const recovered = await recoverRefundForOrder(current);
    if (recovered.payment.status === "refunded") return recovered;
    throw new ApiError(409, recovered.payment.refundError || "Refund is still pending");
  }
  if (!["placed", "packed"].includes(current.orderStatus))
    throw new ApiError(409, "Order is past cancellation");
  const existing = await Shipment.findById(orderId);
  if (existing && existing.mode !== config.shipping.mode)
    throw new ApiError(409, "Shipment belongs to another shipping environment");
  if (
    existing &&
    !["failed", "cancelled"].includes(existing.status) &&
    !beforePickup(existing.status)
  )
    throw new ApiError(409, "Order is past cancellation or its booking requires reconciliation");
  if (!canRequestOrderCancellation(current, existing))
    throw new ApiError(409, "Only confirmed orders before pickup can be cancelled");
  // Hold rebooking while a full-order cancellation awaits the carrier or refund.
  await Order.updateOne(
    { _id: orderId, orderStatus: { $in: ["placed", "packed"] } },
    {
      $set: {
        shippingCancellationRequested: true,
        shippingCancellationMode: config.shipping.mode,
        ...(userId && { shippingCancellationAdmin: userId }),
      },
    }
  );
  const activeShipment = await Shipment.findById(orderId);
  if (activeShipment && !["failed", "cancelled"].includes(activeShipment.status)) {
    const shipment = await cancelShipment(orderId, "order");
    if (shipment.status !== "cancelled")
      throw new ApiError(409, "Shipment cancellation pending carrier confirmation");
  }
  const completed =
    (await resumeOrderCancellation(orderId)) ??
    (await Order.findOne({
      _id: orderId,
      orderStatus: "cancelled",
    }));
  if (!completed) throw new ApiError(409, "Order cancellation requires reconciliation");
  return completed;
}
