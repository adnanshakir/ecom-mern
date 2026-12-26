import test from "node:test";
import assert from "node:assert/strict";
import {
  deliveryMilestones,
  deliveryStatus,
  returnShipmentNotice,
  trackingEvents,
} from "../src/lib/deliveryTimeline.mjs";

const delivery = { status: "delivered", at: "2026-12-22T12:00:00.000Z" };
const pickup = { status: "picked_up", at: "2026-12-21T08:00:00.000Z", location: "Mumbai" };
const order = { orderStatus: "delivered", payment: { method: "cod", status: "pending" } };

test("displays carrier events chronologically and deduplicates an equivalent timestamp", () => {
  const events = trackingEvents([delivery, pickup, { ...pickup, at: "2026-12-21T13:30:00+05:30" }]);
  assert.deepEqual(
    events.map(({ label }) => label),
    ["Picked up", "Delivered"],
  );
  assert.equal(events[0].location, "Mumbai");
});

test("labels a return from shipment state without a carrier history scan", () => {
  assert.equal(returnShipmentNotice("rto_initiated"), "Shipment returning to sender");
  assert.equal(returnShipmentNotice("rto_delivered"), "Shipment returned to sender");
  assert.equal(returnShipmentNotice("out_for_delivery"), null);
});

test("delivered completes the final stage using recorded shipment time", () => {
  const stages = deliveryMilestones(order, { deliveredAt: delivery.at, history: [pickup] });
  assert.ok(stages.every(({ complete }) => complete));
  assert.equal(stages.at(-1).at, delivery.at);
  assert.equal(deliveryMilestones(order, { history: [] }).at(-1).at, undefined);
});

test("cancelled and active orders never complete future milestones", () => {
  const shipment = { history: [delivery] };
  const cancelled = deliveryMilestones({ ...order, orderStatus: "cancelled" }, shipment);
  assert.equal(cancelled.filter(({ complete }) => complete).length, 1);
  assert.equal(cancelled.at(-1).at, undefined);
  const active = deliveryMilestones({ ...order, orderStatus: "shipped" }, shipment);
  assert.equal(active[2].current, true);
  assert.equal(active.at(-1).complete, false);
});

test("preserves multiple attempts and ends a return without a successful customer delivery", () => {
  const history = [
    pickup,
    { status: "delivery_failed", at: "2026-12-22T10:00:00Z" },
    { status: "delivery_failed", at: "2026-12-22T11:00:00Z" },
    { ...delivery, status: "rto_delivered" },
  ];
  const shipment = { status: "return_received", history };
  assert.equal(
    trackingEvents(history).filter((item) => item.label === "Delivery attempted").length,
    2,
  );
  assert.equal(
    deliveryMilestones(order, shipment).some((step) => step.key === "delivered"),
    false,
  );
  assert.equal(deliveryMilestones(order, shipment).at(-1).label, "Returned to sender");
  assert.equal(
    deliveryStatus(order, {
      status: "delivery_failed",
      resolutionStatus: "reattempt_accepted",
    }),
    "Delivery reattempt requested",
  );
});
