"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { OrderSection } from "@/components/orders/OrderSections";
import api from "@/services/admin/axios";

const reasons = [
  "Customer unavailable",
  "Incorrect address",
  "Customer refused delivery",
  "Customer requested rescheduling",
];
const labels = {
  pickup_scheduled: "Schedule pickup",
  picked_up: "Simulate pickup",
  in_transit: "Simulate transit",
  out_for_delivery: "Simulate out for delivery",
  delivered: "Simulate delivery",
};

export function MockShippingControls({ order, reload }) {
  const { shipment } = order;
  const [reason, setReason] = useState(reasons[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function patch(body) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api.patch("/shipping/mock/" + order._id + "/status", body);
    } catch (error) {
      setError(error.response?.data?.message || "Mock operation unavailable");
    } finally {
      await reload();
      setBusy(false);
    }
  }
  const action = (label, body) => (
    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => patch(body)}>
      {label}
    </Button>
  );
  const { status, nextMockStatus, cancellationPending } = shipment;
  const pickup = ["created", "pickup_scheduled"].includes(status);
  const canStartReturn = [
    "delivery_failed",
    "picked_up",
    "in_transit",
    "out_for_delivery",
  ].includes(status);
  const showCollection = status === "delivered" && order.payment.method === "cod";
  if (
    ["cancelled", "return_received", "rto_delivered"].includes(status) ||
    (status === "delivered" && !showCollection)
  )
    return null;
  return (
    <OrderSection title="Mock shipment controls">
      <div className="flex flex-wrap gap-2">
        {nextMockStatus && action(labels[nextMockStatus], { status: nextMockStatus })}
        {status === "delivery_failed" &&
          shipment.resolutionStatus !== "rto_accepted" &&
          action("Simulate another delivery attempt", { status: "out_for_delivery" })}
        {canStartReturn && action("Simulate return started", { status: "rto_initiated" })}
        {status === "rto_initiated" &&
          action("Simulate return transit", { status: "rto_in_transit" })}
        {status === "rto_in_transit" &&
          action("Simulate return delivered", { status: "rto_delivered" })}
        {showCollection && action("Simulate collection", { collection: "collected" })}
        {showCollection &&
          shipment.codCollection?.status !== "collected" &&
          action("Simulate pending collection", { collection: "pending" })}
        {cancellationPending && action("Simulate cancellation confirmed", { status: "cancelled" })}
        {cancellationPending &&
          status === "pickup_scheduled" &&
          action("Simulate pickup during cancellation", { status: "picked_up" })}
      </div>
      {status === "out_for_delivery" && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1">
            Failure reason
            <select
              className="h-9 rounded-md border bg-background px-2"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            >
              {reasons.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          {action("Simulate unsuccessful delivery", { status: "delivery_failed", reason })}
        </div>
      )}
      {pickup && !cancellationPending && (
        <label className="grid w-fit gap-1">
          Cancellation response
          <select
            disabled={busy}
            className="h-9 rounded-md border bg-background px-2"
            value={shipment.mockFault || shipment.mockCancelOutcome || "immediate"}
            onChange={(event) => {
              const value = event.target.value;
              patch(
                ["failure", "timeout"].includes(value)
                  ? { fault: value }
                  : { fault: null, cancelOutcome: value }
              );
            }}
          >
            <option value="immediate">Immediate confirmation</option>
            <option value="pending">Pending confirmation</option>
            <option value="failure">Rejected</option>
            <option value="timeout">Request timeout</option>
          </select>
        </label>
      )}
      {status === "delivery_failed" && (
        <label className="grid w-fit gap-1">
          Delivery resolution response
          <select
            disabled={busy}
            className="h-9 rounded-md border bg-background px-2"
            value={shipment.mockNdrFault || ""}
            onChange={(event) => patch({ ndrFault: event.target.value || null })}
          >
            <option value="">Accepted</option>
            <option value="failure">Rejected</option>
            <option value="timeout">Request timeout</option>
          </select>
        </label>
      )}
      {error && <p role="alert">{error}</p>}
    </OrderSection>
  );
}
