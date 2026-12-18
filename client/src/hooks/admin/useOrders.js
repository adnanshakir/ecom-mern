"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  getAdminOrder,
  getAdminOrderStats,
  getAdminOrders,
  markAdminOrderSeen,
  updateAdminOrderStatus,
} from "@/services/admin/orders";

export function useOrders() {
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
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [orderLoading, setOrderLoading] = useState(false);
  const [statusUpdating, setStatusUpdating] = useState(false);
  const [sheetOpen, setSheetOpenState] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const latestOrderRequestRef = useRef(0);

  const setSheetOpen = useCallback((open) => {
    setSheetOpenState(open);
    if (!open) {
      latestOrderRequestRef.current += 1;
      setSelectedOrder(null);
      setOrderLoading(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    setError("");
    try {
      const params = Object.fromEntries(
        Object.entries(filters).filter(([, value]) => value !== "")
      );
      const [ordersResponse, statsResponse] = await Promise.all([
        getAdminOrders(params),
        getAdminOrderStats(),
      ]);
      setOrders(ordersResponse.data.data);
      setPagination(ordersResponse.data.pagination);
      setStats(statsResponse.data.data);
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load orders");
    } finally {
      setLoading(false);
    }
  }, [filters]);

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

  const openOrder = async (id) => {
    const requestId = ++latestOrderRequestRef.current;
    setSelectedOrder(null);
    setOrderLoading(true);
    setError("");
    setSheetOpenState(true);
    try {
      const order = await getAdminOrder(id);
      if (latestOrderRequestRef.current !== requestId) return;
      setSelectedOrder(order);
      if (orders.find((item) => item._id === id && !item.adminSeen)) {
        try {
          await markAdminOrderSeen(id);
          if (latestOrderRequestRef.current === requestId) {
            setSelectedOrder((current) =>
              current?._id === id ? { ...current, adminSeen: true } : current
            );
          }
          setOrders((current) =>
            current.map((item) => (item._id === id ? { ...item, adminSeen: true } : item))
          );
          if (order?.payment?.status === "paid") {
            setStats((current) => ({ ...current, newCount: Math.max(0, current.newCount - 1) }));
          }
        } catch {
          // Staff accounts may view orders without permission to mark them seen
        }
      }
    } catch (err) {
      if (latestOrderRequestRef.current !== requestId) return;
      setError(err.response?.data?.message || "Failed to load order");
    } finally {
      if (latestOrderRequestRef.current === requestId) {
        setOrderLoading(false);
      }
    }
  };

  const changeStatus = async (status) => {
    if (orderLoading || statusUpdating || !selectedOrder) return;
    const targetId = selectedOrder._id;
    setStatusUpdating(true);
    setError("");
    const syncOrder = (updatedOrder) => {
      setSelectedOrder((current) =>
        current?._id === targetId ? { ...current, ...updatedOrder } : current
      );
      setOrders((current) =>
        current.map((item) => (item._id === targetId ? { ...item, ...updatedOrder } : item))
      );
    };
    try {
      const { data } = await updateAdminOrderStatus(targetId, status);
      const updatedOrder = data.data;
      syncOrder({ orderStatus: updatedOrder.orderStatus, payment: updatedOrder.payment });
    } catch (err) {
      setError(err.response?.data?.message || "Failed to update order status");
      if (status === "cancelled") {
        // Cancellation can record a pending refund even when it returns a conflict.
        const latest = await getAdminOrder(targetId).catch(() => null);
        if (latest) syncOrder({ orderStatus: latest.orderStatus, payment: latest.payment });
      }
    } finally {
      setStatusUpdating(false);
    }
  };

  return {
    orders,
    stats,
    pagination,
    filters,
    selectedOrder,
    orderLoading,
    statusUpdating,
    sheetOpen,
    loading,
    error,
    setSheetOpen,
    setFilter,
    refresh,
    openOrder,
    changeStatus,
  };
}
