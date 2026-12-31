import api from "@/services/admin/axios";

export const loginRequest = (payload) => api.post("/auth/login", payload);

// Let the rotation response finish updating the cookie if a document navigation interrupts bootstrap.
export const refreshRequest = () =>
  api.post("/auth/refresh", undefined, {
    adapter: "fetch",
    fetchOptions: { keepalive: true },
  });

export const logoutRequest = () => api.post("/auth/logout");

export const registerRequest = (payload) => api.post("/auth/register", payload);
