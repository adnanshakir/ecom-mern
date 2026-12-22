"use client";
import { useEffect } from "react";
import { useSelector, useDispatch } from "react-redux";
import api from "@/services/storefront/customerAxios";
import { receiveDelivery, refreshDelivery, selectDeliveryAddress } from "@/redux/slices/cartSlice";
import { deliveryAddress, deliveryKey, watchDeliveryQuote } from "@/lib/cartDelivery.mjs";
export function DeliveryQuote() {
  const dispatch = useDispatch(),
    key = useSelector(deliveryKey),
    addressId = useSelector((state) => deliveryAddress(state)?._id),
    method = useSelector((s) => s.cart.paymentMethod);
  const customerId = useSelector((s) => s.customerAuth.user?.id);
  useEffect(() => {
    dispatch(
      selectDeliveryAddress(
        customerId ? sessionStorage.getItem("delivery-address:" + customerId) : null
      )
    );
  }, [customerId, dispatch]);
  useEffect(() => {
    if (!key) {
      dispatch(receiveDelivery(null));
      return;
    }
    return watchDeliveryQuote({
      request: (signal) =>
        api.post("/shipping/rates", { addressId, paymentMethod: method }, { signal }),
      receive: (result) => dispatch(receiveDelivery({ key, ...result })),
      refresh: () => dispatch(refreshDelivery()),
    });
  }, [addressId, method, key, dispatch]);
  return null;
}
