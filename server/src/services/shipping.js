import mongoose from "mongoose";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import ApiError from "../utils/apiError.js";
import { config } from "../config/config.js";
import { provider, shippingRates } from "./shippingQuotes.js";
import { normalizeShippingAddress } from "../utils/shippingAddress.js";
import {
  beforePickup,
  shipmentEvent,
  shipmentStages,
  synchronizeShipment,
} from "./shipmentLifecycle.js";
import { mockControls } from "../validations/shipping.js";

const settings = config.shipping;
const conflict = (message) => new ApiError(409, message);

export async function selectedPickup(shipment) {
  if (shipment?.pickupLocation) return shipment.pickupLocation;
  if (shipment?.pickupId && shipment.pickupId !== (settings.pickupId || "mock-pickup")) return null;
  return provider.getPickupLocation().catch(() => null);
}

export function shipmentView(s, stale = false, includeMockControls = true) {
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
    bookedAt: s.bookedAt,
    deliveredAt: s.deliveredAt,
    stale,
    ...(includeMockControls &&
      mockControls &&
      s.mode === "mock" && {
        mockControls: true,
        nextMockStatus: s.cancellationPending
          ? null
          : shipmentStages.includes(s.status)
            ? shipmentStages[shipmentStages.indexOf(s.status) + 1]
            : null,
      }),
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
    order.shippingCancellationRequested ||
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
export async function createShipment(orderId, fault) {
  const order = await Order.findById(orderId);
  if (order?.shippingBookingActive)
    throw conflict("Shipment already booked or awaiting reconciliation");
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
  const pickupLocation = await provider.getPickupLocation({ cachedOnly: true }).catch(() => null);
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
      if (
        shipment &&
        (shipment.mode !== settings.mode ||
          (shipment.status !== "failed" &&
            !(
              shipment.status === "cancelled" &&
              shipment.cancelledAt &&
              !shipment.cancellationPending
            )))
      )
        throw conflict("Shipment already exists");
      if (!shipment)
        shipment = new Shipment({ _id: orderId, mode: settings.mode, provider: settings.provider });
      else if (shipment.status === "cancelled") {
        const { _id, __v, previousBookings, ...booking } = shipment.toObject();
        shipment.previousBookings = [
          ...previousBookings,
          {
            ...booking,
            bookingReference: booking.bookingReference || order.orderNumber,
          },
        ];
        for (const field of [
          "awb",
          "courier",
          "providerReference",
          "providerStatus",
          "customerRefreshAfter",
          "bookedAt",
          "cancelledAt",
          "deliveredAt",
          "lastSyncAt",
          "nextPollAt",
          "estimatedDelivery",
          "billedCarrierCostPaise",
          "mockFault",
        ])
          shipment.set(field, undefined);
        shipment.history = [];
        shipment.cancellationPending = false;
        shipment.retryCount = 0;
      } else shipment.retryCount++;
      const count = shipment.previousBookings.length;
      const bookingReference = count ? `${order.orderNumber}-R${count}` : order.orderNumber;
      Object.assign(shipment, {
        bookingReference,
        bookingRequestedAt: new Date(),
        status: "processing",
        failureReason: null,
        package: parcel,
        charges: order.shipping,
        customerChargePaise: Math.round(order.shipping * 100),
        quotedCarrierCostPaise: option.chargePaise,
        shippingAddress: order.shippingAddress.toObject(),
        pickupId: settings.pickupId || "mock-pickup",
        pickupLocation: pickupLocation ?? undefined,
        returnId: settings.returnId || "mock-pickup",
      });
      await shipment.save({ session });
    });
  } catch (e) {
    if (e.code === 11000) throw conflict("Shipment already exists");
    throw e;
  }
  try {
    const { bookingReference } = shipment;
    const result = await provider.createShipment({
      order,
      parcel,
      option,
      fault,
      bookingReference,
    });
    if (shipment.previousBookings.some(({ awb }) => awb === result.awb))
      throw conflict("Carrier returned an AWB from a previous booking");
    shipment = await synchronizeShipment(orderId, (current) =>
      current.status === "processing" && current.bookingReference === bookingReference
        ? {
            ...result,
            status: "created",
            providerStatus: "created",
            bookedAt: new Date(),
            lastSyncAt: new Date(),
            estimatedDelivery: option.estimatedDelivery,
            history: [shipmentEvent("created")],
          }
        : null
    );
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
        { $set: { failureReason: "Reconcile the carrier booking reference before retrying" } }
      );
    throw e;
  }
  return shipmentView(shipment);
}
export async function trackShipment(id, { customer = false } = {}) {
  const s = await findShipment(id);
  if (
    !s.awb ||
    s.status === "cancelled" ||
    (customer && ["delivered", "rto_delivered"].includes(s.status))
  )
    return shipmentView(s, !s.awb, !customer);
  if (customer && settings.mode !== "mock") {
    const claimed = await Shipment.updateOne(
      {
        _id: id,
        awb: s.awb,
        $or: [{ customerRefreshAfter: null }, { customerRefreshAfter: { $lte: new Date() } }],
      },
      { $set: { customerRefreshAfter: new Date(Date.now() + 60000) } }
    );
    if (!claimed.modifiedCount)
      return shipmentView(
        s,
        !s.lastSyncAt || Date.now() - s.lastSyncAt.getTime() > 60000,
        !customer
      );
  }
  let update;
  try {
    update = await provider.trackShipment(s);
    if (
      update.orderReference &&
      (s.bookingReference || s.providerReference) &&
      String(update.orderReference) !== (s.bookingReference || s.providerReference)
    )
      return shipmentView(s, true, !customer);
  } catch {
    return shipmentView(s, true, !customer);
  }
  const synced = await synchronizeShipment(id, (current) => {
    if (
      current.status === "cancelled" ||
      current.awb !== s.awb ||
      current.bookingReference !== s.bookingReference
    )
      return null;
    return {
      status: update.status,
      providerStatus: update.providerStatus,
      history: update.history,
      ...(update.estimatedDelivery && { estimatedDelivery: update.estimatedDelivery }),
      ...(update.cancellationRejected &&
        s.cancellationPending &&
        current.cancellationPending && {
          cancellationPending: false,
        }),
      lastSyncAt: new Date(),
    };
  });
  return shipmentView(synced, false, !customer);
}

export async function cancelShipment(id) {
  if (settings.mode !== "mock") {
    const latest = await trackShipment(id);
    if (latest.cancellationPending || latest.status === "cancelled") return latest;
    if (latest.stale) throw conflict("Refresh carrier tracking before requesting cancellation");
  }
  const s = await findShipment(id);
  if (s.status === "cancelled" || s.cancellationPending) return shipmentView(s);
  if (!s.awb || s.deliveredAt || !beforePickup(s.status))
    throw conflict("Shipment cannot be cancelled in its current state");

  const claimed = await Shipment.findOneAndUpdate(
    {
      _id: id,
      awb: s.awb,
      status: { $in: ["created", "pickup_scheduled"] },
      cancellationPending: { $ne: true },
    },
    { $set: { cancellationPending: true }, $inc: { __v: 1 } },
    { returnDocument: "after" }
  );
  if (!claimed) {
    const latest = await findShipment(id);
    if (latest.cancellationPending || latest.status === "cancelled") return shipmentView(latest);
    throw conflict("Shipment cannot be cancelled in its current state");
  }

  let confirmation;
  try {
    confirmation = await provider.cancelShipment(claimed);
  } catch (error) {
    if (settings.mode === "mock")
      await Shipment.updateOne(
        { _id: id, awb: claimed.awb, cancellationPending: true },
        { $set: { cancellationPending: false }, $inc: { __v: 1 } }
      );
    throw error;
  }
  if (!confirmation.confirmed) return trackShipment(id);
  const cancelled = await synchronizeShipment(id, (current) =>
    current.awb === claimed.awb &&
    current.bookingReference === claimed.bookingReference &&
    current.cancellationPending &&
    beforePickup(current.status)
      ? {
          status: "cancelled",
          providerStatus: "cancelled",
          lastSyncAt: new Date(),
          history: [shipmentEvent("cancelled")],
        }
      : null
  );
  return shipmentView(cancelled);
}

export async function mockControl(id, { status, fault }) {
  if (!mockControls) throw new ApiError(404, "Mock controls unavailable");
  await findShipment(id);
  const shipment = await synchronizeShipment(id, (current) => {
    const fields = fault === undefined ? {} : { mockFault: fault };
    if (!status) return fields;
    const index = shipmentStages.indexOf(current.status);
    if (current.cancellationPending || index < 0 || shipmentStages[index + 1] !== status)
      throw conflict("Invalid mock status transition");
    return {
      ...fields,
      status,
      providerStatus: status,
      history: [shipmentEvent(status)],
      lastSyncAt: new Date(),
    };
  });
  return shipmentView(shipment);
}

export async function ownedOrder(id, customer) {
  const order = await Order.findOne({ _id: id, ...(customer && { customer }) });
  if (!order) throw new ApiError(404, "Order not found");
  return order;
}

export async function inspectBooking(id, recover = false) {
  const shipment = await findShipment(id);
  const order = await ownedOrder(id);
  const details = await provider.getDetails(shipment, order);
  if (recover && !shipment.awb && shipment.status === "processing") {
    if (shipment.previousBookings.some(({ awb }) => awb === details.awb))
      throw conflict("Carrier returned an AWB from a previous booking");
    await synchronizeShipment(id, (current) =>
      !current.awb &&
      current.status === "processing" &&
      current.bookingReference === shipment.bookingReference
        ? {
            awb: details.awb,
            providerReference: shipment.bookingReference || order.orderNumber,
            courier: details.courier || order.shippingOption?.courier,
            status: "created",
            providerStatus: "created",
            lastSyncAt: new Date(),
            estimatedDelivery: details.estimatedDelivery || order.shippingOption?.estimatedDelivery,
            failureReason: null,
          }
        : null
    );
  }
  if (details.billedCarrierCostPaise !== undefined)
    await Shipment.updateOne(
      { _id: id, awb: details.awb },
      { $set: { billedCarrierCostPaise: details.billedCarrierCostPaise } }
    );
  return details;
}

export async function shipmentDocument(id, kind, customer) {
  const order = await ownedOrder(id, customer);
  const s = await findShipment(id);
  if (!s.awb || s.status === "cancelled") throw conflict("Shipment document unavailable");
  return kind === "label" ? provider.getShippingLabel(s) : provider.getDocument(kind, s, order);
}

// The provider adapter has already validated the origin, path and file extension.
export async function downloadDocument(doc) {
  if (!doc.url) return Buffer.from(doc.content, "utf8");
  try {
    const response = await fetch(doc.url, {
      redirect: "error",
      signal: AbortSignal.timeout(settings.timeoutMs),
    });
    if (!response.ok || !response.body) throw conflict("Document unavailable");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 10 * 1024 * 1024) throw conflict("Document exceeds download limit");
      chunks.push(chunk);
    }
    const pdf = Buffer.concat(chunks);
    if (pdf.subarray(0, 5).toString() !== "%PDF-") throw conflict("Document unavailable");
    return pdf;
  } catch {
    throw new ApiError(502, "Carrier document download unavailable");
  }
}
