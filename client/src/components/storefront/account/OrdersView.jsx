"use client";

import Link from "next/link";
import { useSelector } from "react-redux";
import { ArrowRight, Package } from "lucide-react";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import { getCustomerOrdersRequest } from "@/services/storefront/payments";
import { formatPrice } from "@/lib/formatCurrency";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  OrderStatus,
  PurchasedItem,
  orderDate,
  orderPaymentMethod,
  orderPaymentStatus,
} from "@/components/orders/OrderSections";

const loadOrders = () => getCustomerOrdersRequest().then(({ data }) => data.data);

export function OrdersView() {
  const ready = useSelector((state) => state.customerAuth.authReady);
  const customerId = useSelector((state) => state.customerAuth.user?.id);
  const epoch = useSelector((state) => state.customerAuth.authEpoch);
  const signingOut = useSelector((state) => state.customerAuth.status === "signingOut");
  const {
    data: orders,
    error,
    reload,
  } = useOrderResource(
    !signingOut && customerId && "customer-orders:" + customerId + ":" + epoch,
    loadOrders
  );
  return (
    <section className="mx-auto grid w-full max-w-5xl gap-5 px-4 py-8 sm:px-6">
      <h1 className="text-xl font-semibold">Your orders</h1>
      {ready && !customerId ? (
        <Button asChild className="justify-self-start">
          <Link href="/sign-in?from=/account/orders">Sign in to view orders</Link>
        </Button>
      ) : error ? (
        <div className="flex flex-wrap items-center gap-3" role="alert">
          <p>Orders are unavailable.</p>
          <Button onClick={reload} variant="outline">
            Try again
          </Button>
        </div>
      ) : !orders ? (
        <>
          <Skeleton className="h-40 w-full rounded-xl" />
          <Skeleton className="h-40 w-full rounded-xl" />
        </>
      ) : orders.length === 0 ? (
        <div className="grid justify-items-center gap-3 py-12 text-center">
          <Package aria-hidden="true" className="size-7 text-muted-foreground" />
          <p className="text-muted-foreground">No orders yet.</p>
          <Button variant="outline" asChild>
            <Link href="/">Continue shopping</Link>
          </Button>
        </div>
      ) : (
        orders.map((order) => (
          <Card key={order._id} className="gap-3 border-0 py-4 shadow-sm ring-1 ring-border/60">
            <CardHeader className="flex flex-wrap items-start justify-between gap-2 px-4 sm:px-6">
              <div>
                <h2 className="break-all text-sm font-semibold">{order.orderNumber}</h2>
                <p className="mt-1 text-xs text-muted-foreground">{orderDate(order.createdAt)}</p>
              </div>
              <OrderStatus order={order} />
            </CardHeader>
            <CardContent className="px-4 sm:px-6">
              <ul className="divide-y">
                {order.items.slice(0, 2).map((item, index) => (
                  <PurchasedItem key={index} item={item} preview />
                ))}
              </ul>
              {order.items.length > 2 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  +{order.items.length - 2} more items
                </p>
              )}
            </CardContent>
            <Separator />
            <CardFooter className="flex flex-wrap justify-between gap-3 px-4 text-sm sm:px-6">
              <p className="text-muted-foreground">
                {orderPaymentMethod(order)} · {orderPaymentStatus(order)}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-semibold tabular-nums">{formatPrice(order.total)}</span>
                {order.postDeliveryReturns && (
                  <Button variant="ghost" asChild>
                    <Link href={"/account/orders/" + order._id + "#order-returns"}>
                      Returns &amp; exchanges
                    </Link>
                  </Button>
                )}
                <Button variant="outline" asChild>
                  <Link href={"/account/orders/" + order._id}>
                    {order.shipmentStatus && order.shipmentStatus !== "cancelled"
                      ? "Track order"
                      : "View details"}
                    <ArrowRight aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            </CardFooter>
          </Card>
        ))
      )}
    </section>
  );
}
