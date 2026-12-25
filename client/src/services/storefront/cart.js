import customerApi from "@/services/storefront/customerAxios";

export const getCartRequest = (signal) => customerApi.get("/customers/cart", { signal });

export const quoteGuestCartRequest = (items, signal) =>
  customerApi.post("/customers/cart/quote", { items }, { signal });

export const addToCartRequest = (variantId, quantity, signal) =>
  customerApi.post("/customers/cart/items", { variantId, quantity }, { signal });

export const updateCartItemRequest = (variantId, quantity, signal) =>
  customerApi.put(`/customers/cart/items/${variantId}`, { quantity }, { signal });

export const removeCartItemRequest = (variantId, signal) =>
  customerApi.delete(`/customers/cart/items/${variantId}`, { signal });

export const clearCartRequest = (signal) => customerApi.delete("/customers/cart", { signal });

export const mergeCartRequest = (items, batchId, signal) =>
  customerApi.post("/customers/cart/merge", { items, batchId }, { signal });
