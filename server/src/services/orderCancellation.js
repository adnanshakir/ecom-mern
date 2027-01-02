import mongoose from "mongoose";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import ApiError from "../utils/apiError.js";
import { adjustStock } from "../utils/inventory.js";
import { notifyShippingCustomer } from "./shippingNotifications.js";
import { config } from "../config/config.js";
import { cancelShipment } from "./shipping.js";
import { beforePickup } from "./shipmentLifecycle.js";
import { cancellationRefundStatus, updateCancellationRefund } from "./orderRefund.js";

async function finalizeCancellation(orderId, userId) {
  const { order, completed } = await mongoose.connection.transaction(async (session) => {
    const order = await Order.findById(orderId).session(session);
    if (!order) throw new ApiError(404, "Order not found");
    if (order.orderStatus === "cancelled") return { order };
    if (
      !order.shippingCancellationRequested ||
      order.shippingBookingActive ||
      !["placed", "packed"].includes(order.orderStatus)
    )
      throw new ApiError(409, "The shipment must be stopped before cancelling the order");
    const shipment = await Shipment.findById(orderId).session(session);
    if (
      shipment &&
      (shipment.mode !== config.shipping.mode || !["failed", "cancelled"].includes(shipment.status))
    )
      throw new ApiError(409, "The shipment must be stopped before cancelling the order");
    const cod = order.payment.method === "cod" && order.codConfirmedAt;
    if (!cod && (order.payment.method !== "razorpay" || !order.payment.paidAt))
      throw new ApiError(409, "Only confirmed orders can be cancelled");
    if (order.stockDeducted && !order.stockRestored) {
      const quantities = new Map();
      for (const item of order.items) {
        if (!item.variantId)
          throw new ApiError(
            400,
            "Stock could not be restored because an item is missing its variant reference"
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
          userId: order.shippingCancellationAdmin || userId,
          session,
        });
      }
      order.stockRestored = true;
    }
    order.orderStatus = "cancelled";
    order.shippingCancellationRequested = undefined;
    order.shippingCancellationNextAt = undefined;
    order.fulfillmentRecoveryNeeded = false;
    if (!cod && order.payment.refundStatus !== "processed") {
      order.payment.status = "refund_pending";
      if (!order.payment.refundStatus || order.payment.refundStatus === "none")
        order.payment.refundStatus = "not_initiated";
    }
    return { order: await order.save({ session }), completed: true };
  });
  if (completed) notifyShippingCustomer(order, "cancellation_completed");
  return order;
}

export async function resumeOrderCancellation(
  orderId,
  { checkOnly = false, retryCarrier = false } = {}
) {
  const order = await Order.findOne({ _id: orderId, shippingCancellationRequested: true });
  if (!order || order.shippingBookingActive || !["placed", "packed"].includes(order.orderStatus))
    return null;
  const mode = order.shippingCancellationMode || order.shippingMode;
  if (mode && mode !== config.shipping.mode) return null;
  let shipment = await Shipment.findById(orderId);
  if (
    retryCarrier &&
    !checkOnly &&
    shipment?.mode === config.shipping.mode &&
    beforePickup(shipment.status) &&
    !shipment.cancellationPending
  ) {
    await cancelShipment(orderId, "order");
    shipment = await Shipment.findById(orderId);
  }
  if (
    shipment &&
    (shipment.mode !== config.shipping.mode || !["failed", "cancelled"].includes(shipment.status))
  )
    return null;
  const completed = await finalizeCancellation(orderId, order.shippingCancellationAdmin);
  if (!checkOnly && completed.payment.refundStatus === "not_initiated")
    return updateCancellationRefund(orderId, "initial");
  if (checkOnly && completed.payment.status === "refund_pending")
    return updateCancellationRefund(orderId, "check");
  return completed;
}

export function canRequestOrderCancellation(order, shipment) {
  const { payment } = order;
  if (payment.method !== "razorpay") return false;
  if (order.orderStatus === "cancelled") return false;
  return (
    ["placed", "packed"].includes(order.orderStatus) &&
    (!shipment ||
      beforePickup(shipment.status) ||
      ["failed", "cancelled"].includes(shipment.status)) &&
    Boolean(payment.paidAt) &&
    ["paid", "refund_pending", "refunded"].includes(payment.status)
  );
}

export async function cancelOrder(orderId, userId, customer) {
  if (!mongoose.isObjectIdOrHexString(orderId)) throw new ApiError(400, "Invalid order id");
  const current = await Order.findOne({ _id: orderId, ...(customer && { customer }) });
  if (!current) throw new ApiError(404, "Order not found");
  if (current.payment.method !== "razorpay") throw new ApiError(409, "This is a historical order.");
  if (current.orderStatus === "cancelled") return current;
  if (!["placed", "packed"].includes(current.orderStatus))
    throw new ApiError(409, "Order is past cancellation");
  const existing = await Shipment.findById(orderId);
  if (current.shippingCancellationRequested && customer && existing?.cancellationPending)
    return current;
  if (existing && existing.mode !== config.shipping.mode)
    throw new ApiError(409, "Shipment belongs to another shipping environment");
  if (
    existing &&
    !["failed", "cancelled"].includes(existing.status) &&
    !beforePickup(existing.status)
  )
    throw new ApiError(409, "The order has shipped or its booking needs attention");
  if (!canRequestOrderCancellation(current, existing))
    throw new ApiError(409, "Only confirmed orders before pickup can be cancelled");
  // Hold rebooking while a full-order cancellation awaits the carrier or refund.
  const recorded = await Order.updateOne(
    { _id: orderId, orderStatus: { $in: ["placed", "packed"] } },
    {
      $set: {
        shippingCancellationRequested: true,
        shippingCancellationMode: config.shipping.mode,
        ...(userId && { shippingCancellationAdmin: userId }),
      },
    }
  );
  if (!recorded.matchedCount) {
    const latest = await Order.findById(orderId);
    if (latest?.orderStatus === "cancelled") return latest;
    throw new ApiError(409, "The order can no longer be cancelled");
  }
  try {
    const activeShipment = await Shipment.findById(orderId);
    if (activeShipment && !["failed", "cancelled"].includes(activeShipment.status)) {
      const shipment = await cancelShipment(orderId, "order");
      if (shipment.status !== "cancelled") return Order.findById(orderId);
    }
    return (await resumeOrderCancellation(orderId)) ?? Order.findById(orderId);
  } catch (error) {
    if (customer && error instanceof ApiError) {
      const latest = await Order.findById(orderId);
      if (latest?.shippingCancellationRequested || latest?.orderStatus === "cancelled")
        return latest;
    }
    throw error;
  }
}

export function cancellationResponseStatus(order) {
  return order.shippingCancellationRequested ||
    (order.orderStatus === "cancelled" && order.payment.status === "refund_pending")
    ? 202
    : 200;
}

export async function checkOrderRefund(orderId, { customer, retry = false } = {}) {
  if (!mongoose.isObjectIdOrHexString(orderId)) throw new ApiError(400, "Invalid order id");
  const order = await Order.findOne({ _id: orderId, ...(customer && { customer }) });
  if (!order) throw new ApiError(404, "Order not found");
  if (!cancellationRefundStatus(order) || (retry && order.orderStatus !== "cancelled"))
    throw new ApiError(
      409,
      "This order has no refund ready to check or retry",
      "REFUND_NOT_AVAILABLE"
    );
  return updateCancellationRefund(orderId, retry ? "retry" : "check", { reportErrors: !customer });
}
