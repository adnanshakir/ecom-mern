"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  EditorField,
  EditorInput,
  editorSelect,
} from "@/components/admin/products/ProductEditorFields";
import { ShippingPagination } from "@/components/admin/orders/ShippingPagination";
import { createMovement, getMovements, getReconcile } from "@/services/admin/inventory";

const actions = {
  receive: ["Receive stock", "restock"],
  increase: ["Increase stock", "restock"],
  decrease: ["Decrease stock", "correction"],
  count: ["Correct physical count", "correction"],
  damage: ["Record damaged stock", "damage"],
  returned: ["Return sellable stock", "return"],
  other: ["Other adjustment", "correction"],
};

export const displayDate = (date) =>
  date ? new Date(date).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—";
const errorText = (failure) => failure.response?.data?.message ?? failure.message;

export function InventorySheet({ row, mode, canWrite, onClose, onSaved }) {
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader className="pr-14">
          <SheetTitle>{mode === "adjust" ? "Adjust stock" : "Movement history"}</SheetTitle>
          <SheetDescription>
            {row.product.name} · {row.sku}
          </SheetDescription>
        </SheetHeader>
        {mode === "adjust" ? (
          <Adjustment row={row} busy={busy} setBusy={setBusy} onSaved={onSaved} onClose={onClose} />
        ) : (
          <History row={row} canWrite={canWrite} />
        )}
      </SheetContent>
    </Sheet>
  );
}

function Adjustment({ row, busy, setBusy, onSaved, onClose }) {
  const [action, setAction] = useState("receive");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  const [error, setError] = useState(null);
  const request = useRef(null);
  const absolute = action === "count";
  const signed = action === "other";
  const delta = ["decrease", "damage"].includes(action) ? -Number(quantity) : Number(quantity);
  const resulting = absolute ? Number(quantity) : row.stock + delta;
  const canSubmit =
    quantity !== "" &&
    Number.isSafeInteger(resulting) &&
    resulting >= 0 &&
    (absolute || signed
      ? absolute || (delta !== 0 && Boolean(reason.trim()))
      : Number(quantity) > 0);
  async function submit(event) {
    event.preventDefault();
    if (!canSubmit) return;
    const payload = {
      variantId: row._id,
      type: actions[action][1],
      reason: reason.trim() || actions[action][0],
      ...(signed && { kind: "other" }),
      reference: reference.trim() || undefined,
      ...(absolute
        ? { targetStock: resulting, expectedStock: row.stock }
        : { quantity: action === "damage" ? Number(quantity) : delta }),
    };
    const signature = JSON.stringify(payload);
    if (request.current?.signature !== signature)
      request.current = { signature, id: crypto.randomUUID() };
    setBusy(true);
    setError(null);
    try {
      await createMovement({ ...payload, requestId: request.current.id });
      onSaved();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="grid gap-4 px-4 pb-5" onSubmit={submit}>
      <div className="grid grid-cols-2 gap-4 rounded-md bg-muted/40 p-3">
        <div>
          <p className="text-muted-foreground">Current stock</p>
          <p className="text-lg font-semibold tabular-nums">{row.stock}</p>
        </div>
        <div>
          <p className="text-muted-foreground">Resulting stock</p>
          <p aria-live="polite" className="text-lg font-semibold tabular-nums">
            {quantity === "" ? "—" : resulting}
          </p>
        </div>
      </div>
      <EditorField label="Adjustment type">
        <select
          className={editorSelect}
          value={action}
          onChange={(event) => {
            setAction(event.target.value);
            setQuantity("");
          }}
        >
          {Object.entries(actions).map(([key, [label]]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </EditorField>
      <EditorInput
        label={
          absolute ? "Physical count" : signed ? "Quantity change (+/−)" : "Adjustment quantity"
        }
        type="number"
        min={absolute ? 0 : signed ? undefined : 1}
        step="1"
        required
        value={quantity}
        onChange={setQuantity}
      />
      <EditorInput
        label={signed ? "Reason (required)" : "Reason"}
        maxLength={300}
        value={reason}
        onChange={setReason}
        required={signed}
      />
      <EditorInput
        label="Reference (optional)"
        maxLength={120}
        value={reference}
        onChange={setReference}
      />
      {quantity !== "" && resulting < 0 && (
        <p className="text-destructive" role="status">
          Resulting stock must be zero or greater.
        </p>
      )}
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" type="button" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={!canSubmit || busy} type="submit">
          {busy ? "Saving…" : "Confirm adjustment"}
        </Button>
      </div>
    </form>
  );
}

function History({ row, canWrite }) {
  const [query, setQuery] = useState({ page: 1, search: "", type: "" });
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [reconcile, setReconcile] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        getMovements(row._id, query, controller.signal)
          .then(({ data }) => {
            setError(null);
            setResult(data);
          })
          .catch((failure) => {
            if (!controller.signal.aborted) setError(errorText(failure));
          }),
      220
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [row._id, query]);
  return (
    <section className="grid gap-4 px-4 pb-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <EditorInput
          label="Search reason or reference"
          type="search"
          value={query.search}
          onChange={(search) => setQuery({ ...query, search, page: 1 })}
        />
        <EditorField label="Movement type">
          <select
            className={editorSelect}
            value={query.type}
            onChange={(e) => setQuery({ ...query, type: e.target.value, page: 1 })}
          >
            <option value="">All movements</option>
            {["initial", "restock", "sale", "return", "damage", "correction"].map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        </EditorField>
      </div>
      {canWrite && (
        <Button
          className="w-fit"
          variant="outline"
          onClick={() =>
            getReconcile(row._id)
              .then(({ data }) => setReconcile(data.data))
              .catch((failure) => setError(errorText(failure)))
          }
        >
          Check reconciliation
        </Button>
      )}
      {reconcile && (
        <p role="status" className="bg-muted/40 p-3">
          Actual stock {reconcile.currentStock} · Ledger stock {reconcile.computedStock} ·{" "}
          {reconcile.hasDrift ? "Discrepancy found" : "Quantities match"}
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {!result && !error && <p role="status">Loading movements…</p>}
      {result?.data.length === 0 && <p className="text-muted-foreground">No matching movements.</p>}
      <ol className="divide-y divide-border">
        {result?.data.map((movement) => (
          <li key={movement._id} className="grid gap-1 py-3">
            <div className="flex flex-wrap justify-between gap-2">
              <span className="font-medium capitalize">{movement.type}</span>
              <time className="text-muted-foreground">{displayDate(movement.createdAt)}</time>
            </div>
            <p className="tabular-nums">
              {movement.previousStock ?? "—"} → {movement.newStock ?? "—"} (
              {movement.quantityChange > 0 ? "+" : ""}
              {movement.quantityChange ?? "—"})
            </p>
            {movement.reason && <p>{movement.reason}</p>}
            {movement.sku && (
              <p className="break-words text-muted-foreground">SKU {movement.sku}</p>
            )}
            <p className="break-words text-muted-foreground">
              {movement.user?.name ||
                (movement.order || movement.historicalOrderId
                  ? "Order movement"
                  : "Actor unavailable")}
              {(movement.reference || movement.order || movement.historicalOrderId) &&
                ` · ${movement.reference || movement.order || movement.historicalOrderId}`}
            </p>
          </li>
        ))}
      </ol>
      {result && (
        <ShippingPagination
          page={query.page}
          hasMore={query.page < result.pagination.pages}
          onPage={(page) => setQuery({ ...query, page })}
        />
      )}
    </section>
  );
}
