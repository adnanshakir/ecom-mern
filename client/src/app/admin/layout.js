"use client";

import { useEffect } from "react";
import { useDispatch, useSelector } from "react-redux";
import { refreshOnce } from "@/services/shared/createAuthApi";

export default function AdminRootLayout({ children }) {
  const dispatch = useDispatch();
  const { authReady, status } = useSelector((state) => state.auth);

  useEffect(() => {
    // Route bootstrap through refreshOnce so StrictMode double-effects and
    // Axios 401 retries never dispatch concurrent refresh requests.
    if (!authReady && status === "idle") {
      refreshOnce(dispatch);
    }
  }, [authReady, status, dispatch]);

  return children;
}
