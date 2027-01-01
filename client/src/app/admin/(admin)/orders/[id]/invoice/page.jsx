"use client";

import { useCallback, useState } from "react";
import { useParams } from "next/navigation";
import { useSelector } from "react-redux";
import { Button } from "@/components/ui/button";
import {
  DeliveryAddress,
  orderDate,
  PaymentSummary,
  PurchasedItem,
} from "@/components/orders/OrderSections";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import { STORE } from "@/lib/storeInfo";
import api from "@/services/admin/axios";
import { getAdminOrder } from "@/services/admin/orders";
import { downloadDocument } from "@/services/shippingDocuments";

export default function InvoicePage() {
  const { id } = useParams();
  const user = useSelector((state) => state.auth.user);
  const canDownload = ["admin", "super_admin"].includes(user?.role);
  const load = useCallback(() => getAdminOrder(id), [id]);
  const {
    data: order,
    error,
    reload,
  } = useOrderResource(
    user?.role && ["admin-invoice", user._id || user.id || user.role, id].join(":"),
    load
  );
  const [busy, setBusy] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  if (error) return <Button onClick={reload}>Retry loading invoice</Button>;
  if (!order) return <p role="status">Loading invoice...</p>;

  const isPaid = order.payment?.status === "paid";
  const hasCarrierInvoice =
    canDownload && order.shipment?.awb && order.shipment.status !== "cancelled";

  async function downloadCarrierInvoice() {
    setBusy(true);
    setDownloadError("");
    try {
      await downloadDocument(api, id, "invoice");
    } catch {
      setDownloadError("Carrier invoice unavailable.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto grid max-w-3xl gap-5 p-6 print:p-0">
      <h1 className="text-xl font-semibold">Order invoice</h1>
      <div className="flex flex-wrap gap-2 print:hidden">
        {isPaid && <Button onClick={() => window.print()}>Print order invoice</Button>}
        {hasCarrierInvoice && (
          <Button variant="outline" disabled={busy} onClick={downloadCarrierInvoice}>
            {busy ? "Retrieving carrier invoice..." : "Download carrier invoice"}
          </Button>
        )}
      </div>
      {downloadError && (
        <p role="alert" className="print:hidden">
          {downloadError}
        </p>
      )}
      {isPaid ? (
        <article className="grid gap-5">
          <header className="flex flex-wrap items-start justify-between gap-4 border-b pb-3">
            <div>
              <h2 className="font-semibold">{STORE.name}</h2>
              {STORE.addressLines.map((line) => (
                <p key={line}>{line}</p>
              ))}
              <p>{STORE.email}</p>
              {STORE.gstin && <p>GSTIN {STORE.gstin}</p>}
            </div>
            <div>
              <p className="font-semibold">{order.orderNumber}</p>
              <p>{orderDate(order.createdAt)}</p>
            </div>
          </header>
          <section>
            <h2 className="font-semibold">Bill to</h2>
            <DeliveryAddress address={order.shippingAddress} />
            {order.customer?.email && <p>{order.customer.email}</p>}
          </section>
          <ul className="divide-y border-y">
            {order.items.map((item, index) => (
              <PurchasedItem key={item._id || index} item={item} />
            ))}
          </ul>
          <PaymentSummary order={order} admin />
        </article>
      ) : (
        <p>An order invoice is available after payment is confirmed.</p>
      )}
    </section>
  );
}
