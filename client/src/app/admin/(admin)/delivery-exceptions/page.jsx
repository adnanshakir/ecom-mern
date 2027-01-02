"use client";

import { AdminRowsSkeleton } from "@/components/admin/AdminSkeleton";
import { useCallback, useState } from "react";
import { useSelector } from "react-redux";
import Link from "next/link";
import api from "@/services/admin/axios";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import { ShippingPagination } from "@/components/admin/orders/ShippingPagination";
import { OrderSection, orderDate, statusLabel } from "@/components/orders/OrderSections";
import { Button } from "@/components/ui/button";

const options = [
  ["", "All delivery failures"],
  ["open", "Open NDR"],
  ["reattempt_requested", "Reattempt requested"],
  ["rto_requested", "Return requested"],
  ["rto_in_progress", "Return in progress"],
  ["awaiting_receipt", "Awaiting warehouse receipt"],
  ["resolved", "Resolved"],
  ["review", "Requires manual review"],
];

export default function DeliveryExceptionsPage() {
  const [status, setStatus] = useState("open");
  const [page, setPage] = useState(1);
  const role = useSelector((state) => state.auth.user?.role);
  const allowed = ["admin", "super_admin"].includes(role);
  const load = useCallback(
    async () =>
      (
        await api.get("/shipping/ndr", {
          params: { ...(status && { status }), page },
        })
      ).data.data,
    [status, page]
  );
  const { data, error, reload } = useOrderResource(allowed && `ndr-list:${page}:${status}`, load);
  if (!allowed) return <p>Admin permission is required.</p>;
  return (
    <section className="mx-auto grid max-w-5xl gap-4">
      <h1 className="text-xl font-semibold">Delivery exceptions</h1>
      <label className="grid w-full max-w-xs gap-1 text-sm">
        Status
        <select
          className="h-9 rounded-md border bg-background px-2"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
        >
          {options.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <OrderSection title={options.find(([key]) => key === status)[1]}>
        {error ? (
          <p role="alert">
            Delivery exceptions are unavailable.{" "}
            <Button variant="link" onClick={reload}>
              Retry
            </Button>
          </p>
        ) : !data ? (
          <AdminRowsSkeleton label="Loading delivery exceptions" />
        ) : !data.records.length ? (
          <p className="text-muted-foreground">No matching shipments.</p>
        ) : (
          <ul className="divide-y">
            {data.records.map((row) => (
              <li key={row._id} className="grid gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                <div className="min-w-0">
                  <Link
                    href={"/admin/orders/" + row.order}
                    className="break-all font-medium underline underline-offset-2"
                  >
                    AWB {row.awb}
                  </Link>
                  <p className="break-words text-muted-foreground">
                    {row.reason ||
                      row.cancellationConflict ||
                      (row.cancellationPending
                        ? "Awaiting carrier cancellation confirmation"
                        : status === "review"
                          ? "Carrier action needs review"
                          : "Carrier return")}
                  </p>
                </div>
                <p>
                  {statusLabel(row.resolutionStatus || row.status)}{" "}
                  <span className="block text-muted-foreground">
                    {orderDate(row.failedAt || row.updatedAt)}
                  </span>
                </p>
              </li>
            ))}
          </ul>
        )}
        <ShippingPagination page={page} onPage={setPage} hasMore={data?.hasMore} />
      </OrderSection>
    </section>
  );
}
