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
  rto_initiated: "Shipment returning to sender",
  rto_delivered: "Shipment returned to sender",
};

export const returnShipmentNotice = (status) =>
  status === "rto_initiated" || status === "rto_delivered" ? eventLabels[status] : null;

export const terminalShipment = (status) =>
  ["cancelled", "delivered", "rto_delivered"].includes(status);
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
  const cancelled = order.orderStatus === "cancelled";
  const paymentPending =
    order.payment?.method !== "cod" && ["pending", "failed"].includes(order.payment?.status);
  const active =
    cancelled || paymentPending ? -1 : stages.findIndex(([key]) => key === order.orderStatus);
  return stages.map(([key, label, statuses], index) => {
    const scanTime = events.find(
      (event) => statuses.includes(event.status) && Number.isFinite(Date.parse(event.at))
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
