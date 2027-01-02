import customerApi from "@/services/storefront/customerAxios";

export const getWishlistRequest = () => customerApi.get("/customers/wishlist");

export const addToWishlistRequest = (productId, variantId) =>
  customerApi.post("/customers/wishlist/items", { productId, variantId });

export const removeFromWishlistRequest = (productId) =>
  customerApi.delete(`/customers/wishlist/items/${productId}`);

export const mergeWishlistRequest = (productIds, preferences) =>
  customerApi.post("/customers/wishlist/merge", { productIds, preferences });
