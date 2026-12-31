"use client";

import Link from "next/link";
import { useCallback } from "react";
import api from "@/services/admin/axios";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import { OrderSection } from "@/components/orders/OrderSections";
import StatusBadge from "@/components/admin/orders/StatusBadge";

export function AdminReturnsSummary({ orderId, actor }) {
  const load = useCallback(
    () => api.get("/returns", { params: { orderId } }).then(({ data }) => data.data),
    [orderId]
  );
  const { data } = useOrderResource(actor && `admin-returns:${actor}:${orderId}`, load);
  if (!data) return null;
  return (
    <OrderSection title="Returns & exchanges">
      <Link href={`/admin/returns?orderId=${orderId}`} className="text-primary hover:underline">
        Manage returns · {data.total} {data.total === 1 ? "request" : "requests"}
      </Link>
      {data.records.slice(0, 5).map((request) => (
        <p key={request._id} className="break-all">
          {request.number} <StatusBadge status={request.status} />
        </p>
      ))}
    </OrderSection>
  );
}
