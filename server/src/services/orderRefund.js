import Order from "../models/customer/order.model.js";
import ApiError from "../utils/apiError.js";
import { createRazorpayRefund, getMatchingRazorpayRefund } from "../utils/razorpay.js";

export const REFUND_FAILED_MESSAGE =
  "Razorpay marked the refund as failed. Retry reconciliation or review the refund in Razorpay.";

export async function resolveOrderRefund(order, claimFilter, reason, reconcile = false) {
  const paymentId = order.payment.razorpayPaymentId;
  const amount = Math.round(order.total * 100);
  let attempt = order.payment.refundAttempt ?? 0;
  if (order.payment.refundId || reconcile) {
    const existing = await getMatchingRazorpayRefund(paymentId, amount, order.payment.refundId);
    if (existing) {
      if (existing.status !== "failed" || attempt >= 1) return existing;

      attempt++;
      // Persist the replacement identity before calling the gateway. A timeout can then retry it.
      const reserved = await Order.updateOne(
        { ...claimFilter, "payment.refundId": existing.id },
        { $set: { "payment.refundAttempt": attempt }, $unset: { "payment.refundId": 1 } }
      );
      if (!reserved.matchedCount)
        throw new ApiError(409, "Refund is being reconciled by another request");
    }
  }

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
