"use client";

import { useState, useEffect } from "react";
import { getSearchSuggestions } from "@/services/storefront/publicCatalog";
import { useDebouncedValue } from "@/hooks/shared/useDebouncedValue";

const empty = { products: [], categories: [] };

export function useSearchSuggestions(searchTerm) {
  const query = useDebouncedValue(searchTerm?.trim() || "", 300);
  const [result, setResult] = useState(null);
  const canSearch = query.length >= 2;
  const current = canSearch && result?.query === query ? result : null;

  useEffect(() => {
    if (!canSearch) return;
    let active = true;
    getSearchSuggestions(query).then(
      ({ data }) => {
        if (active) setResult({ query, suggestions: data.data || empty });
      },
      () => {
        if (active) setResult({ query, suggestions: empty });
      }
    );
    return () => {
      active = false;
    };
  }, [query, canSearch]);

  return { suggestions: current?.suggestions ?? empty, loading: canSearch && !current, query };
}
