import mongoose from "mongoose";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import ApiError from "../utils/apiError.js";
import { resolveOrderItemImage, sendTemplateToCustomer } from "./notificationService.js";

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
const ranks = [...shipmentStages, "rto_initiated", "rto_delivered"];
const terminal = new Set(["delivered", "cancelled", "rto_delivered"]);
export const beforePickup = (status) => ["created", "pickup_scheduled"].includes(status);
export const shipmentEvent = (status) => ({
  status,
  providerStatus: status,
  at: new Date().toISOString(),
  location: "",
});

function nextShipmentStatus(current, incoming) {
  if (incoming === current || terminal.has(current)) return current;
  if (incoming === "cancelled") return beforePickup(current) ? incoming : current;
  return ranks.indexOf(incoming) > ranks.indexOf(current) ? incoming : current;
}

export function withShipment(order, shipment) {
  const value = order.toObject ? order.toObject() : order;
  const status = shipment && fulfillment[shipment.status];
  return {
    ...value,
    ...(status && value.orderStatus !== "cancelled" && { orderStatus: status }),
    shipmentStatus: shipment?.status ?? null,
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
    const observed = history.reduce(
      (state, event) => (ranks.indexOf(event.status) > ranks.indexOf(state) ? event.status : state),
      previous
    );
    const baseline =
      ranks.indexOf(observed) >= ranks.indexOf("picked_up")
        ? observed
        : previous === "processing" && update.awb && status === "cancelled"
          ? "created"
          : previous;
    const next = terminal.has(previous) ? previous : nextShipmentStatus(baseline, status);
    const eventKey = (event) =>
      JSON.stringify([event.status, event.providerStatus, event.at || "", event.location || ""]);
    const keys = new Set(shipment.history.map(eventKey));
    for (const event of history) {
      if (event.status === "cancelled" && next !== "cancelled") continue;
      const key = eventKey(event);
      if (keys.has(key)) continue;
      shipment.history.push(event);
      keys.add(key);
    }
    shipment.set(fields);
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
      shipment.deliveredAt = delivered
        ? new Date(delivered.at)
        : (fields.lastSyncAt ?? new Date());
    }
    if (next === "cancelled") {
      shipment.cancelledAt ??= new Date();
      shipment.cancellationPending = false;
    }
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
    return { shipment, notice };
  });
  if (notice) {
    const { order, template } = notice;
    resolveOrderItemImage(order)
      .then((imageUrl) =>
        sendTemplateToCustomer(template, order.customer, {
          orderNumber: order.orderNumber,
          link: "/account/orders/" + order._id,
          imageUrl,
        })
      )
      .catch(console.error);
  }
  return shipment;
}
