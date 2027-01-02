"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSelector } from "react-redux";
import Link from "next/link";
import { ArrowLeft, Download, PackageSearch } from "lucide-react";
import { loadRazorpay } from "@/services/storefront/razorpay";
import { verifyPaymentRequest } from "@/services/storefront/payments";
import api from "@/services/storefront/customerAxios";
import { downloadDocument } from "@/services/shippingDocuments";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmOrderAction } from "@/components/orders/ConfirmOrderAction";
import {
  DeliveryAddress,
  OrderSection,
  OrderStatus,
  PaymentSummary,
  PurchasedItem,
  orderDate,
} from "@/components/orders/OrderSections";
import { DeliveryTimeline } from "@/components/orders/DeliveryTimeline";
import { ShipmentAwb } from "@/components/orders/ShipmentActions";
import { hasShipmentDocuments, terminalShipment } from "@/lib/deliveryTimeline.mjs";
import { customerRefundNotice } from "@/lib/cancellationRefund.mjs";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import { OrderReturns } from "./OrderReturns";

export function OrderDetail({ id }) {
  const owner = useSelector((state) => state.customerAuth.user?.id);
  const ready = useSelector((state) => state.customerAuth.authReady);
  const epoch = useSelector((state) => state.customerAuth.authEpoch);
  const signingOut = useSelector((state) => state.customerAuth.status === "signingOut");
  const base = "/customers/payments/orders/" + id;
  const load = useCallback(() => api.get(base).then(({ data }) => data.data), [base]);
  const {
    data: order,
    error,
    reload,
  } = useOrderResource(
    !signingOut && owner && "customer-order:" + owner + ":" + epoch + ":" + id,
    load
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const shipment = order?.shipment;
  const active =
    order &&
    !["delivered", "cancelled"].includes(order.orderStatus) &&
    ((Boolean(shipment?.awb) && !terminalShipment(shipment.status)) ||
      order.orderStatus === "packed" ||
      Boolean(order.codConfirmedAt) ||
      order.payment?.status === "paid");
  useEffect(() => {
    if (!active) return;
    let refreshedAt = Date.now();
    const refresh = () => {
      if (document.visibilityState !== "visible" || Date.now() - refreshedAt < 60_000) return;
      refreshedAt = Date.now();
      reload();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, owner, epoch, id, reload]);

  if ((ready && !owner) || error?.response?.status === 401) {
    return (
      <section className="mx-auto max-w-5xl px-4 py-8">
        <Button asChild>
          <Link href={"/sign-in?from=" + encodeURIComponent("/account/orders/" + id)}>
            Sign in to view this order
          </Link>
        </Button>
      </section>
    );
  }
  if (error?.response?.status === 404)
    return (
      <section className="mx-auto grid min-h-80 max-w-lg content-center justify-items-center gap-3 px-4 py-10 text-center">
        <PackageSearch aria-hidden className="size-8 text-muted-foreground" />
        <h1 className="text-xl font-semibold">Order not found</h1>
        <p className="text-sm text-muted-foreground">
          We couldn’t find this order in your account.
        </p>
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          <Button asChild>
            <Link href="/account/orders">View my orders</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/">Continue shopping</Link>
          </Button>
        </div>
      </section>
    );
  if (error || !order)
    return (
      <section className="mx-auto grid max-w-5xl gap-4 px-4 py-8">
        <Link
          href="/account/orders"
          className="text-sm text-primary underline-offset-4 hover:underline"
        >
          Back to orders
        </Link>
        {error ? (
          <div role="alert">
            <p className="mb-3">We couldn’t load your order right now.</p>
            <Button onClick={reload}>Retry</Button>
          </div>
        ) : (
          <>
            <Skeleton className="h-10 w-2/3 max-w-sm" />
            <Skeleton className="h-40 w-full" />
          </>
        )}
      </section>
    );

  const cod = order.payment.method === "cod";
  const hasTracking = hasShipmentDocuments(shipment);
  const estimate =
    !["cancelled", "delivered"].includes(order.orderStatus) &&
    !["cancelled", "return_received"].includes(shipment?.status) &&
    !shipment?.status?.startsWith("rto_")
      ? [shipment?.estimatedDelivery, order.shippingOption?.estimatedDelivery]
          .find(
            (value) =>
              typeof value === "string" &&
              value.trim() &&
              !/^(?:n\/?a|unknown|pending|not available|0(?: days?)?)$/i.test(value.trim())
          )
          ?.trim()
      : null;
  const retryable =
    !cod &&
    ["failed", "pending"].includes(order.payment.status) &&
    order.orderStatus !== "cancelled";
  const cancellable = order.cancellationEligible;
  const refundNotice = customerRefundNotice(order);
  const canCheckRefund =
    order.cancellationRefundStatus &&
    order.cancellationRefundStatus !== "processed" &&
    (order.orderStatus === "cancelled" || order.payment.status === "refund_pending");

  async function action(kind) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (kind === "invoice") await downloadDocument(api, id, "invoice");
      if (kind === "cancel") await api.post(base + "/cancel");
      if (kind === "refundStatus") await api.post(base + "/refund/status");
      if (kind === "track") {
        const { data } = await api.get("/shipping/" + id + "/track");
        setMessage(
          data.data.stale ? "Showing the last available tracking update." : "Tracking refreshed."
        );
      }
    } catch (actionError) {
      setMessage(actionError.response?.data?.message || "Action unavailable");
    } finally {
      if (kind !== "invoice") reload();
      lock.current = false;
      setBusy(false);
    }
  }

  async function retry() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      const { data } = await api.post("/customers/payments/orders/" + id + "/retry");
      if (data.data.status) {
        lock.current = false;
        setBusy(false);
        reload();
        return;
      }
      const Razorpay = await loadRazorpay();
      const attempt = data.data;
      const close = () => {
        lock.current = false;
        setBusy(false);
        reload();
      };
      new Razorpay({
        key: attempt.keyId,
        amount: attempt.amount,
        currency: attempt.currency,
        order_id: attempt.razorpayOrderId,
        modal: { ondismiss: close },
        handler: async (payment) => {
          try {
            await verifyPaymentRequest(payment);
          } catch {
            setMessage("Checking payment confirmation. Refresh this order for the latest status.");
          } finally {
            close();
          }
        },
      }).open();
    } catch (e) {
      lock.current = false;
      setMessage(e.response?.data?.message || "Cannot retry payment");
      setBusy(false);
    }
  }
  return (
    <section className="mx-auto grid max-w-6xl gap-5 px-4 py-8 sm:px-6">
      <Link
        href="/account/orders"
        className="inline-flex w-fit items-center gap-2 text-sm text-primary hover:underline"
      >
        <ArrowLeft className="size-4" /> Back to orders
      </Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="break-all text-xl font-semibold">{order.orderNumber}</h1>
            {order.orderStatus !== "delivered" && <OrderStatus order={order} />}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{orderDate(order.createdAt)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {retryable && (
            <Button onClick={retry} disabled={busy}>
              Retry payment
            </Button>
          )}
          {hasTracking && (
            <Button variant="outline" disabled={busy} onClick={() => action("invoice")}>
              <Download /> Download invoice
            </Button>
          )}
          {cancellable && (
            <ConfirmOrderAction
              title="Cancel order"
              disabled={busy}
              description={
                cod
                  ? "Cancel this order and stop its shipment if booked."
                  : "Request cancellation and a refund. If your shipment has been booked, we’ll stop it first."
              }
              onConfirm={() => action("cancel")}
            />
          )}
          {canCheckRefund && (
            <Button variant="outline" disabled={busy} onClick={() => action("refundStatus")}>
              Check refund status
            </Button>
          )}
        </div>
      </header>
      {message && (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}
      {refundNotice && (
        <p role="status" className="text-sm text-muted-foreground">
          {refundNotice}
        </p>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid min-w-0 gap-4">
          <OrderSection
            title="Delivery progress"
            actions={
              hasTracking &&
              !terminalShipment(shipment.status) && (
                <Button variant="outline" size="sm" disabled={busy} onClick={() => action("track")}>
                  Refresh tracking
                </Button>
              )
            }
          >
            <DeliveryTimeline order={order} shipment={shipment} />
          </OrderSection>
          <OrderSection title="Purchased items">
            <ul className="divide-y">
              {order.items.map((item, index) => (
                <PurchasedItem key={index} item={item} />
              ))}
            </ul>
          </OrderSection>
          {order.postDeliveryReturns && (
            <OrderReturns
              orderId={id}
              accountKey={!signingOut && owner && `${owner}:${epoch}`}
              delivered={order.orderStatus === "delivered"}
            />
          )}
        </div>
        <div className="grid min-w-0 gap-4">
          <OrderSection title="Delivery information">
            <DeliveryAddress address={order.shippingAddress} />
            {hasTracking && (
              <>
                {shipment.courier && (
                  <p>
                    <span className="text-muted-foreground">Courier</span> {shipment.courier}
                  </p>
                )}
                <ShipmentAwb key={shipment.awb} awb={shipment.awb} />
              </>
            )}
            {estimate && <p className="text-muted-foreground">Estimated delivery · {estimate}</p>}
          </OrderSection>
          <PaymentSummary order={order} />
        </div>
      </div>
    </section>
  );
}
