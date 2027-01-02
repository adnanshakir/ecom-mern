"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { activationTarget } from "@/lib/catalogActivation.mjs";
import { bulkUpdateProducts, previewActivation } from "@/services/admin/products";

export function ProductActivationDialog({ ids, onClose, onActivated }) {
  const [summary, setSummary] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(null);
  const [activated, setActivated] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    previewActivation(ids, controller.signal)
      .then(({ data }) => {
        if (!controller.signal.aborted) setSummary(data.data);
      })
      .catch((failure) => {
        if (!controller.signal.aborted)
          setError(failure.response?.data?.message || "Could not check the selected products.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [ids]);

  async function check(runActivation) {
    setBusy(true);
    setError(null);
    try {
      if (runActivation) {
        const { data } = await bulkUpdateProducts(summary.readyIds, { status: "active" });
        onActivated();
        setActivated((count) => count + data.modifiedCount);
        if (data.modifiedCount) toast.success(`Activated ${data.modifiedCount} product(s).`);
        else toast.info("The ready products are already active.");
        if (!summary.incomplete.length && !summary.missingIds.length) {
          onClose();
          return;
        }
      }
      const { data } = await previewActivation(ids);
      setSummary(data.data);
    } catch (failure) {
      setError(failure.response?.data?.message || "Could not finish checking the selection.");
      if (failure.response?.data?.fields?.activation) {
        try {
          const { data } = await previewActivation(ids);
          setSummary(data.data);
        } catch {
          setSummary(null);
        }
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl"
        showCloseButton={!busy}
      >
        <DialogHeader className="pr-8">
          <DialogTitle>Review product activation</DialogTitle>
          <DialogDescription>
            {ids.length} selected
            {summary &&
              ` · ${summary.readyIds.length} ready · ${summary.incomplete.length} need attention`}
            {summary?.alreadyActive > activated &&
              ` · ${summary.alreadyActive - activated} already active`}
            {activated > 0 && ` · ${activated} activated`}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto" aria-live="polite">
          {busy && <p role="status">Checking products…</p>}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {summary?.missingIds.length > 0 && (
            <p>{summary.missingIds.length} selected product(s) are no longer available.</p>
          )}
          {summary?.incomplete.map((product) => {
            const href = `/admin/products/${product.id}`;
            const firstVariant = product.variants.find((variant) => variant.issues.length);
            const target = product.issues.length
              ? activationTarget(product.issues[0].field)
              : activationTarget(firstVariant.issues[0].field, firstVariant.variantId);
            const issueLink = ({ field, message }, variantId) => (
              <li key={field}>
                <a
                  className="underline underline-offset-2"
                  href={`${href}#${activationTarget(field, variantId)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {message}
                </a>
              </li>
            );
            return (
              <section key={product.id} className="grid gap-2 border-b py-3 last:border-b-0">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="break-words font-semibold">{product.name}</h3>
                  <Button asChild variant="outline" size="sm">
                    <a
                      href={`${href}#${target}`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Edit ${product.name} (opens in a new tab)`}
                    >
                      Edit
                    </a>
                  </Button>
                </div>
                {product.issues.length > 0 && (
                  <ul className="list-disc pl-5">
                    {product.issues.map((issue) => issueLink(issue))}
                  </ul>
                )}
                {product.variants
                  .filter((variant) => variant.issues.length)
                  .map((variant) => (
                    <div key={variant.variantId} className="min-w-0 break-words">
                      <p className="font-medium">
                        {variant.name} · {variant.sku || "No SKU"}
                      </p>
                      <ul className="list-disc pl-5">
                        {variant.issues.map((issue) => issueLink(issue, variant.variantId))}
                      </ul>
                    </div>
                  ))}
              </section>
            );
          })}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Close
          </Button>
          {(!summary || summary.incomplete.length > 0) && (
            <Button variant="outline" onClick={() => check(false)} disabled={busy}>
              Recheck products
            </Button>
          )}
          {summary?.readyIds.length > 0 && (
            <Button onClick={() => check(true)} disabled={busy}>
              Activate {summary.readyIds.length} ready
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
