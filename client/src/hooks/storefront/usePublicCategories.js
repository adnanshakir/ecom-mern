"use client";

import { useState, useEffect } from "react";
import { getPublicCategories } from "@/services/storefront/publicCatalog";

export function usePublicCategories(params, initialData = null) {
  const [result, setResult] = useState(null);
  const key = params ? JSON.stringify(params) : "";

  useEffect(() => {
    if (initialData) return;
    let active = true;
    getPublicCategories(key ? JSON.parse(key) : undefined).then(
      ({ data }) => {
        if (active) setResult({ key, categories: data.data });
      },
      (error) => {
        if (active)
          setResult({ key, error: error.response?.data?.message || "Failed to load categories" });
      }
    );
    return () => {
      active = false;
    };
  }, [key, initialData]);

  return {
    categories: initialData || result?.categories || [],
    loading: !initialData && result?.key !== key,
    error: !initialData && result?.key === key ? (result.error ?? null) : null,
  };
}
