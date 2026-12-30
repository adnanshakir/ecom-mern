import api from "@/services/admin/axios";

export const getCategories = (counts, signal) =>
  api.get("/categories", { signal, params: counts ? { counts: 1 } : undefined });
export const createCategory = (payload) => api.post("/categories", payload);
export const updateCategory = (id, payload) => api.put(`/categories/${id}`, payload);
export const deleteCategory = (id) => api.delete(`/categories/${id}`);
