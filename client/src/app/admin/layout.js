"use client";

import { useEffect } from "react";
import { useDispatch, useSelector } from "react-redux";
import { refreshOnce } from "@/services/shared/createAuthApi";
import { ThemeProvider } from "@/components/theme-provider";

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

  useEffect(() => () => document.documentElement.classList.remove("dark", "light"), []);

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="dark"
      storageKey="admin-isolated-theme"
      enableSystem={false}
    >
      {children}
    </ThemeProvider>
  );
}
