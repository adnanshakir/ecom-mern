"use client";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { downloadDocument } from "@/services/shippingDocuments";
import api from "@/services/admin/axios";
export default function InvoicePage() {
  const { id } = useParams();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <main className="grid gap-4 p-6">
      <h1>Shipment invoice</h1>
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            await downloadDocument(api, id, "invoice");
          } catch {
            setError("Invoice unavailable for this shipment");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Retrieving invoice…" : "Download invoice"}
      </Button>
      <p role="status">{error}</p>
    </main>
  );
}
