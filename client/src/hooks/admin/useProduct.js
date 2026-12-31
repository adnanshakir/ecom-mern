"use client";

import { useState, useEffect } from "react";
import { getProduct } from "@/services/admin/products";

export function useProduct(productId) {
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  const current = result?.id === productId && result?.revision === revision ? result : null;

  useEffect(() => {
    if (!productId) return;
    const controller = new AbortController();
    getProduct(productId, controller.signal).then(
      ({ data }) => {
        if (!controller.signal.aborted) setResult({ id: productId, revision, product: data.data });
      },
      (err) => {
        if (!controller.signal.aborted) {
          setResult({
            id: productId,
            revision,
            error: err.response?.data?.message || "Failed to load product",
          });
        }
      }
    );
    return () => controller.abort();
  }, [productId, revision]);

  return {
    product: current?.product ?? null,
    error: current?.error ?? null,
    loading: !current,
    refetch: () => setRevision((value) => value + 1),
  };
}
