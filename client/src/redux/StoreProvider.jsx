"use client";

import { useState, useEffect } from "react";
import { Provider } from "react-redux";
import { makeStore } from "@/redux/store";
import { injectStore } from "@/services/admin/axios";
import { injectCustomerStore } from "@/services/storefront/customerAxios";
import { restoreCustomerSession } from "@/redux/slices/customerAuthSlice";
import { GUEST_CART_STORAGE_KEY } from "@/lib/guestStorage";
import { fetchCart, loadGuestCart } from "@/redux/slices/cartSlice";
import { fetchWishlist, loadGuestWishlist } from "@/redux/slices/wishlistSlice";

export default function StoreProvider({ children }) {
  const [store] = useState(() => {
    const s = makeStore();
    injectStore(s);
    injectCustomerStore(s);
    return s;
  });

  useEffect(() => {
    // Restore customer session via Better Auth cookie — then hydrate cart + wishlist if authenticated,
    // otherwise load guest cart + wishlist from localStorage.
    store.dispatch(restoreCustomerSession()).then((result) => {
      const current = store.getState().customerAuth;
      if (
        restoreCustomerSession.fulfilled.match(result) &&
        result.payload &&
        current.status === "authenticated" &&
        current.user?.id === result.payload.id
      ) {
        store.dispatch(fetchCart());
        store.dispatch(fetchWishlist());
      } else if (current.authReady && current.status === "unauthenticated") {
        store.dispatch(loadGuestCart());
        store.dispatch(loadGuestWishlist());
      }
    });

    // Multi-tab and cross-component sync for guest cart & wishlist
    const handleGuestCartUpdate = (event) => {
      if (event.type === "storage" && event.key !== null && event.key !== GUEST_CART_STORAGE_KEY)
        return;
      const state = store.getState();
      if (state.customerAuth.status !== "authenticated") {
        store.dispatch(loadGuestCart());
      }
    };

    const handleGuestWishlistUpdate = () => {
      const state = store.getState();
      if (state.customerAuth.status !== "authenticated") {
        store.dispatch(loadGuestWishlist());
      }
    };

    let previousStatus = store.getState().customerAuth.status;
    const unsubscribe = store.subscribe(() => {
      const status = store.getState().customerAuth.status;
      if (status === previousStatus) return;
      const wasAuthenticated = previousStatus === "authenticated";
      previousStatus = status;
      if (wasAuthenticated && status === "unauthenticated") {
        store.dispatch(loadGuestCart());
        store.dispatch(loadGuestWishlist());
      }
    });
    window.addEventListener("guestCartChanged", handleGuestCartUpdate);
    window.addEventListener("guestWishlistChanged", handleGuestWishlistUpdate);
    window.addEventListener("storage", handleGuestCartUpdate);
    window.addEventListener("storage", handleGuestWishlistUpdate);

    return () => {
      unsubscribe();
      window.removeEventListener("guestCartChanged", handleGuestCartUpdate);
      window.removeEventListener("guestWishlistChanged", handleGuestWishlistUpdate);
      window.removeEventListener("storage", handleGuestCartUpdate);
      window.removeEventListener("storage", handleGuestWishlistUpdate);
    };
  }, [store]);

  return <Provider store={store}>{children}</Provider>;
}
