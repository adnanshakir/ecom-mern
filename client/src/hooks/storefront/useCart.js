"use client";

import { useDispatch, useSelector } from "react-redux";
import { toast } from "sonner";
import {
  addToCart,
  updateCartItem,
  removeCartItem,
  clearCart,
  updateGuestCart,
  loadGuestCart,
  refreshCustomerCart,
  fetchCart,
  selectCartCount,
} from "@/redux/slices/cartSlice";

export function useCart() {
  const dispatch = useDispatch();
  const { items, pricing, status, error, requests, mergeBlocked } = useSelector(
    (state) => state.cart
  );
  const count = useSelector(selectCartCount);
  const isAuthenticated = useSelector((state) => state.customerAuth.status === "authenticated");

  const mutate = async (action) => {
    const result = await dispatch(action);
    if (result.error) toast.error(result.payload || "Unable to update the cart.");
    return result;
  };

  const addItem = (variantId, quantity = 1) =>
    mutate(
      isAuthenticated
        ? addToCart({ variantId, quantity })
        : updateGuestCart({ type: "add", variantId, quantity })
    );
  const updateItem = async (variantId, quantity) => {
    const result = await mutate(
      isAuthenticated
        ? updateCartItem({ variantId, quantity })
        : updateGuestCart({ type: "set", variantId, quantity })
    );
    if (result.payload?.message) toast.warning(result.payload.message);
  };
  const removeItem = (variantId) =>
    mutate(
      isAuthenticated ? removeCartItem(variantId) : updateGuestCart({ type: "remove", variantId })
    );
  const clear = () => mutate(isAuthenticated ? clearCart() : updateGuestCart({ type: "clear" }));
  const refresh = () => dispatch(isAuthenticated ? refreshCustomerCart() : loadGuestCart());
  const isVariantPending = (variantId) =>
    Object.values(requests).some((request) => request.variantId === variantId);

  const isPending = (variantId) => status === "loading" || isVariantPending(variantId);

  return {
    items,
    count,
    pricing,
    status,
    error,
    refresh,
    mergeBlocked,
    retryGuestMerge: () => dispatch(fetchCart()),
    addItem,
    updateItem,
    removeItem,
    clear,
    isPending,
    isVariantPending,
  };
}
