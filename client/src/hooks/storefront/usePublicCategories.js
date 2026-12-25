"use client";

import { useState, useEffect } from "react";
import { getPublicCategories } from "@/services/storefront/publicCatalog";

export function usePublicCategories(params) {
  const [result, setResult] = useState(null);
  const key = params ? JSON.stringify(params) : "";

  useEffect(() => {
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
  }, [key]);

  return {
    categories: result?.categories || [],
    loading: result?.key !== key,
    error: result?.key === key ? (result.error ?? null) : null,
  };
}
