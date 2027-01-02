import api from "@/services/admin/axios";

export const getInventory = (params, signal) => api.get("/inventory", { params, signal });
export const exportInventory = (params) =>
  api.get("/inventory/export", { params, responseType: "blob" });

export const getMovements = (variantId, params, signal) =>
  api.get(`/inventory/movements/${variantId}`, { params, signal });

export const createMovement = (payload) => api.post("/inventory/movements", payload);
export const createBulkMovements = (payload) => api.post("/inventory/movements/bulk", payload);

export const getReconcile = (variantId) => api.get(`/inventory/reconcile/${variantId}`);
