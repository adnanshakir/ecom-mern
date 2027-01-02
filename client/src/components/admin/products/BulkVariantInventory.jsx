"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { createBulkMovements } from "@/services/admin/inventory";
import { EditorField, EditorInput, editorSelect } from "./ProductEditorFields";

export function BulkVariantInventory({ productId, rows, name, onClose, onAdjusted }) {
  const [operation, setOperation] = useState("increase");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [review, setReview] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const value = Number(quantity);
  const preview = rows.map((row) => ({
    row,
    variantId: row._id,
    expectedStock: row.stock,
    targetStock:
      operation === "set" ? value : row.stock + (operation === "increase" ? value : -value),
  }));
  const valid =
    quantity !== "" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    reason.trim() &&
    preview.every(({ targetStock }) => Number.isSafeInteger(targetStock) && targetStock >= 0) &&
    preview.some(({ targetStock, expectedStock }) => targetStock !== expectedStock);

  async function confirm() {
    if (saving || !review) return;
    setSaving(true);
    setError("");
    try {
      const { data } = await createBulkMovements(review);
      onAdjusted(data.data);
      onClose();
    } catch (failure) {
      setError(failure.response?.data?.message || "Could not save stock adjustments.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="pr-7">
          <DialogTitle>Adjust selected inventory</DialogTitle>
          <DialogDescription>{rows.length} saved variants selected</DialogDescription>
        </DialogHeader>
        {!review && (
          <div className="grid gap-3">
            <EditorField label="Adjustment">
              <select
                className={editorSelect}
                value={operation}
                onChange={(e) => setOperation(e.target.value)}
              >
                <option value="increase">Increase stock</option>
                <option value="decrease">Decrease stock</option>
                <option value="set">Set target quantity</option>
              </select>
            </EditorField>
            <EditorInput
              label="Adjustment quantity"
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              value={quantity}
              onChange={setQuantity}
            />
            <EditorInput
              label="Adjustment reason"
              value={reason}
              maxLength={300}
              onChange={setReason}
            />
          </div>
        )}
        {review && <p className="break-words text-sm">{reason}</p>}
        <ul className="grid gap-2 border-y py-2 text-sm">
          {preview.map(({ row, expectedStock, targetStock }) => (
            <li key={row._id} className="flex justify-between gap-3">
              <span className="min-w-0 break-words">
                {name(row)} · {row.sku}
              </span>
              <span
                className={targetStock < 0 ? "shrink-0 text-destructive" : "shrink-0 tabular-nums"}
              >
                {expectedStock} → {quantity === "" ? "—" : targetStock}
              </span>
            </li>
          ))}
        </ul>
        {preview.some(({ targetStock }) => targetStock < 0) && (
          <p className="text-destructive">Stock must stay at zero or more.</p>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          {review ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => {
                  setReview(null);
                  setError("");
                }}
              >
                Back
              </Button>
              <Button type="button" disabled={saving} onClick={confirm}>
                Confirm adjustment
              </Button>
            </>
          ) : (
            <Button
              type="button"
              disabled={!valid}
              onClick={() =>
                setReview({
                  productId,
                  reason: reason.trim(),
                  requestId: crypto.randomUUID(),
                  adjustments: preview
                    .filter((row) => row.targetStock !== row.expectedStock)
                    .map(({ variantId, expectedStock, targetStock }) => ({
                      variantId,
                      expectedStock,
                      targetStock,
                    })),
                })
              }
            >
              Review adjustment
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
