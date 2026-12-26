import mongoose from "mongoose";
import { config } from "../config/config.js";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import { reconcileShipmentCancellation, recoverShipmentTracking } from "../services/shipping.js";

// Confirm the order or cancellation status with the carrier before using this command.
const [orderId, action, awb, requestedAt] = process.argv.slice(2);
class ReconciliationError extends Error {}

async function reconcile() {
  if (
    !mongoose.isObjectIdOrHexString(orderId) ||
    ![
      "--confirmed-absent",
      "--attach-awb",
      "--confirm-cancel-not-submitted",
      "--confirm-cancel-rejected",
    ].includes(action) ||
    (action !== "--confirmed-absent" && !/^[a-z\d-]{1,80}$/i.test(awb || "")) ||
    (action === "--confirm-cancel-rejected" &&
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(requestedAt || ""))
  )
    throw new ReconciliationError(
      "Usage: node src/scripts/reconcileShipment.js ORDER_ID --confirmed-absent [BOOKING_REFERENCE] | --attach-awb AWB | --confirm-cancel-not-submitted AWB | --confirm-cancel-rejected AWB REQUESTED_AT"
    );
  await mongoose.connect(config.mongodbUri);
  if (["--confirm-cancel-not-submitted", "--confirm-cancel-rejected"].includes(action)) {
    await reconcileShipmentCancellation(orderId, awb, {
      rejectedAt: action === "--confirm-cancel-rejected" ? requestedAt : null,
    });
    console.info("Cancellation claim cleared. Shipment cancellation can be requested again.");
    return;
  }
  const shipment = await Shipment.findOne({
    _id: orderId,
    mode: config.shipping.mode,
    status: "processing",
    awb: null,
  });
  const order = await Order.findById(orderId).select("orderNumber shippingBookingActive");
  if (
    !shipment ||
    !order?.shippingBookingActive ||
    Date.now() - shipment.updatedAt.getTime() < Math.max(config.shipping.timeoutMs * 2, 60000)
  )
    throw new ReconciliationError("No settled ambiguous booking in the selected environment");
  if (action === "--attach-awb") {
    if (config.shipping.mode === "mock")
      throw new ReconciliationError("Mock timeouts occur before booking; confirm absence instead");
    const recovered = await recoverShipmentTracking(shipment, order, { awb });
    console.info("Shipping reconciliation completed", { status: recovered.status });
    return;
  }
  const bookingReference = shipment.bookingReference || order.orderNumber;
  if ((bookingReference !== order.orderNumber || awb) && awb !== bookingReference)
    throw new ReconciliationError("Supply the exact current carrier booking reference");
  shipment.status = "failed";
  shipment.failureReason = "Operator confirmed the current booking is absent";
  await mongoose.connection.transaction(async (session) => {
    await shipment.save({ session });
    await Order.updateOne({ _id: orderId }, { $unset: { shippingBookingActive: 1 } }, { session });
  });
  console.info("Shipping reconciliation completed", { status: shipment.status });
}
try {
  await reconcile();
} catch (error) {
  console.error(
    error instanceof ReconciliationError || error?.statusCode === 409
      ? error.message
      : "Shipping reconciliation failed"
  );
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
