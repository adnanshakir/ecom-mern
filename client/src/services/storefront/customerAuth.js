import customerApi from "@/services/storefront/customerAxios";

export const getCustomerProfileRequest = (signal) =>
  customerApi.get("/customers/profile", { signal });

export const updateCustomerProfileRequest = (payload) =>
  customerApi.put("/customers/profile", payload);
