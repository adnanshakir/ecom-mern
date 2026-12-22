"use client";

import { useDispatch, useStore } from "react-redux";
import { setCustomerAuthSession } from "@/redux/slices/customerAuthSlice";
import { selectDeliveryAddress } from "@/redux/slices/cartSlice";
import {
  getCustomerProfileRequest,
  updateCustomerProfileRequest,
} from "@/services/storefront/customerAuth";

export function useCustomerProfile() {
  const dispatch = useDispatch();
  const store = useStore();

  async function update(payload) {
    const { user, authEpoch } = store.getState().customerAuth;
    if (!user) return null;
    const stillCurrent = () => store.getState().customerAuth.authEpoch === authEpoch;
    try {
      const { data } = await updateCustomerProfileRequest({
        ...payload,
        addressVersion: user.addressVersion,
      });
      if (!stillCurrent()) return null;
      dispatch(setCustomerAuthSession(data.data));
      return data.data;
    } catch (error) {
      if (error.response?.status === 409 && stillCurrent()) {
        const latest = await getCustomerProfileRequest().catch(() => null);
        if (latest && stillCurrent()) dispatch(setCustomerAuthSession(latest.data.data));
      }
      throw error;
    }
  }

  function selectAddress(id) {
    const owner = store.getState().customerAuth.user?.id;
    if (!owner) return;
    if (id) sessionStorage.setItem("delivery-address:" + owner, id);
    else sessionStorage.removeItem("delivery-address:" + owner);
    dispatch(selectDeliveryAddress(id));
  }

  return { update, selectAddress };
}
