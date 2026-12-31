"use client";

import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ProductDetails } from "@/components/storefront/products/ProductDetails";
import { ProductPresentation } from "@/components/storefront/products/ProductPresentation";
import { ProductSummary } from "@/components/storefront/products/ProductSummary";
import { useVariantSelector } from "@/hooks/storefront/useVariantSelector";
import { getProduct } from "@/services/admin/products";

function PreviewProduct({ product, initialVariantId }) {
  const selector = useVariantSelector(product, initialVariantId);
  return (
    <ProductPresentation product={product} variantSelector={selector} preview>
      <ProductSummary product={product} variantSelector={selector} preview />
      <ProductDetails product={product} expandDescription preview />
    </ProductPresentation>
  );
}

function SavedProduct({ id }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    getProduct(id, controller.signal).then(
      ({ data }) => {
        if (!controller.signal.aborted) setResult({ product: data.data });
      },
      () => {
        if (!controller.signal.aborted) setResult({ error: "Unable to load the product preview." });
      }
    );
    return () => controller.abort();
  }, [id]);

  if (!result) return <p role="status">Loading preview…</p>;
  if (result.error) return <p role="alert">{result.error}</p>;
  return <PreviewProduct product={result.product} />;
}

export function DraftProductPreview({ product, productId, initialVariantId, trigger }) {
  return (
    <Dialog>
      <DialogTrigger render={trigger} />
      <DialogContent className="flex max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-6xl flex-col gap-0 overflow-hidden p-0 sm:max-h-[calc(100dvh-3rem)] sm:max-w-6xl">
        <DialogHeader className="shrink-0 border-b px-4 py-4 pr-14 sm:px-6 sm:pr-14">
          <DialogTitle>Product preview</DialogTitle>
          <DialogDescription>
            Private preview for the admin. Purchasing is disabled.
          </DialogDescription>
        </DialogHeader>
        <div
          role="region"
          aria-label="Preview content"
          tabIndex={0}
          className="min-h-0 min-w-0 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          {product ? (
            <PreviewProduct product={product} initialVariantId={initialVariantId} />
          ) : (
            <SavedProduct key={productId} id={productId} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
