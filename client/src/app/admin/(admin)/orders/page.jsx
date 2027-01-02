"use client";

import { AdminRowsSkeleton } from "@/components/admin/AdminSkeleton";
import Link from "next/link";
import Image from "next/image";
import { statusLabel } from "@/components/orders/OrderSections";
import { Eye } from "lucide-react";
import { useOrders } from "@/hooks/admin/useOrders";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import StatusBadge from "@/components/admin/orders/StatusBadge";
import { OrderStatus } from "@/components/orders/OrderSections";
import { deliveryStatus } from "@/lib/deliveryTimeline.mjs";

const money = (value) => `₹${Number(value || 0).toLocaleString("en-IN")}`;
const statuses = ["placed", "packed", "shipped", "out_for_delivery", "delivered", "cancelled"];

export default function OrdersPage() {
  const { orders, stats, pagination, filters, loading, error, setFilter } = useOrders();

  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Orders</h1>
          <p className="text-sm text-muted-foreground">
            {stats.newCount} new · {stats.pendingCount} pending
          </p>
        </div>
      </div>
      <Card>
        <CardContent className="flex flex-wrap gap-2 p-4">
          <Input
            className="w-full max-w-sm"
            placeholder="Search order, customer, phone..."
            value={filters.search}
            onChange={(event) => setFilter("search", event.target.value)}
          />
          <OrderSelect
            value={filters.status}
            placeholder="All statuses"
            options={statuses}
            onChange={(value) => setFilter("status", value)}
          />
          <OrderSelect
            value={filters.paymentStatus}
            placeholder="All payments"
            options={["paid", "pending", "failed", "refund_pending", "refunded"]}
            onChange={(value) => setFilter("paymentStatus", value)}
          />
        </CardContent>
      </Card>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="w-full overflow-x-auto rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order #</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Items</TableHead>
              <TableHead>Total</TableHead>
              <TableHead>Payment</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Date</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={8}>
                  <AdminRowsSkeleton label="Loading orders" />
                </TableCell>
              </TableRow>
            ) : orders.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-muted-foreground">
                  No orders found.
                </TableCell>
              </TableRow>
            ) : (
              orders.map((order) => {
                const first = order.items?.[0];
                return (
                  <TableRow key={order._id}>
                    <TableCell className="font-medium">
                      <Link className="hover:underline" href={"/admin/orders/" + order._id}>
                        {order.orderNumber}
                      </Link>
                      {!order.adminSeen && (
                        <Badge className="ml-2 bg-emerald-500 text-white">New</Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <div>{order.customer?.name || "Customer"}</div>
                      <div className="text-xs text-muted-foreground">
                        {order.customer?.phone || order.customer?.email}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        {first?.image && (
                          <Image
                            src={first.image}
                            alt=""
                            width={32}
                            height={32}
                            unoptimized
                            className="size-8 rounded object-cover"
                          />
                        )}
                        <span>
                          {first?.name || "-"}
                          {order.items?.length > 1 && ` +${order.items.length - 1} more`}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>{money(order.total)}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className="capitalize">
                        {order.payment?.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {order.orderStatus !== "cancelled" && deliveryStatus(order) ? (
                        <OrderStatus order={order} />
                      ) : (
                        <StatusBadge status={order.orderStatus} />
                      )}
                    </TableCell>
                    <TableCell>{new Date(order.createdAt).toLocaleDateString("en-IN")}</TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="icon" asChild>
                          <Link
                            aria-label={"View " + order.orderNumber}
                            href={"/admin/orders/" + order._id}
                          >
                            <Eye className="size-4" />
                          </Link>
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          Page {pagination.page} of {pagination.pages || 1} ({pagination.total})
        </span>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={pagination.page <= 1}
            onClick={() => setFilter("page", pagination.page - 1)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={pagination.page >= pagination.pages}
            onClick={() => setFilter("page", pagination.page + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}

function OrderSelect({ value, placeholder, options, onChange }) {
  return (
    <Select value={value || "all"} onValueChange={(next) => onChange(next === "all" ? "" : next)}>
      <SelectTrigger className="w-44">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{placeholder}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option} value={option} className="capitalize">
            {statusLabel(option)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
