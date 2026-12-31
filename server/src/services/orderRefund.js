import { config } from "../config/config.js";
import mongoose from "mongoose";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import { notifyShippingCustomer } from "./shippingNotifications.js";
import ApiError from "../utils/apiError.js";
import {
  createRazorpayRefund,
  fetchRazorpayPayment,
  getMatchingRazorpayRefund,
  validateRefund,
} from "../utils/razorpay.js";

export const REFUND_FAILED_MESSAGE =
  "Razorpay marked the refund as failed. Retry reconciliation or review the refund in Razorpay.";

// The returns fixture drives the same gateway identity and amount checks without transport.
export function reconcileMockReturnRefund(refund, { id, paymentId, amountPaise }) {
  const result = validateRefund(refund, paymentId, amountPaise);
  if (result.id !== id) throw new ApiError(409, "Refund event is for a different attempt");
  return result.status;
}

export const refundMetadata = (refund) => ({
  "payment.refundId": refund.id,
  "payment.refundPaymentId": refund.payment_id,
  "payment.refundAmountPaise": refund.amount,
  "payment.refundUpdatedAt": new Date(),
  ...(Number.isFinite(refund.created_at) && {
    "payment.refundCreatedAt": new Date(refund.created_at * 1000),
  }),
});

const REFUND_CLAIM_LEASE_MS = 120_000;

export async function approveReturnRefund(orderId, admin) {
  const receipt = await Shipment.exists({
    _id: orderId,
    mode: config.shipping.mode,
    provider: config.shipping.provider,
    status: "return_received",
    "returnReceipt.at": { $type: "date" },
  });
  if (!receipt) throw new ApiError(409, "Confirm warehouse receipt before reviewing the refund");
  const now = new Date();
  const order = await Order.findOneAndUpdate(
    {
      _id: orderId,
      "payment.method": "razorpay",
      "payment.paidAt": { $type: "date" },
      "payment.status": { $in: ["paid", "refund_pending"] },
      "payment.refundStatus": { $ne: "processed" },
      $or: [
        { "payment.refundClaimedAt": null },
        {
          "payment.refundClaimedAt": {
            $lte: new Date(now.getTime() - REFUND_CLAIM_LEASE_MS),
          },
        },
      ],
    },
    [
      {
        $set: {
          returnRefundApprovedAt: { $ifNull: ["$returnRefundApprovedAt", now] },
          returnRefundApprovedBy: {
            $ifNull: ["$returnRefundApprovedBy", new mongoose.Types.ObjectId(admin)],
          },
          "payment.refundClaimedAt": now,
          "payment.refundStatus": "processing",
          "payment.status": "refund_pending",
        },
      },
    ],
    { returnDocument: "before", updatePipeline: true }
  );
  if (!order) {
    const existing = await Order.findById(orderId).select("payment");
    if (existing?.payment.refundStatus === "processed") return { status: "processed" };
    throw new ApiError(409, "A captured payment and an available refund claim are required");
  }
  const claim = {
    _id: orderId,
    "payment.refundClaimedAt": now,
    "payment.refundStatus": "processing",
  };
  try {
    const refund = await resolveOrderRefund(
      order,
      claim,
      "return_received",
      Boolean(order.returnRefundApprovedAt)
    );
    const processed = refund.status === "processed";
    const result = await Order.updateOne(claim, {
      $set: {
        ...refundMetadata(refund),
        "payment.status": processed ? "refunded" : "refund_pending",
        "payment.refundStatus": refund.status,
        "payment.refundedAt": processed ? new Date() : null,
        "payment.refundClaimedAt": null,
        "payment.refundError": refund.status === "failed" ? REFUND_FAILED_MESSAGE : "",
      },
    });
    if (!result.matchedCount) {
      const latest = await Order.findById(orderId).select("payment.refundStatus").lean();
      if (latest?.payment.refundStatus === "processed") return { status: "processed" };
      throw new ApiError(409, "Refund claim changed during reconciliation");
    }
    if (processed) notifyShippingCustomer(order, "refund_completed");
    return { status: refund.status };
  } catch (error) {
    await Order.updateOne(claim, {
      $set: {
        "payment.refundStatus": "pending",
        "payment.refundClaimedAt": null,
        "payment.refundError": "Refund requires gateway reconciliation",
      },
    });
    throw error;
  }
}

export async function resolveOrderRefund(order, claimFilter, reason, reconcile = false) {
  const paymentId = order.payment.razorpayPaymentId;
  const amount = order.totalPaise ?? Math.round(order.total * 100);
  if (order.payment.method !== "razorpay" || !paymentId || !order.payment.paidAt)
    throw new ApiError(409, "A captured Razorpay payment is required for a refund");
  if (order.payment.gatewayMode && order.payment.gatewayMode !== config.razorpay.mode)
    throw new ApiError(409, "Refund belongs to another Razorpay environment");
  let attempt = order.payment.refundAttempt ?? 0;
  if (order.payment.refundId || reconcile) {
    const existing = await getMatchingRazorpayRefund(paymentId, amount, order.payment.refundId);
    if (existing) {
      if (existing.status !== "failed" || attempt >= 1) return existing;

      attempt++;
      // Persist the replacement identity before calling the gateway. A timeout can then retry it.
      const reserved = await Order.updateOne(
        { ...claimFilter, "payment.refundId": existing.id },
        {
          $set: { "payment.refundAttempt": attempt },
          $unset: { "payment.refundId": 1 },
        }
      );
      if (!reserved.matchedCount)
        throw new ApiError(409, "Refund is being reconciled by another request");
    }
  }

  const payment = await fetchRazorpayPayment(paymentId);
  const refunded = payment?.amount_refunded ?? 0;
  if (
    payment?.id !== paymentId ||
    payment.status !== "captured" ||
    payment.order_id !== order.payment.razorpayOrderId ||
    payment.currency !== (order.payment.currency || "INR") ||
    payment.amount !== amount ||
    !Number.isSafeInteger(refunded) ||
    refunded < 0 ||
    amount > payment.amount - refunded
  )
    throw new ApiError(409, "The captured payment does not have the refundable balance required");

  return createRazorpayRefund(
    paymentId,
    amount,
    {
      orderId: String(order._id),
      orderNumber: order.orderNumber,
      reason,
    },
    attempt
  );
}

/**
 * Attempt automatic Razorpay refund for a captured payment that could not be fulfilled
 * due to post-checkout stock changes. Persists outcome durably so failed refund calls
 * remain in `refund_pending` and can be retried via reconciliation.
 */
export const recoverRefundForOrder = async (order) => {
  if (
    !order?.payment?.razorpayPaymentId ||
    order.orderStatus !== "cancelled" ||
    order.payment.status !== "refund_pending"
  )
    return order;

  // Atomically claim eligible refund_pending order before calling Razorpay
  const claimedAt = new Date();
  const claimed = await Order.findOneAndUpdate(
    {
      _id: order._id,
      orderStatus: "cancelled",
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

  const claimFilter = {
    _id: claimed._id,
    "payment.status": "refund_pending",
    "payment.refundStatus": "processing",
    "payment.refundClaimedAt": claimedAt,
  };
  try {
    const refund = await resolveOrderRefund(
      claimed,
      claimFilter,
      "insufficient_stock_after_payment",
      Boolean(claimed.payment.refundError || claimed.payment.refundAttempt)
    );
    const processed = refund.status === "processed";
    const updated = await Order.findOneAndUpdate(
      claimFilter,
      {
        $set: {
          "payment.status": processed ? "refunded" : "refund_pending",
          ...refundMetadata(refund),
          "payment.refundStatus": refund.status,
          "payment.refundedAt": processed ? new Date() : null,
          "payment.refundError": refund.status === "failed" ? REFUND_FAILED_MESSAGE : "",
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
      claimFilter,
      {
        $set: {
          "payment.refundStatus": "pending",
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
