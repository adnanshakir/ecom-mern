import axios from "axios";
import { getApiBaseUrl } from "@/lib/apiBaseUrl";

let store;

export function injectCustomerStore(_store) {
  store = _store;
}

const customerAxios = axios.create({
  baseURL: getApiBaseUrl(),
  withCredentials: true,
  timeout: 15000,
});

customerAxios.interceptors.request.use((request) => {
  const auth = store?.getState()?.customerAuth;
  if (auth?.user) request.customerAuthEpoch = auth.authEpoch;
  return request;
});

// Ignore expired requests from a previous session and incorrect deletion codes.
customerAxios.interceptors.response.use(
  (response) => response,
  (error) => {
    const authEpoch = error.config?.customerAuthEpoch;
    if (
      error.response?.status === 401 &&
      error.response.data?.code !== "OTP_INVALID" &&
      authEpoch !== undefined
    ) {
      import("@/redux/slices/customerAuthSlice").then(({ clearCustomerAuth }) => {
        if (store?.getState().customerAuth.authEpoch === authEpoch)
          store.dispatch(clearCustomerAuth());
      });
    }
    return Promise.reject(error);
  }
);

export default customerAxios;
