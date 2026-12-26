export const stages = [
  ["placed", "Order placed", []],
  ["packed", "Processing", ["created", "pickup_scheduled"]],
  ["shipped", "Shipped", ["picked_up", "in_transit"]],
  ["out_for_delivery", "Out for delivery", ["out_for_delivery"]],
  ["delivered", "Delivered", ["delivered"]],
];

const eventLabels = {
  created: "Shipment created",
  pickup_scheduled: "Pickup scheduled",
  picked_up: "Picked up",
  in_transit: "In transit",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Shipment cancelled",
  failed: "Shipment failed",
  delivery_failed: "Delivery attempted",
  rto_initiated: "Return started",
  rto_in_transit: "Returning to sender",
  rto_delivered: "Returned to sender",
  return_received: "Return received",
};

export function deliveryStatus(order, shipment = order.shipment) {
  const status = shipment?.status || order.shipmentStatus;
  const resolution = shipment?.resolutionStatus || order.deliveryResolution;
  if (order.orderStatus === "cancelled") return "Order cancelled";
  const returnNotice = returnShipmentNotice(status);
  if (returnNotice) return returnNotice;
  if (order.cancellationNeedsReview) return "Cancellation under review";
  if (order.shippingCancellationRequested) return "Cancellation pending";
  if (status === "delivery_failed") {
    if (resolution === "reattempt_accepted") return "Delivery reattempt requested";
    if (resolution === "rto_accepted") return "Return requested";
    return "Delivery unsuccessful";
  }
  return null;
}

export const returnShipmentNotice = (status) =>
  ["rto_initiated", "rto_in_transit"].includes(status)
    ? "Shipment returning to sender"
    : ["rto_delivered", "return_received"].includes(status)
      ? "Shipment returned to sender"
      : null;

export const terminalShipment = (status) =>
  ["cancelled", "delivered", "rto_delivered", "return_received"].includes(status);
export const hasShipmentDocuments = (shipment) =>
  Boolean(shipment?.awb && shipment.status !== "cancelled");

export function trackingEvents(history = []) {
  const seen = new Set();
  const events = [];
  for (const event of history) {
    const time = Date.parse(event.at);
    const label =
      eventLabels[event.status] || event.providerStatus || event.status || "Carrier update";
    const location = event.location?.trim();
    const detail = event.providerStatus?.replaceAll("_", " ").trim();
    const detailText =
      detail?.toLowerCase() === label.toLowerCase() ||
      detail?.toLowerCase() === event.status?.replaceAll("_", " ")
        ? ""
        : detail;
    const key = JSON.stringify([
      label.toLowerCase(),
      detailText?.toLowerCase() || "",
      Number.isFinite(time) ? time : event.at || "",
      location?.toLowerCase() || "",
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ ...event, key, label, location, detail: detailText });
  }
  const known = events.filter((event) => Number.isFinite(Date.parse(event.at)));
  known.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let index = 0;
  return events.map((event) => (Number.isFinite(Date.parse(event.at)) ? known[index++] : event));
}

export function deliveryMilestones(order, shipment, events = trackingEvents(shipment?.history)) {
  const status = shipment?.status || order.shipmentStatus;
  if (status === "delivery_failed")
    return [
      {
        key: "placed",
        label: "Order placed",
        complete: true,
        at: order.createdAt,
      },
      {
        key: "shipped",
        label: "Shipped",
        complete: true,
        at: events.find((event) => event.status === "picked_up")?.at,
      },
      {
        key: "delivery_failed",
        label: "Delivery attempted",
        current: true,
        at: events.findLast((event) => event.status === "delivery_failed")?.at,
      },
    ];
  if (["rto_initiated", "rto_in_transit", "rto_delivered", "return_received"].includes(status)) {
    const returned = ["rto_delivered", "return_received"].includes(status);
    return [
      {
        key: "placed",
        label: "Order placed",
        complete: true,
        at: order.createdAt,
      },
      {
        key: "shipped",
        label: "Shipped",
        complete: true,
        at: events.find((event) => event.status === "picked_up")?.at,
      },
      {
        key: "rto_initiated",
        label: "Returning to sender",
        complete: returned,
        current: !returned,
        at: events.find((event) => event.status === "rto_initiated")?.at,
      },
      {
        key: "rto_delivered",
        label: "Returned to sender",
        complete: returned,
        at: events.find((event) => event.status === "rto_delivered")?.at,
      },
    ];
  }
  const cancelled = order.orderStatus === "cancelled";
  const paymentPending =
    order.payment?.method !== "cod" && ["pending", "failed"].includes(order.payment?.status);
  const active =
    cancelled || paymentPending ? -1 : stages.findIndex(([key]) => key === order.orderStatus);
  return stages.map(([key, label, statuses], index) => {
    const scanTime = events.find(
      (event) => statuses.includes(event.status) && Number.isFinite(Date.parse(event.at)),
    )?.at;
    const complete =
      index < active || (key === "delivered" && index === active) || (index === 0 && active === -1);
    const current = index === active && !complete;
    const date =
      key === "placed"
        ? order.createdAt
        : key === "packed"
          ? shipment?.bookedAt || scanTime
          : key === "delivered"
            ? shipment?.deliveredAt || scanTime
            : scanTime;
    return { key, label, complete, current, at: complete || current ? date : undefined };
  });
}
