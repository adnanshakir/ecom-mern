"use client";

import { useCallback, useRef, useState } from "react";
import { useSelector } from "react-redux";
import Link from "next/link";
import { ArrowLeft, Download, RefreshCw } from "lucide-react";
import { loadRazorpay } from "@/services/storefront/razorpay";
import { verifyPaymentRequest } from "@/services/storefront/payments";
import api from "@/services/storefront/customerAxios";
import { downloadDocument } from "@/services/shippingDocuments";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmOrderAction } from "@/components/orders/ConfirmOrderAction";
import {
  DeliveryAddress,
  DeliveryProgress,
  OrderSection,
  OrderStatus,
  PaymentSummary,
  PurchasedItem,
  TrackingHistory,
  orderDate,
  statusLabel,
} from "@/components/orders/OrderSections";
import { useOrderResource } from "@/hooks/shared/useOrderResource";

export function OrderDetail({ id }) {
  const owner = useSelector((state) => state.customerAuth.user?.id);
  const ready = useSelector((state) => state.customerAuth.authReady);
  const base = "/customers/payments/orders/" + id;
  const load = useCallback(() => api.get(base).then(({ data }) => data.data), [base]);
  const {
    data: order,
    error,
    reload,
  } = useOrderResource(owner && "customer-order:" + owner + ":" + id, load);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const lock = useRef(false);

  if (ready && !owner) {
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
            <p className="mb-3">Order unavailable.</p>
            <Button onClick={reload}>Try again</Button>
          </div>
        ) : (
          <>
            <Skeleton className="h-10 w-2/3 max-w-sm" />
            <Skeleton className="h-40 w-full" />
          </>
        )}
      </section>
    );

  const { shipment } = order;
  const cod = order.payment.method === "cod";
  const hasTracking = Boolean(shipment?.awb && shipment.status !== "cancelled");
  const retryable =
    !cod &&
    ["failed", "pending"].includes(order.payment.status) &&
    order.orderStatus !== "cancelled";
  const cancellable = order.cancellationEligible;

  async function action(kind) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (kind === "invoice") await downloadDocument(api, id, "invoice");
      if (kind === "tracking") {
        const { data } = await api.get("/shipping/" + id + "/track");
        if (data.data.stale)
          setMessage("The carrier is unavailable. Showing the last tracking update.");
      }
      if (kind === "cancel") await api.post(base + "/cancel");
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
            <OrderStatus order={order} />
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
            <>
              <Button variant="outline" disabled={busy} onClick={() => action("tracking")}>
                <RefreshCw /> Refresh tracking
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => action("invoice")}>
                <Download /> Download invoice
              </Button>
            </>
          )}
          {cancellable && (
            <ConfirmOrderAction
              title={
                order.payment.status === "refund_pending"
                  ? "Reconcile cancellation"
                  : "Cancel order"
              }
              disabled={busy}
              description={
                cod
                  ? "Cancel this order and stop its shipment if booked."
                  : "Cancel this order and request a refund of its captured payment. A booked shipment must be cancelled first."
              }
              onConfirm={() => action("cancel")}
            />
          )}
        </div>
      </header>
      {message && (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid min-w-0 gap-4">
          <OrderSection title="Delivery progress">
            <DeliveryProgress order={order} shipment={shipment} />
            {hasTracking && (
              <p className="text-xs text-muted-foreground">{statusLabel(shipment.status)}</p>
            )}
          </OrderSection>
          <OrderSection title="Purchased items">
            <ul className="divide-y">
              {order.items.map((item, index) => (
                <PurchasedItem key={index} item={item} />
              ))}
            </ul>
          </OrderSection>
          <TrackingHistory shipment={shipment} />
        </div>
        <div className="grid min-w-0 gap-4">
          <OrderSection title="Delivery information">
            <DeliveryAddress address={order.shippingAddress} />
            {hasTracking && (
              <dl className="grid gap-1 break-all">
                <div>
                  <dt className="inline text-muted-foreground">Courier </dt>
                  <dd className="inline">{shipment.courier}</dd>
                </div>
                <div>
                  <dt className="inline text-muted-foreground">AWB </dt>
                  <dd className="inline">{shipment.awb}</dd>
                </div>
              </dl>
            )}
            {order.orderStatus !== "cancelled" &&
              (shipment?.estimatedDelivery || order.shippingOption?.estimatedDelivery) && (
                <p className="text-muted-foreground">
                  Estimated delivery ·{" "}
                  {shipment?.estimatedDelivery || order.shippingOption.estimatedDelivery}
                </p>
              )}
          </OrderSection>
          <PaymentSummary order={order} />
        </div>
      </div>
    </section>
  );
}
