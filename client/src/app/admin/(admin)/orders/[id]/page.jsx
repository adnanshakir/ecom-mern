"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { useSelector } from "react-redux";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { getAdminOrder, markAdminOrderSeen } from "@/services/admin/orders";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import { ShippingActions } from "@/components/admin/orders/ShippingActions";
import { AdminReturnsSummary } from "@/components/admin/orders/AdminReturnsSummary";
import {
  DeliveryAddress,
  OrderSection,
  OrderStatus,
  PaymentSummary,
  orderDate,
} from "@/components/orders/OrderSections";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";

export default function AdminOrderPage() {
  const { id } = useParams();
  const userId = useSelector((state) => state.auth.user?._id || state.auth.user?.id);
  const role = useSelector((state) => state.auth.user?.role);
  const allowed = ["admin", "super_admin"].includes(role);
  const load = useCallback(() => getAdminOrder(id), [id]);
  const {
    data: initial,
    error,
    reload,
  } = useOrderResource(role && "admin-order:" + (userId || role) + ":" + id, load);
  const [updated, setUpdated] = useState(null);
  const order = updated?.id === id ? updated.order : initial;
  const seen = useRef(null);

  useEffect(() => {
    if (!allowed || !order || order.adminSeen || seen.current?.orderId === order._id) return;
    const attempt = { orderId: order._id };
    seen.current = attempt;
    void markAdminOrderSeen(attempt.orderId).catch(() => {
      if (seen.current === attempt) seen.current = null;
    });
  }, [allowed, order]);

  async function refresh() {
    try {
      const latest = await load();
      setUpdated({ id, order: latest });
    } catch {
      setUpdated(null);
      reload();
    }
  }

  return (
    <section className="mx-auto grid w-full max-w-6xl gap-4">
      <Link
        href="/admin/orders"
        className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Orders
      </Link>
      {error && !order ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p>Order unavailable.</p>
          <Button onClick={reload}>Try again</Button>
        </div>
      ) : !order ? (
        <>
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-56 w-full" />
        </>
      ) : (
        <>
          <header>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="break-all text-xl font-semibold">{order.orderNumber}</h1>
              <OrderStatus order={order} />
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{orderDate(order.createdAt)}</p>
          </header>
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(260px,0.43fr)]">
            <div className="grid min-w-0 gap-4">
              <ShippingActions key={id} order={order} allowed={allowed} reload={refresh} />
              {allowed && <AdminReturnsSummary orderId={id} actor={userId} />}
            </div>
            <div className="grid min-w-0 gap-4">
              <OrderSection title="Customer">
                <div className="break-words">
                  <p className="font-medium">{order.customer?.name || "Name not provided"}</p>
                  {order.customer?.email && (
                    <p className="text-muted-foreground">{order.customer.email}</p>
                  )}
                  {order.customer?.phone && (
                    <p className="text-muted-foreground">{order.customer.phone}</p>
                  )}
                </div>
              </OrderSection>
              <OrderSection title="Delivery address">
                <DeliveryAddress address={order.shippingAddress} />
              </OrderSection>
              <PaymentSummary order={order} admin />
            </div>
          </div>
        </>
      )}
    </section>
  );
}
