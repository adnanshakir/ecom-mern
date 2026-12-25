"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Copy, MoreHorizontal } from "lucide-react";
import api from "@/services/admin/axios";
import { downloadDocument } from "@/services/shippingDocuments";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmOrderAction } from "@/components/orders/ConfirmOrderAction";
import {
  DeliveryProgress,
  OrderSection,
  TrackingHistory,
  orderDate,
  statusLabel,
} from "@/components/orders/OrderSections";

const mockLabels = {
  pickup_scheduled: "Schedule pickup",
  picked_up: "Simulate pickup",
  in_transit: "Simulate transit",
  out_for_delivery: "Simulate out for delivery",
  delivered: "Simulate delivery",
};

export function ShippingActions({ order, allowed, reload }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const { shipment, payment } = order;
  const bookingStage = ["placed", "packed"].includes(order.orderStatus);
  const beforePickup = ["created", "pickup_scheduled"].includes(shipment?.status);
  const awaitingBooking = !shipment || shipment.status === "failed";
  const canBook =
    allowed &&
    awaitingBooking &&
    bookingStage &&
    !order.shippingBookingActive &&
    order.stockDeducted &&
    !order.stockRestored &&
    !order.fulfillmentRecoveryNeeded &&
    (!payment.refundStatus || payment.refundStatus === "none") &&
    (order.shippingMode
      ? order.shippingMode === order.shipmentSetup?.mode
      : order.shipmentSetup?.mode !== "production") &&
    (payment.method === "cod"
      ? order.codConfirmedAt && payment.status === "pending"
      : payment.status === "paid" &&
        payment.paidAt &&
        payment.razorpayPaymentId &&
        (order.shipmentSetup?.mode !== "production" || payment.gatewayMode === "live"));
  const canCancelOrder = allowed && order.cancellationEligible;
  const hasDocuments = shipment?.awb && shipment.status !== "cancelled";
  const parcel = order.shippingPackage;
  const base = "/shipping/" + order._id;

  async function run(action, targetStatus) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    const reloadOrder = [
      "create",
      "advance",
      "sync",
      "awb",
      "cancel",
      "cancelOrder",
      "pack",
      "legacyStatus",
    ].includes(action);
    try {
      if (["label", "invoice", "manifest"].includes(action)) {
        await downloadDocument(api, order._id, action);
      } else if (action === "copy") {
        await navigator.clipboard.writeText(shipment.awb);
        setMessage("AWB copied");
      } else if (action === "create") {
        await api.post("/shipping/create", { orderId: order._id });
      } else if (action === "warehouses") {
        const { data } = await api.get("/shipping/warehouses");
        setMessage(
          data.data.map((warehouse) => warehouse.name + " ? " + warehouse.pincode).join(", ") ||
            "No pickup locations available"
        );
      } else if (action === "advance") {
        await api.patch("/shipping/mock/" + order._id + "/status", {
          status: shipment.nextMockStatus,
        });
      } else if (action === "cancelOrder") {
        await api.post("/orders/" + order._id + "/cancel");
      } else if (action === "pack" || action === "legacyStatus") {
        await api.patch("/orders/" + order._id + "/status", {
          orderStatus: action === "pack" ? "packed" : targetStatus,
        });
      } else if (action === "details" || action === "awb") {
        const { data } = await api.get(base + "/" + action);
        const details = data.data;
        setMessage(
          [
            details.courier,
            details.awb,
            details.providerStatus,
            details.estimatedDelivery,
            details.billedCarrierCostPaise != null &&
              "Carrier billed INR " + (details.billedCarrierCostPaise / 100).toFixed(2),
          ]
            .filter(Boolean)
            .join(" ? ")
        );
      } else {
        const { data } = await api.post(base + "/" + action);
        if (data.data.stale)
          setMessage("Carrier tracking is unavailable. Showing the last update.");
        else if (data.data.cancellationPending)
          setMessage("Awaiting carrier cancellation confirmation.");
      }
    } catch (error) {
      setMessage(error.response?.data?.message || "Shipping operation unavailable");
    } finally {
      if (reloadOrder) await reload();
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <OrderSection title="Shipment">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="font-medium">
            {shipment ? statusLabel(shipment.status) : "Awaiting booking"}
          </p>
          {allowed && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="sm" variant="outline" />} disabled={busy}>
                <MoreHorizontal /> Shipment options
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => run("warehouses")}>
                  Pickup locations
                </DropdownMenuItem>
                {shipment?.awb && (
                  <DropdownMenuItem onClick={() => run("details")}>
                    Carrier details
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {shipment?.awb ? (
          <dl className="grid gap-1 text-muted-foreground">
            <div className="flex flex-wrap items-center gap-x-2">
              <dt>Courier</dt>
              <dd className="text-foreground">{shipment.courier}</dd>
            </div>
            <div className="flex flex-wrap items-center gap-x-2">
              <dt>AWB</dt>
              <dd className="break-all font-mono text-foreground">{shipment.awb}</dd>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Copy AWB"
                disabled={busy}
                onClick={() => run("copy")}
              >
                <Copy />
              </Button>
            </div>
            {shipment.bookedAt && (
              <div className="flex flex-wrap gap-x-2">
                <dt>Booked</dt>
                <dd className="text-foreground">{orderDate(shipment.bookedAt)}</dd>
              </div>
            )}
          </dl>
        ) : (
          <dl className="grid gap-1 text-muted-foreground">
            {allowed && (
              <div className="flex flex-wrap gap-x-2">
                <dt>Pickup location</dt>
                <dd className="text-foreground">{order.shipmentSetup?.pickupId}</dd>
              </div>
            )}
            <div className="flex flex-wrap gap-x-2">
              <dt>Courier</dt>
              <dd className="text-foreground">
                {order.shippingOption?.courier || "Selected at booking"}
              </dd>
            </div>
            {parcel && (
              <div className="flex flex-wrap gap-x-2">
                <dt>Package</dt>
                <dd className="text-foreground">
                  {parcel.weightKg} kg ? {parcel.lengthCm} ? {parcel.widthCm} ? {parcel.heightCm} cm
                </dd>
              </div>
            )}
            {allowed && awaitingBooking && (
              <div className="flex flex-wrap gap-x-2">
                <dt>Eligibility</dt>
                <dd className="text-foreground">
                  {canBook ? "Ready to book" : "Booking unavailable"}
                </dd>
              </div>
            )}
          </dl>
        )}
        {allowed && shipment?.cancellationPending && shipment.cancellationRequestedAt && (
          <p className="text-sm text-muted-foreground">
            Cancellation requested at{" "}
            <time dateTime={shipment.cancellationRequestedAt}>{shipment.cancellationRequestedAt}</time>
          </p>
        )}
        <DeliveryProgress order={order} shipment={shipment} />
        {allowed && (
          <div className="flex flex-wrap gap-2 border-t pt-3">
            {canBook && (
              <Button disabled={busy} onClick={() => run("create")}>
                Book shipment
              </Button>
            )}
            {canBook && order.orderStatus === "placed" && (
              <Button variant="outline" disabled={busy} onClick={() => run("pack")}>
                Mark packed
              </Button>
            )}
            {order.legacyFulfillmentTargets?.includes("shipped") && (
              <ConfirmOrderAction
                title="Mark shipped"
                description="Mark this paid order as shipped without a carrier booking."
                disabled={busy}
                onConfirm={() => run("legacyStatus", "shipped")}
              />
            )}
            {order.legacyFulfillmentTargets?.includes("delivered") && (
              <ConfirmOrderAction
                title="Mark delivered"
                description="Mark this paid order as delivered without a carrier booking."
                disabled={busy}
                onConfirm={() => run("legacyStatus", "delivered")}
              />
            )}
            {shipment?.status === "processing" && !shipment.awb && (
              <Button disabled={busy} onClick={() => run("awb")}>
                Find assigned AWB
              </Button>
            )}
            {shipment?.awb && shipment.status !== "cancelled" && (
              <Button variant="outline" disabled={busy} onClick={() => run("sync")}>
                Sync shipment
              </Button>
            )}
          </div>
        )}
        {message && (
          <p role="status" className="break-all text-muted-foreground">
            {message}
          </p>
        )}
      </OrderSection>
      <TrackingHistory shipment={shipment} />
      {allowed && shipment?.mockControls && shipment.nextMockStatus && (
        <OrderSection title="Mock shipment controls">
          <p className="text-muted-foreground">Current status ? {statusLabel(shipment.status)}</p>
          <Button
            className="w-fit"
            variant="outline"
            disabled={busy}
            onClick={() => run("advance")}
          >
            {mockLabels[shipment.nextMockStatus]}
          </Button>
        </OrderSection>
      )}
      {((allowed && hasDocuments) || payment.status === "paid") && (
        <OrderSection title="Documents">
          <div className="flex flex-wrap gap-2">
            {payment.status === "paid" && (
              <Button asChild variant="outline">
                <Link href={"/admin/orders/" + order._id + "/invoice"}>Order invoice</Link>
              </Button>
            )}
            {allowed && hasDocuments && (
              <>
                <Button variant="outline" disabled={busy} onClick={() => run("label")}>
                  Shipping label
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => run("invoice")}>
                  Carrier invoice
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => run("manifest")}>
                  Manifest
                </Button>
              </>
            )}
          </div>
        </OrderSection>
      )}
      {allowed && ((beforePickup && !shipment.cancellationPending) || canCancelOrder) && (
        <OrderSection title="Cancellation">
          <div className="flex flex-wrap gap-2">
            {beforePickup && !shipment.cancellationPending && (
              <ConfirmOrderAction
                title="Cancel shipment"
                disabled={busy}
                description="Request cancellation of the carrier booking. The order, stock and payment are kept as they are."
                onConfirm={() => run("cancel")}
              />
            )}
            {canCancelOrder && (
              <ConfirmOrderAction
                title={
                  payment.status === "refund_pending" ? "Reconcile cancellation" : "Cancel order"
                }
                disabled={busy}
                description={
                  payment.method === "cod"
                    ? "Cancel the order and restore its stock once any booked shipment is confirmed cancelled."
                    : "Cancel any booked shipment, refund the captured payment and restore stock after confirmation."
                }
                onConfirm={() => run("cancelOrder")}
              />
            )}
          </div>
        </OrderSection>
      )}
    </>
  );
}
