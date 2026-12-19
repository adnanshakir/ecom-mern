import axios from "axios";
import { getApiBaseUrl } from "@/lib/apiBaseUrl";

const NO_REFRESH = ["/auth/refresh", "/auth/login", "/auth/logout"];

// One in-flight refresh PER auth slice, so admin and customer never share or trigger each other's refresh.
const inflightByKey = {};
const refreshShared = (key, dispatch, refreshThunk) => {
  if (!inflightByKey[key]) {
    inflightByKey[key] = Promise.resolve(dispatch(refreshThunk())).finally(() => {
      inflightByKey[key] = null;
    });
  }
  return inflightByKey[key];
};

// Admin-only helper for the AdminRootLayout bootstrap. Uses the same key as the admin axios
// instance so bootstrap and interceptor share one request.
export const refreshOnce = (dispatch) =>
  import("@/redux/slices/authSlice").then(({ refreshAccessToken }) =>
    refreshShared("auth", dispatch, refreshAccessToken)
  );

/**
 * Factory that creates an authenticated Axios instance with:
 *   - Automatic Bearer token injection from Redux state
 *   - Silent 401 → shared refreshOnce → retry interceptor
 *
 * @param {Object} options
 * @param {string} options.stateKey           Redux state slice key (e.g. "auth" | "customerAuth")
 * @param {string} options.refreshUrlFragment URL substring to detect refresh calls and avoid infinite loops
 * @param {() => Promise<{refreshThunk, logoutAction}>} options.loadAuth
 *   Async loader returning the refresh thunk and logout action.
 *   Uses a callback instead of a static import path so the bundler can
 *   resolve the dynamic import correctly (avoids circular deps).
 */
export function createAuthenticatedApi({ stateKey, refreshUrlFragment, loadAuth }) {
  let store;

  const injectStore = (_store) => {
    store = _store;
  };

  const api = axios.create({
    baseURL: getApiBaseUrl(),
    withCredentials: true,
  });

  const setAuthHeader = (headers, token) => {
    if (!headers || !token) return;
    if (typeof headers.set === "function") {
      headers.set("Authorization", `Bearer ${token}`);
    } else {
      headers.Authorization = `Bearer ${token}`;
    }
  };

  // Attach the in-memory access token to every request.
  api.interceptors.request.use((config) => {
    const accessToken = store?.getState()?.[stateKey]?.accessToken;
    if (accessToken) {
      setAuthHeader(config.headers, accessToken);
    }
    config.authEpoch = store?.getState()?.[stateKey]?.authEpoch;
    return config;
  });

  // On a 401, coalesce onto this slice's shared refresh call and retry the original request once.
  api.interceptors.response.use(
    (response) => response,
    async (error) => {
      const original = error.config;
      const url = original?.url || "";
      const skipRefresh =
        NO_REFRESH.some((p) => url.includes(p)) ||
        (refreshUrlFragment && url.includes(refreshUrlFragment));

      if (
        error.response?.status === 401 &&
        original &&
        !original._retry &&
        !skipRefresh &&
        store &&
        original.authEpoch === store.getState()?.[stateKey]?.authEpoch
      ) {
        original._retry = true;
        const { refreshThunk, logoutAction } = await loadAuth();
        const result = await refreshShared(stateKey, store.dispatch, refreshThunk);

        if (
          refreshThunk.fulfilled.match(result) &&
          result.payload.epoch === store.getState()?.[stateKey]?.authEpoch
        ) {
          setAuthHeader(original.headers, result.payload.accessToken);
          return api(original);
        }

        // Only a real 401 from refresh for the current authEpoch means the session is gone.
        // 429/5xx/network or stale-epoch results must not log out a newer session.
        const currentEpoch = store?.getState()?.[stateKey]?.authEpoch;
        if (
          result.payload?.status === 401 &&
          currentEpoch !== undefined &&
          result.payload?.epoch === currentEpoch
        ) {
          store.dispatch(logoutAction());
        }
      }

      return Promise.reject(error);
    }
  );

  return { api, injectStore };
}
