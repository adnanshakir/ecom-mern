import Image from "next/image";
import { Package } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { detailSeparator, formatDiscount, formatPrice } from "@/lib/formatCurrency";
import { deliveryStatus } from "@/lib/deliveryTimeline.mjs";
import { refundLabel } from "@/lib/cancellationRefund.mjs";

export const statusLabel = (status) =>
  status === "packed"
    ? "Processing"
    : (status || "pending").replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());

export const orderPaymentMethod = (order) =>
  order.payment?.method === "cod" ? "Cash on Delivery" : "Razorpay";

export function orderPaymentStatus(order) {
  const { orderStatus, payment } = order;
  if (payment?.method === "cod") {
    if (order.codPaymentDue === false || order.shipment?.noPaymentDue) return "No payment due";
    if (order.codPaymentDue === true) return "Collection under review";
    if (order.codCollectionConfirmed) return "Payment collected";
    if (payment.status === "paid") return "Payment collected";
    if (orderStatus === "cancelled" && payment.status === "pending") return "No payment due";
    if (orderStatus === "delivered" && payment.status === "pending")
      return "Collection confirmation pending";
  }
  const status = order.cancellationRefundStatus || payment?.refundStatus;
  const refund =
    orderStatus !== "cancelled" && status === "not_initiated" ? null : refundLabel(status);
  return (
    refund || (payment?.status === "refunded" ? "Refund completed" : statusLabel(payment?.status))
  );
}

export function orderDisplayStatus(order) {
  if (order.shippingCancellationRequested) {
    const status = deliveryStatus(order);
    return status === "Cancellation pending" ? "Cancellation requested" : status;
  }
  if (
    order.orderStatus === "placed" &&
    order.payment.method !== "cod" &&
    ["pending", "failed"].includes(order.payment.status)
  )
    return order.payment.status === "failed" ? "Payment failed" : "Payment pending";
  return deliveryStatus(order) || statusLabel(order.orderStatus);
}

export const orderDate = (value) => {
  const date = new Date(value);
  return value && Number.isFinite(date.valueOf())
    ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(date)
    : null;
};

export function OrderStatus({ order }) {
  const status = orderDisplayStatus(order);
  const color =
    status === "Delivered"
      ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
      : ["Cancelled", "Order cancelled", "Payment failed", "Delivery unsuccessful"].includes(status)
        ? "bg-destructive/10 text-destructive"
        : "bg-primary/10 text-primary";
  return <Badge className={"rounded-md " + color}>{status}</Badge>;
}

export function OrderSection({ title, actions, children, id }) {
  return (
    <Card id={id} className="min-w-0 gap-3 border-0 py-4 shadow-sm">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
        {actions}
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">{children}</CardContent>
    </Card>
  );
}

export function PurchasedItem({ item, preview = false }) {
  return (
    <li className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
      <div className="relative flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted sm:size-16">
        {item.image ? (
          <Image src={item.image} alt="" fill sizes="64px" unoptimized className="object-cover" />
        ) : (
          <Package aria-hidden="true" className="size-5 text-muted-foreground" />
        )}
      </div>
      <div className="min-w-0 grow">
        <p className="break-words font-medium">{item.name}</p>
        {(item.variant || item.sku) && (
          <p className="mt-0.5 break-words text-xs text-muted-foreground">
            {[item.variant, item.sku].filter(Boolean).join(detailSeparator)}
          </p>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          Qty {item.quantity}
          {!preview && detailSeparator + formatPrice(item.unitPrice) + " each"}
        </p>
      </div>
      <p className="shrink-0 text-right font-medium tabular-nums">
        {formatPrice(preview ? item.unitPrice : (item.lineTotal ?? item.unitPrice * item.quantity))}
        {preview && item.quantity > 1 && (
          <span className="block text-xs font-normal text-muted-foreground">each</span>
        )}
      </p>
    </li>
  );
}

export function DeliveryAddress({ address }) {
  if (!address) return <p>Address unavailable</p>;
  return (
    <address className="break-words not-italic text-muted-foreground">
      <p className="font-medium text-foreground">{address.fullName}</p>
      <p>{[address.line1, address.line2].filter(Boolean).join(", ")}</p>
      <p>
        {[address.city, address.state, address.postalCode, address.country]
          .filter(Boolean)
          .join(", ")}
      </p>
      {address.phone && <p>{address.phone}</p>}
    </address>
  );
}

function Amount({ label, value, negative = false }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="shrink-0 text-right tabular-nums">
        {negative ? formatDiscount(value) : formatPrice(value)}
      </dd>
    </div>
  );
}

export function PricingBreakdown({ pricing, method, shippingAvailable = true, checkout = false }) {
  const subtotal =
    pricing.listSubtotalPaise != null ? pricing.listSubtotalPaise / 100 : pricing.subtotal;
  const productDiscount = (pricing.productDiscountPaise ?? pricing.discountPaise ?? 0) / 100;
  const shipping = pricing.shippingPaise != null ? pricing.shippingPaise / 100 : pricing.shipping;
  return (
    <dl className="grid gap-2 text-sm">
      <Amount label="Subtotal" value={subtotal} />
      {productDiscount > 0 && <Amount label="Product discount" value={productDiscount} negative />}
      {pricing.discount > 0 && <Amount label="Discount" value={pricing.discount} negative />}
      {shippingAvailable ? (
        <Amount
          label={
            method === "cod" && pricing.codFeePaise == null ? "Shipping incl. COD" : "Shipping"
          }
          value={shipping}
        />
      ) : (
        <div className="flex justify-between gap-3">
          <dt>Shipping</dt>
          <dd>Select an address</dd>
        </div>
      )}
      {method === "cod" && pricing.codFeePaise > 0 && (
        <Amount label="Cash on Delivery fee" value={pricing.codFeePaise / 100} />
      )}
      {pricing.tax > 0 && <Amount label="Tax" value={pricing.tax} />}
      <Separator className="my-1" />
      <div className="flex justify-between gap-3 font-semibold">
        <dt>{checkout && !shippingAvailable ? "Total before delivery" : "Total"}</dt>
        <dd className="tabular-nums">
          {formatPrice(shippingAvailable ? pricing.total : pricing.subtotal)}
        </dd>
      </div>
    </dl>
  );
}

export function PaymentSummary({ order, admin = false }) {
  const { payment } = order;
  const balance =
    order.orderStatus !== "cancelled" &&
    !order.shipmentStatus?.startsWith("rto_") &&
    order.shipmentStatus !== "return_received" &&
    (payment.status === "paid"
      ? payment.method === "cod"
        ? null
        : "Amount paid"
      : payment.status === "pending"
        ? payment.method === "cod"
          ? order.orderStatus === "delivered"
            ? null
            : "Payable on delivery"
          : "Amount outstanding"
        : null);
  return (
    <OrderSection title="Payment summary">
      <p>
        {orderPaymentMethod(order)}{" "}
        <span className="text-muted-foreground">
          ·{" "}
          {(admin && refundLabel(order.cancellationRefundStatus, payment.refundErrorCode, true)) ||
            orderPaymentStatus(order)}
        </span>
      </p>
      <PricingBreakdown pricing={order} method={payment.method} />
      {balance && (
        <dl>
          <Amount label={balance} value={order.total} />
        </dl>
      )}
      {payment.refundAmountPaise != null && (
        <dl>
          <Amount label="Refund amount" value={payment.refundAmountPaise / 100} />
        </dl>
      )}
      {admin && payment.razorpayPaymentId && (
        <p className="break-all text-xs text-muted-foreground">
          Payment ID {payment.razorpayPaymentId}
        </p>
      )}
      {admin && payment.refundId && (
        <p className="break-all text-xs text-muted-foreground">Refund ID {payment.refundId}</p>
      )}
      {admin && !order.cancellationRefundStatus && payment.refundError && (
        <p className="text-destructive">{payment.refundError}</p>
      )}
    </OrderSection>
  );
}
