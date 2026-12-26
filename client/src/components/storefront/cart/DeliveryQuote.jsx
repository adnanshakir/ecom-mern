"use client";
import { useEffect } from "react";
import { useSelector, useDispatch } from "react-redux";
import api from "@/services/storefront/customerAxios";
import { receiveDelivery, refreshDelivery } from "@/redux/slices/cartSlice";
import { deliveryAddress, deliveryKey, watchDeliveryQuote } from "@/lib/cartDelivery.mjs";
export function DeliveryQuote() {
  const dispatch = useDispatch(),
    key = useSelector(deliveryKey),
    addressId = useSelector((state) => deliveryAddress(state)?._id),
    method = useSelector((s) => s.cart.paymentMethod);
  const expiresAt = useSelector((state) =>
    state.cart.delivery?.key === key ? state.cart.delivery?.expiresAt : undefined
  );
  useEffect(() => {
    if (!key) {
      dispatch(receiveDelivery(null));
      return;
    }
    return watchDeliveryQuote({
      request: (signal) =>
        api.post("/shipping/rates", { addressId, paymentMethod: method }, { signal }),
      cachedExpiresAt: expiresAt,
      receive: (result) =>
        dispatch(receiveDelivery({ key, ...result, expiresAt: Date.now() + 300000 })),
      refresh: () => dispatch(refreshDelivery()),
    });
  }, [addressId, method, key, expiresAt, dispatch]);
  return null;
}
