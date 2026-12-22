import Image from "next/image";
import { Check, Package } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { detailSeparator, formatDiscount, formatPrice } from "@/lib/formatCurrency";

export const statusLabel = (status) =>
  status === "packed"
    ? "Processing"
    : (status || "pending").replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());

export const orderPaymentMethod = (order) =>
  order.payment?.method === "cod" ? "Cash on Delivery" : "Razorpay";

export function orderPaymentStatus(order) {
  return order.orderStatus === "cancelled" &&
    order.payment?.method === "cod" &&
    order.payment.status === "pending"
    ? "No payment due"
    : statusLabel(order.payment?.status);
}

export function orderDisplayStatus(order) {
  if (
    order.orderStatus === "placed" &&
    order.payment.method !== "cod" &&
    ["pending", "failed"].includes(order.payment.status)
  )
    return order.payment.status === "failed" ? "Payment failed" : "Payment pending";
  return statusLabel(order.orderStatus);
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
      : ["Cancelled", "Payment failed"].includes(status)
        ? "bg-destructive/10 text-destructive"
        : "bg-primary/10 text-primary";
  return <Badge className={"rounded-md " + color}>{status}</Badge>;
}

export function OrderSection({ title, children }) {
  return (
    <Card className="border-0 shadow-sm">
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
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
          <Image src={item.image} alt="" fill sizes="64px" className="object-cover" />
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
    (payment.status === "paid"
      ? "Amount paid"
      : payment.status === "pending"
        ? payment.method === "cod"
          ? "Payable on delivery"
          : "Amount outstanding"
        : null);
  return (
    <OrderSection title="Payment summary">
      <p>
        {orderPaymentMethod(order)}{" "}
        <span className="text-muted-foreground">· {orderPaymentStatus(order)}</span>
      </p>
      <PricingBreakdown pricing={order} method={payment.method} />
      {balance && (
        <dl>
          <Amount label={balance} value={order.total} />
        </dl>
      )}
      {payment.refundStatus && payment.refundStatus !== "none" && (
        <p>
          Refund {payment.refundStatus}
          {payment.refundAmountPaise != null &&
            detailSeparator + formatPrice(payment.refundAmountPaise / 100)}
        </p>
      )}
      {admin && payment.razorpayPaymentId && (
        <p className="break-all text-xs text-muted-foreground">
          Payment ID {payment.razorpayPaymentId}
        </p>
      )}
      {admin && payment.refundId && (
        <p className="break-all text-xs text-muted-foreground">Refund ID {payment.refundId}</p>
      )}
      {admin && payment.refundError && <p className="text-destructive">{payment.refundError}</p>}
    </OrderSection>
  );
}

const stages = [
  ["placed", "Order placed", []],
  ["packed", "Processing", ["created", "pickup_scheduled"]],
  ["shipped", "Shipped", ["picked_up", "in_transit"]],
  ["out_for_delivery", "Out for delivery", ["out_for_delivery"]],
  ["delivered", "Delivered", ["delivered"]],
];

export function DeliveryProgress({ order, shipment }) {
  const current = stages.findIndex(([status]) => status === order.orderStatus);
  const paymentPending =
    order.payment.method !== "cod" && ["failed", "pending"].includes(order.payment.status);
  if (order.orderStatus === "cancelled" || paymentPending)
    return <p>{orderDisplayStatus(order)}</p>;
  return (
    <>
      <ol className="grid gap-4 sm:grid-cols-5">
        {stages.map(([key, label, statuses], index) => {
          const scans = shipment?.history?.filter((event) => statuses.includes(event.status)) ?? [];
          const date =
            key === "placed"
              ? order.createdAt
              : key === "packed"
                ? shipment?.bookedAt || scans[0]?.at
                : key === "delivered"
                  ? scans[0]?.at || shipment?.deliveredAt
                  : scans[0]?.at;
          return (
            <li
              key={key}
              className="flex items-start gap-2 sm:flex-col"
              aria-current={index === current ? "step" : undefined}
            >
              <span
                className={
                  "flex size-6 shrink-0 items-center justify-center rounded-full border " +
                  (index <= current
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border text-muted-foreground")
                }
              >
                {index < current ? (
                  <Check aria-label="Completed" className="size-3.5" />
                ) : (
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
                )}
              </span>
              <div className={index > current ? "text-muted-foreground" : "font-medium"}>
                <p>{label}</p>
                {index <= current && orderDate(date) && (
                  <time className="block text-xs font-normal text-muted-foreground">
                    {orderDate(date)}
                  </time>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {shipment?.status === "failed" && (
        <p className="text-muted-foreground">Shipment booking failed</p>
      )}
      {shipment?.cancellationPending && (
        <p className="text-muted-foreground">Awaiting carrier cancellation confirmation</p>
      )}
      {shipment?.stale && (
        <p className="text-muted-foreground">Showing the last available tracking update.</p>
      )}
    </>
  );
}

export function TrackingHistory({ shipment }) {
  if (!shipment?.history?.length) return null;
  return (
    <OrderSection title="Tracking history">
      <ol className="divide-y">
        {[...shipment.history]
          .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0))
          .map((event, index) => (
            <li
              key={index}
              className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2 first:pt-0 last:pb-0"
            >
              <div>
                <p>{statusLabel(event.providerStatus || event.status)}</p>
                {event.location && (
                  <p className="text-xs text-muted-foreground">{event.location}</p>
                )}
              </div>
              {orderDate(event.at) && (
                <time className="text-xs text-muted-foreground">{orderDate(event.at)}</time>
              )}
            </li>
          ))}
      </ol>
    </OrderSection>
  );
}
