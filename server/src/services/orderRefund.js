import { randomUUID } from "node:crypto";
import { logger } from "../config/logger.js";
import { refundError } from "../utils/razorpayRefundError.js";
import { config } from "../config/config.js";
import mongoose from "mongoose";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import { notifyShippingCustomer } from "./shippingNotifications.js";
import ApiError from "../utils/apiError.js";
import {
  createRazorpayRefund,
  fetchRazorpayPayment,
  fetchRazorpayRefunds,
  getMatchingRazorpayRefund,
  validateRefund,
} from "../utils/razorpay.js";

export const REFUND_FAILED_MESSAGE =
  "Razorpay could not complete the refund. Review it in Razorpay before retrying.";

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

const cancellationRefundFilter = {
  "payment.method": "razorpay",
  "payment.paidAt": { $type: "date" },
  $or: [
    { orderStatus: "cancelled", "payment.status": "refund_pending" },
    { orderStatus: { $in: ["placed", "packed"] }, shippingCancellationRequested: true },
  ],
};

const refundAmount = (order) => order.totalPaise ?? Math.round(order.total * 100);

export function cancellationRefundStatus(order) {
  const { payment } = order;
  if (!order.shippingCancellationRequested && order.orderStatus !== "cancelled") return null;
  if (payment.method !== "razorpay" || !payment.paidAt) return null;
  if (payment.refundStatus === "pending" || payment.refundStatus === "processing")
    return payment.refundId ? "processing" : "unknown";
  return payment.refundStatus === "none" || !payment.refundStatus
    ? "not_initiated"
    : payment.refundStatus;
}

async function saveCancellationRefund(order, filter, refund) {
  const status = refund.status === "pending" ? "processing" : refund.status;
  const processed = status === "processed";
  const updated = await Order.findOneAndUpdate(
    { $and: [filter, { "payment.refundStatus": { $ne: "processed" } }] },
    {
      $set: {
        ...refundMetadata(refund),
        "payment.status": processed ? "refunded" : "refund_pending",
        "payment.refundStatus": status,
        "payment.refundedAt": processed ? new Date() : null,
        "payment.refundClaimedAt": null,
        "payment.refundError": "",
        "payment.refundErrorCode": status === "failed" ? "REFUND_PROCESSING_FAILED" : null,
        ...(processed && order.orderStatus === "cancelled" && { fulfillmentRecoveryNeeded: false }),
      },
      $unset: { "payment.refundClaimToken": 1 },
    },
    { returnDocument: "after" }
  );
  if (processed && updated) notifyShippingCustomer(updated, "refund_completed");
  return updated ?? Order.findById(order._id);
}

export async function applyCancellationRefundEvent(order, refund) {
  if (!cancellationRefundStatus(order)) return false;
  const currency = order.payment.currency || "INR";
  if (refund.currency && refund.currency !== currency) return true;
  if (refund.amount !== refundAmount(order)) return true; // Full confirmation can include multiple partial refunds on lookup.
  const filter = { _id: order._id, ...cancellationRefundFilter };
  if (refund.status === "processed") {
    await saveCancellationRefund(order, filter, refund);
  } else if (refund.status === "failed" && refund.id === order.payment.refundId) {
    await saveCancellationRefund(order, { ...filter, "payment.refundId": refund.id }, refund);
  } else if (refund.status === "failed" && matchesSubmittedAttempt(order, refund)) {
    // The provider can deliver the failure before the refund ID is saved.
    await saveCancellationRefund(
      order,
      {
        ...filter,
        "payment.refundStatus": "unknown",
        "payment.refundSubmittedAt": order.payment.refundSubmittedAt,
      },
      refund
    );
  }
  return true;
}

function matchesSubmittedAttempt(order, refund) {
  const { refundSubmittedAt, refundAttempt } = order.payment;
  return Boolean(
    refundSubmittedAt &&
    String(refund.notes?.refundAttempt ?? "0") === String(refundAttempt ?? 0) &&
    refund.notes?.orderId === String(order._id) &&
    Number.isSafeInteger(refund.created_at) &&
    refund.created_at >= Math.floor(refundSubmittedAt.getTime() / 1000)
  );
}

async function inspectCancellationRefunds(order, paymentId, amount, currency) {
  const refunds = await fetchRazorpayRefunds(paymentId);
  for (const refund of refunds) {
    if (!Number.isSafeInteger(refund.amount) || refund.amount <= 0 || refund.amount > amount)
      throw refundError("REFUND_OUTCOME_UNKNOWN");
    validateRefund(refund, paymentId, refund.amount, currency);
  }

  const processed = refunds.filter(({ status }) => status === "processed");
  const pending = refunds.filter(({ status }) => status === "pending");
  const processedAmount = processed.reduce((total, refund) => total + refund.amount, 0);
  if (processedAmount === amount && !pending.length)
    return { confirmed: { ...processed[0], amount } };
  if (pending.length) return { confirmed: pending[0] };
  if (processedAmount) throw refundError("REFUND_ALREADY_REFUNDED");

  const failed = refunds.find(
    (refund) =>
      refund.status === "failed" &&
      (order.payment.refundId
        ? refund.id === order.payment.refundId
        : matchesSubmittedAttempt(order, refund))
  );
  if (order.payment.refundId && !failed) throw refundError("REFUND_OUTCOME_UNKNOWN");
  return { failed };
}

function logRefundFailure(order, error, operation) {
  logger.warn("razorpay.refund_failed", {
    orderId: String(order._id),
    paymentId: /^pay_[a-z\d_-]{1,120}$/i.test(order.payment.razorpayPaymentId ?? "")
      ? order.payment.razorpayPaymentId
      : undefined,
    amountPaise: refundAmount(order),
    currency: order.payment.currency === "INR" ? "INR" : undefined,
    attempt: order.payment.refundAttempt,
    operation,
    providerStatus: error.providerStatus,
    providerCode: error.providerCode,
    providerReason: error.providerReason,
    reason: error.code,
  });
}

// "check" queries Razorpay. "initial" can claim only a newly recorded refund.
// Every subsequent POST requires the explicit admin "retry" action.
export async function updateCancellationRefund(orderId, operation, { reportErrors = false } = {}) {
  const now = new Date();
  const token = randomUUID();
  const order = await Order.findOneAndUpdate(
    {
      _id: orderId,
      ...(operation === "check" ? cancellationRefundFilter : { orderStatus: "cancelled" }),
      "payment.method": "razorpay",
      "payment.status": "refund_pending",
      "payment.refundStatus": operation === "initial" ? "not_initiated" : { $ne: "processed" },
      $and: [
        {
          $or: [
            { "payment.refundClaimedAt": null },
            {
              "payment.refundClaimedAt": {
                $lte: new Date(
                  now.getTime() -
                    Math.max(config.refundClaimLeaseMs, config.razorpay.timeoutMs + 1000)
                ),
              },
            },
          ],
        },
      ],
    },
    { $set: { "payment.refundClaimedAt": now, "payment.refundClaimToken": token } },
    { returnDocument: "before" }
  );
  if (!order) return Order.findById(orderId);

  const claim = { _id: orderId, "payment.refundClaimToken": token };
  const release = {
    $set: { "payment.refundClaimedAt": null },
    $unset: { "payment.refundClaimToken": 1 },
  };
  const paymentId = order.payment.razorpayPaymentId;
  const amount = refundAmount(order);
  const currency = order.payment.currency || "INR";
  let submitting = false;
  const inspect = () => inspectCancellationRefunds(order, paymentId, amount, currency);
  try {
    if (!paymentId || !order.payment.paidAt) throw refundError("REFUND_INVALID_PAYMENT");
    if (order.payment.gatewayMode && order.payment.gatewayMode !== config.razorpay.mode)
      throw refundError("REFUND_AUTHENTICATION_FAILED");
    if (!Number.isSafeInteger(amount) || amount <= 0) throw refundError("REFUND_INVALID_AMOUNT");

    const { confirmed, failed } = await inspect();
    if (confirmed) return await saveCancellationRefund(order, claim, confirmed);
    if (operation === "check") {
      if (failed) return await saveCancellationRefund(order, claim, failed);
      return Order.findById(orderId);
    }

    const payment = await fetchRazorpayPayment(paymentId, true);
    if (payment?.id !== paymentId || payment.order_id !== order.payment.razorpayOrderId)
      throw refundError("REFUND_INVALID_PAYMENT");
    const refunded = payment.amount_refunded ?? 0;
    if (!Number.isSafeInteger(refunded) || refunded < 0)
      throw refundError("REFUND_OUTCOME_UNKNOWN");
    if (payment.refund_status === "full" || payment.status === "refunded" || refunded > 0)
      throw refundError("REFUND_ALREADY_REFUNDED");
    if (payment.status !== "captured" || payment.captured === false)
      throw refundError("REFUND_PAYMENT_NOT_CAPTURED");
    if (payment.amount !== amount || payment.currency !== currency)
      throw refundError("REFUND_INVALID_AMOUNT");

    const attempt = (order.payment.refundAttempt ?? 0) + Number(Boolean(failed));
    // Persist the exact attempt before dispatch. A restart or timeout keeps this key.
    const reserved = await Order.updateOne(claim, {
      $set: {
        "payment.refundStatus": "unknown",
        "payment.refundAttempt": attempt,
        "payment.refundClaimedAt": new Date(),
        "payment.refundSubmittedAt": failed
          ? new Date()
          : (order.payment.refundSubmittedAt ?? new Date()),
        "payment.refundError": "",
        "payment.refundErrorCode": null,
      },
      $unset: {
        "payment.refundId": 1,
        "payment.refundCreatedAt": 1,
        "payment.refundPaymentId": 1,
        "payment.refundAmountPaise": 1,
      },
    });
    if (!reserved.matchedCount) return Order.findById(orderId);
    submitting = true;
    const refund = await createRazorpayRefund(
      paymentId,
      amount,
      {
        orderId: String(order._id),
        orderNumber: order.orderNumber,
        ...(attempt > 0 && { refundAttempt: String(attempt) }),
        reason: order.fulfillmentFailureReason
          ? "insufficient_stock_after_payment"
          : "admin_order_cancelled",
      },
      attempt,
      currency
    );
    const saved = await saveCancellationRefund(order, claim, refund);
    if (refund.status === "failed" && saved?.payment.refundStatus === "failed") {
      const error = refundError("REFUND_PROCESSING_FAILED");
      if (reportErrors) throw error;
      logRefundFailure(order, error, operation);
    }
    return saved;
  } catch (error) {
    if (!(error instanceof ApiError) || !error.code?.startsWith("REFUND_")) throw error;
    logRefundFailure(order, error, operation);
    if (error.code === "REFUND_ALREADY_REFUNDED" && submitting) {
      // A dashboard refund can race the POST. Confirm it by reading the provider again.
      const outcome = await inspect().catch(() => null);
      if (outcome?.confirmed) return await saveCancellationRefund(order, claim, outcome.confirmed);
    }
    const previous = cancellationRefundStatus(order);
    const status =
      operation === "check" && previous === "not_initiated"
        ? previous
        : error.outcomeUnknown || error.code === "REFUND_ALREADY_REFUNDED"
          ? "unknown"
          : submitting || previous === "not_initiated"
            ? "failed"
            : previous;
    await Order.updateOne(claim, {
      $set: {
        "payment.refundStatus": status,
        "payment.refundError": "",
        "payment.refundErrorCode":
          operation === "check" && order.payment.refundErrorCode
            ? order.payment.refundErrorCode
            : error.code,
      },
    });
    const latest = await Order.findById(orderId);
    if (reportErrors && latest?.payment.refundStatus !== "processed") throw error;
    return latest;
  } finally {
    await Order.updateOne(claim, release);
  }
}
