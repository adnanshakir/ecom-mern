"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ClipboardList, FileText, RefreshCw, Tag } from "lucide-react";
import api from "@/services/admin/axios";
import { downloadDocument } from "@/services/shippingDocuments";
import { Button } from "@/components/ui/button";
import { ConfirmOrderAction } from "@/components/orders/ConfirmOrderAction";
import {
  OrderSection,
  PurchasedItem,
  orderDate,
  statusLabel,
} from "@/components/orders/OrderSections";
import { CarrierEvents, DeliveryTimeline } from "@/components/orders/DeliveryTimeline";
import { CopyAwb, ShipmentAwb, ShipmentIconButton } from "@/components/orders/ShipmentActions";
import { hasShipmentDocuments, terminalShipment } from "@/lib/deliveryTimeline.mjs";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDown } from "lucide-react";
import { DeliveryOperations } from "./DeliveryOperations";
import { MockShippingControls } from "./MockShippingControls";

const documents = [
  ["label", "Download shipping label", Tag],
  ["invoice", "Download invoice", FileText],
  ["manifest", "Download manifest", ClipboardList],
];

function PickupLocation({ pickup }) {
  if (!pickup) return <p className="text-muted-foreground">Pickup address unavailable</p>;
  return (
    <address className="min-w-0 break-words not-italic text-muted-foreground">
      <p className="font-medium text-foreground">{pickup.name || "Pickup warehouse"}</p>
      {pickup.address && <p>{pickup.address}</p>}
      <p>{[pickup.city, pickup.state, pickup.pincode].filter(Boolean).join(", ")}</p>
      {(pickup.contactName || pickup.phone || pickup.email) && (
        <p>{[pickup.contactName, pickup.phone, pickup.email].filter(Boolean).join(" · ")}</p>
      )}
    </address>
  );
}

export function ShippingActions({ order, allowed, reload }) {
  const [message, setMessage] = useState("");
  const [operations, setOperations] = useState({});
  const inProgress = useRef(new Set());
  const { shipment, payment } = order;
  const bookingStage = ["placed", "packed"].includes(order.orderStatus);
  const beforePickup = ["created", "pickup_scheduled"].includes(shipment?.status);
  const awaitingBooking =
    !shipment ||
    shipment.status === "failed" ||
    (shipment.status === "cancelled" && order.shipmentSetup?.rebookEnabled);
  const canBook =
    allowed &&
    awaitingBooking &&
    bookingStage &&
    !order.shippingBookingActive &&
    !order.shippingCancellationRequested &&
    order.stockDeducted &&
    !order.stockRestored &&
    !order.fulfillmentRecoveryNeeded &&
    (!payment.refundStatus || payment.refundStatus === "none") &&
    (order.shippingMode
      ? order.shippingMode === order.shipmentSetup?.mode
      : order.shipmentSetup?.mode !== "production") &&
    payment.method === "razorpay" &&
    payment.status === "paid" &&
    payment.paidAt &&
    payment.razorpayPaymentId &&
    (order.shipmentSetup?.mode !== "production" || payment.gatewayMode === "live");
  const canCancelOrder = allowed && order.cancellationEligible;
  const refundStatus = order.cancellationRefundStatus;
  const canCheckRefund =
    allowed && refundStatus && refundStatus !== "processed" && payment.status === "refund_pending";
  const canRetryRefund =
    canCheckRefund && order.orderStatus === "cancelled" && refundStatus !== "processing";
  const canCancelShipment = allowed && beforePickup && !shipment.cancellationPending;
  const canRecoverAwb = allowed && shipment?.status === "processing" && !shipment.awb;
  const legacyTargets = allowed ? (order.legacyFulfillmentTargets ?? []) : [];
  const hasDocuments = allowed && hasShipmentDocuments(shipment);
  const canSync =
    allowed &&
    shipment?.awb &&
    (!terminalShipment(shipment.status) || shipment.cancellationPending);
  const parcel = shipment?.package || order.shippingPackage;
  const courier = shipment?.courier || order.shippingOption?.courier;
  const busy = Object.values(operations).includes("update");
  const base = "/shipping/" + order._id;

  async function run(action, isDocument = false, targetStatus) {
    const key = isDocument ? action : "update";
    if (inProgress.current.has(key)) return;
    inProgress.current.add(key);
    setOperations((current) => ({ ...current, [action]: isDocument ? "download" : "update" }));
    setMessage("");
    try {
      if (isDocument) await downloadDocument(api, order._id, action);
      else if (action === "create") await api.post("/shipping/create", { orderId: order._id });
      else if (action === "cancelOrder" || action.startsWith("refund/"))
        await api.post(
          "/orders/" + order._id + "/" + (action === "cancelOrder" ? "cancel" : action)
        );
      else if (action === "pack" || action === "legacyStatus")
        await api.patch("/orders/" + order._id + "/status", {
          orderStatus: action === "pack" ? "packed" : targetStatus,
        });
      else if (action === "awb") {
        const { data } = await api.get(base + "/awb");
        if (data.data.awb) setMessage("Carrier booking recovered.");
      } else {
        const { data } = await api.post(base + "/" + action);
        if (data.data.stale)
          setMessage("Carrier tracking is unavailable. Showing the last update.");
        else if (data.data.cancellationPending)
          setMessage("Awaiting carrier cancellation confirmation.");
        else if (action === "sync") setMessage("Shipment synchronized.");
      }
    } catch (error) {
      setMessage(error.response?.data?.message || "Shipping operation unavailable");
    } finally {
      try {
        if (!isDocument) await reload();
      } finally {
        inProgress.current.delete(key);
        setOperations((current) => ({ ...current, [action]: null }));
      }
    }
  }

  return (
    <>
      <OrderSection
        title="Order fulfilment"
        actions={
          (hasDocuments || canSync || payment.status === "paid") && (
            <div className="flex flex-wrap gap-1.5" aria-label="Shipment actions" role="group">
              {hasDocuments &&
                documents.map(([action, label, Icon]) => (
                  <ShipmentIconButton
                    key={action}
                    label={label}
                    icon={Icon}
                    busy={Boolean(operations[action])}
                    disabled={busy}
                    onClick={() => run(action, true)}
                  />
                ))}
              {payment.status === "paid" && (
                <Button asChild variant="outline" size="sm">
                  <Link href={"/admin/orders/" + order._id + "/invoice"}>Order invoice</Link>
                </Button>
              )}
              {hasDocuments && <CopyAwb key={shipment.awb} awb={shipment.awb} />}
              {canSync && (
                <ShipmentIconButton
                  label="Synchronize shipment"
                  icon={RefreshCw}
                  busy={Boolean(operations.sync)}
                  disabled={busy}
                  onClick={() => run("sync")}
                />
              )}
            </div>
          )
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <section className="grid min-w-0 content-start gap-1">
            <h3 className="font-medium">Shipment</h3>
            <p className="text-muted-foreground">
              {shipment ? statusLabel(shipment.status) : "Awaiting booking"}
            </p>
            {courier && (
              <p>
                <span className="text-muted-foreground">Courier</span> {courier}
              </p>
            )}
            {shipment?.awb && <ShipmentAwb awb={shipment.awb} copy={false} />}
            {parcel && (
              <p>
                <span className="text-muted-foreground">Package</span> {parcel.weightKg} kg ·{" "}
                {parcel.lengthCm} × {parcel.widthCm} × {parcel.heightCm} cm
              </p>
            )}
          </section>
          {allowed && (
            <section className="grid min-w-0 content-start gap-1">
              <h3 className="font-medium">Pickup location</h3>
              <PickupLocation pickup={order.shipmentSetup?.pickupLocation} />
            </section>
          )}
        </div>
        <section className="grid gap-3 border-t pt-3">
          <h3 className="font-medium">Delivery progress</h3>
          <DeliveryTimeline order={order} shipment={shipment} />
        </section>
        {shipment?.previousBookings?.length > 0 && (
          <Collapsible className="border-t pt-2">
            <CollapsibleTrigger
              render={<Button variant="ghost" size="sm" />}
              className="group min-h-11 px-2 text-muted-foreground"
            >
              Previous bookings{" "}
              <ChevronDown aria-hidden className="group-data-panel-open:rotate-180" />
            </CollapsibleTrigger>
            <CollapsibleContent className="grid gap-3 divide-y">
              {shipment.previousBookings.map((booking) => (
                <div key={booking.awb} className="grid gap-1 pb-2">
                  <p className="font-medium">{booking.courier || "Carrier booking"}</p>
                  <p className="text-muted-foreground">
                    Cancelled {orderDate(booking.cancelledAt)}
                  </p>
                  {booking.awb && <ShipmentAwb awb={booking.awb} copy={false} />}
                  <CarrierEvents history={booking.history} />
                </div>
              ))}
            </CollapsibleContent>
          </Collapsible>
        )}
        <section className="grid gap-3 border-t pt-3">
          <h3 className="font-medium">Ordered products</h3>
          <ul className="divide-y">
            {order.items.map((item, index) => (
              <PurchasedItem key={index} item={item} />
            ))}
          </ul>
        </section>
        {allowed && shipment?.cancellationPending && shipment.cancellationRequestedAt && (
          <p className="text-sm text-muted-foreground">
            Cancellation requested at{" "}
            <time dateTime={shipment.cancellationRequestedAt}>
              {shipment.cancellationRequestedAt}
            </time>
          </p>
        )}
        {(canBook ||
          canCancelShipment ||
          canCancelOrder ||
          canCheckRefund ||
          canRecoverAwb ||
          legacyTargets.length > 0) && (
          <div className="flex flex-wrap gap-2 border-t pt-3">
            {canBook && (
              <Button disabled={busy} onClick={() => run("create")}>
                {shipment?.status === "cancelled" ? "Rebook shipment" : "Book shipment"}
              </Button>
            )}
            {canBook && order.orderStatus === "placed" && (
              <Button variant="outline" disabled={busy} onClick={() => run("pack")}>
                Mark packed
              </Button>
            )}
            {legacyTargets.includes("shipped") && (
              <ConfirmOrderAction
                title="Mark shipped"
                description="Mark this paid order as shipped without a carrier booking."
                disabled={busy}
                onConfirm={() => run("legacyStatus", false, "shipped")}
              />
            )}
            {legacyTargets.includes("delivered") && (
              <ConfirmOrderAction
                title="Mark delivered"
                description="Mark this paid order as delivered without a carrier booking."
                disabled={busy}
                onConfirm={() => run("legacyStatus", false, "delivered")}
              />
            )}
            {canRecoverAwb && (
              <Button disabled={busy} onClick={() => run("awb")}>
                Find assigned AWB
              </Button>
            )}
            {canCancelShipment && (
              <ConfirmOrderAction
                title="Cancel shipment"
                disabled={busy}
                description="Request cancellation of the carrier booking. The order, stock and payment are kept as they are."
                onConfirm={() => run("cancel")}
              />
            )}
            {canCancelOrder && !shipment?.cancellationPending && (
              <ConfirmOrderAction
                title={order.shippingCancellationRequested ? "Retry cancellation" : "Cancel order"}
                disabled={busy}
                description="Stop any booked shipment, cancel the order, and return the items to stock. The refund is handled separately."
                onConfirm={() => run("cancelOrder")}
              />
            )}
            {canCheckRefund && (
              <Button variant="outline" disabled={busy} onClick={() => run("refund/status")}>
                Check refund status
              </Button>
            )}
            {canRetryRefund && (
              <ConfirmOrderAction
                title="Retry refund"
                disabled={busy}
                description="Check for an existing Razorpay refund before attempting to send a refund."
                onConfirm={() => run("refund/retry")}
              />
            )}
          </div>
        )}
        {message && (
          <p role="status" className="break-words text-muted-foreground">
            {message}
          </p>
        )}
      </OrderSection>
      {allowed && shipment && <DeliveryOperations order={order} reload={reload} />}
      {allowed && shipment?.mockControls && <MockShippingControls order={order} reload={reload} />}
    </>
  );
}
