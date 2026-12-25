import mongoose from "mongoose";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import ApiError from "../utils/apiError.js";
import { config } from "../config/config.js";
import { provider, shippingRates } from "./shippingQuotes.js";
import { normalizeShippingAddress } from "../utils/shippingAddress.js";
import { lifecycle } from "../providers/shipping/mock.js";

const settings = config.shipping;
const conflict = (message) => new ApiError(409, message);
export function shipmentView(s, stale = false) {
  return {
    orderId: s._id,
    shipmentId: s._id,
    mode: s.mode,
    provider: s.provider,
    status: s.status,
    providerStatus: s.providerStatus,
    cancellationPending: Boolean(s.cancellationPending),
    awb: s.awb,
    courier: s.courier,
    charges: s.charges,
    history: s.history,
    estimatedDelivery: s.estimatedDelivery,
    lastSyncAt: s.lastSyncAt,
    stale,
  };
}
export async function findShipment(orderId) {
  const s = await Shipment.findById(orderId);
  if (!s) throw new ApiError(404, "Shipment not found");
  if (s.mode !== settings.mode) throw conflict("Shipment belongs to another shipping environment");
  return s;
}
export function assertShippable(order, mode = settings.mode) {
  if (!order) throw new ApiError(404, "Order not found");
  if (
    !["placed", "packed"].includes(order.orderStatus) ||
    !order.stockDeducted ||
    order.stockRestored ||
    order.fulfillmentRecoveryNeeded ||
    !["none", null, undefined].includes(order.payment.refundStatus)
  )
    throw conflict("Order is ineligible for shipping");
  if (order.payment.method === "cod") {
    if (!order.codConfirmedAt || order.payment.status !== "pending")
      throw conflict("COD order is unconfirmed");
  } else if (
    order.payment.method !== "razorpay" ||
    order.payment.status !== "paid" ||
    !order.payment.razorpayPaymentId ||
    !order.payment.paidAt ||
    (mode === "production" && order.payment.gatewayMode !== "live")
  )
    throw conflict("Verified captured payment is required for this environment");
  if (
    (order.shippingMode && order.shippingMode !== mode) ||
    (mode === "production" && !order.shippingMode)
  )
    throw conflict("Order shipping environment mismatch");
  normalizeShippingAddress(order.shippingAddress);
}
function event(status, providerStatus = status) {
  return { status, providerStatus, at: new Date().toISOString(), location: "" };
}

export async function createShipment(orderId, fault) {
  const order = await Order.findById(orderId);
  assertShippable(order);
  let parcel = order.shippingPackage,
    option = order.shippingOption;
  if (!parcel || !option) {
    const rates = await shippingRates(
      order.items,
      order.shippingAddress,
      order.payment.method === "cod" ? "cod" : "prepaid"
    );
    parcel = rates.parcel;
    option = rates.options[0];
  }
  let shipment;
  try {
    await mongoose.connection.transaction(async (session) => {
      const current = await Order.findOneAndUpdate(
        { _id: orderId, shippingBookingActive: { $ne: true } },
        { $set: { shippingBookingActive: true } },
        { session, returnDocument: "after" }
      );
      if (!current) throw conflict("Shipment already booked or awaiting reconciliation");
      assertShippable(current);
      shipment = await Shipment.findById(orderId).session(session);
      if (shipment && (shipment.mode !== settings.mode || shipment.status !== "failed"))
        throw conflict("Shipment already exists");
      if (!shipment)
        shipment = new Shipment({ _id: orderId, mode: settings.mode, provider: settings.provider });
      else shipment.retryCount++;
      Object.assign(shipment, {
        status: "processing",
        failureReason: null,
        package: parcel,
        charges: order.shipping,
        shippingAddress: order.shippingAddress.toObject(),
        pickupId: settings.pickupId || "mock-pickup",
        returnId: settings.returnId || "mock-pickup",
      });
      await shipment.save({ session });
    });
  } catch (e) {
    if (e.code === 11000) throw conflict("Shipment already exists");
    throw e;
  }
  try {
    const result = await provider.createShipment({ order, parcel, option, fault });
    Object.assign(shipment, result, {
      status: "created",
      providerStatus: "created",
      bookedAt: new Date(),
      lastSyncAt: new Date(),
      estimatedDelivery: option.estimatedDelivery,
    });
    shipment.history.push(event("created"));
    await shipment.save();
  } catch (e) {
    // A missing response or local write failure can follow a successful remote booking.
    if (e.code === "MOCK_REJECTED") {
      await mongoose.connection.transaction(async (session) => {
        await Shipment.updateOne(
          { _id: orderId, status: "processing" },
          { $set: { status: "failed", failureReason: "Provider rejected shipment" } },
          { session }
        );
        await Order.updateOne(
          { _id: orderId },
          { $unset: { shippingBookingActive: 1 } },
          { session }
        );
      });
    } else
      await Shipment.updateOne(
        { _id: orderId, status: "processing" },
        { $set: { failureReason: "Reconcile booking by order number before retrying" } }
      );
    throw e;
  }
  return shipmentView(shipment);
}
export async function trackShipment(id) {
  const s = await findShipment(id);
  if (!s.awb || s.status === "cancelled") return shipmentView(s, !s.awb);
  let update;
  try {
    update = await provider.trackShipment(s);
  } catch {
    return shipmentView(s, true);
  }
  const key = (e) => JSON.stringify([e.at, e.providerStatus, e.location || ""]);
  const known = new Set(s.history.map(key));
  for (const e of update.history)
    if (!known.has(key(e))) {
      s.history.push(e);
      known.add(key(e));
    }
  s.status = update.status;
  s.providerStatus = update.providerStatus;
  s.estimatedDelivery = update.estimatedDelivery;
  if (update.cancellationRejected) s.cancellationPending = false;
  s.lastSyncAt = new Date();
  if (s.status === "delivered") s.deliveredAt ??= new Date();
  if (s.status === "cancelled") {
    s.cancelledAt ??= new Date();
    s.cancellationPending = false;
  }
  if (s.status === "cancelled") {
    await mongoose.connection.transaction(async (session) => {
      await s.save({ session });
      await Order.updateOne({ _id: id }, { $unset: { shippingBookingActive: 1 } }, { session });
    });
  } else await s.save();
  return shipmentView(s);
}
export async function cancelShipment(id) {
  if (settings.mode !== "mock") {
    const latest = await trackShipment(id);
    if (latest.cancellationPending || latest.status === "cancelled") return latest;
    if (latest.stale) throw conflict("Refresh carrier tracking before requesting cancellation");
  }
  const s = await findShipment(id);
  if (s.status === "cancelled") return shipmentView(s);
  if (
    !s.awb ||
    s.deliveredAt ||
    !["created", "pickup_scheduled"].includes(s.status) ||
    s.cancellationPending
  )
    throw conflict("Shipment cannot be cancelled in its current state");
  s.cancellationPending = true;
  s.cancellationRequestedAt = new Date();
  s.cancellationAcceptedAt = undefined;
  await s.save();
  let confirmation;
  try {
    confirmation = await provider.cancelShipment(s);
  } catch (e) {
    if (settings.mode === "mock") {
      s.cancellationPending = false;
      await s.save();
    }
    throw e;
  }
  if (!confirmation.confirmed) {
    await Shipment.updateOne(
      { _id: id, cancellationPending: true, cancellationRequestedAt: s.cancellationRequestedAt },
      { $set: { cancellationAcceptedAt: new Date() }, $inc: { __v: 1 } }
    );
    return trackShipment(id);
  }
  // Tracking can run concurrently with the remote request. Confirm against the durable claim.
  const now = new Date();
  const cancelled = await mongoose.connection.transaction(async (session) => {
    const result = await Shipment.findOneAndUpdate(
      { _id: id, cancellationPending: true },
      {
        $set: {
          status: "cancelled",
          providerStatus: "cancelled",
          cancelledAt: now,
          lastSyncAt: now,
          cancellationPending: false,
        },
        $inc: { __v: 1 },
        $push: { history: event("cancelled") },
      },
      { returnDocument: "after", session }
    );
    if (result)
      await Order.updateOne({ _id: id }, { $unset: { shippingBookingActive: 1 } }, { session });
    return result;
  });
  return shipmentView(cancelled || (await findShipment(id)));
}
export async function mockControl(id, { status, fault }) {
  const s = await findShipment(id);
  if (fault !== undefined) s.mockFault = fault;
  if (status) {
    const index = lifecycle.indexOf(s.status);
    if (s.cancellationPending || index < 0 || lifecycle[index + 1] !== status)
      throw conflict("Invalid mock status transition");
    s.status = status;
    s.providerStatus = status;
    s.history.push(event(status));
    s.lastSyncAt = new Date();
    if (status === "delivered") s.deliveredAt = new Date();
  }
  await s.save();
  return shipmentView(s);
}
