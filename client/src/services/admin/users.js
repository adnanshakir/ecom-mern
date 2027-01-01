import api from "@/services/admin/axios";

export const getUsers = (params, signal) => api.get("/users", { params, signal });
export const updateUser = (id, payload) => api.put(`/users/${id}`, payload);
export const deleteUser = (id) => api.delete(`/users/${id}`);
