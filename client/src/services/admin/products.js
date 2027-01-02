import api from "@/services/admin/axios";

export const getProducts = (params, signal) => api.get("/products", { params, signal });
export const getProduct = (id, signal) => api.get(`/products/${id}`, { signal });
export const createProduct = (payload) => api.post("/products", payload);
export const updateProduct = (id, payload) => api.put(`/products/${id}`, payload);
export const deleteProduct = (id) => api.delete(`/products/${id}`);
export const bulkUpdateProducts = (ids, updates) =>
  api.patch("/products/bulk", { ids, updates, requireUnarchived: updates.status === "archived" });
export const bulkDeleteProducts = (ids) => api.delete("/products/bulk", { data: { ids } });

export const duplicateProduct = (id) => api.post("/products/" + id + "/duplicate");

export const previewRemoval = (ids, action, signal) =>
  api.post("/products/bulk/preview-removal", { ids, action }, { signal });

export const previewActivation = (ids, signal) =>
  api.post("/products/bulk/preview-activation", { ids }, { signal });
