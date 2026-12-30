import api from "@/services/admin/axios";

export const getBrands = (counts) =>
  api.get("/brands", { params: counts ? { counts: 1 } : undefined });

export const createBrand = (payload) => api.post("/brands", payload);

export const updateBrand = (id, payload) => api.put(`/brands/${id}`, payload);

export const deleteBrand = (id) => api.delete(`/brands/${id}`);
