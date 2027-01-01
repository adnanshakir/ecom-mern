"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { getProducts } from "@/services/admin/products";
import { useConfirm } from "@/hooks/shared/useConfirm";
import { useUrlFilters } from "@/hooks/admin/useUrlFilters";

const DEFAULT_LIMIT = 20;
const PARAM_KEYS = [
  "search",
  "category",
  "categoryTree",
  "brand",
  "status",
  "featured",
  "shipping",
  "sort",
  "stock",
  "paymentPolicy",
  "shippingPolicy",
  "type",
  "minPrice",
  "maxPrice",
];

export function useProducts() {
  const [products, setProducts] = useState([]);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const { confirmState, requestConfirm, handleConfirm, handleCancel } = useConfirm();
  const controller = useRef(null);
  const { filters, isCurrent, setFilter, setPage, updateParams } = useUrlFilters(
    PARAM_KEYS,
    DEFAULT_LIMIT
  );

  const fetchProducts = useCallback(() => {
    setLoading(true);
    setError(null);

    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    const params = Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== ""));
    getProducts(params, request.signal)
      .then(({ data }) => {
        if (request.signal.aborted || !isCurrent()) return;
        const lastPage = Math.max(1, data.pagination.pages);
        if (filters.page > lastPage) {
          setPage(lastPage, { replace: true });
          return;
        }
        setProducts(data.data);
        setPagination(data.pagination);
      })
      .catch(
        (err) =>
          !request.signal.aborted &&
          isCurrent() &&
          setError(err.response?.data?.message || "Failed to load products")
      )
      .finally(() => !request.signal.aborted && isCurrent() && setLoading(false));
  }, [filters, isCurrent, setPage]);

  useEffect(() => {
    const timer = setTimeout(fetchProducts, 0);
    return () => {
      clearTimeout(timer);
      controller.current?.abort();
    };
  }, [fetchProducts]);

  return {
    updateParams,
    requestConfirm,
    products,
    pagination,
    loading,
    error,
    filters,
    setFilter,
    setPage,
    fetchProducts,
    confirmState,
    handleConfirm,
    handleCancel,
  };
}
