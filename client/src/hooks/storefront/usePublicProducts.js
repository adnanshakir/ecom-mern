"use client";

import { useEffect, useState } from "react";
import { getPublicProducts } from "@/services/storefront/publicCatalog";

const emptyPagination = { total: 0, page: 1, pages: 1 };

export function usePublicProducts(
  { category, search, sort, minPrice, maxPrice, page = 1, limit = 12 } = {},
  initialData = null
) {
  const [result, setResult] = useState(null);
  const key = JSON.stringify({
    page,
    limit,
    ...(category && { category }),
    ...(search && { search }),
    ...(sort && { sort }),
    ...(minPrice !== undefined && minPrice !== "" && { minPrice }),
    ...(maxPrice !== undefined && maxPrice !== "" && { maxPrice }),
  });

  useEffect(() => {
    if (initialData) return;
    let active = true;
    getPublicProducts(JSON.parse(key)).then(
      ({ data }) => {
        if (active) setResult({ key, data });
      },
      (error) => {
        if (active)
          setResult({ key, error: error.response?.data?.message || "Failed to load products" });
      }
    );
    return () => {
      active = false;
    };
  }, [key, initialData]);

  const current = result?.key === key ? result : null;
  const data = initialData || current?.data;
  return {
    products: data?.data || [],
    pagination: data?.pagination || emptyPagination,
    loading: !initialData && !current,
    error: initialData ? null : (current?.error ?? null),
  };
}
