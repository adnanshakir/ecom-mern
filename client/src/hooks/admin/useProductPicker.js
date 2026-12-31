"use client";

import { useState, useEffect } from "react";
import { getProducts } from "@/services/admin/products";

const LIMIT = 10;
const empty = { data: [], pagination: { total: 0, page: 1, pages: 1 } };

export function useProductPicker() {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null);
  const current = result?.search === search && result?.page === page ? result : null;

  useEffect(() => {
    const controller = new AbortController();
    getProducts({ search: search || undefined, page, limit: LIMIT }, controller.signal).then(
      ({ data }) => {
        if (!controller.signal.aborted) setResult({ search, page, data });
      },
      () => {
        if (!controller.signal.aborted) setResult({ search, page, data: empty });
      }
    );
    return () => controller.abort();
  }, [search, page]);

  const updateSearch = (value) => {
    setSearch(value);
    setPage(1);
  };

  return {
    products: current?.data.data ?? empty.data,
    pagination: current?.data.pagination ?? empty.pagination,
    loading: !current,
    search,
    setSearch: updateSearch,
    page,
    setPage,
  };
}
