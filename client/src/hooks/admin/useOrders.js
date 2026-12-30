"use client";

import { useCallback, useEffect, useState } from "react";
import { getAdminOrderStats, getAdminOrders } from "@/services/admin/orders";

export function useOrders(statsOnly = false) {
  const [orders, setOrders] = useState([]);
  const [stats, setStats] = useState({
    newCount: 0,
    todayCount: 0,
    todayRevenue: 0,
    pendingCount: 0,
  });
  const [pagination, setPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [filters, setFilters] = useState({
    search: "",
    status: "",
    paymentStatus: "",
    page: 1,
    limit: 10,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setError("");
    try {
      const params = Object.fromEntries(
        Object.entries(filters).filter(([, value]) => value !== "")
      );
      const [ordersResponse, statsResponse] = await Promise.all([
        statsOnly ? null : getAdminOrders(params),
        getAdminOrderStats(),
      ]);
      if (ordersResponse) {
        setOrders(ordersResponse.data.data);
        setPagination(ordersResponse.data.pagination);
      }
      setStats(statsResponse.data.data);
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load orders");
    } finally {
      setLoading(false);
    }
  }, [filters, statsOnly]);

  useEffect(() => {
    const timer = setTimeout(refresh, 0);
    return () => clearTimeout(timer);
  }, [refresh]);

  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const interval = setInterval(poll, 30000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [refresh]);

  const setFilter = (name, value) =>
    setFilters((current) => ({ ...current, [name]: value, page: name === "page" ? value : 1 }));

  return { orders, stats, pagination, filters, loading, error, setFilter };
}
