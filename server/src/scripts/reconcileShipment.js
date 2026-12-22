import mongoose from "mongoose";
import { config } from "../config/config.js";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import { shipmentEvent, synchronizeShipment } from "../services/shipmentLifecycle.js";
import { provider } from "../services/shippingQuotes.js";

// Run after checking the original order number with iThink. This command never books a parcel.
const [orderId, action, awb] = process.argv.slice(2);
class ReconciliationError extends Error {}

async function reconcile() {
  if (
    !mongoose.isObjectIdOrHexString(orderId) ||
    !["--confirmed-absent", "--attach-awb"].includes(action) ||
    (action === "--attach-awb" && !/^[a-z\d-]{1,80}$/i.test(awb || ""))
  )
    throw new ReconciliationError(
      "Usage: node src/scripts/reconcileShipment.js ORDER_ID --confirmed-absent | --attach-awb AWB"
    );
  await mongoose.connect(config.mongodbUri);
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
    const result = await provider.trackShipment({ awb });
    if (String(result.orderReference) !== order.orderNumber)
      throw new ReconciliationError("AWB did not verify against the original order number");
    const recovered = await synchronizeShipment(orderId, (current) => {
      if (current.status !== "processing" || current.awb)
        throw new ReconciliationError("Booking has already been reconciled");
      return {
        awb,
        providerReference: order.orderNumber,
        courier: result.courier,
        status: result.status === "unknown" ? "created" : result.status,
        providerStatus: result.providerStatus,
        history: result.history.length ? result.history : [shipmentEvent("created")],
        bookedAt: new Date(),
        lastSyncAt: new Date(),
        estimatedDelivery: result.estimatedDelivery,
        failureReason: null,
      };
    });
    console.info("Shipping reconciliation completed", { status: recovered.status });
    return;
  }
  shipment.status = "failed";
  shipment.failureReason = "Operator confirmed the original booking is absent";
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
    error instanceof ReconciliationError ? error.message : "Shipping reconciliation failed"
  );
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
