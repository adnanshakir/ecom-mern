export const refundDelayMessage =
  "Your cancellation request has been received. Your refund is delayed. No further action is needed from you.";

export function refundLabel(status, errorCode, admin = false) {
  if (status === "processed") return "Refund completed";
  if (status === "pending" || status === "processing") return "Refund in progress";
  if (admin && errorCode === "REFUND_INSUFFICIENT_BALANCE")
    return "Refund failed — insufficient Razorpay balance";
  if (status === "failed") return admin ? "Refund failed" : "Refund delayed";
  if (status === "unknown") return "Refund delayed";
  if (status === "not_initiated") return admin ? "Refund not started" : "Refund delayed";
  return null;
}

export function customerRefundNotice(order) {
  if (!order.shippingCancellationRequested && order.orderStatus !== "cancelled") return null;
  const status = order.cancellationRefundStatus;
  if (
    ["failed", "unknown"].includes(status) ||
    (status === "not_initiated" && order.orderStatus === "cancelled")
  )
    return refundDelayMessage;
  return null;
}
