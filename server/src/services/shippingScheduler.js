import { logger } from "../config/logger.js";
import Shipment from "../models/shipment.model.js";
import Order from "../models/customer/order.model.js";
import { config } from "../config/config.js";
import { trackShipment } from "./shipping.js";
import { resumeOrderCancellation } from "./orderCancellation.js";
import { updateCancellationRefund } from "./orderRefund.js";

export async function syncDueShipments({ cancellationOnly = false } = {}) {
  const interval = config.shipping.syncMinutes * 60000;
  for (let count = 0; count < 10; count++) {
    const shipment = await Shipment.findOneAndUpdate(
      {
        mode: config.shipping.mode,
        awb: { $type: "string" },
        status: { $nin: ["cancelled", "delivered", "rto_delivered", "return_received"] },
        ...(cancellationOnly && { cancellationPending: true }),
        $or: [{ nextPollAt: null }, { nextPollAt: { $lte: new Date() } }],
      },
      {
        $set: {
          nextPollAt: new Date(Date.now() + Math.max(interval, config.shipping.timeoutMs + 30000)),
        },
      },
      { sort: { nextPollAt: 1, _id: 1 } }
    );
    if (!shipment) break;
    await trackShipment(shipment._id).catch(() => logger.warn("Shipment tracking unavailable"));
  }
}

export async function syncDueCancellations() {
  for (let count = 0; count < 10; count++) {
    const now = new Date();
    const order = await Order.findOneAndUpdate(
      {
        shippingBookingActive: { $ne: true },
        $and: [
          {
            $or: [
              { shippingCancellationRequested: true, orderStatus: { $in: ["placed", "packed"] } },
              {
                orderStatus: "cancelled",
                "payment.status": "refund_pending",
                "payment.refundStatus": {
                  $in: ["not_initiated", "pending", "processing", "unknown"],
                },
              },
            ],
          },
          {
            $or: [
              { shippingCancellationMode: config.shipping.mode },
              { shippingCancellationMode: null, shippingMode: config.shipping.mode },
            ],
          },
          {
            $or: [
              { shippingCancellationNextAt: null },
              { shippingCancellationNextAt: { $lte: now } },
            ],
          },
        ],
      },
      { $set: { shippingCancellationNextAt: new Date(now.getTime() + 5 * 60_000) } },
      { sort: { shippingCancellationNextAt: 1, _id: 1 } }
    );
    if (!order) break;
    try {
      if (order.orderStatus === "cancelled") {
        const operation = order.payment.refundStatus === "not_initiated" ? "initial" : "check";
        await updateCancellationRefund(order._id, operation);
      } else {
        await resumeOrderCancellation(order._id, { retryCarrier: true });
      }
    } catch {
      logger.warn("shipping.cancellation_completion_failed", { orderId: String(order._id) });
    }
  }
}

export function startShippingScheduler() {
  const { syncEnabled, cancellationReconciliationEnabled } = config.shipping;
  if (!syncEnabled && !cancellationReconciliationEnabled) return;
  let running = false;
  async function poll() {
    if (running) return;
    running = true;
    try {
      if (syncEnabled || cancellationReconciliationEnabled)
        await syncDueShipments({ cancellationOnly: !syncEnabled });
      if (cancellationReconciliationEnabled) await syncDueCancellations();
    } catch {
      logger.warn("Shipment polling interrupted");
    } finally {
      running = false;
    }
  }
  setInterval(poll, 60000).unref();
  void poll();
}
