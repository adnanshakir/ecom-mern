import { logger } from "../config/logger.js";
import mongoose from "mongoose";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import ApiError from "../utils/apiError.js";
import { resolveOrderItemImage, sendTemplateToCustomer } from "./notificationService.js";
import { recordDeliveryScans, returns } from "./ndrTracking.js";
import { carrierTimestamp } from "../utils/shippingDates.js";
import { notifyShippingCustomer } from "./shippingNotifications.js";

export const shipmentStages = [
  "created",
  "pickup_scheduled",
  "picked_up",
  "in_transit",
  "out_for_delivery",
  "delivered",
];
const fulfillment = {
  created: "packed",
  pickup_scheduled: "packed",
  picked_up: "shipped",
  in_transit: "shipped",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
};
const terminal = new Set(["delivered", "cancelled", "rto_delivered", "return_received"]);
export const beforePickup = (status) => ["created", "pickup_scheduled"].includes(status);
export const shipmentEvent = (status) => ({
  status,
  providerStatus: status,
  at: new Date().toISOString(),
  location: "",
});

export function nextShipmentStatus(current, incoming) {
  if (incoming === current || terminal.has(current)) return current;
  if (incoming === "cancelled") return beforePickup(current) ? incoming : current;
  const returnStage = returns.indexOf(current);
  const incomingReturnStage = returns.indexOf(incoming);
  if (returnStage >= 0) return incomingReturnStage > returnStage ? incoming : current;
  if (incomingReturnStage >= 0 && incoming !== "return_received") return incoming;
  if (incoming === "delivery_failed" && shipmentStages.includes(current)) return incoming;
  if (current === "delivery_failed")
    return ["out_for_delivery", "delivered"].includes(incoming) ? incoming : current;
  return shipmentStages.indexOf(incoming) > shipmentStages.indexOf(current) ? incoming : current;
}

export function withShipment(order, shipment) {
  const value = order.toObject ? order.toObject() : order;
  const status = shipment && fulfillment[shipment.status];
  return {
    ...value,
    ...(status && value.orderStatus !== "cancelled" && { orderStatus: status }),
    shipmentStatus: shipment?.status ?? null,
    cancellationNeedsReview: Boolean(
      value.shippingCancellationRequested && shipment?.cancellationConflict
    ),
    deliveryResolution: shipment?.resolutionStatus ?? null,
    codPaymentDue:
      shipment?.status === "return_received" && value.payment?.method === "cod"
        ? !["not_applicable", undefined].includes(shipment.codCollection?.status)
        : undefined,
    codCollectionConfirmed: shipment?.codCollection?.status === "collected",
  };
}

export async function synchronizeShipment(id, getUpdate) {
  const { shipment, notice } = await mongoose.connection.transaction(async (session) => {
    const shipment = await Shipment.findById(id).session(session);
    if (!shipment) throw new ApiError(404, "Shipment not found");
    const update = getUpdate(shipment);
    if (!update) return { shipment };
    const { status, history = [], providerStatus, ...fields } = update;
    const previous = shipment.status;
    const previousNdr = String(shipment.activeNdr || "");
    const eventKey = (event) =>
      JSON.stringify([
        event.status,
        event.providerStatus,
        carrierTimestamp(event.at) || event.at || "",
        event.location || "",
      ]);
    const keys = new Set(shipment.history.map(eventKey));
    shipment.set(fields);
    const scans = history
      .filter((event) => !keys.has(eventKey(event)))
      .sort((a, b) => (carrierTimestamp(a.at) || "").localeCompare(carrierTimestamp(b.at) || ""));
    let next =
      previous === "processing" && update.awb && status === "cancelled" ? "created" : previous;
    const lifecycleScans = [];
    for (const event of scans) {
      const at = carrierTimestamp(event.at);
      if (event.status === "cancelled" && status !== "cancelled") continue;
      if (
        event.status !== "cancelled" &&
        (!shipment.lastCarrierEventAt || (at && new Date(at) >= shipment.lastCarrierEventAt))
      ) {
        const candidate = nextShipmentStatus(next, event.status);
        if (candidate !== next || event.status === next) {
          if (at) shipment.lastCarrierEventAt = new Date(at);
          if (event.status !== "delivery_failed" || at) {
            next = candidate;
            lifecycleScans.push(event);
          }
        }
      }
      if (event.status !== "cancelled") {
        const key = eventKey(event);
        if (!keys.has(key)) shipment.history.push(event);
        keys.add(key);
      }
    }
    if (
      status === "cancelled" &&
      beforePickup(next) &&
      history.some((event) =>
        [
          "picked_up",
          "in_transit",
          "out_for_delivery",
          "delivery_failed",
          "delivered",
          ...returns,
        ].includes(event.status)
      )
    ) {
      next = "picked_up";
    }
    if (
      status !== "delivery_failed" &&
      !(next === "delivery_failed" && status === "out_for_delivery")
    )
      next = nextShipmentStatus(next, status);
    if (next === "cancelled") {
      for (const event of scans.filter((event) => event.status === "cancelled")) {
        if (!keys.has(eventKey(event))) shipment.history.push(event);
        keys.add(eventKey(event));
      }
    }
    const ndr = await recordDeliveryScans(shipment, lifecycleScans, session);
    if (next === "delivery_failed" && ndr && ndr.status !== "resolved") {
      if (String(shipment.activeNdr) !== String(ndr._id)) {
        shipment.reattemptDate = undefined;
        shipment.resolutionStatus = undefined;
        shipment.resolutionRequestedAt = undefined;
      }
      shipment.activeNdr = ndr._id;
    } else if (next !== "delivery_failed" && shipment.activeNdr) {
      await recordDeliveryScans(
        shipment,
        [{ status: next, at: new Date().toISOString() }],
        session
      );
      shipment.activeNdr = undefined;
      shipment.resolutionStatus = undefined;
      shipment.reattemptDate = undefined;
      shipment.resolutionRequestedAt = undefined;
    }
    shipment.status = next;
    if (status === next && providerStatus) shipment.providerStatus = providerStatus;
    else if (next !== previous) {
      shipment.providerStatus =
        history.find((event) => event.status === next)?.providerStatus || next;
    }
    if (next === "delivered" && !shipment.deliveredAt) {
      const delivered = history.find(
        (event) => event.status === "delivered" && Number.isFinite(Date.parse(event.at))
      );
      shipment.deliveredAt = delivered ? new Date(delivered.at) : (fields.lastSyncAt ?? new Date());
    }
    if (next === "cancelled") {
      shipment.cancelledAt ??= new Date();
      shipment.cancellationPending = false;
      shipment.cancellationConflict = undefined;
    } else if (shipment.cancellationPending && !beforePickup(next)) {
      shipment.cancellationPending = false;
      shipment.cancellationConflict = "Carrier reported pickup or progression during cancellation";
    }
    if (returns.includes(next) && shipment.codCollection?.status === "collected")
      shipment.codCollection = { ...shipment.codCollection, status: "disputed" };
    await shipment.save({ session });

    let notice;
    if (next === "cancelled") {
      await Order.updateOne(
        { _id: id },
        [
          {
            $set: {
              orderStatus: {
                $cond: [{ $in: ["$orderStatus", ["placed", "packed"]] }, "placed", "$orderStatus"],
              },
            },
          },
          { $unset: "shippingBookingActive" },
        ],
        { session, updatePipeline: true }
      );
    } else if (fulfillment[next]) {
      const changed = await Order.findOneAndUpdate(
        { _id: id, orderStatus: { $nin: ["cancelled", "delivered", fulfillment[next]] } },
        { $set: { orderStatus: fulfillment[next] } },
        { session }
      );
      if (changed && ["shipped", "delivered"].includes(fulfillment[next]))
        notice = { order: changed, template: "order_" + fulfillment[next] };
    }
    const newFailure = next === "delivery_failed" && ndr && String(ndr._id) !== previousNdr;
    const returnUpdate =
      next !== previous && ["rto_initiated", "rto_in_transit", "rto_delivered"].includes(next);
    if (newFailure || returnUpdate) {
      const order = await Order.findById(id).session(session);
      if (order)
        notice = {
          order,
          operational: true,
          template: newFailure
            ? "delivery_unsuccessful"
            : next === "rto_delivered"
              ? "return_carrier_delivered"
              : returns.includes(previous)
                ? null
                : "return_started",
        };
    }
    return { shipment, notice };
  });
  if (notice?.template && notice.operational) {
    notifyShippingCustomer(notice.order, notice.template);
  } else if (notice?.template) {
    const { order, template } = notice;
    resolveOrderItemImage(order)
      .then((imageUrl) =>
        sendTemplateToCustomer(template, order.customer, {
          orderNumber: order.orderNumber,
          link: "/account/orders/" + order._id,
          imageUrl,
        })
      )
      .catch((error) => logger.error("operation.failed", { error }));
  }
  return shipment;
}
