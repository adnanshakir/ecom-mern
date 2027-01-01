"use client";

import { useState, useEffect, useLayoutEffect } from "react";
import { Provider } from "react-redux";
import { makeStore } from "@/redux/store";
import { injectStore } from "@/services/admin/axios";
import { injectCustomerStore } from "@/services/storefront/customerAxios";
import { restoreCustomerSession } from "@/redux/slices/customerAuthSlice";
import { GUEST_CART_STORAGE_KEY } from "@/lib/guestStorage";
import { fetchCart, loadGuestCart, selectDeliveryAddress } from "@/redux/slices/cartSlice";
import { fetchWishlist, loadGuestWishlist } from "@/redux/slices/wishlistSlice";

export default function StoreProvider({ children }) {
  const [{ store, serverState }] = useState(() => {
    const s = makeStore();
    return { store: s, serverState: s.getState() };
  });

  // Bind the committed store before descendants start requests in passive effects.
  useLayoutEffect(() => {
    injectStore(store);
    injectCustomerStore(store);
  }, [store]);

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

    let previousCustomer = store.getState().customerAuth.user?.id;
    const unsubscribe = store.subscribe(() => {
      const { user, status } = store.getState().customerAuth;
      if (user?.id === previousCustomer) return;
      previousCustomer = user?.id;
      if (user)
        store.dispatch(
          selectDeliveryAddress(sessionStorage.getItem("delivery-address:" + user.id))
        );
      else if (status === "unauthenticated") {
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

  return (
    <Provider store={store} serverState={serverState}>
      {children}
    </Provider>
  );
}
